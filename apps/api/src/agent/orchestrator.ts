import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { finishRun, insertRun, insertRunEvent, readClaim } from "../db/queries.js";
import { proposeAction } from "../governance/actions.js";
import { logEvent, recordMetric } from "../observability/trace.js";
import type { Recommendation, SessionUser } from "../types.js";
import { runReviewGraph } from "./graph.js";

export type AgentEvent =
  | { type: "run_started"; runId: string; traceId: string; model: string }
  | { type: "agent_step"; name: string; text: string }
  | { type: "tool_call"; name: string; args: unknown; source: "model" | "fallback" | "workflow" }
  | { type: "tool_result"; name: string; ok: boolean; result: unknown }
  | { type: "pending_action"; id: string; action: string }
  | { type: "assistant"; text: string }
  | { type: "recommendation"; recommendation: string; summary: string; source: "model" | "rules" | "rules_fallback" }
  | { type: "run_completed"; latencyMs: number }
  | { type: "warning"; code: string; message: string }
  | { type: "error"; message: string };

export type AgentResult = {
  runId: string;
  traceId: string;
  recommendation: string | null;
  recommendationSource: "model" | "rules" | "rules_fallback" | null;
  writerAction: string | null;
  summary: string;
  modelTools: string[];
  toolsCalled: string[];
  documents: string[];
  statusBefore: string | null;
  statusAfter: string | null;
  pendingActionIds: string[];
  latencyMs: number;
  error?: string;
};

export async function runAgent(input: {
  user: SessionUser;
  claimId: string;
  prompt: string;
  onEvent?: (event: AgentEvent) => void;
}): Promise<AgentResult> {
  const started = Date.now();
  const runId = `run_${randomUUID().slice(0, 8)}`;
  const traceId = randomUUID().replace(/-/g, "");
  let eventSeq = 0;
  const emit = (event: AgentEvent) => {
    insertRunEvent({
      id: `evt_${randomUUID().slice(0, 8)}`,
      runId,
      traceId,
      tenantId: input.user.tenantId,
      seq: eventSeq,
      eventType: event.type,
      payload: event,
    });
    eventSeq += 1;
    input.onEvent?.(event);
  };
  const before = readClaim(input.claimId);
  insertRun({
    id: runId,
    traceId,
    tenantId: input.user.tenantId,
    userId: input.user.userId,
    claimId: input.claimId,
    prompt: input.prompt,
    model: config.chatModel,
  });
  emit({ type: "run_started", runId, traceId, model: config.chatModel });
  logEvent("agent_run_started", { runId, traceId, tenantId: input.user.tenantId, claimId: input.claimId });

  const pendingActionIds: string[] = [];
  let summary = "";
  let recommendation: string | null = null;
  let recommendationSource: AgentResult["recommendationSource"] = null;
  let writerAction: string | null = null;
  let modelTools: string[] = [];
  let toolsCalled: string[] = [];
  let documents: string[] = [];

  try {
    const reviewed = await runReviewGraph({
      user: input.user,
      claimId: input.claimId,
      prompt: input.prompt,
      runId,
      traceId,
      emit,
    });
    recommendation = reviewed.recommendation;
    recommendationSource = reviewed.recommendationSource;
    writerAction = reviewed.writerAction;
    summary = reviewed.summary;
    modelTools = reviewed.modelTools;
    toolsCalled = reviewed.toolsCalled;
    documents = reviewed.documents;

    if (recommendation && pendingActionIds.length === 0 && (before?.status === "received" || before?.status === "in_review")) {
      const proposed = proposeAction({
        user: input.user,
        claimId: input.claimId,
        action: recommendation as Recommendation,
        reason: summary.replace(/RECOMMENDATION:.*/i, "").trim().slice(0, 500) || `Proposed ${recommendation}.`,
        evidence: `Documents: ${documents.join(", ") || "none"}`,
        runId,
      });
      pendingActionIds.push(proposed.pendingActionId);
      emit({ type: "pending_action", id: proposed.pendingActionId, action: proposed.action });
    }

    if (recommendation) {
      emit({ type: "recommendation", recommendation, summary, source: recommendationSource ?? "rules" });
    }
    const latencyMs = Date.now() - started;
    recordMetric("agent_latency", latencyMs, input.user.tenantId, {});
    finishRun({ id: runId, status: "completed", recommendation, summary, latencyMs });
    emit({ type: "run_completed", latencyMs });
    const after = readClaim(input.claimId);
    return {
      runId,
      traceId,
      recommendation,
      recommendationSource,
      writerAction,
      summary,
      modelTools,
      toolsCalled,
      documents,
      statusBefore: before?.status ?? null,
      statusAfter: after?.status ?? null,
      pendingActionIds,
      latencyMs,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Agent run failed";
    recordMetric("llm_error", 1, input.user.tenantId, {});
    const latencyMs = Date.now() - started;
    finishRun({ id: runId, status: "error", recommendation, summary, latencyMs, error: message });
    emit({ type: "error", message });
    logEvent("agent_run_error", { runId, traceId, tenantId: input.user.tenantId, message });
    return {
      runId,
      traceId,
      recommendation,
      recommendationSource,
      writerAction,
      summary,
      modelTools,
      toolsCalled,
      documents,
      statusBefore: before?.status ?? null,
      statusAfter: readClaim(input.claimId)?.status ?? null,
      pendingActionIds,
      latencyMs,
      error: message,
    };
  }
}
