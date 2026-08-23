import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function PostmortemsPage() {
  const repos = getRepos();
  const postmortems = repos.learning.listPostmortems(100);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));

  return (
    <div>
      <h1>Postmortems</h1>
      <p style={{ color: "var(--muted)" }}>
        Expected vs actual results. Until platform analytics connect, status stays
        INSUFFICIENT_DATA — results are never fabricated.
      </p>
      {postmortems.length === 0 ? (
        <div className="empty">No postmortems yet. One is registered when content passes self-evaluation.</div>
      ) : (
        <table>
          <thead><tr><th>Content</th><th>Status</th><th>Expected</th><th>Actual</th><th>Hypotheses</th></tr></thead>
          <tbody>
            {postmortems.map((p) => (
              <tr key={p.id}>
                <td><code>{p.contentId.slice(0, 12)}…</code>{p.campaignId ? <> · {campaigns.get(p.campaignId) ?? "campaign"}</> : null}</td>
                <td><span className={`badge ${p.status === "COMPLETE" ? "ok" : "warn"}`}>{p.status}</span></td>
                <td>{p.expectedResult}</td>
                <td style={{ color: "var(--muted)" }}>{p.actualResult ?? "INSUFFICIENT_DATA — analytics not connected"}</td>
                <td style={{ color: "var(--muted)" }}>{(JSON.parse(p.hypotheses) as string[]).join("; ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
