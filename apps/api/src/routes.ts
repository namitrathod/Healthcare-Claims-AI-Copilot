import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { runAgent } from "./agent/orchestrator.js";
import { config } from "./config.js";
import { claimGaps, gapCases } from "./eval/gaps.js";
import { labeledRetrieval } from "./rag/labeledMetrics.js";
import { evaluateClaim } from "./domain/rules.js";
import {
  countChunks,
  createClaim,
  createSession,
  findDuplicateIds,
  getClaimForTenant,
  getMember,
  getProvider,
  getRun,
  getSession,
  insertAudit,
  latestEvalReport,
  listPolicyRetrievals,
  listAudit,
  listClaims,
  listDemoUsers,
  listMembers,
  listProviders,
  listPendingForClaim,
  listRunEvents,
  listRuns,
  metricCount,
  metricValues,
  priorAuthsFor,
  spansForTrace,
} from "./db/queries.js";
import { decideAction } from "./governance/actions.js";
import { ollamaHealth } from "./ollama/client.js";
import { logEvent } from "./observability/trace.js";
import { percentile } from "./util.js";
import type { SessionUser } from "./types.js";

export const router = Router();

router.use((req, res, next) => {
  const started = Date.now();
  res.on("finish", () => {
    logEvent("http_request", {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      latencyMs: Date.now() - started,
      tenantId: req.user?.tenantId ?? null,
    });
  });
  next();
});

router.get("/health", async (_req, res) => {
  const ollama = await ollamaHealth();
  res.status(ollama.ok ? 200 : 503).json({
    chatModel: config.chatModel,
    embedModel: config.embedModel,
    ...ollama,
  });
});

router.get("/demo-users", (_req, res) => {
  res.json({ users: listDemoUsers() });
});

router.post("/auth/login", (req, res) => {
  const parsed = z.object({ userId: z.string() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "userId is required" });
  const user = (listDemoUsers() as Array<{ id: string; tenantId: string }>).find((item) => item.id === parsed.data.userId);
  if (!user) return res.status(404).json({ error: "Unknown demo user" });
  const token = randomBytes(24).toString("hex");
  createSession(token, user.id, user.tenantId);
  res.json({ token });
});

