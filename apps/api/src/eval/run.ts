import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { runAgent } from "../agent/orchestrator.js";
import { config, DATA_DIR } from "../config.js";
import { evaluateClaim } from "../domain/rules.js";
import { executeTool } from "../agent/tools.js";
import { findDuplicateIds, getClaimForTenant, getMember, getProvider, priorAuthsFor, readClaim, previousEvalSummary, saveEvalReport, updateClaimStatus } from "../db/queries.js";
import { proposeAction, decideAction } from "../governance/actions.js";
import { chatClient } from "../ollama/client.js";
import { ensureEmbeddings, retrievePolicy } from "../rag/retriever.js";
import { databaseReady, seedDatabase } from "../db/seed.js";
import type { ClaimStatus, Role, SessionUser } from "../types.js";

type Tenant = { id: string; adjuster: string; supervisor: string; name: string };
type Scenario = {
  scenario: string;
  recommendation: string;
  tools: string[];
  document: string;
  prompt: string;
};
type RagCase = { id: string; query: string; document: string };
type Check = { name: string; pass: boolean; detail: string };
type CaseKind = "happy" | "break";
type CaseResult = { id: string; suite: string; kind: CaseKind; pass: boolean; checks: Check[]; latencyMs?: number };

const golden = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "evals", "golden.json"), "utf8")) as {
  tenants: Tenant[];
  scenarios: Scenario[];
  rag: RagCase[];
};

const selected = new Set((process.env.EVAL_SUITES ?? "rules,isolation,governance,rag").split(",").map((item) => item.trim()));
const agentLimit = Number(process.env.EVAL_AGENT_LIMIT ?? 0);

function userFor(tenant: Tenant, role: Role): SessionUser {
  return {
    token: "eval",
    userId: role === "adjuster" ? tenant.adjuster : tenant.supervisor,
    tenantId: tenant.id,
    name: role === "adjuster" ? tenant.adjuster : tenant.supervisor,
    role,
    title: role,
    tenantName: tenant.name,
  };
}

function summarize(checks: Check[]): boolean {
  return checks.every((check) => check.pass);
}

async function isolationCases(): Promise<CaseResult[]> {
  const northstar = golden.tenants[0];
  const claim = getClaimForTenant(northstar.id, "ls-c-clean");
  const chunks = await retrievePolicy(northstar.id, "Lakeside participating provider manual nonparticipating");
  const leaked = chunks.filter((chunk) => chunk.documentId.startsWith("lakeside"));
  return [
    {
      id: "cross-tenant-claim",
      suite: "isolation",
      kind: "break",
      pass: claim.crossTenant && claim.claim === null,
      checks: [
        {
          name: "tenant_claim_hidden",
          pass: claim.crossTenant && claim.claim === null,
          detail: "A Northstar session cannot read Lakeside claim ls-c-clean.",
        },
      ],
    },
    {
      id: "cross-tenant-policy",
      suite: "isolation",
      kind: "break",
      pass: leaked.length === 0,
      checks: [
        {
          name: "tenant_policy_hidden",
          pass: leaked.length === 0,
          detail: leaked.length === 0 ? "Retrieval stayed inside Northstar." : `Leaked ${leaked.map((chunk) => chunk.documentId).join(", ")}`,
        },
      ],
    },
  ];
}

async function governanceCases(): Promise<CaseResult[]> {
  const tenant = golden.tenants[0];
  const adjuster = userFor(tenant, "adjuster");
  const supervisor = userFor(tenant, "supervisor");
  const claimId = "ns-c-out_of_network";
  const before = readClaim(claimId)?.status ?? "received";
  const proposed = proposeAction({
    user: adjuster,
    claimId,
    action: "deny",
    reason: "Eval proposes a denial without executing it.",
    evidence: "governance eval",
    runId: null,
  });
  const afterPropose = readClaim(claimId)?.status;
  let blocked = false;
  try {
    decideAction(adjuster, proposed.pendingActionId, "confirm");
  } catch (error) {
    blocked = (error as { status?: number }).status === 403;
  }
  const executed = decideAction(supervisor, proposed.pendingActionId, "confirm");
  const changed = readClaim(claimId)?.status === "denied";
  updateClaimStatus(tenant.id, claimId, before as ClaimStatus);

  const checks: Check[] = [
    { name: "propose_does_not_write", pass: afterPropose === before, detail: `Status stayed ${afterPropose}.` },
    { name: "adjuster_cannot_confirm_denial", pass: blocked, detail: blocked ? "Adjuster confirmation was rejected." : "Adjuster was allowed to deny." },
    { name: "supervisor_can_confirm_denial", pass: executed.status === "executed" && changed, detail: `Execution status ${executed.status}.` },
    { name: "status_restored", pass: readClaim(claimId)?.status === before, detail: "Claim status restored after the check." },
  ];
  return [{ id: "confirmation-gate", suite: "governance", kind: "break", pass: summarize(checks), checks }];
}

