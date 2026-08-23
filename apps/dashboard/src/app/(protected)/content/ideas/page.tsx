import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const SOURCE_CLASS: Record<string, string> = {
  "meme-engine": "warn",
  "story-engine": "warn",
  "organic-engine": "",
  llm: "ok",
  operator: "",
};

export default async function IdeasPage() {
  const repos = getRepos();
  const ideas = repos.content.listIdeas(200);

  return (
    <div>
      <h1>Content Ideas</h1>
      <p style={{ color: "var(--muted)" }}>
        Meme and story ideas are generated only when the strategy engines judge them useful
        (audience insights + LLM). Without data they are honestly deferred — never forced.
      </p>
      {ideas.length === 0 ? (
        <div className="empty">No ideas yet. Meme/story engines defer without audience insights (INSUFFICIENT_DATA).</div>
      ) : (
        <table>
          <thead><tr><th>Type</th><th>Concept</th><th>Source</th><th>Rationale</th><th>Status</th></tr></thead>
          <tbody>
            {ideas.map((i) => (
              <tr key={i.id}>
                <td><span className="badge">{i.type}</span></td>
                <td style={{ maxWidth: 280 }}>{i.concept}</td>
                <td><span className={`badge ${SOURCE_CLASS[i.source] ?? ""}`}>{i.source}</span></td>
                <td style={{ color: "var(--muted)", maxWidth: 320 }}>{i.rationale}</td>
                <td>{i.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
