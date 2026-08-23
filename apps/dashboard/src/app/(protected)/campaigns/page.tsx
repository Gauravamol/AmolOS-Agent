import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function CampaignsPage() {
  const repos = getRepos();
  const campaigns = repos.campaigns.list();
  const scores = repos.intelligence.latestScoreByCampaign();
  const decisions = repos.intelligence.latestDecisionByCampaign();
  const modes = new Map(
    campaigns
      .map((c) => repos.requirements.getByCampaignId(c.id))
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .map((r) => [r.campaignId, r.contentMode]),
  );

  return (
    <div>
      <h1>Campaigns <Link href="/campaigns/new" className="badge">+ New</Link></h1>
      {campaigns.length === 0 ? (
        <div className="empty">No campaigns yet. Add one manually or wait for a verified discovery source.</div>
      ) : (
        <table>
          <thead>
            <tr><th>Name</th><th>Source</th><th>Status</th><th>Content mode</th><th>Total score</th><th>Decision</th><th>Deadline</th><th></th></tr>
          </thead>
          <tbody>
            {campaigns.map((c) => {
              const score = scores.get(c.id);
              const decision = decisions.get(c.id);
              return (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.source}</td>
                  <td><span className="badge">{c.status}</span></td>
                  <td>{modes.get(c.id) ? <span className={`badge ${modes.get(c.id) === "UNKNOWN" ? "warn" : ""}`}>{modes.get(c.id)}</span> : <span style={{ color: "var(--muted)" }}>pending</span>}</td>
                  <td>
                    {score?.totalScore !== null && score?.totalScore !== undefined ? (
                      <span style={{ fontWeight: 600 }}>{score.totalScore}<span style={{ color: "var(--muted)" }}>/100</span></span>
                    ) : score ? (
                      <span style={{ color: "var(--muted)" }}>UNKNOWN</span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {decision ? (
                      <span className={`badge ${decision.decision === "JOIN" ? "ok" : decision.decision === "SKIP" ? "err" : "warn"}`}>
                        {decision.decision}
                      </span>
                    ) : (
                      <span style={{ color: "var(--muted)" }}>pending</span>
                    )}
                  </td>
                  <td>{c.deadline ? new Date(c.deadline).toLocaleDateString() : "—"}</td>
                  <td><Link href={`/campaigns/${c.id}`}>Open</Link></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
