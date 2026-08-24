import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const STATUS_CLASS: Record<string, string> = {
  SUPPORTED: "ok",
  WEAKENED: "err",
  REJECTED: "err",
  TESTING: "warn",
  PROPOSED: "",
};

export default async function ExperimentsPage() {
  const repos = getRepos();
  const experiments = repos.content.listExperiments(100);

  return (
    <div>
      <h1>Content Experiments</h1>
      <p style={{ color: "var(--muted)" }}>
        Controlled experiments: hook A/B, duration, caption variation, thumbnail,
        posting time, format. Single posts never prove a hypothesis.
      </p>
      {experiments.length === 0 ? (
        <div className="empty">No experiments yet. Experiments are registered when content strategies include an experimentHypothesis.</div>
      ) : (
        <table>
          <thead><tr><th>Name</th><th>Hypothesis</th><th>Variants</th><th>Metric</th><th>Status</th><th>Confidence</th></tr></thead>
          <tbody>
            {experiments.map((e) => (
              <tr key={e.id}>
                <td>{e.name}</td>
                <td style={{ maxWidth: 280 }}>{e.hypothesis}</td>
                <td style={{ color: "var(--muted)" }}>{(JSON.parse(e.variants) as string[]).join(" vs ")}</td>
                <td><code>{e.metric}</code></td>
                <td><span className={`badge ${STATUS_CLASS[e.status] ?? ""}`}>{e.status}</span></td>
                <td>{e.confidence ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
