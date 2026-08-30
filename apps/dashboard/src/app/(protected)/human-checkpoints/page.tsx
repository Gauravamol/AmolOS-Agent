import { getRepos } from "@/lib/repos";
import ResolveForm from "./resolve-form";

export const dynamic = "force-dynamic";

/**
 * Human checkpoints (Phase 5 §20–§21 + system completion).
 *
 * Every workflow pause creates a precise question with the exact resume
 * point. Resolving here RECORDS the operator's response and genuinely
 * re-enqueues the paused workflow from the persisted state — the workflow
 * is never reset.
 */
export default async function HumanCheckpointsPage() {
  const repos = getRepos();
  const open = repos.humanCheckpoints.open();
  const recent = repos.humanCheckpoints.listRecent(50).filter((c) => c.resolvedAt !== null);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));

  return (
    <div>
      <h1>Human checkpoints</h1>
      <p className="muted" style={{ maxWidth: 760 }}>
        The agent pauses here when it must not guess: OTP/CAPTCHA/2FA, payment approval, identity
        verification, ambiguous tasks, missing credentials, provider failures, manual submissions.
        Every checkpoint stores the workflow state so the agent resumes from the exact pause point.
      </p>

      <section style={{ marginBottom: 32 }}>
        <h2>Open ({open.length})</h2>
        {open.length === 0 ? (
          <div className="empty">No open checkpoints — the agent is operating within authorized boundaries.</div>
        ) : (
          <div style={{ display: "grid", gap: 14, maxWidth: 900 }}>
            {open.map((c) => (
              <div key={c.id} className="card" style={{ padding: 16, borderLeft: "4px solid #ef6c00" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                  <strong>{c.checkpoint}</strong>
                  <span className="badge err">{c.reason}</span>
                </div>
                <div style={{ fontSize: 13, marginTop: 6, lineHeight: 1.5 }}>{c.question}</div>
                <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
                  {campaigns.get(c.campaignId ?? "") ?? c.campaignId ?? "—"} · created{" "}
                  {new Date(c.createdAt).toLocaleString()} · requires: <strong>{c.requiredInput}</strong>
                </div>
                <ResolveForm checkpointId={c.id} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2>Resolved history</h2>
        {recent.length === 0 ? (
          <div className="empty">No resolved checkpoints yet.</div>
        ) : (
          <table>
            <thead>
              <tr><th>Checkpoint</th><th>Reason</th><th>Question</th><th>Response</th><th>Outcome</th><th>Resolved</th></tr>
            </thead>
            <tbody>
              {recent.map((c) => (
                <tr key={c.id}>
                  <td>{c.checkpoint}</td>
                  <td>{c.reason}</td>
                  <td style={{ maxWidth: 280, fontSize: 12 }}>{c.question.slice(0, 140)}</td>
                  <td style={{ maxWidth: 200, fontSize: 12 }}>{c.response?.slice(0, 100) ?? "—"}</td>
                  <td><span className={`badge ${c.resumeOutcome === "RESUMED" ? "ok" : ""}`}>{c.resumeOutcome ?? "—"}</span></td>
                  <td style={{ fontSize: 11 }}>{c.resolvedAt ? new Date(c.resolvedAt).toLocaleString() : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
