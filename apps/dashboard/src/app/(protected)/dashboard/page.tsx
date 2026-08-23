import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const repos = getRepos();
  const campaigns = repos.campaigns.list();
  const taskCounts = repos.tasks.countByState();
  const recentErrors = repos.events.listRecentErrors(5);
  const decisions = repos.intelligence.latestDecisionByCampaign();
  const scores = repos.intelligence.latestScoreByCampaign();

  const active = campaigns.filter((c) =>
    ["ACTIVE", "CONTENT_PLANNING", "CONTENT_CREATING", "COMPLIANCE_REVIEW", "READY_TO_PUBLISH", "PUBLISHED", "SUBMITTED", "UNDER_REVIEW", "EARNING"].includes(c.status),
  );
  const joined = [...decisions.values()].filter((d) => d.decision === "JOIN").length;
  const skipped = [...decisions.values()].filter((d) => d.decision === "SKIP").length;
  const review = [...decisions.values()].filter((d) => d.decision === "REVIEW").length;
  const scoredTotals = [...scores.values()]
    .map((s) => s.totalScore)
    .filter((t): t is number => t !== null);
  const avgTotal = scoredTotals.length > 0
    ? Math.round(scoredTotals.reduce((a, b) => a + b, 0) / scoredTotals.length)
    : null;

  return (
    <div>
      <h1>Dashboard</h1>
      <div className="panel">
        <strong>{active.length}</strong> active ·{" "}
        <strong>{campaigns.length}</strong> total campaign{campaigns.length === 1 ? "" : "s"} ·{" "}
        <strong>{joined}</strong> JOIN · <strong>{review}</strong> REVIEW · <strong>{skipped}</strong> SKIP
        {avgTotal !== null && <> · avg total score <strong>{avgTotal}/100</strong></>} ·{" "}
        <Link href="/campaigns/new">Add a campaign</Link>
      </div>

      <div className="panel">
        <h3>Agent tasks</h3>
        {Object.keys(taskCounts).length === 0 ? (
          <div className="empty">No tasks have run yet. The agent worker processes intake, rule extraction, scoring and decisions.</div>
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
