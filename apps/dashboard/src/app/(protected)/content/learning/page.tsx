import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const STATUS_CLASS: Record<string, string> = {
  SUPPORTED: "ok",
  WEAKENED: "err",
  REJECTED: "err",
  TESTING: "warn",
  PROPOSED: "",
};

export default async function LearningPage() {
  const repos = getRepos();
  const hypotheses = repos.learning.listHypotheses(100);

  return (
    <div>
      <h1>Learning Hypotheses</h1>
      <p style={{ color: "var(--muted)" }}>
        Conservative learning: a single post never proves a hypothesis (PROPOSED → TESTING requires
        one observation; SUPPORTED/WEAKENED requires at least five).
      </p>
      {hypotheses.length === 0 ? (
        <div className="empty">No hypotheses yet. Strategy experiment hypotheses register here when content is created.</div>
      ) : (
        <table>
          <thead><tr><th>Hypothesis</th><th>Evidence</th><th>Count</th><th>Confidence</th><th>Status</th></tr></thead>
          <tbody>
            {hypotheses.map((h) => (
              <tr key={h.id}>
                <td>{h.hypothesis}</td>
                <td style={{ color: "var(--muted)" }}>{h.evidence}</td>
                <td>{h.evidenceCount}</td>
                <td>{h.confidence}%</td>
                <td><span className={`badge ${STATUS_CLASS[h.status] ?? ""}`}>{h.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
