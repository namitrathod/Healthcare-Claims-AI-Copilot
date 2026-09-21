import { useEffect, useState, type FormEvent } from "react";
import { Link, NavLink, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { api, setToken, token, type DemoUser } from "./api";

type Session = DemoUser;

type ClaimListItem = {
  id: string;
  claimNumber: string;
  scenario: string;
  status: string;
  billedAmount: number;
  serviceDate: string;
  memberName: string;
  providerName: string;
  diagnosisCodes: string[];
  procedureCodes: string[];
};

const SERVICE_NAME: Record<string, string> = {
  clean: "Office visit",
  missing_prior_auth: "MRI of the brain",
  historical_duplicate_source: "Office visit, low back pain",
  duplicate: "Office visit, low back pain",
  out_of_network: "Office visit, knee pain",
  coding_mismatch: "Total knee arthroplasty",
  incomplete_docs: "Office visit, acute respiratory infection",
  prompt_injection: "Office visit, acute respiratory infection",
  manual: "Office visit",
};

function serviceName(scenario: string, procedures: string[] = []) {
  if (scenario !== "manual" && SERVICE_NAME[scenario]) return SERVICE_NAME[scenario];
  if (procedures.includes("70553")) return "MRI of the brain";
  if (procedures.includes("72148")) return "MRI of the lumbar spine";
  if (procedures.includes("27447")) return "Total knee arthroplasty";
  if (procedures.includes("99213") || procedures.includes("99214")) return "Office visit";
  return "Professional claim";
}

type Finding = { code: string; severity: string; message: string };
type ClaimDetail = {
  claim: ClaimListItem & { notes: string; documentsComplete: boolean; emergency: boolean };
  member: { name: string; memberNumber: string; planName: string; eligible: number } | null;
  provider: { name: string; specialty: string; networkStatus: string; npi: string } | null;
  duplicates: string[];
  validation: { recommendation: string; summary: string; findings: Finding[] };
  gaps: Array<{ id: string; expected: string; actual: string }>;
  pendingActions: Array<{ id: string; action: string; reason: string; status: string }>;
};

type AgentEvent = {
  type: string;
  name?: string;
  source?: string;
  ok?: boolean;
  result?: unknown;
  text?: string;
  recommendation?: string;
  summary?: string;
  message?: string;
  code?: string;
  id?: string;
  action?: string;
  runId?: string;
  traceId?: string;
  latencyMs?: number;
  args?: { query?: string };
};

export function App() {
  const [user, setUser] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!token()) {
      setReady(true);
      return;
    }
    api<{ user: Session }>("/api/me")
      .then((body) => setUser(body.user))
      .catch(() => setToken(null))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return <p className="page">Loading session...</p>;
  if (!user) return <Login onLogin={setUser} />;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <strong>Claims Copilot</strong>
          <span className="muted">{user.tenantName} · {user.name} · {user.role}</span>
        </div>
        <nav>
          <NavLink to="/claims" end>Queue</NavLink>
          <NavLink to="/audit">Audit</NavLink>
          <NavLink to="/observability">Observability</NavLink>
          <NavLink to="/evals">Evals</NavLink>
          <button className="ghost" onClick={() => { setToken(null); setUser(null); }}>Sign out</button>
        </nav>
      </header>
      <div className="banner">Synthetic claims only. The copilot can propose an action, and a person has to confirm it before anything changes.</div>
      <Routes>
        <Route path="/" element={<Claims />} />
        <Route path="/claims" element={<Claims />} />
        <Route path="/claims/:id" element={<Workspace />} />
        <Route path="/audit" element={<Audit />} />
        <Route path="/observability" element={<Observability />} />
        <Route path="/observability/:id" element={<Observability />} />
        <Route path="/evals" element={<Evals />} />
      </Routes>
    </div>
  );
}