router.use((req, res, next) => {
  const header = req.header("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "");
  const user = token ? getSession(token) : null;
  if (!user) return res.status(401).json({ error: "Sign in required" });
  req.user = user;
  next();
});

router.get("/me", (req, res) => {
  res.json({ user: req.user });
});

router.get("/claims", (req, res) => {
  res.json({ claims: listClaims(req.user!.tenantId) });
});

router.get("/directory", (req, res) => {
  const tenantId = req.user!.tenantId;
  res.json({ members: listMembers(tenantId), providers: listProviders(tenantId) });
});

router.post("/claims", (req, res) => {
  const parsed = z
    .object({
      memberId: z.string().min(1),
      providerId: z.string().min(1),
      serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      billedAmount: z.number().positive(),
      diagnosisCodes: z.array(z.string().min(1)).min(1),
      procedureCodes: z.array(z.string().min(1)).min(1),
      documentsComplete: z.boolean(),
      emergency: z.boolean(),
      notes: z.string().max(2000),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Check the claim fields and try again." });

  const tenantId = req.user!.tenantId;
  if (!getMember(tenantId, parsed.data.memberId) || !getProvider(tenantId, parsed.data.providerId)) {
    return res.status(400).json({ error: "Choose a member and provider from this tenant." });
  }

  const claim = createClaim({ ...parsed.data, tenantId });
  insertAudit({
    id: `aud_${randomUUID().slice(0, 8)}`,
    tenantId,
    actorId: req.user!.userId,
    claimId: claim.id,
    eventType: "claim_created",
    detail: { procedureCodes: claim.procedureCodes, diagnosisCodes: claim.diagnosisCodes },
  });
  res.status(201).json({ claim });
});

router.get("/claims/:id", (req, res) => {
  const detail = claimDetail(req.user!, req.params.id);
  if (!detail) return res.status(404).json({ error: "Claim not found in this tenant" });
  res.json(detail);
});

router.post("/copilot/runs", async (req, res) => {
  const parsed = z.object({ claimId: z.string(), prompt: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "claimId and prompt are required" });
  const detail = claimDetail(req.user!, parsed.data.claimId);
  if (!detail) return res.status(404).json({ error: "Claim not found in this tenant" });

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  await runAgent({
    user: req.user!,
    claimId: parsed.data.claimId,
    prompt: parsed.data.prompt,
    onEvent: (event) => send(event.type, event),
  });
  res.end();
});

router.post("/actions/:id/confirm", (req, res) => respondDecision(req, res, "confirm"));
router.post("/actions/:id/reject", (req, res) => respondDecision(req, res, "reject"));

router.get("/audit", (req, res) => {
  res.json({ events: listAudit(req.user!.tenantId) });
});

router.get("/observability/runs", async (req, res) => {
  const tenantId = req.user!.tenantId;
  const retrieval = retrievalQuality(tenantId);
  try {
    res.json({ runs: listRuns(tenantId), metrics: metricsFor(tenantId), retrieval: { ...retrieval, labeled: await labeledRetrieval(tenantId) } });
  } catch (error) {
    res.json({
      runs: listRuns(tenantId),
      metrics: metricsFor(tenantId),
      retrieval: { ...retrieval, labeled: null, labeledError: error instanceof Error ? error.message : "Labeled retrieval metrics did not run." },
    });
  }
});

router.get("/observability/runs/:id", (req, res) => {
  const run = getRun(req.user!.tenantId, req.params.id);
  if (!run) return res.status(404).json({ error: "Run not found" });
  const traceId = (run as { traceId: string }).traceId;
  res.json({
    run,
    spans: spansForTrace(traceId, req.user!.tenantId),
    events: listRunEvents(req.user!.tenantId, req.params.id).map((row) => row.payload),
  });
});

router.get("/evals/latest", async (_req, res) => {
  let gaps: Awaited<ReturnType<typeof gapCases>> = [];
  try {
    gaps = await gapCases();
  } catch (error) {
    gaps = [{
      id: "gap-check",
      expected: "Run the failure checks against the current rules and retrieval.",
      actual: error instanceof Error ? error.message : "The failure checks did not run.",
    }];
  }
  res.json({ report: latestEvalReport(), gaps });
});

function respondDecision(req: { user?: SessionUser; params: { id: string } }, res: { json: (body: unknown) => unknown; status: (code: number) => { json: (body: unknown) => unknown } }, decision: "confirm" | "reject") {
  try {
    res.json(decideAction(req.user!, req.params.id, decision));
  } catch (error) {
    const status = (error as { status?: number }).status ?? 400;
    res.status(status).json({ error: error instanceof Error ? error.message : "Decision failed" });
  }
}

function claimDetail(user: SessionUser, claimId: string) {
  const { claim, crossTenant } = getClaimForTenant(user.tenantId, claimId);
  if (!claim || crossTenant) return null;
  const member = getMember(user.tenantId, claim.memberId);
  const provider = getProvider(user.tenantId, claim.providerId) as { networkStatus: "in_network" | "out_of_network" } | null;
  const networkStatus = provider?.networkStatus ?? "out_of_network";
  const duplicates = findDuplicateIds(claim);
  const authorizations = priorAuthsFor(user.tenantId, claim.memberId, claim.procedureCodes);
  const validation = evaluateClaim(claim, {
    memberEligible: Boolean((member as { eligible?: number } | null)?.eligible),
    networkStatus,
    duplicateClaimIds: duplicates,
    priorAuthNumbers: (authorizations as Array<{ authNumber: string }>).map((auth) => auth.authNumber),
  });
  return {
    claim,
    member,
    provider,
    duplicates,
    authorizations,
    validation,
    gaps: claimGaps(claim, validation.recommendation, networkStatus),
    pendingActions: listPendingForClaim(user.tenantId, claim.id),
  };
}

function retrievalQuality(tenantId: string) {
  const retrievals = listPolicyRetrievals(tenantId);
  const scored = retrievals.map((event) => {
    const passages = Array.isArray(event.result)
      ? event.result.filter((item): item is { documentId?: string; score?: number } => Boolean(item) && typeof item === "object")
      : [];
    const scores = passages.map((passage) => Number(passage.score ?? 0)).sort((a, b) => b - a);
    const leaked = passages.some((passage) => typeof passage.documentId === "string" && !passage.documentId.startsWith(tenantId));
    const top = scores[0] ?? 0;
    return { scores, leaked, hit: scores.length > 0 && top >= config.ragMinScore };
  });
  const withScores = scored.filter((item) => item.scores.length > 0);
  const hits = scored.filter((item) => item.hit).length;
  const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
  const recordedTops = metricValues("rag_top_score", tenantId);
  const recordedMargins = metricValues("rag_margin", tenantId);
  const report = latestEvalReport();
  const cases = Array.isArray(report?.cases) ? report.cases as Array<{ id?: string; suite?: string; checks?: Array<{ name: string; pass: boolean }> }> : [];
  const labeled = cases.filter((item) => item.suite === "rag" && item.id?.startsWith(`${tenantId}-`));
  const recallPassed = labeled.filter((item) => item.checks?.find((check) => check.name === "recall_at_k")?.pass).length;
  const filterPassed = labeled.filter((item) => item.checks?.find((check) => check.name === "tenant_filter")?.pass).length;
  return {
    k: config.ragTopK,
    minScore: config.ragMinScore,
    corpusSize: countChunks(tenantId),
    retrievals: retrievals.length,
    hits,
    hitRate: retrievals.length ? hits / retrievals.length : null,
    meanTopScore: mean(recordedTops.length ? recordedTops : withScores.map((item) => item.scores[0])),
    meanMargin: mean(recordedMargins.length ? recordedMargins : withScores.map((item) => (item.scores.length > 1 ? item.scores[0] - item.scores[1] : item.scores[0]))),
    tenantLeaks: scored.filter((item) => item.leaked).length,
    recallPassed,
    recallTotal: labeled.length,
    filterPassed,
  };
}

function metricsFor(tenantId: string) {
  const latency = metricValues("agent_latency", tenantId);
  const llm = metricValues("llm_latency", tenantId);
  const rag = metricValues("rag_latency", tenantId);
  return {
    runs: latency.length,
    agentLatencyP50: percentile(latency, 50),
    agentLatencyP95: percentile(latency, 95),
    llmLatencyP50: percentile(llm, 50),
    ragLatencyP50: percentile(rag, 50),
    toolCalls: metricCount("tool_call", tenantId),
    toolFailures: metricCount("tool_failure", tenantId),
    unknownTools: metricCount("tool_unknown", tenantId),
    ragEmpty: metricCount("rag_empty", tenantId),
    confirmations: metricCount("confirmation", tenantId),
    rejections: metricCount("rejection", tenantId),
    blockedWrites: metricCount("blocked_unauthorized_write", tenantId),
    crossTenantDenials: metricCount("cross_tenant_denial", tenantId),
    llmErrors: metricCount("llm_error", tenantId),
  };
}
