import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function CalendarPage() {
  const repos = getRepos();
  const items = repos.content.listCalendar(200);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c]));

  return (
    <div>
      <h1>Content Calendar <Link href="/content" className="badge">← Content</Link></h1>
      {items.length === 0 ? (
        <div className="empty">No calendar items yet. Items appear as content is planned.</div>
      ) : (
        <table>
          <thead><tr><th>When</th><th>Type</th><th>Platform</th><th>Campaign</th><th>Status</th><th>Priority</th><th>Reason</th></tr></thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <td>{i.scheduledAt ? new Date(i.scheduledAt).toLocaleString() : "unscheduled"}</td>
                <td><span className="badge">{i.type}</span></td>
                <td>{i.platform ?? "—"}</td>
                <td>{i.campaignId ? <Link href={`/campaigns/${i.campaignId}`}>{campaigns.get(i.campaignId)?.name ?? "campaign"}</Link> : "organic"}</td>
                <td><span className={`badge ${i.status === "READY_TO_PUBLISH" ? "ok" : i.status === "FAILED" ? "err" : ""}`}>{i.status}</span></td>
                <td>{i.priority}</td>
                <td style={{ color: "var(--muted)", maxWidth: 300 }}>{i.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
