import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/** Task-intelligence view (Phase 5 addendum): open-ended campaign tasks. */
export default async function TasksPage() {
  const repos = getRepos();
  const tasks = repos.tasks.listRecent(100);
  const campaignTasks = repos.campaignTasks.listRecent(100);
  const plans = repos.toolchainPlans.listRecent(50);
  const planByTask = new Map(plans.map((p) => [p.taskId, p]));

  return (
    <div>
      <h1>Agent tasks</h1>
      <section style={{ marginBottom: 32 }}>
        <h2>Task intelligence (open-ended campaign tasks)</h2>
        <p className="muted" style={{ maxWidth: 720 }}>
          Each campaign is compiled into a structured task: WHAT the campaign wants, the required
          capabilities, and the dynamically selected toolchain (zero-cost-first). Unknowns stay
          UNKNOWN — never guessed.
        </p>
        {campaignTasks.length === 0 ? (
          <div className="empty">No compiled tasks yet. Task intelligence runs after requirement compilation.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Task type</th>
                <th>Campaign</th>
                <th>Confidence</th>
                <th>Required capabilities</th>
                <th>Prohibited</th>
                <th>Toolchain</th>
                <th>Status</th>
                <th>Human action</th>
              </tr>
            </thead>
            <tbody>
              {campaignTasks.map((t) => {
                const plan = planByTask.get(t.id);
                const caps = JSON.parse(t.requiredCapabilities) as string[];
                const prohibited = JSON.parse(t.prohibitedCapabilities) as string[];
                const selections = plan ? (JSON.parse(plan.selections) as Array<{ tools?: Array<{ tool?: { id?: string } }>; status?: string; capabilityGroup?: string }>) : [];
                return (
                  <tr key={t.id}>
                    <td>
                      <strong>{t.taskType}</strong>
                      <div className="muted" style={{ fontSize: 12 }}>{t.reasoning.slice(0, 140)}</div>
                    </td>
                    <td style={{ fontFamily: "monospace", fontSize: 12 }}>{t.campaignId.slice(0, 8)}</td>
                    <td>{t.confidence}%</td>
                    <td style={{ maxWidth: 220, fontSize: 12 }}>{caps.join(", ") || "—"}</td>
                    <td style={{ maxWidth: 140, fontSize: 12, color: prohibited.length > 0 ? "#c62828" : undefined }}>
                      {prohibited.length > 0 ? prohibited.join(", ") : "—"}
                    </td>
                    <td style={{ maxWidth: 240, fontSize: 12 }}>
                      {plan ? (
                        <>
                          <span className={`badge ${plan.status === "READY" ? "ok" : plan.status === "REQUIRES_CREDENTIALS" ? "" : "err"}`}>{plan.status}</span>
                          <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                            {selections.map((s) => `${s.capabilityGroup}: ${(s.tools ?? []).map((x) => x.tool?.id).join(" + ")}`).join(" | ")}
                          </div>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td><span className={`badge ${t.status === "DONE" || t.status === "TOOLCHAIN_SELECTED" ? "ok" : t.status === "BLOCKED" ? "err" : ""}`}>{t.status}</span></td>
                    <td style={{ fontSize: 12 }}>{t.humanActionRequired ? t.humanActionReason ?? "required" : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Worker job queue</h2>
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
      </section>
    </div>
  );
}
