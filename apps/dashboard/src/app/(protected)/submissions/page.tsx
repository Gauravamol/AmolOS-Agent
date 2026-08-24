import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/**
 * Submissions list (Phase 6 §32).
 *
 * Core principle banner: "Post exists ≠ campaign submission complete."
 */
export default async function SubmissionsPage() {
  const repos = getRepos();
  const submissions = repos.submissions.listRecent(100);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));
  const rewards = new Map(repos.rewards.listRecent(200).map((r) => [r.campaignId, r]));
  const notifications = repos.notifications.listRecent(20);

  const stateBadge = (state: string) =>
    state === "ACCEPTED" ? "ok" : state === "REJECTED" || state === "HUMAN_ACTION_REQUIRED" ? "err" : state === "SUBMITTED" || state === "UNDER_REVIEW" ? "warn" : "";

  return (
    <div>
      <h1>Submissions</h1>
      <p className="muted" style={{ maxWidth: 760 }}>
        A published post is <strong>not</strong> a completed campaign. Every submission compiles the
        campaign&apos;s proof requirements, validates the package, and tracks the external verdict —
        acceptance, rejection, or pending review — with full history.
      </p>

      {notifications.length > 0 && (
        <section style={{ marginBottom: 28 }}>
          <h2>Notifications</h2>
          <div style={{ display: "grid", gap: 8 }}>
            {notifications.slice(0, 6).map((n) => (
              <div key={n.id} className={`card ${n.severity === "critical" ? "error" : n.severity === "warning" ? "warn" : ""}`} style={{ padding: "10px 14px", maxWidth: 860 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
                  <strong style={{ fontSize: 14 }}>{n.title}</strong>
                  <span className={`badge ${n.severity === "critical" ? "err" : n.severity === "warning" ? "warn" : ""}`}>{n.severity}</span>
                </div>
                <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{n.body}</div>
                <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>{new Date(n.createdAt).toLocaleString()} · {n.readAt ? "read" : "unread"}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2>Campaign submissions ({submissions.length})</h2>
        {submissions.length === 0 ? (
          <div className="empty">
            No submissions yet. Submissions are created automatically after a campaign&apos;s content is
            published and verified.
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Campaign</th>
                <th>State</th>
                <th>Mode</th>
                <th>Platform</th>
                <th>External</th>
                <th>Attempts</th>
                <th>Reward state</th>
                <th>Updated</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {submissions.map((s) => {
                const reward = rewards.get(s.campaignId);
                return (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/submissions/${s.id}`}>{campaigns.get(s.campaignId) ?? s.campaignId.slice(0, 8)}</Link>
                      <div className="muted" style={{ fontSize: 11, fontFamily: "monospace" }}>#{s.submissionHash.slice(0, 10)}</div>
                    </td>
                    <td><span className={`badge ${stateBadge(s.state)}`}>{s.state}</span></td>
                    <td style={{ fontSize: 12 }}>{s.submissionMode}</td>
                    <td style={{ fontSize: 12 }}>{s.submissionPlatform ?? "—"}</td>
                    <td style={{ fontSize: 12, fontFamily: "monospace" }}>{s.externalRef ?? "—"}</td>
                    <td>{s.attempt}/{s.maxAttempts}</td>
                    <td style={{ fontSize: 12 }}>{reward ? <span className={`badge ${reward.state === "PAID" ? "ok" : reward.state === "REJECTED" ? "err" : ""}`}>{reward.state}</span> : "—"}</td>
                    <td style={{ fontSize: 12 }}>{new Date(s.updatedAt).toLocaleString()}</td>
                    <td><Link href={`/submissions/${s.id}`}>detail →</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
