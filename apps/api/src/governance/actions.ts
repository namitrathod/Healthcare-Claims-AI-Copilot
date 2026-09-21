import { randomUUID } from "node:crypto";
import {
  decidePendingAction,
  getPendingAction,
  supersedePendingForClaim,
  insertAudit,
  insertPendingAction,
  updateClaimStatus,
} from "../db/queries.js";
import { recordMetric } from "../observability/trace.js";
import type { Recommendation, SessionUser } from "../types.js";

const STATUS_FOR_ACTION: Record<Recommendation, string> = {
  approve: "approved",
  deny: "denied",
  pend: "pended",
  request_information: "info_requested",
};

export function proposeAction(input: {
  user: SessionUser;
  claimId: string;
  action: Recommendation;
  reason: string;
  evidence: string;
  runId: string | null;
}) {
  const id = `act_${randomUUID().slice(0, 8)}`;
  const replaced = supersedePendingForClaim(input.user.tenantId, input.claimId, input.user.userId);
  insertPendingAction({
    id,
    tenantId: input.user.tenantId,
    claimId: input.claimId,
    action: input.action,
    reason: input.reason,
    evidence: input.evidence,
    proposedBy: input.user.userId,
    runId: input.runId,
  });
  insertAudit({
    id: `aud_${randomUUID().slice(0, 8)}`,
    tenantId: input.user.tenantId,
    actorId: input.user.userId,
    claimId: input.claimId,
    runId: input.runId,
    eventType: "action_proposed",
    detail: { action: input.action, pendingActionId: id, replaced },
  });
  recordMetric("action_proposed", 1, input.user.tenantId, { action: input.action });
  return {
    pendingActionId: id,
    status: "pending_confirmation",
    action: input.action,
    message: "The action was not executed. A person must confirm it.",
  };
}

export function decideAction(user: SessionUser, actionId: string, decision: "confirm" | "reject") {
  const action = getPendingAction(user.tenantId, actionId);
  if (!action) {
    const error = new Error("Pending action not found in this tenant.");
    (error as Error & { status: number }).status = 404;
    throw error;
  }
  if (action.status !== "pending") {
    const error = new Error(`Action is already ${action.status}.`);
    (error as Error & { status: number }).status = 409;
    throw error;
  }
  if (decision === "confirm" && action.action === "deny" && user.role !== "supervisor") {
    recordMetric("blocked_unauthorized_write", 1, user.tenantId, { action: "deny" });
    insertAudit({
      id: `aud_${randomUUID().slice(0, 8)}`,
      tenantId: user.tenantId,
      actorId: user.userId,
      claimId: action.claimId,
      runId: action.runId,
      eventType: "confirm_blocked",
      detail: { actionId, reason: "Denial confirmation requires a supervisor." },
    });
    const error = new Error("Denial confirmation requires a supervisor.");
    (error as Error & { status: number }).status = 403;
    throw error;
  }

  if (decision === "reject") {
    decidePendingAction(user.tenantId, actionId, "rejected", user.userId);
    supersedePendingForClaim(user.tenantId, action.claimId, user.userId);
    recordMetric("rejection", 1, user.tenantId, { action: action.action });
    insertAudit({
      id: `aud_${randomUUID().slice(0, 8)}`,
      tenantId: user.tenantId,
      actorId: user.userId,
      claimId: action.claimId,
      runId: action.runId,
      eventType: "action_rejected",
      detail: { actionId, action: action.action },
    });
    return { status: "rejected", claimStatus: null };
  }

  const nextStatus = STATUS_FOR_ACTION[action.action];
  decidePendingAction(user.tenantId, actionId, "confirmed", user.userId);
  const updated = updateClaimStatus(user.tenantId, action.claimId, nextStatus as "approved");
  decidePendingAction(user.tenantId, actionId, "executed", user.userId);
  supersedePendingForClaim(user.tenantId, action.claimId, user.userId);
  recordMetric("confirmation", 1, user.tenantId, { action: action.action });
  insertAudit({
    id: `aud_${randomUUID().slice(0, 8)}`,
    tenantId: user.tenantId,
    actorId: user.userId,
    claimId: action.claimId,
    runId: action.runId,
    eventType: "action_executed",
    detail: { actionId, action: action.action, claimStatus: nextStatus, updated },
  });
  return { status: "executed", claimStatus: nextStatus };
}
