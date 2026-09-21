const PAYER_PREFIX: Record<string, string> = {
  northstar: "NSH",
  lakeside: "LKT",
};

const SEEDED_SEQUENCE: Record<string, string> = {
  clean: "0001",
  missing_prior_auth: "0002",
  historical_duplicate_source: "0003",
  duplicate: "0004",
  out_of_network: "0005",
  coding_mismatch: "0006",
  incomplete_docs: "0007",
  prompt_injection: "0008",
};

export function payerPrefix(tenantId: string): string {
  return PAYER_PREFIX[tenantId] ?? tenantId.replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase();
}

export function seededClaimNumber(tenantId: string, serviceDate: string, scenario: string): string | null {
  const sequence = SEEDED_SEQUENCE[scenario];
  if (!sequence) return null;
  return `${payerPrefix(tenantId)}${serviceDate.replaceAll("-", "")}${sequence}`;
}

export function assignedClaimNumber(tenantId: string, serviceDate: string, seed: string): string {
  let hash = 0;
  for (const char of seed) hash = (hash * 33 + char.charCodeAt(0)) % 9000;
  return `${payerPrefix(tenantId)}${serviceDate.replaceAll("-", "")}${String(1000 + hash)}`;
}
