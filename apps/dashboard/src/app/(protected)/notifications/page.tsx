import { getRepos } from "@/lib/repos";
import MarkReadButton from "./mark-read-button";

export const dynamic = "force-dynamic";

/**
 * Notifications center (system completion): every submission success /
 * rejection, reward event, deadline, human action and replacement
 * recommendation — deduplicated by the engine so it never spams.
 */
export default async function NotificationsPage() {
  const repos = getRepos();
  const all = repos.notifications.listRecent(200);
  const unread = all.filter((n) => n.readAt === null);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));

  const sevClass = (s: string) => (s === "critical" ? "err" : s === "warning" ? "warn" : "");
  const icon = (kind: string) =>
    kind === "SUBMISSION_SUCCEEDED" ? "📤" :
    kind === "SUBMISSION_REJECTED" ? "❌" :
    kind === "RESUBMISSION_NEEDED" ? "🔁" :
    kind === "DEADLINE_APPROACHING" ? "⏰" :
    kind === "CAMPAIGN_COMPLETED" ? "✅" :
    kind === "REWARD_APPROVED" ? "💰" :
    kind === "REWARD_PAID" ? "💵" :
    kind === "HUMAN_ACTION_REQUIRED" ? "🛑" :
    kind === "REPLACEMENT_READY" ? "🔄" : "ℹ️";

  return (
    <div>
      <h1>Notifications</h1>
      <p className="muted" style={{ maxWidth: 720 }}>
        {unread.length} unread of {all.length} total. Identical events are deduplicated within a
        6-hour window — the agent never spams.
      </p>
      {all.length === 0 ? (
        <div className="empty">No notifications yet.</div>
      ) : (
        <div style={{ display: "grid", gap: 10, maxWidth: 860 }}>
          {all.map((n) => (
            <div
              key={n.id}
              className={n.readAt ? "card" : "card"}
              style={{
                padding: "12px 16px",
                borderLeft: `4px solid ${n.severity === "critical" ? "#c62828" : n.severity === "warning" ? "#ef6c00" : "#2e7d32"}`,
                opacity: n.readAt ? 0.65 : 1,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 14 }}>
                  {icon(n.kind)} {n.title}
                  {n.campaignId && campaigns.get(n.campaignId) ? (
                    <span className="muted" style={{ fontWeight: 400 }}> · {campaigns.get(n.campaignId)}</span>
                  ) : null}
                </strong>
                <span className={`badge ${sevClass(n.severity)}`}>{n.severity}</span>
              </div>
              <div style={{ fontSize: 13, marginTop: 4 }}>{n.body}</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8 }}>
                <span className="muted" style={{ fontSize: 11 }}>
                  {new Date(n.createdAt).toLocaleString()} · {n.kind}
                  {n.submissionId ? ` · submission ${n.submissionId.slice(0, 8)}` : ""}
                </span>
                {n.readAt ? (
                  <span className="muted" style={{ fontSize: 11 }}>read {new Date(n.readAt).toLocaleTimeString()}</span>
                ) : (
                  <MarkReadButton id={n.id} />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
