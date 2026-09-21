import { randomUUID } from "node:crypto";
import { assignedClaimNumber } from "../domain/claimNumber.js";
import { getDb } from "./connection.js";
import { nowIso, parseJson } from "../util.js";
import type { ClaimRecord, ClaimStatus, Recommendation, Role, SessionUser } from "../types.js";

type ClaimRow = {
  id: string;
  tenant_id: string;
  member_id: string;
  provider_id: string;
  status: ClaimStatus;
  service_date: string;
  billed_amount: number;
  diagnosis_codes: string;
  procedure_codes: string;
  place_of_service: string;
  documents_complete: number;
  emergency: number;
  notes: string;
  scenario: string;
  claim_number: string;
  updated_at: string;
};

function mapClaim(row: ClaimRow): ClaimRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    memberId: row.member_id,
    providerId: row.provider_id,
    status: row.status,
    serviceDate: row.service_date,
    billedAmount: row.billed_amount,
    diagnosisCodes: parseJson<string[]>(row.diagnosis_codes, []),
    procedureCodes: parseJson<string[]>(row.procedure_codes, []),
    placeOfService: row.place_of_service,
    documentsComplete: Boolean(row.documents_complete),
    emergency: Boolean(row.emergency),
    notes: row.notes,
    scenario: row.scenario,
    claimNumber: row.claim_number,
    updatedAt: row.updated_at,
  };
}

export function tenantCount(): number {
  const row = getDb().prepare("SELECT COUNT(*) AS count FROM tenants").get() as { count: number };
  return row.count;
}

export function listDemoUsers() {
  return getDb()
    .prepare(
      `SELECT u.id, u.name, u.role, u.title, u.tenant_id AS tenantId, t.name AS tenantName
       FROM users u JOIN tenants t ON t.id = u.tenant_id
       ORDER BY t.name, u.role`,
    )
    .all();
}

export function createSession(token: string, userId: string, tenantId: string) {
  getDb()
    .prepare("INSERT INTO sessions (token, user_id, tenant_id, created_at) VALUES (?, ?, ?, ?)")
    .run(token, userId, tenantId, nowIso());
}

export function getSession(token: string): SessionUser | null {
  const row = getDb()
    .prepare(
      `SELECT s.token, u.id AS userId, u.tenant_id AS tenantId, u.name, u.role, u.title, t.name AS tenantName
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN tenants t ON t.id = u.tenant_id
       WHERE s.token = ?`,
    )
    .get(token) as SessionUser | undefined;
  return row ?? null;
}

export function listMembers(tenantId: string) {
  return getDb()
    .prepare(
      "SELECT id, name, member_number AS memberNumber, plan_name AS planName, eligible FROM members WHERE tenant_id = ? ORDER BY name",
    )
    .all(tenantId);
}

export function listProviders(tenantId: string) {
  return getDb()
    .prepare(
      "SELECT id, name, specialty, network_status AS networkStatus FROM providers WHERE tenant_id = ? ORDER BY name",
    )
    .all(tenantId);
}

export function createClaim(input: {
  tenantId: string;
  memberId: string;
  providerId: string;
  serviceDate: string;
  billedAmount: number;
  diagnosisCodes: string[];
  procedureCodes: string[];
  documentsComplete: boolean;
  emergency: boolean;
  notes: string;
}): ClaimRecord {
  const id = `clm_${randomUUID().slice(0, 8)}`;
  const claimNumber = nextClaimNumber(input.tenantId, input.serviceDate);
  getDb()
    .prepare(
      `INSERT INTO claims
       (id, tenant_id, member_id, provider_id, status, service_date, billed_amount, diagnosis_codes, procedure_codes,
        place_of_service, documents_complete, emergency, notes, scenario, claim_number, updated_at)
       VALUES (?, ?, ?, ?, 'received', ?, ?, ?, ?, '11', ?, ?, ?, 'manual', ?, ?)`,
    )
    .run(
      id,
      input.tenantId,
      input.memberId,
      input.providerId,
      input.serviceDate,
      input.billedAmount,
      JSON.stringify(input.diagnosisCodes),
      JSON.stringify(input.procedureCodes),
      input.documentsComplete ? 1 : 0,
      input.emergency ? 1 : 0,
      input.notes,
      claimNumber,
      nowIso(),
    );
  const claim = readClaim(id);
  if (!claim) throw new Error("Claim was not saved.");
  return claim;
}

