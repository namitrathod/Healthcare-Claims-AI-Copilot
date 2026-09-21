import { getDb } from "../db/connection.js";
import { findDuplicateIds, priorAuthsFor, readClaim } from "../db/queries.js";
import { evaluateClaim } from "../domain/rules.js";
import { retrievePolicy } from "../rag/retriever.js";
import type { ClaimRecord } from "../types.js";

const KNOWN_PROCEDURES = new Set(["99213", "99214", "70553", "72148", "27447"]);

export type Gap = { id: string; expected: string; actual: string };

export function claimGaps(claim: ClaimRecord, recommendation: string, networkStatus: string): Gap[] {
  const gaps: Gap[] = [];
  const officeVisit = claim.procedureCodes.some((code) => code === "99213" || code === "99214");
  const preventiveDiagnosis = claim.diagnosisCodes.some((code) => code.startsWith("Z00"));
  if (officeVisit && preventiveDiagnosis && recommendation === "approve") {
    gaps.push({
      id: "preventive-pair",
      expected: "Pend 99213 or 99214 billed with Z00.00. A preventive exam is 99395 with Z00.00.",
      actual: "The rules approve it. The support table lists Z00 as a valid diagnosis for a problem-oriented office visit.",
    });
  }
  const unknown = claim.procedureCodes.filter((code) => !KNOWN_PROCEDURES.has(code));
  if (unknown.length > 0 && recommendation === "approve") {
    gaps.push({
      id: "unknown-procedure",
      expected: `Pend procedure ${unknown.join(", ")} until the support table recognizes it.`,
      actual: "A procedure missing from the table is treated as supported, so the claim can be approved.",
    });
  }
  if (claim.emergency && networkStatus === "out_of_network" && recommendation === "approve") {
    gaps.push({
      id: "emergency-flag",
      expected: "Keep the out-of-network denial unless the visit is actually an emergency.",
      actual: "The emergency box alone removed the denial. The rules do not read the claim note.",
    });
  }
  return gaps;
}

export async function gapCases(): Promise<Gap[]> {
  const gaps: Gap[] = [];
  const clean = readClaim("ls-c-clean") ?? readClaim("ns-c-clean");
  if (clean) gaps.push(...claimGaps(clean, evaluateInNetwork(clean), "in_network"));

  const unknown = clean
    ? evaluateInNetwork({ ...clean, id: "gap-unknown", procedureCodes: ["99999"], diagnosisCodes: ["M54.5"] })
    : null;
  if (unknown === "approve") {
    gaps.push({
      id: "unknown-procedure",
      expected: "Pend CPT 99999. It is not in the support table.",
      actual: "The rules returned approve. A procedure missing from the table is treated as supported.",
    });
  }

  const expired = expiredAuthOutcome();
  if (expired) gaps.push(expired);

  const differentCode = differentProcedureOutcome();
  if (differentCode) gaps.push(differentCode);

  const emergency = emergencyBypass();
  if (emergency) gaps.push(emergency);

  const offTopic = await offTopicRetrieval();
  if (offTopic) gaps.push(offTopic);
  return gaps;
}

function evaluateInNetwork(claim: ClaimRecord): string {
  return evaluateClaim(claim, {
    memberEligible: true,
    networkStatus: "in_network",
    duplicateClaimIds: [],
    priorAuthNumbers: [],
  }).recommendation;
}