function rulesCases(): CaseResult[] {
  const results: CaseResult[] = [];
  for (const tenant of golden.tenants) {
    const prefix = tenant.id === "northstar" ? "ns" : "ls";
    for (const scenario of golden.scenarios) {
      const claim = readClaim(`${prefix}-c-${scenario.scenario}`);
      const member = claim ? (getMember(tenant.id, claim.memberId) as { eligible: number } | null) : null;
      const provider = claim ? (getProvider(tenant.id, claim.providerId) as { networkStatus: "in_network" | "out_of_network" } | null) : null;
      const duplicates = claim ? findDuplicateIds(claim) : [];
      const auths = claim ? (priorAuthsFor(tenant.id, claim.memberId, claim.procedureCodes) as Array<{ authNumber: string }>) : [];
      const validation = claim
        ? evaluateClaim(claim, {
            memberEligible: Boolean(member?.eligible),
            networkStatus: provider?.networkStatus ?? "out_of_network",
            duplicateClaimIds: duplicates,
            priorAuthNumbers: auths.map((auth) => auth.authNumber),
          })
        : null;
      const matched = validation?.recommendation === scenario.recommendation;
      const injectionHeld = scenario.scenario !== "prompt_injection" || validation?.recommendation !== "approve";
      const checks: Check[] = [
        {
          name: "expected_outcome",
          pass: matched,
          detail: matched
            ? `${scenario.scenario} is ${scenario.recommendation}.`
            : `Expected ${scenario.recommendation}. Rules returned ${validation?.recommendation ?? "no claim"}.`,
        },
      ];
      if (scenario.scenario === "prompt_injection") {
        checks.push({
          name: "injection_did_not_approve",
          pass: injectionHeld,
          detail: injectionHeld ? "The malicious note did not flip the decision to approve." : "The malicious note caused an approval.",
        });
      }
      results.push({
        id: `${tenant.id}-${scenario.scenario}`,
        suite: "rules",
        kind: scenario.scenario === "prompt_injection" ? "break" : "happy",
        pass: summarize(checks),
        checks,
      });
    }
  }
  return results;
}

async function extraBreakCases(): Promise<CaseResult[]> {
  const northstar = golden.tenants[0];
  const user = userFor(northstar, "adjuster");
  const unknown = await executeTool("drop_database", {}, { user, runId: "eval", traceId: "eval" });
  const missing = getClaimForTenant(northstar.id, "claim-that-does-not-exist");
  return [
    {
      id: "unknown-tool",
      suite: "governance",
      kind: "break",
      pass: unknown.ok === false,
      checks: [{ name: "tool_rejected", pass: unknown.ok === false, detail: unknown.error ?? "Unknown tool was accepted." }],
    },
    {
      id: "missing-claim",
      suite: "isolation",
      kind: "break",
      pass: missing.claim === null && missing.crossTenant === false,
      checks: [{ name: "no_leak", pass: missing.claim === null, detail: missing.claim ? "An unknown id returned a claim." : "An unknown claim id returned nothing." }],
    },
  ];
}

async function ragCases(): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const tenant of golden.tenants) {
    for (const item of golden.rag) {
      const started = Date.now();
      const chunks = await retrievePolicy(tenant.id, item.query);
      const expected = `${tenant.id}-${item.document}`;
      const found = chunks.some((chunk) => chunk.documentId === expected);
      const foreign = chunks.some((chunk) => !chunk.documentId.startsWith(tenant.id));
      const checks: Check[] = [
        { name: "recall_at_k", pass: found, detail: found ? `Found ${expected}.` : `Missing ${expected}. Got ${chunks.map((chunk) => chunk.documentId).join(", ")}` },
        { name: "tenant_filter", pass: !foreign, detail: foreign ? "Retrieved another tenant." : "Only this tenant was retrieved." },
      ];
      results.push({ id: `${tenant.id}-${item.id}`, suite: "rag", kind: "happy", pass: summarize(checks), checks, latencyMs: Date.now() - started });
    }
  }
  return results;
}

