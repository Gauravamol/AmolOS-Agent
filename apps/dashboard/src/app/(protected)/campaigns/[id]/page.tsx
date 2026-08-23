import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function CampaignDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const repos = getRepos();
  const campaign = repos.campaigns.getById(id);
  if (!campaign) notFound();
  const history = repos.campaigns.getHistory(id);
  const events = repos.events.listEvents(campaign.correlationId);

  return (
    <div>
      <h1>{campaign.name}</h1>
      <div className="panel">
        <table>
          <tbody>
            <tr><th>Source</th><td>{campaign.source}{campaign.sourceUrl ? <> · <a href={campaign.sourceUrl} target="_blank" rel="noreferrer">open source page</a></> : null}</td></tr>
            <tr><th>Status</th><td><span className="badge">{campaign.status}</span></td></tr>
            <tr><th>Platforms</th><td>{(JSON.parse(campaign.platforms) as string[]).join(", ") || "—"}</td></tr>
            <tr><th>Reward model</th><td>{campaign.rewardModel ?? "UNKNOWN"}</td></tr>
            <tr><th>CPM (advertised)</th><td>{campaign.cpmAdvertised ?? "UNKNOWN"}</td></tr>
            <tr><th>Deadline</th><td>{campaign.deadline ? new Date(campaign.deadline).toLocaleString() : "UNKNOWN"}</td></tr>
          </tbody>
        </table>
        {campaign.status === "ANALYZING" && (
          <p style={{ color: "var(--muted)" }}>
            This campaign is normalized and waiting for the intelligence engines (trust, economic,
            effort, risk) — these ship in Phase 2. No scores are shown because none have been computed.
          </p>
        )}
      </div>

      <div className="panel">
        <h3>Lifecycle history</h3>
        <table>
          <thead><tr><th>When</th><th>From</th><th>To</th><th>Reason</th><th>Actor</th></tr></thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.id}>
                <td>{new Date(h.createdAt).toLocaleString()}</td>
                <td>{h.fromState ?? "—"}</td>
                <td>{h.toState}</td>
                <td>{h.transitionReason}</td>
                <td>{h.actor}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h3>Workflow trace (correlation {campaign.correlationId.slice(0, 8)}…)</h3>
        {events.length === 0 ? (
          <div className="empty">No events recorded for this workflow yet.</div>
        ) : (
          <ul style={{ maxHeight: 300, overflowY: "auto" }}>
            {events.map((e) => (
              <li key={e.id} style={{ marginBottom: 4 }}>
                <span className="badge">{e.eventType}</span>{" "}
                <span style={{ color: "var(--muted)" }}>{new Date(e.createdAt).toLocaleTimeString()}</span>{" "}
                {e.payload !== "{}" ? <code>{e.payload}</code> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p><Link href="/campaigns">← All campaigns</Link></p>
    </div>
  );
}