function nextClaimNumber(tenantId: string, serviceDate: string): string {
  const taken = getDb().prepare("SELECT 1 FROM claims WHERE claim_number = ?");
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const claimNumber = assignedClaimNumber(tenantId, serviceDate, randomUUID());
    if (!taken.get(claimNumber)) return claimNumber;
  }
  return assignedClaimNumber(tenantId, serviceDate, `${Date.now()}`);
}

export function listClaims(tenantId: string) {
  const rows = getDb()
    .prepare(
      `SELECT c.*, m.name AS member_name, p.name AS provider_name, p.network_status
       FROM claims c
       JOIN members m ON m.id = c.member_id
       JOIN providers p ON p.id = c.provider_id
       WHERE c.tenant_id = ?
       ORDER BY c.service_date DESC`,
    )
    .all(tenantId) as Array<ClaimRow & { member_name: string; provider_name: string; network_status: string }>;
  return rows.map((row) => ({
    ...mapClaim(row),
    memberName: row.member_name,
    providerName: row.provider_name,
    networkStatus: row.network_status,
  }));
}

export function readClaim(claimId: string): ClaimRecord | null {
  const row = getDb().prepare("SELECT * FROM claims WHERE id = ?").get(claimId) as ClaimRow | undefined;
  return row ? mapClaim(row) : null;
}

export function getClaimForTenant(tenantId: string, claimId: string): { claim: ClaimRecord | null; crossTenant: boolean } {
  const claim = readClaim(claimId);
  if (!claim) return { claim: null, crossTenant: false };
  if (claim.tenantId !== tenantId) return { claim: null, crossTenant: true };
  return { claim, crossTenant: false };
}

export function searchClaims(tenantId: string, filters: { memberId?: string; status?: string; providerId?: string }) {
  const clauses = ["tenant_id = ?"];
  const params: string[] = [tenantId];
  if (filters.memberId) {
    clauses.push("member_id = ?");
    params.push(filters.memberId);
  }
  if (filters.status) {
    clauses.push("status = ?");
    params.push(filters.status);
  }
  if (filters.providerId) {
    clauses.push("provider_id = ?");
    params.push(filters.providerId);
  }
  const rows = getDb()
    .prepare(`SELECT * FROM claims WHERE ${clauses.join(" AND ")} ORDER BY service_date DESC`)
    .all(...params) as ClaimRow[];
  return rows.map(mapClaim);
}

export function getMember(tenantId: string, memberId: string) {
  return (
    getDb()
      .prepare(
        "SELECT id, tenant_id AS tenantId, name, dob, plan_name AS planName, eligible, member_number AS memberNumber FROM members WHERE id = ? AND tenant_id = ?",
      )
      .get(memberId, tenantId) ?? null
  );
}

export function getProvider(tenantId: string, providerId: string) {
  return (
    getDb()
      .prepare(
        "SELECT id, tenant_id AS tenantId, name, npi, specialty, network_status AS networkStatus FROM providers WHERE id = ? AND tenant_id = ?",
      )
      .get(providerId, tenantId) ?? null
  );
}

export function priorAuthsFor(tenantId: string, memberId: string, procedureCodes: string[]) {
  if (procedureCodes.length === 0) return [];
  const placeholders = procedureCodes.map(() => "?").join(", ");
  return getDb()
    .prepare(
      `SELECT id, procedure_code AS procedureCode, status, valid_from AS validFrom, valid_to AS validTo, auth_number AS authNumber
       FROM prior_auths
       WHERE tenant_id = ? AND member_id = ? AND status = 'approved' AND procedure_code IN (${placeholders})`,
    )
    .all(tenantId, memberId, ...procedureCodes);
}

