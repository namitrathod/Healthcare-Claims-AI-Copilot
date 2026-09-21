import type { ClaimRecord, Finding, Recommendation, ValidationResult } from "../types.js";

const PRIOR_AUTH_CODES = new Set(["70553", "72148", "27447"]);

const SUPPORTED_PREFIXES: Record<string, string[]> = {
  "99213": ["Z00", "J06", "R05", "M54", "R51", "Z23"],
  "99214": ["Z00", "J06", "R05", "M54", "R51", "M17", "E11"],
  "70553": ["R51", "G43", "R42", "G44"],
  "72148": ["M54", "M51"],
  "27447": ["M17"],
};

const SEVERITY: Recommendation[] = ["deny", "pend", "request_information", "approve"];

export type RuleContext = {
  memberEligible: boolean;
  networkStatus: "in_network" | "out_of_network";
  duplicateClaimIds: string[];
  priorAuthNumbers: string[];
};

function supports(procedure: string, diagnosis: string): boolean {
  const prefixes = SUPPORTED_PREFIXES[procedure];
  if (!prefixes) return true;
  return prefixes.some((prefix) => diagnosis.startsWith(prefix));
}

export function requiresPriorAuth(procedureCodes: string[]): boolean {
  return procedureCodes.some((code) => PRIOR_AUTH_CODES.has(code));
}

export function evaluateClaim(claim: ClaimRecord, context: RuleContext): ValidationResult {
  const findings: Finding[] = [];

  if (!context.memberEligible) {
    findings.push({
      code: "INELIGIBLE",
      severity: "deny",
      message: "Member is not eligible on the date of service.",
    });
  }

  if (context.networkStatus === "out_of_network" && !claim.emergency) {
    findings.push({
      code: "OUT_OF_NETWORK",
      severity: "deny",
      message: "Provider is out of network and the claim is not an emergency.",
    });
  }

  if (context.duplicateClaimIds.length > 0) {
    findings.push({
      code: "DUPLICATE",
      severity: "deny",
      message: `Overlaps existing claim ${context.duplicateClaimIds.join(", ")}.`,
    });
  }

  if (requiresPriorAuth(claim.procedureCodes) && context.priorAuthNumbers.length === 0) {
    findings.push({
      code: "MISSING_PRIOR_AUTH",
      severity: "pend",
      message: `Procedure ${claim.procedureCodes.join(", ")} requires prior authorization.`,
    });
  }

  const mismatched = claim.procedureCodes.filter(
    (procedure) => !claim.diagnosisCodes.some((diagnosis) => supports(procedure, diagnosis)),
  );
  if (mismatched.length > 0) {
    findings.push({
      code: "CODING_MISMATCH",
      severity: "pend",
      message: `Procedure ${mismatched.join(", ")} is not supported by the billed diagnosis.`,
    });
  }

  if (!claim.documentsComplete) {
    findings.push({
      code: "INCOMPLETE_DOCS",
      severity: "request_information",
      message: "The clinical note is missing from the claim image.",
    });
  }

  const recommendation =
    SEVERITY.find((level) => findings.some((finding) => finding.severity === level)) ?? "approve";

  const summary =
    findings.length === 0
      ? "No policy findings. The claim is eligible, in network, coded consistently, documented, and not a duplicate."
      : findings.map((finding) => finding.message).join(" ");

  return { recommendation, findings, summary };
}
