import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function AgentPage() {
  const counts = getRepos().tasks.countByState();
  return (
    <div>
      <h1>Agent</h1>
      <div className="panel">
        <h3>Worker</h3>
        <div className="empty">
          Worker status is reported by the agent process (<code>npm run agent</code>). If it is not
          running, tasks remain PENDING and are picked up when it starts — no work is lost.
        </div>
      </div>
      <div className="panel">
        <h3>Task states</h3>
        {Object.keys(counts).length === 0 ? (
          <div className="empty">No tasks recorded.</div>
        ) : (
          <table>
            <thead><tr><th>State</th><th>Count</th></tr></thead>
            <tbody>{Object.entries(counts).map(([s, n]) => <tr key={s}><td>{s}</td><td>{n}</td></tr>)}</tbody>
          </table>
        )}
      </div>
      <div className="panel">
        <h3>Autonomy level</h3>
        <p>Current level: <strong>LEVEL 2</strong> (AI recommendation, human approval). Autonomous
        actions are enabled per category in Settings in Phase 8+.</p>
      </div>
    </div>
  );
}