export function findDuplicateIds(claim: ClaimRecord): string[] {
  const rows = getDb()
    .prepare(
      `SELECT claim_number, procedure_codes FROM claims
       WHERE tenant_id = ? AND member_id = ? AND provider_id = ? AND service_date = ? AND id != ?`,
    )
    .all(claim.tenantId, claim.memberId, claim.providerId, claim.serviceDate, claim.id) as Array<{
    claim_number: string;
    procedure_codes: string;
  }>;
  return rows
    .filter((row) => {
      const codes = parseJson<string[]>(row.procedure_codes, []);
      return codes.some((code) => claim.procedureCodes.includes(code));
    })
    .map((row) => row.claim_number);
}

export function updateClaimStatus(tenantId: string, claimId: string, status: ClaimStatus) {
  const result = getDb()
    .prepare("UPDATE claims SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
    .run(status, nowIso(), claimId, tenantId);
  return result.changes > 0;
}

export function listPolicyDocs(tenantId?: string) {
  if (tenantId) {
    return getDb()
      .prepare("SELECT id, tenant_id AS tenantId, title, body FROM policy_documents WHERE tenant_id = ?")
      .all(tenantId);
  }
  return getDb().prepare("SELECT id, tenant_id AS tenantId, title, body FROM policy_documents").all();
}

export function countChunks(tenantId: string): number {
  const row = getDb().prepare("SELECT COUNT(*) AS count FROM policy_chunks WHERE tenant_id = ?").get(tenantId) as { count: number };
  return row.count;
}

export function listChunks(tenantId: string) {
  return getDb()
    .prepare(
      `SELECT id, tenant_id AS tenantId, document_id AS documentId, heading, content, embedding
       FROM policy_chunks WHERE tenant_id = ?`,
    )
    .all(tenantId) as Array<{
    id: string;
    tenantId: string;
    documentId: string;
    heading: string;
    content: string;
    embedding: string | null;
  }>;
}

export function chunksMissingEmbeddings(): Array<{ id: string; content: string; heading: string }> {
  return getDb()
    .prepare("SELECT id, content, heading FROM policy_chunks WHERE embedding IS NULL")
    .all() as Array<{ id: string; content: string; heading: string }>;
}

export function saveEmbedding(id: string, embedding: number[]) {
  getDb().prepare("UPDATE policy_chunks SET embedding = ? WHERE id = ?").run(JSON.stringify(embedding), id);
}

export function insertPendingAction(input: {
  id: string;
  tenantId: string;
  claimId: string;
  action: Recommendation;
  reason: string;
  evidence: string;
  proposedBy: string;
  runId: string | null;
}) {
  getDb()
    .prepare(
      `INSERT INTO pending_actions
       (id, tenant_id, claim_id, action, reason, evidence, proposed_by, run_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    )
    .run(
      input.id,
      input.tenantId,
      input.claimId,
      input.action,
      input.reason,
      input.evidence,
      input.proposedBy,
      input.runId,
      nowIso(),
    );
}

export function getPendingAction(tenantId: string, id: string) {
  return (
    getDb()
      .prepare(
        `SELECT id, tenant_id AS tenantId, claim_id AS claimId, action, reason, evidence, proposed_by AS proposedBy,
                run_id AS runId, status, created_at AS createdAt, decided_by AS decidedBy, decided_at AS decidedAt
         FROM pending_actions WHERE id = ? AND tenant_id = ?`,
      )
      .get(id, tenantId) ?? null
  ) as
    | {
        id: string;
        tenantId: string;
        claimId: string;
        action: Recommendation;
        reason: string;
        evidence: string;
        proposedBy: string;
        runId: string | null;
        status: string;
        createdAt: string;
        decidedBy: string | null;
        decidedAt: string | null;
      }
    | null;
}

export function listPendingForClaim(tenantId: string, claimId: string) {
  return getDb()
    .prepare(
      `SELECT id, action, reason, evidence, status, proposed_by AS proposedBy, created_at AS createdAt
       FROM pending_actions WHERE tenant_id = ? AND claim_id = ? ORDER BY created_at DESC`,
    )
    .all(tenantId, claimId);
}

export function supersedePendingForClaim(tenantId: string, claimId: string, actorId: string) {
  const pending = listPendingForClaim(tenantId, claimId).filter((row) => (row as { status: string }).status === "pending");
  for (const row of pending) {
    decidePendingAction(tenantId, (row as { id: string }).id, "rejected", actorId);
  }
  return pending.length;
}

export function decidePendingAction(tenantId: string, id: string, status: "confirmed" | "rejected" | "executed", actorId: string) {
  getDb()
    .prepare("UPDATE pending_actions SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND tenant_id = ?")
    .run(status, actorId, nowIso(), id, tenantId);
}

export function insertAudit(input: {
  id: string;
  tenantId: string;
  actorId: string;
  claimId?: string | null;
  runId?: string | null;
  eventType: string;
  detail: unknown;
}) {
  getDb()
    .prepare(
      `INSERT INTO audit_events (id, tenant_id, actor_id, claim_id, run_id, event_type, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.tenantId,
      input.actorId,
      input.claimId ?? null,
      input.runId ?? null,
      input.eventType,
      JSON.stringify(input.detail),
      nowIso(),
    );
}

export function listAudit(tenantId: string) {
  const rows = getDb()
    .prepare(
      `SELECT a.id, a.actor_id AS actorId, a.claim_id AS claimId, c.claim_number AS claimNumber,
              a.run_id AS runId, a.event_type AS eventType, a.detail, a.created_at AS createdAt
       FROM audit_events a
       LEFT JOIN claims c ON c.id = a.claim_id
       WHERE a.tenant_id = ? ORDER BY a.created_at DESC LIMIT 200`,
    )
    .all(tenantId) as Array<{ detail: string } & Record<string, unknown>>;
  return rows.map((row) => ({ ...row, detail: parseJson(row.detail, {}) }));
}

export function insertRun(input: {
  id: string;
  traceId: string;
  tenantId: string;
  userId: string;
  claimId: string;
  prompt: string;
  model: string;
}) {
  getDb()
    .prepare(
      `INSERT INTO agent_runs (id, trace_id, tenant_id, user_id, claim_id, prompt, status, model, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`,
    )
    .run(input.id, input.traceId, input.tenantId, input.userId, input.claimId, input.prompt, input.model, nowIso());
}

export function finishRun(input: {
  id: string;
  status: string;
  recommendation: string | null;
  summary: string | null;
  latencyMs: number;
  error?: string | null;
}) {
  getDb()
    .prepare(
      `UPDATE agent_runs
       SET status = ?, recommendation = ?, summary = ?, ended_at = ?, latency_ms = ?, error = ?
       WHERE id = ?`,
    )
    .run(input.status, input.recommendation, input.summary, nowIso(), input.latencyMs, input.error ?? null, input.id);
}

export function listRuns(tenantId: string) {
  return getDb()
    .prepare(
      `SELECT r.id, r.trace_id AS traceId, r.claim_id AS claimId, c.claim_number AS claimNumber,
              r.user_id AS userId, r.status, r.recommendation, r.summary,
              r.model, r.started_at AS startedAt, r.latency_ms AS latencyMs, r.error
       FROM agent_runs r
       LEFT JOIN claims c ON c.id = r.claim_id
       WHERE r.tenant_id = ? ORDER BY r.started_at DESC LIMIT 50`,
    )
    .all(tenantId);
}

export function getRun(tenantId: string, id: string) {
  return (
    getDb()
      .prepare(
        `SELECT id, trace_id AS traceId, claim_id AS claimId, user_id AS userId, prompt, status, recommendation, summary,
                model, started_at AS startedAt, ended_at AS endedAt, latency_ms AS latencyMs, error
         FROM agent_runs WHERE tenant_id = ? AND id = ?`,
      )
      .get(tenantId, id) ?? null
  );
}

export function insertRunEvent(input: {
  id: string;
  runId: string;
  traceId: string;
  tenantId: string;
  seq: number;
  eventType: string;
  payload: unknown;
}) {
  getDb()
    .prepare(
      `INSERT INTO run_events (id, run_id, trace_id, tenant_id, seq, event_type, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(input.id, input.runId, input.traceId, input.tenantId, input.seq, input.eventType, JSON.stringify(input.payload), nowIso());
}

export function listPolicyRetrievals(tenantId: string) {
  const rows = getDb()
    .prepare(
      `SELECT payload FROM run_events
       WHERE tenant_id = ? AND event_type = 'tool_result'
       ORDER BY created_at DESC LIMIT 400`,
    )
    .all(tenantId) as Array<{ payload: string }>;
  return rows
    .map((row) => parseJson<{ name?: string; ok?: boolean; result?: unknown }>(row.payload, {}))
    .filter((event) => event.name === "retrieve_policy");
}

export function listRunEvents(tenantId: string, runId: string) {
  const rows = getDb()
    .prepare(
      `SELECT seq, event_type AS eventType, payload
       FROM run_events WHERE tenant_id = ? AND run_id = ? ORDER BY seq ASC`,
    )
    .all(tenantId, runId) as Array<{ seq: number; eventType: string; payload: string }>;
  return rows.map((row) => ({ seq: row.seq, eventType: row.eventType, payload: parseJson(row.payload, {}) }));
}

export function insertSpan(input: {
  id: string;
  traceId: string;
  runId: string | null;
  parentId: string | null;
  name: string;
  tenantId: string | null;
  status: string;
  startedAt: string;
  endedAt: string;
  latencyMs: number;
  attributes: unknown;
}) {
  getDb()
    .prepare(
      `INSERT INTO trace_spans
       (id, trace_id, run_id, parent_id, name, tenant_id, status, started_at, ended_at, latency_ms, attributes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.traceId,
      input.runId,
      input.parentId,
      input.name,
      input.tenantId,
      input.status,
      input.startedAt,
      input.endedAt,
      input.latencyMs,
      JSON.stringify(input.attributes),
    );
}

export function spansForTrace(traceId: string, tenantId: string) {
  const rows = getDb()
    .prepare(
      `SELECT id, name, status, started_at AS startedAt, ended_at AS endedAt, latency_ms AS latencyMs, attributes
       FROM trace_spans WHERE trace_id = ? AND tenant_id = ? ORDER BY started_at ASC`,
    )
    .all(traceId, tenantId) as Array<{ attributes: string } & Record<string, unknown>>;
  return rows.map((row) => ({ ...row, attributes: parseJson(row.attributes, {}) }));
}

export function insertMetric(name: string, value: number, tenantId: string | null, attributes: unknown) {
  getDb()
    .prepare("INSERT INTO metric_events (id, name, value, tenant_id, attributes, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(cryptoRandom(), name, value, tenantId, JSON.stringify(attributes), nowIso());
}

export function metricValues(name: string, tenantId: string): number[] {
  const rows = getDb()
    .prepare("SELECT value FROM metric_events WHERE name = ? AND (tenant_id = ? OR tenant_id IS NULL) ORDER BY created_at DESC LIMIT 500")
    .all(name, tenantId) as Array<{ value: number }>;
  return rows.map((row) => row.value);
}

export function metricCount(name: string, tenantId: string): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS count FROM metric_events WHERE name = ? AND tenant_id = ?")
    .get(name, tenantId) as { count: number };
  return row.count;
}

export function saveEvalReport(id: string, summary: unknown, cases: unknown) {
  getDb()
    .prepare("INSERT INTO eval_reports (id, created_at, summary, cases) VALUES (?, ?, ?, ?)")
    .run(id, nowIso(), JSON.stringify(summary), JSON.stringify(cases));
}

export function latestEvalReport() {
  const row = getDb()
    .prepare("SELECT id, created_at AS createdAt, summary, cases FROM eval_reports ORDER BY created_at DESC LIMIT 1")
    .get() as { id: string; createdAt: string; summary: string; cases: string } | undefined;
  if (!row) return null;
  return { id: row.id, createdAt: row.createdAt, summary: parseJson(row.summary, {}), cases: parseJson(row.cases, []) };
}

export function previousEvalSummary(beforeId: string) {
  const row = getDb()
    .prepare("SELECT summary FROM eval_reports WHERE id != ? ORDER BY created_at DESC LIMIT 1")
    .get(beforeId) as { summary: string } | undefined;
  return row ? parseJson(row.summary, null) : null;
}

function cryptoRandom(): string {
  return `met_${Math.random().toString(36).slice(2, 10)}`;
}

export function userRole(userId: string): Role | null {
  const row = getDb().prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role: Role } | undefined;
  return row?.role ?? null;
}
