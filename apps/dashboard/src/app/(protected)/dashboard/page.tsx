import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const repos = getRepos();
  const campaigns = repos.campaigns.list();
  const taskCounts = repos.tasks.countByState();
  const recentErrors = repos.events.listRecentErrors(5);
  const active = campaigns.filter((c) =>
    ["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH", "PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING"].includes(c.status),
  );

  return (
    <div>
      <h1>Dashboard</h1>
      <div className="panel">
        <strong>{active.length}</strong> active campaign{active.length === 1 ? "" : "s"} ·{" "}
        <strong>{campaigns.length}</strong> total ·{" "}
        <Link href="/campaigns/new">Add a campaign manually</Link>
      </div>

      <div className="panel">
        <h3>Agent tasks</h3>
        {Object.keys(taskCounts).length === 0 ? (
          <div className="empty">No tasks have run yet. Start the agent worker (<code>npm run agent</code>).</div>
        ) : (
          <table>
            <thead><tr><th>State</th><th>Count</th></tr></thead>
            <tbody>
              {Object.entries(taskCounts).map(([state, n]) => (
                <tr key={state}><td>{state}</td><td>{n}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <h3>Recent errors</h3>
        {recentErrors.length === 0 ? (
          <div className="empty">No errors recorded.</div>
        ) : (
          <ul>
            {recentErrors.map((e) => (
              <li key={e.id}><span className="badge err">{e.code}</span> {e.message}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel">
        <h3>Earnings &amp; analytics</h3>
        <div className="empty">No analytics available. Metrics appear once campaigns are published and tracked.</div>
      </div>
    </div>
  );
}