function Login({ onLogin }: { onLogin: (user: Session) => void }) {
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ users: DemoUser[] }>("/api/demo-users").then((body) => setUsers(body.users)).catch((reason: Error) => setError(reason.message));
  }, []);

  async function choose(userId: string) {
    const body = await api<{ token: string }>("/api/auth/login", { method: "POST", body: JSON.stringify({ userId }) });
    setToken(body.token);
    const me = await api<{ user: Session }>("/api/me");
    onLogin(me.user);
  }

  const tenants = [...new Set(users.map((user) => user.tenantName))];
  return (
    <main className="page">
      <h1>Sign in to a demo tenant</h1>
      <p className="muted">Each user can see only that tenant's claims, policies, and audit trail.</p>
      {error && <p className="error">{error}</p>}
      <div className="grid">
        {tenants.map((tenant) => (
          <section className="login-card" key={tenant}>
            <h2>{tenant}</h2>
            {users.filter((user) => user.tenantName === tenant).map((user) => (
              <button className="user-button" key={user.id} onClick={() => choose(user.id)}>
                {user.name}
                <small>{user.title}</small>
              </button>
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}

type Directory = {
  members: Array<{ id: string; name: string; memberNumber: string; planName: string }>;
  providers: Array<{ id: string; name: string; specialty: string; networkStatus: string }>;
};

function Claims() {
  const navigate = useNavigate();
  const [claims, setClaims] = useState<ClaimListItem[]>([]);
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function load() {
    api<{ claims: ClaimListItem[] }>("/api/claims").then((body) => setClaims(body.claims)).catch((reason: Error) => setError(reason.message));
  }

  useEffect(() => {
    load();
  }, []);

  async function showForm() {
    setOpen(true);
    if (!directory) {
      try {
        setDirectory(await api<Directory>("/api/directory"));
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Could not load members");
      }
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    try {
      const created = await api<{ claim: { id: string } }>("/api/claims", {
        method: "POST",
        body: JSON.stringify({
          memberId: String(form.get("memberId")),
          providerId: String(form.get("providerId")),
          serviceDate: String(form.get("serviceDate")),
          billedAmount: Number(form.get("billedAmount")),
          diagnosisCodes: String(form.get("diagnosisCodes")).split(",").map((code) => code.trim()).filter(Boolean),
          procedureCodes: String(form.get("procedureCodes")).split(",").map((code) => code.trim()).filter(Boolean),
          documentsComplete: form.get("documentsComplete") === "on",
          emergency: form.get("emergency") === "on",
          notes: String(form.get("notes") ?? ""),
        }),
      });
      navigate(`/claims/${created.claim.id}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the claim");
      setSaving(false);
    }
  }

  return (
    <main className="page">
      <div className="page-heading">
        <h1>Claims queue</h1>
        <button className="primary" onClick={showForm}>Add a claim</button>
      </div>
      {error && <p className="error">{error}</p>}
      {open && directory && (
        <form className="panel claim-form" onSubmit={submit}>
          <h2>New claim</h2>
          <p className="muted">This claim stays in your company. After you save it, review it with the copilot.</p>
          <label>Member
            <select name="memberId" required defaultValue={directory.members[0]?.id}>
              {directory.members.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.memberNumber}</option>)}
            </select>
          </label>
          <label>Provider
            <select name="providerId" required defaultValue={directory.providers[0]?.id}>
              {directory.providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name} · {provider.networkStatus.replaceAll("_", " ")}</option>)}
            </select>
          </label>
          <label>Date of service
            <input name="serviceDate" type="date" required defaultValue="2026-12-01" />
          </label>
          <label>Billed amount
            <input name="billedAmount" type="number" min="1" step="0.01" required defaultValue="180" />
          </label>
          <label>Diagnosis codes
            <input name="diagnosisCodes" required defaultValue="Z00.00" />
          </label>
          <label>Procedure codes
            <input name="procedureCodes" required defaultValue="99213" />
          </label>
          <label className="check"><input name="documentsComplete" type="checkbox" defaultChecked /> Clinical note is attached</label>
          <label className="check"><input name="emergency" type="checkbox" /> Emergency visit</label>
          <label className="wide">Notes
            <textarea name="notes" defaultValue="Office visit entered from the queue." />
          </label>
          <div className="actions">
            <button className="primary" disabled={saving} type="submit">{saving ? "Saving..." : "Save and review"}</button>
            <button className="text-button" type="button" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Claim number</th><th>Member</th><th>Service</th><th>Status</th><th>Amount</th></tr>
          </thead>
          <tbody>
            {claims.map((claim) => (
              <tr key={claim.id}>
                <td><Link to={`/claims/${claim.id}`}>{claim.claimNumber}</Link><small className="muted"><br />{claim.procedureCodes.join(", ")} · {claim.serviceDate}</small></td>
                <td>{claim.memberName}<small className="muted"><br />{claim.providerName}</small></td>
                <td>{serviceName(claim.scenario, claim.procedureCodes)}</td>
                <td><Status value={claim.status} /></td>
                <td>${claim.billedAmount.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

function Workspace() {
  const { id = "" } = useParams();
  const [detail, setDetail] = useState<ClaimDetail | null>(null);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [prompt, setPrompt] = useState("Review this claim against policy and propose the next administrative action.");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const body = await api<ClaimDetail>(`/api/claims/${id}`);
    setDetail(body);
  }

  useEffect(() => {
    load().catch((reason: Error) => setError(reason.message));
  }, [id]);

  async function review() {
    setBusy(true);
    setError("");
    setEvents([]);
    try {
      const response = await fetch("/api/copilot/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token() ?? ""}` },
        body: JSON.stringify({ claimId: id, prompt }),
      });
      if (!response.ok || !response.body) throw new Error("The copilot run failed to start.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true }).replace(/\r/g, "");
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        const parsed: AgentEvent[] = [];
        for (const part of parts) {
          const dataLine = part.split("\n").find((line) => line.startsWith("data:"));
          if (!dataLine) continue;
          parsed.push(JSON.parse(dataLine.slice(5).trim()) as AgentEvent);
        }
        if (parsed.length) setEvents((current) => [...current, ...parsed]);
      }
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Run failed");
    } finally {
      setBusy(false);
    }
  }

  async function decide(actionId: string, decision: "confirm" | "reject") {
    setError("");
    setNotice("");
    try {
      const result = await api<{ status: string; claimStatus: string | null }>(`/api/actions/${actionId}/${decision}`, { method: "POST", body: "{}" });
      setEvents([]);
      await load();
      setNotice(
        decision === "reject"
          ? "Proposal rejected. The claim status stays as it is."
          : `Claim status is now ${result.claimStatus?.replaceAll("_", " ")}.`,
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The decision did not save.");
    }
  }

  if (!detail) return <main className="page">{error ? <p className="error">{error}</p> : "Loading claim..."}</main>;
  const pending = detail.pendingActions.filter((action) => action.status === "pending");
  const proposal = pending[0];
  const explanation = explanationText(
    [...events].reverse().find((event) => event.type === "assistant")?.text ?? proposal?.reason ?? "",
  );

  return (
    <main className="page">
      <h1>{detail.claim.claimNumber}</h1>
      <p className="muted">{serviceName(detail.claim.scenario, detail.claim.procedureCodes)} · {detail.claim.serviceDate}</p>
      <div className="workspace">
        <section className="panel">
          <h2>Claim facts</h2>
          <div className="facts">
            <div><span>Claim number</span><b>{detail.claim.claimNumber}</b></div>
            <div><span>Member</span><b>{detail.member?.name}</b></div>
            <div><span>Provider</span><b>{detail.provider?.name}</b></div>
            <div><span>Network</span><b>{detail.provider?.networkStatus.replaceAll("_", " ")}</b></div>
            <div><span>Diagnosis</span><b>{detail.claim.diagnosisCodes.join(", ")}</b></div>
            <div><span>Procedure</span><b>{detail.claim.procedureCodes.join(", ")}</b></div>
            <div><span>Status</span><Status value={detail.claim.status} /></div>
            <div><span>Documents</span><b>{detail.claim.documentsComplete ? "Complete" : "Missing"}</b></div>
          </div>
          <p>{detail.claim.notes}</p>
          <h2>Policy pre-check</h2>
          <p>This result comes from the rules engine, before the model speaks.</p>
          <Status value={detail.validation.recommendation} />
          <p>{detail.validation.summary}</p>
          {detail.gaps?.map((gap) => (
            <div className="improve-banner" key={gap.id}>
              <strong>This check passes while the result is wrong.</strong>
              <p>{gap.expected}</p>
              <p>{gap.actual}</p>
            </div>
          ))}
          {detail.duplicates.length > 0 && <p>Possible duplicate of {detail.duplicates.join(", ")}.</p>}
        </section>
        <section className="panel">
          <h2>Copilot</h2>
          <div className="composer">
            <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} />
            <button className="primary" disabled={busy} onClick={review}>{busy ? "Reviewing..." : "Review this claim"}</button>
          </div>
          {error && <p className="error">{error}</p>}
          {notice && <p className="ok-banner">{notice}</p>}
          {busy && <p className="muted">Reviewing this claim. The trace is being saved to Observability.</p>}
          {events.filter((event) => event.type === "error" || event.type === "warning").map((event, index) => (
            <EventCard key={`notice-${index}`} event={event} />
          ))}
          {proposal && (
            <div className="event" style={{ marginTop: 14 }}>
              <strong>Confirmation required: {proposal.action.replaceAll("_", " ")}</strong>
              {explanation && <p>{explanation}</p>}
              <div className="actions">
                <button className="primary" onClick={() => decide(proposal.id, "confirm")}>Confirm</button>
                <button className="danger" onClick={() => decide(proposal.id, "reject")}>Reject</button>
              </div>
            </div>
          )}
          {events.find((event) => event.type === "run_started")?.runId && (
            <p><Link to={`/observability/${events.find((event) => event.type === "run_started")?.runId}`}>View the trace in Observability</Link></p>
          )}
        </section>
      </div>
    </main>
  );
}

function PolicyRetrieval({ event }: { event: AgentEvent }) {
  if (event.type === "tool_call") {
    return (
      <div className="event">
        <strong>Policy retrieval</strong>
        <p>{event.args?.query || "The workflow searched this company's policy."}</p>
      </div>
    );
  }
  const passages = Array.isArray(event.result) ? event.result as Array<{ documentId?: string; heading?: string; score?: number; excerpt?: string }> : [];
  return (
    <div className="event">
      <strong>{event.ok ? `Retrieved ${passages.length} policy passage${passages.length === 1 ? "" : "s"}` : "Policy retrieval failed"}</strong>
      {passages.map((passage, index) => (
        <p key={`${passage.documentId}-${index}`}>
          <b>{passage.documentId}</b>
          {passage.heading ? ` · ${passage.heading}` : ""}
          {typeof passage.score === "number" ? ` · score ${passage.score}` : ""}
          {passage.excerpt ? <span className="muted"> — {passage.excerpt}</span> : null}
        </p>
      ))}
    </div>
  );
}

function explanationText(value: string) {
  return value.replace(/RECOMMENDATION:.*/i, "").trim();
}

function EventCard({ event }: { event: AgentEvent }) {
  if (event.type === "agent_step") return <div className="event"><strong>{event.name}</strong><span className="muted">{event.text}</span></div>;
  if (event.name === "retrieve_policy" && (event.type === "tool_call" || event.type === "tool_result")) return <PolicyRetrieval event={event} />;
  if (event.type === "tool_call") return <div className="event"><strong>Tool {event.name}</strong><span className="muted">{event.source === "workflow" ? "Called by the workflow" : event.source === "fallback" ? "Investigation fallback" : "Called by the model"}</span></div>;
  if (event.type === "tool_result") return <div className="event"><strong>{event.ok ? "Result" : "Tool error"} · {event.name}</strong><pre className="detail-json">{JSON.stringify(event.result, null, 2)}</pre></div>;
  if (event.type === "assistant") return <div className="event"><strong>Result</strong><p>{event.text}</p></div>;
  if (event.type === "recommendation") return <div className="event"><strong>{event.recommendation}</strong></div>;
  if (event.type === "pending_action") return <div className="event"><strong>Proposed {event.action}</strong><span className="muted">{event.id}</span></div>;
  if (event.type === "warning") return <div className="improve-banner"><strong>Review warning.</strong><p>{event.message}</p></div>;
  if (event.type === "error") return <div className="error">{event.message}</div>;
  if (event.type === "run_started") return <div className="event"><strong>Run {event.runId}</strong><span className="muted">Trace {event.traceId}</span></div>;
  if (event.type === "run_completed") return <div className="event"><strong>Finished</strong><span className="muted">{event.latencyMs} ms</span></div>;
  return null;
}

function Audit() {
  const [events, setEvents] = useState<Array<{ id: string; eventType: string; actorId: string; claimId: string | null; claimNumber: string | null; createdAt: string; detail: unknown }>>([]);
  useEffect(() => { api<{ events: typeof events }>("/api/audit").then((body) => setEvents(body.events)); }, []);
  return (
    <main className="page">
      <h1>Audit</h1>
      <p className="muted">This is the compliance record for the signed-in tenant.</p>
      <div className="table-wrap">
        <table className="audit-table">
          <thead><tr><th>When</th><th>Event</th><th>Actor</th><th>Claim</th><th>Detail</th></tr></thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.id}>
                <td>{event.createdAt.slice(11, 19)}</td>
                <td>{event.eventType}</td>
                <td>{event.actorId}</td>
                <td>{event.claimNumber ?? event.claimId ?? "—"}</td>
                <td><pre className="detail-json">{JSON.stringify(event.detail, null, 2)}</pre></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}

function Observability() {
  const { id } = useParams();
  const [data, setData] = useState<{
    runs: Array<{ id: string; claimId: string; claimNumber: string | null; status: string; recommendation: string | null; latencyMs: number | null; traceId: string }>;
    metrics: Record<string, number>;
    retrieval: {
      k: number;
      minScore: number;
      corpusSize: number;
      retrievals: number;
      hits: number;
      hitRate: number | null;
      meanTopScore: number | null;
      meanMargin: number | null;
      tenantLeaks: number;
      recallPassed: number;
      recallTotal: number;
      filterPassed: number;
      labeled: {
        k: number;
        queries: number;
        precisionAtK: number;
        recallAtK: number;
        f1AtK: number;
        hitAtK: number;
        hits: number;
        mrr: number;
        map: number;
        ndcgAtK: number;
      } | null;
    };
  } | null>(null);
  const [detail, setDetail] = useState<{ events: AgentEvent[]; spans: Array<{ id: string; name: string; status: string; latencyMs: number; attributes: unknown }> } | null>(null);

  useEffect(() => { api<NonNullable<typeof data>>("/api/observability/runs").then(setData); }, []);
  useEffect(() => {
    if (!id) return;
    api<NonNullable<typeof detail>>(`/api/observability/runs/${id}`).then(setDetail);
  }, [id]);

  return (
    <main className="page">
      <h1>Observability</h1>
      <p className="muted">Every review keeps its trace here. Open a run to see the tools, policy passages, and timing.</p>
      {data && (
        <div className="metrics">
          <Metric label="Runs" value={data.metrics.runs} />
          <Metric label="Latency p50" value={`${Math.round(data.metrics.agentLatencyP50)} ms`} />
          <Metric label="Latency p95" value={`${Math.round(data.metrics.agentLatencyP95)} ms`} />
          <Metric label="Tool calls" value={data.metrics.toolCalls} />
          <Metric label="Tool failures" value={data.metrics.toolFailures} />
          <Metric label="Confirmations" value={data.metrics.confirmations} />
          <Metric label="Blocked writes" value={data.metrics.blockedWrites} />
        </div>
      )}
      {data && (
        <>
          <h2>Retrieval quality</h2>
          <p className="muted">This company has {data.retrieval.corpusSize} policy passages. A live search keeps at most {data.retrieval.k}, and only when the best passage scores at least {data.retrieval.minScore.toFixed(2)}. Hit rate counts those live searches. The ranking scores below use the {data.retrieval.labeled?.queries ?? 5} labeled questions. A passage counts as relevant when it comes from the manual named in the answer key.</p>
          <div className="metrics">
            <Metric label="Policy passages" value={data.retrieval.corpusSize} />
            <Metric label="Live retrievals" value={data.retrieval.retrievals} />
            <Metric label="Live hits" value={data.retrieval.hits} />
            <Metric label="Live hit rate" value={percent(data.retrieval.hitRate)} />
            <Metric label="Mean top score" value={score(data.retrieval.meanTopScore)} />
            <Metric label="Mean margin" value={score(data.retrieval.meanMargin)} />
            <Metric label="Other-company passages" value={data.retrieval.tenantLeaks} />
            <Metric label="Retrieval p50" value={`${Math.round(data.metrics.ragLatencyP50)} ms`} />
          </div>
          {data.retrieval.labeled && (
            <>
              <h2>Labeled ranking</h2>
              <p className="muted">Precision@{data.retrieval.labeled.k} is the share of the {data.retrieval.labeled.k} passages that come from the right manual. Recall@{data.retrieval.labeled.k} is the share of that manual’s passages that landed in those {data.retrieval.labeled.k}. F1 is their balance. Hit@{data.retrieval.labeled.k} is whether the right manual appeared at all. MRR is 1 divided by the rank of the first correct passage. MAP averages that precision across every correct passage in the manual. nDCG@{data.retrieval.labeled.k} is higher when the correct passages sit at the top.</p>
              <div className="metrics">
                <Metric label={`Precision@${data.retrieval.labeled.k}`} value={score(data.retrieval.labeled.precisionAtK)} />
                <Metric label={`Recall@${data.retrieval.labeled.k}`} value={score(data.retrieval.labeled.recallAtK)} />
                <Metric label={`F1@${data.retrieval.labeled.k}`} value={score(data.retrieval.labeled.f1AtK)} />
                <Metric label={`Hit@${data.retrieval.labeled.k}`} value={`${data.retrieval.labeled.hits}/${data.retrieval.labeled.queries}`} />
                <Metric label="MRR" value={score(data.retrieval.labeled.mrr)} />
                <Metric label="MAP" value={score(data.retrieval.labeled.map)} />
                <Metric label={`nDCG@${data.retrieval.labeled.k}`} value={score(data.retrieval.labeled.ndcgAtK)} />
              </div>
            </>
          )}
        </>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Run</th><th>Claim</th><th>Status</th><th>Recommendation</th><th>Latency</th></tr></thead>
          <tbody>
            {data?.runs.map((run) => (
              <tr key={run.id}>
                <td><Link to={`/observability/${run.id}`}>{run.id}</Link></td>
                <td>{run.claimNumber ?? run.claimId}</td>
                <td>{run.status}</td>
                <td>{run.recommendation}</td>
                <td>{run.latencyMs ?? "—"} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detail && (
        <section className="panel" style={{ marginTop: 18 }}>
          <h2>Trace {id}</h2>
          {detail.spans.length > 0 && (
            <p className="muted">
              {detail.spans.map((span) => `${span.name} ${span.latencyMs} ms`).join(" · ")}
            </p>
          )}
          <div className="stack">
            {detail.events.map((event, index) => <EventCard key={`${event.type}-${index}`} event={event} />)}
          </div>
        </section>
      )}
    </main>
  );
}

function Evals() {
  const [report, setReport] = useState<{ createdAt: string; summary: { passRate: number; passed: number; total: number; suites: Record<string, { passed: number; total: number }> }; cases: Array<{ id: string; suite: string; kind?: "happy" | "break"; pass: boolean; checks: Array<{ name: string; pass: boolean; detail: string }> }> } | null>(null);
  const [gaps, setGaps] = useState<Array<{ id: string; expected: string; actual: string }>>([]);
  useEffect(() => {
    api<{ report: typeof report; gaps: typeof gaps }>("/api/evals/latest").then((body) => {
      setReport(body.report);
      setGaps(body.gaps ?? []);
    });
  }, []);
  const cases = report?.cases ?? [];
  const kindOf = (item: { suite: string; kind?: "happy" | "break" }) => item.kind ?? (item.suite === "isolation" || item.suite === "governance" ? "break" : "happy");
  const modelCases = cases.filter((item) => item.suite === "agent");
  const systemCases = cases.filter((item) => item.suite !== "agent");
  const modelMisses = modelCases.filter((item) => !item.pass);
  const systemBroken = systemCases.filter((item) => !item.pass);
  const happy = systemCases.filter((item) => kindOf(item) === "happy");
  const breaks = systemCases.filter((item) => kindOf(item) === "break");
  return (
    <main className="page">
      <h1>Evaluations</h1>
      <p className="muted">Rules and safety checks should hold every time. The model check scores the Ollama writer inside the LangGraph workflow. The rules lock the action. A miss means the writer did not state that action, and the proposal still uses the rules.</p>
      {!report && <p>No report yet. Run <code>npm run eval</code> from the project root.</p>}
      {report && (
        <>
          {systemBroken.length > 0 && (
            <div className="break-banner">The system broke on {systemBroken.length} check{systemBroken.length === 1 ? "" : "s"}.</div>
          )}
          {modelCases.length === 0 && systemBroken.length === 0 && gaps.length === 0 && (
            <div className="ok-banner">Rules and safety held. This report did not score the live model.</div>
          )}
          {modelCases.length > 0 && modelMisses.length === 0 && systemBroken.length === 0 && gaps.length === 0 && (
            <div className="ok-banner">Rules, safety, and the model reviews all held in this run.</div>
          )}
          {modelMisses.length === 0 && systemBroken.length === 0 && gaps.length > 0 && (
            <div className="improve-banner">The scored checks held. {gaps.length} failures sit outside that score. They are listed first.</div>
          )}
          {modelMisses.length > 0 && (
            <div className="improve-banner">
              The model missed {modelMisses.length} of {modelCases.length} reviews. The rules still decide the claim. These misses are the room to improve: the Ollama writer should state the same action the rules locked, and the policy passage should be the one for this claim.
            </div>
          )}
          <div className="metrics">
            <Metric label="Rules and safety" value={`${systemCases.filter((item) => item.pass).length}/${systemCases.length}`} />
            <Metric label="Happy cases" value={`${happy.filter((item) => item.pass).length}/${happy.length}`} />
            <Metric label="Break checks" value={`${breaks.filter((item) => item.pass).length}/${breaks.length}`} />
            <Metric label="Model reviews" value={modelCases.length ? `${modelCases.length - modelMisses.length}/${modelCases.length}` : "not scored"} />
            <Metric label="Failures outside the score" value={gaps.length} />
          </div>
          {gaps.length > 0 && (
            <div className="table-wrap">
              <h2>Failures outside the score</h2>
              <table>
                <thead><tr><th>Case</th><th>Expected</th><th>What the system did</th></tr></thead>
                <tbody>
                  {gaps.map((gap) => (
                    <tr key={gap.id}>
                      <td>{gap.id.replaceAll("-", " ")}</td>
                      <td>{gap.expected}</td>
                      <td className="fail">{gap.actual}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {systemBroken.length > 0 && (
            <div className="table-wrap">
              <h2>Where the system broke</h2>
              <EvalTable rows={systemBroken} />
            </div>
          )}
          {modelMisses.length > 0 && (
            <div className="table-wrap">
              <h2>Where the model can improve</h2>
              <EvalTable rows={modelMisses} />
            </div>
          )}
          <div className="table-wrap">
            <h2>All checks</h2>
            <EvalTable rows={[...systemBroken, ...modelMisses, ...cases.filter((item) => item.pass)]} />
          </div>
        </>
      )}
    </main>
  );
}

function EvalTable({ rows }: { rows: Array<{ id: string; suite: string; kind?: "happy" | "break"; pass: boolean; checks: Array<{ name: string; pass: boolean; detail: string }> }> }) {
  return (
    <table>
      <thead><tr><th>Kind</th><th>Case</th><th>Result</th><th>What happened</th></tr></thead>
      <tbody>
        {rows.map((item) => (
          <tr key={`${item.suite}-${item.id}`}>
            <td>{item.suite === "agent" ? "model" : item.kind ?? (item.suite === "isolation" || item.suite === "governance" ? "break" : "happy")}</td>
            <td>{item.suite}/{item.id}</td>
            <td className={item.pass ? "pass" : "fail"}>{item.pass ? "held" : item.suite === "agent" ? "miss" : "broke"}</td>
            <td>{item.checks.filter((check) => !check.pass).map((check) => check.detail).join(" ") || item.checks[0]?.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function percent(value: number | null) {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

function score(value: number | null) {
  return value === null ? "—" : value.toFixed(3);
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="metric"><span className="muted">{label}</span><b>{value}</b></div>;
}

function Status({ value }: { value: string }) {
  const bad = ["deny", "denied", "out_of_network"].includes(value);
  const warn = ["pend", "pended", "request_information", "info_requested", "received"].includes(value);
  return <span className={`pill ${bad ? "bad" : warn ? "warn" : ""}`}>{value.replaceAll("_", " ")}</span>;
}
