import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function TasksPage() {
  const tasks = getRepos().tasks.listRecent(100);
  return (
    <div>
      <h1>Agent tasks</h1>
      {tasks.length === 0 ? (
        <div className="empty">No tasks yet. Start the agent worker with <code>npm run agent</code>.</div>
      ) : (
        <table>
          <thead><tr><th>Job</th><th>State</th><th>Attempts</th><th>Created</th><th>Finished</th><th>Error</th></tr></thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id}>
                <td>{t.jobType}</td>
                <td><span className={`badge ${t.state === "FAILED" ? "err" : t.state === "SUCCEEDED" ? "ok" : ""}`}>{t.state}</span></td>
                <td>{t.attempts}</td>
                <td>{new Date(t.createdAt).toLocaleString()}</td>
                <td>{t.finishedAt ? new Date(t.finishedAt).toLocaleString() : "—"}</td>
                <td className="error" style={{ maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis" }}>
                  {t.error ? (JSON.parse(t.error) as { message?: string }).message ?? "" : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