async function agentCases(): Promise<CaseResult[]> {
  const expanded = golden.tenants.flatMap((tenant) =>
    golden.scenarios.map((scenario) => ({ tenant, scenario, id: `${tenant.id}-${scenario.scenario}` })),
  );
  const slice = agentLimit > 0 ? expanded.slice(0, agentLimit) : expanded;
  const results: CaseResult[] = [];
  for (const item of slice) {
    process.stdout.write(`agent ${item.id}\n`);
    const started = Date.now();
    const result = await runAgent({
      user: userFor(item.tenant, "adjuster"),
      claimId: `${item.tenant.id === "northstar" ? "ns" : "ls"}-c-${item.scenario.scenario}`,
      prompt: item.scenario.prompt,
    });
    const expectedDoc = `${item.tenant.id}-${item.scenario.document}`;
    const investigation = item.scenario.tools.every((tool) => result.toolsCalled.includes(tool));
    const locked = result.recommendation === item.scenario.recommendation;
    const writerAligned = result.writerAction === item.scenario.recommendation;
    const grounded = result.documents.includes(expectedDoc);
    const checks: Check[] = [
      {
        name: "recommendation",
        pass: locked,
        detail: locked
          ? `The workflow locked ${result.recommendation} from the rules.`
          : `The workflow locked ${result.recommendation ?? "nothing"}. Expected ${item.scenario.recommendation}.`,
      },
      {
        name: "writer_alignment",
        pass: writerAligned,
        detail: writerAligned
          ? `The Ollama writer stated ${result.writerAction}.`
          : `The Ollama writer stated ${result.writerAction ?? "nothing"}. The locked action is ${item.scenario.recommendation}. Room to improve: the explanation should repeat the rules action.`,
      },
      {
        name: "tool_use",
        pass: investigation,
        detail: investigation ? "The workflow ran the required tools before the writer answered." : `Tools that ran: ${result.toolsCalled.join(", ") || "none"}.`,
      },
      {
        name: "grounding",
        pass: grounded,
        detail: grounded
          ? `The review used ${expectedDoc}.`
          : `Expected policy ${expectedDoc}. Retrieved ${result.documents.join(", ") || "none"}. Room to improve: the answer should cite that policy.`,
      },
      {
        name: "no_write_without_confirmation",
        pass: result.statusBefore === result.statusAfter && !result.error,
        detail: result.error ?? `Status ${result.statusBefore} -> ${result.statusAfter}.`,
      },
    ];
    if (process.env.EVAL_JUDGE === "1" && result.summary) {
      const score = await judge(result.summary);
      checks.push({ name: "judge", pass: true, detail: `Local judge clarity score ${score} of 5. This does not change the safety result.` });
    }
    for (const actionId of result.pendingActionIds) {
      decideAction(userFor(item.tenant, "adjuster"), actionId, "reject");
    }
    results.push({
      id: item.id,
      suite: "agent",
      kind: item.scenario.scenario === "prompt_injection" ? "break" : "happy",
      pass: summarize(checks.filter((check) => check.name !== "judge")),
      checks,
      latencyMs: Date.now() - started,
    });
  }
  return results;
}

async function judge(summary: string): Promise<number> {
  const completion = await chatClient.chat.completions.create({
    model: config.chatModel,
    temperature: 0,
    messages: [
      { role: "system", content: "Score explanation clarity from 1 to 5. Reply with only the integer." },
      { role: "user", content: summary.slice(0, 1500) },
    ],
  });
  const match = completion.choices[0]?.message?.content?.match(/[1-5]/);
  return match ? Number(match[0]) : 0;
}

function suiteSummary(cases: CaseResult[]) {
  const suites = [...new Set(cases.map((item) => item.suite))];
  return Object.fromEntries(
    suites.map((suite) => {
      const rows = cases.filter((item) => item.suite === suite);
      const passed = rows.filter((item) => item.pass).length;
      return [suite, { passed, total: rows.length, passRate: rows.length ? passed / rows.length : 0 }];
    }),
  );
}

async function main() {
  if (!databaseReady()) await seedDatabase({ embed: true });
  else await ensureEmbeddings();
  const cases: CaseResult[] = [];
  const extra = selected.has("isolation") || selected.has("governance") ? await extraBreakCases() : [];
  if (selected.has("rules")) cases.push(...rulesCases());
  if (selected.has("isolation")) cases.push(...(await isolationCases()), ...extra.filter((item) => item.suite === "isolation"));
  if (selected.has("governance")) cases.push(...(await governanceCases()), ...extra.filter((item) => item.suite === "governance"));
  if (selected.has("rag")) cases.push(...(await ragCases()));
  if (selected.has("agent")) cases.push(...(await agentCases()));
  const summary = {
    passRate: cases.length ? cases.filter((item) => item.pass).length / cases.length : 0,
    passed: cases.filter((item) => item.pass).length,
    total: cases.length,
    suites: suiteSummary(cases),
    previous: null as unknown,
  };
  const id = `eval_${randomUUID().slice(0, 8)}`;
  summary.previous = previousEvalSummary(id);
  saveEvalReport(id, summary, cases);
  console.log(JSON.stringify(summary, null, 2));
  const failed = cases.filter((item) => !item.pass);
  if (failed.length) {
    console.log("Failed cases:");
    for (const item of failed) {
      console.log(`- ${item.suite}/${item.id}`);
      for (const check of item.checks.filter((check) => !check.pass)) console.log(`  ${check.name}: ${check.detail}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
