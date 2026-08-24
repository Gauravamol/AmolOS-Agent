import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/**
 * Human checkpoints (Phase 5 addendum §20–§21).
 *
 * Every workflow pause creates a precise question with the exact resume
 * point. The operator answers; the agent resumes from the checkpoint —
 * the workflow is never reset.
 */
export default async function HumanCheckpointsPage() {
  const repos = getRepos();
  const open = repos.humanCheckpoints.open();
  const recent = repos.humanCheckpoints.listRecent(50).filter((c) => c.resolvedAt !== null);

  return (
    <div>
      <h1>Human checkpoints</h1>
      <p className="muted" style={{ maxWidth: 760 }}>
        The agent pauses here when it must not guess: OTP/CAPTCHA/2FA, payment approval, identity
        verification, ambiguous tasks, missing credentials, provider failures. Every checkpoint
        stores the workflow state so the agent resumes from the exact pause point.
      </p>

      <section style={{ marginBottom: 32 }}>
        <h2>Open ({open.length})</h2>
        {open.length === 0 ? (
          <div className="empty">No open checkpoints — the agent is operating within authorized boundaries.</div>
        ) : (
          <table>
            <thead>
              <tr><th>Checkpoint</th><th>Reason</th><th>Question</th><th>Required input</th><th>Created</th></tr>
            </thead>
            <tbody>
              {open.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.checkpoint}</strong></td>
                  <td><span className="badge err">{c.reason}</span></td>
                  <td style={{ maxWidth: 380 }}>{c.question}</td>
                  <td style={{ fontSize: 12 }}>{c.requiredInput}</td>
                  <td>{new Date(c.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
                  <td style={{ maxWidth: 300, fontSize: 12 }}>{c.question.slice(0, 160)}</td>
                  <td style={{ maxWidth: 220, fontSize: 12 }}>{c.response?.slice(0, 120) ?? "—"}</td>
                  <td><span className={`badge ${c.resumeOutcome === "RESUMED" ? "ok" : ""}`}>{c.resumeOutcome ?? "—"}</span></td>
                  <td>{c.resolvedAt ? new Date(c.resolvedAt).toLocaleString() : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
