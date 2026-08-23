import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const SUB_PAGES: Array<[string, string, string]> = [
  ["/content/strategy", "Strategy", "Content strategies drafted by the agent (only where required)"],
  ["/content/calendar", "Calendar", "Persistent content calendar with statuses"],
  ["/content/ideas", "Ideas", "Meme / story / organic content ideas"],
  ["/content/assets", "Assets", "Content assets with full provenance, checksums & duplicate detection"],
  ["/content/executions", "Executions", "LLM executions, providers, prompt versions & costs"],
  ["/content/compliance", "Compliance", "Compliance checks with explanations"],
  ["/content/self-evaluation", "Self-Evaluation", "Pre-publication technical + vision + compliance inspection"],
  ["/content/postmortems", "Postmortems", "Expected vs actual results (INSUFFICIENT_DATA until analytics)"],
  ["/content/learning", "Learning", "Conservative learning hypotheses"],
];

export default async function ContentPage() {
  const repos = getRepos();
  const strategies = repos.content.listStrategies(1000);
  const calendar = repos.content.listCalendar(1000);
  const ideas = repos.content.listIdeas(1000);
  const assets = repos.content.listAssets(1000);
  const compliance = repos.content.listCompliance(1000);
  const llm = repos.llmExecutions.summary();
  const byStatus = (rows: Array<{ status: string }>) => {
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
    return out;
  };

  return (
    <div>
      <h1>Content Operations</h1>
      <div className="panel">
        <p style={{ marginTop: 0, color: "var(--muted)" }}>
          Content work happens only when an execution plan requires it — the agent never generates
          content merely because a campaign exists. Autonomy level 2: drafts are prepared, publishing
          stays human-controlled.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12 }}>
          {SUB_PAGES.map(([href, label, desc]) => (
            <Link key={href} href={href} style={{ display: "block", border: "1px solid var(--border)", borderRadius: 8, padding: 14 }}>
              <strong>{label}</strong>
              <div style={{ color: "var(--muted)", fontSize: 13, marginTop: 4 }}>{desc}</div>
            </Link>
          ))}
        </div>
      </div>

      <div className="panel">
        <h3>Overview</h3>
        <table>
          <tbody>
            <tr><th>Strategies</th><td>{strategies.length} ({Object.entries(byStatus(strategies)).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"})</td></tr>
            <tr><th>Calendar items</th><td>{calendar.length} ({Object.entries(byStatus(calendar)).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"})</td></tr>
            <tr><th>Ideas</th><td>{ideas.length}</td></tr>
            <tr><th>Assets</th><td>{assets.length} ({Object.entries(byStatus(assets)).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"})</td></tr>
            <tr><th>Compliance checks</th><td>{compliance.length} ({Object.entries(byStatus(compliance)).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"})</td></tr>
            <tr><th>LLM executions</th><td>{llm.total} total · {llm.successful} ok · {llm.failed} failed · {llm.todayCount} today</td></tr>
            <tr><th>LLM providers</th><td>{Object.entries(llm.byProvider).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none yet"}</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
