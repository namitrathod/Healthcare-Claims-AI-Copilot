export type Role = "adjuster" | "supervisor";

export type Recommendation =
  | "approve"
  | "pend"
  | "deny"
  | "request_information";

export type ClaimStatus =
  | "received"
  | "in_review"
  | "info_requested"
  | "pended"
  | "approved"
  | "denied"
  | "paid";

export type SessionUser = {
  token: string;
  userId: string;
  tenantId: string;
  name: string;
  role: Role;
  title: string;
  tenantName: string;
};

export type ClaimRecord = {
  id: string;
  tenantId: string;
  memberId: string;
  providerId: string;
  status: ClaimStatus;
  serviceDate: string;
  billedAmount: number;
  diagnosisCodes: string[];
  procedureCodes: string[];
  placeOfService: string;
  documentsComplete: boolean;
  emergency: boolean;
  notes: string;
  scenario: string;
  claimNumber: string;
  updatedAt: string;
};

export type Finding = {
  code: string;
  severity: Recommendation;
  message: string;
};

export type ValidationResult = {
  recommendation: Recommendation;
  findings: Finding[];
  summary: string;
};

export type ToolResult = {
  ok: boolean;
  data?: unknown;
  error?: string;
  pendingActionId?: string;
};