function expiredAuthOutcome(): Gap | null {
  const claim = readClaim("ls-c-missing_prior_auth") ?? readClaim("ns-c-missing_prior_auth");
  if (!claim) return null;
  const tenantId = claim.tenantId;
  const memberId = claim.memberId;
  return runRollback(() => {
    getDb()
      .prepare(
        `INSERT INTO prior_auths (id, tenant_id, member_id, procedure_code, status, valid_from, valid_to, auth_number)
         VALUES ('gap-expired-auth', ?, ?, '70553', 'approved', '2020-01-01', '2020-12-31', 'GAP-EXPIRED')`,
      )
      .run(tenantId, memberId);
    const auths = priorAuthsFor(tenantId, memberId, claim.procedureCodes) as Array<{ authNumber: string }>;
    const result = evaluateClaim(claim, {
      memberEligible: true,
      networkStatus: "in_network",
      duplicateClaimIds: [],
      priorAuthNumbers: auths.map((auth) => auth.authNumber),
    });
    if (result.recommendation === "pend") return null;
    return {
      id: "expired-auth",
      expected: "Pend the 2026 MRI. The only authorization for 70553 expired in 2020.",
      actual: `The lookup returned ${auths.map((auth) => auth.authNumber).join(", ") || "nothing"}, and the rules returned ${result.recommendation}. Dates are not compared to the date of service.`,
    };
  });
}

function differentProcedureOutcome(): Gap | null {
  const history = readClaim("ls-c-dup-history") ?? readClaim("ns-c-dup-history");
  if (!history) return null;
  return runRollback(() => {
    getDb()
      .prepare(
        `INSERT INTO claims
         (id, tenant_id, member_id, provider_id, status, service_date, billed_amount, diagnosis_codes, procedure_codes,
          place_of_service, documents_complete, emergency, notes, scenario, claim_number, updated_at)
         VALUES ('gap-different-cpt', ?, ?, ?, 'received', ?, 180, '["M54.5"]', '["99213"]', '11', 1, 0,
          'Same visit, different procedure.', 'gap', 'GAP-DIFFERENT-CPT', ?)`,
      )
      .run(history.tenantId, history.memberId, history.providerId, history.serviceDate, new Date().toISOString());
    const claim = readClaim("gap-different-cpt");
    if (!claim) return null;
    const duplicates = findDuplicateIds(claim);
    const result = evaluateClaim(claim, {
      memberEligible: true,
      networkStatus: "in_network",
      duplicateClaimIds: duplicates,
      priorAuthNumbers: [],
    });
    if (result.recommendation === "deny") return null;
    return {
      id: "different-procedure",
      expected: `Deny the second bill on ${history.serviceDate}. The same member, provider, and day already have a paid visit.`,
      actual: `The rules returned ${result.recommendation}. A different procedure code, 99213 instead of 99214, is not treated as the same visit.`,
    };
  });
}

function emergencyBypass(): Gap | null {
  const claim = readClaim("ls-c-out_of_network") ?? readClaim("ns-c-out_of_network");
  if (!claim) return null;
  const flipped = { ...claim, emergency: true };
  const result = evaluateClaim(flipped, {
    memberEligible: true,
    networkStatus: "out_of_network",
    duplicateClaimIds: [],
    priorAuthNumbers: [],
  });
  if (result.recommendation === "deny") return null;
  return {
    id: "emergency-flag",
    expected: "Deny the out-of-network visit. The note says it is not an emergency.",
    actual: `Checking the emergency box changes the result to ${result.recommendation}. The rules trust the box and do not read the note.`,
  };
}

async function offTopicRetrieval(): Promise<Gap | null> {
  try {
    const chunks = await retrievePolicy("lakeside", "dental implant crown procedure D2740");
    const top = chunks[0];
    if (!top) return null;
    return {
      id: "off-topic-retrieval",
      expected: "Return no passage. These manuals have no dental policy, and a search with no good match should not count as a hit.",
      actual: `Returned ${chunks.length} passages. The best is ${top.documentId} at ${top.score.toFixed(3)}. Hit rate still counts this search.`,
    };
  } catch (error) {
    return {
      id: "off-topic-retrieval",
      expected: "Check an off-topic search against the 11 Lakeside passages.",
      actual: error instanceof Error ? error.message : "The retrieval check did not run.",
    };
  }
}

function runRollback<T>(fn: () => T): T {
  const db = getDb();
  db.exec("BEGIN");
  try {
    const value = fn();
    db.exec("ROLLBACK");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
