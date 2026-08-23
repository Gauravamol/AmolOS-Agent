import { getRepos } from "@/lib/repos";
import { loadEnv } from "@amolos/config";
import { ZAIProvider, OllamaProvider } from "@amolos/integrations";

export const dynamic = "force-dynamic";

export default async function ExecutionsPage() {
  const repos = getRepos();
  const env = loadEnv();
  const executions = repos.llmExecutions.list(100);
  const summary = repos.llmExecutions.summary();
  const providers = [
    new ZAIProvider({ apiKey: env.ZAI_API_KEY || undefined, baseUrl: env.ZAI_BASE_URL, model: env.ZAI_MODEL }),
    new OllamaProvider({ baseUrl: env.OLLAMA_BASE_URL, model: env.OLLAMA_MODEL }),
  ].map((p) => p.info());

  return (
    <div>
      <h1>LLM Executions</h1>
      <div className="panel">
        <h3>Providers &amp; cost classes</h3>
        <table>
          <thead><tr><th>Provider</th><th>Status</th><th>Cost class</th><th>Notes</th></tr></thead>
          <tbody>
            {providers.map((p) => (
              <tr key={p.name}>
                <td>{p.name}</td>
                <td><span className={`badge ${p.status === "READY" ? "ok" : p.status === "ERROR" ? "err" : "warn"}`}>{p.status}</span></td>
                <td><span className="badge">{p.costClass}</span></td>
                <td style={{ color: "var(--muted)" }}>{p.statusReason}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ color: "var(--muted)", fontSize: 13 }}>
          Zero-cost-first: the local SDK session is preferred; Ollama is a local fallback. API keys
          live only in environment variables and never reach the browser.
        </p>
      </div>
      <div className="panel">
        <h3>Usage</h3>
        <table>
          <tbody>
            <tr><th>Total executions</th><td>{summary.total} ({summary.successful} ok · {summary.failed} failed · {summary.todayCount} today)</td></tr>
            <tr><th>By task type</th><td>{Object.entries(summary.byTask).map(([k, v]) => `${k}: ${v}`).join(" · ") || "none"}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h3>Execution log</h3>
        {executions.length === 0 ? (
          <div className="empty">No LLM executions recorded yet.</div>
        ) : (
          <table>
            <thead><tr><th>When</th><th>Task</th><th>Prompt version</th><th>Provider · Model</th><th>Duration</th><th>Success</th><th>Error</th></tr></thead>
            <tbody>
              {executions.map((e) => (
                <tr key={e.id}>
                  <td>{new Date(e.createdAt).toLocaleString()}</td>
                  <td><code>{e.taskType}</code></td>
                  <td><code>{e.promptVersion}</code></td>
                  <td>{e.provider} · {e.model}</td>
                  <td>{e.durationMs !== null ? `${e.durationMs}ms` : "—"}</td>
                  <td><span className={`badge ${e.success ? "ok" : "err"}`}>{e.success ? "ok" : "failed"}</span></td>
                  <td style={{ color: "var(--err)", maxWidth: 260, fontSize: 12 }}>{e.error ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
