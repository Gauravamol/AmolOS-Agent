import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function StrategyPage() {
  const repos = getRepos();
  const strategies = repos.content.listStrategies(100);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c]));

  return (
    <div>
      <h1>Content Strategy <Link href="/content" className="badge">← Content</Link></h1>
      <p style={{ color: "var(--muted)" }}>
        Strategies exist only for campaigns whose execution plan requires them
        (ORIGINAL / AI-GENERATED / HYBRID modes). PROVIDED and NO_CONTENT campaigns never appear here.
      </p>
      {strategies.length === 0 ? (
        <div className="empty">
          No strategies yet. Approve a campaign that requires original or AI content, and the agent
          will draft a strategy.
        </div>
      ) : (
        <table>
          <thead>
            <tr><th>Campaign</th><th>Status</th><th>Hook</th><th>Compliance</th><th>Quality</th><th>Provider</th><th>Attempts</th><th></th></tr>
          </thead>
          <tbody>
            {strategies.map((s) => (
              <tr key={s.id}>
                <td>{campaigns.get(s.campaignId)?.name ?? s.campaignId.slice(0, 8)}</td>
                <td><span className={`badge ${s.status === "DRAFT" ? "ok" : "warn"}`}>{s.status}</span></td>
                <td style={{ maxWidth: 220 }}>{s.hook ?? "—"}</td>
                <td><span className={`badge ${s.complianceStatus === "PASS" ? "ok" : s.complianceStatus === "FAIL" ? "err" : "warn"}`}>{s.complianceStatus}</span></td>
                <td>{s.qualityScore ?? "—"}</td>
                <td style={{ color: "var(--muted)" }}>{s.provider ? `${s.provider} · ${s.model}` : "—"}</td>
                <td>{s.attempts}</td>
                <td><Link href={`/campaigns/${s.campaignId}`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
