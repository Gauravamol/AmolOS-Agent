import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const EVIDENCE_CLASS: Record<string, string> = {
  OBSERVED: "ok",
  INFERRED: "warn",
  UNKNOWN: "",
};

function ScoreBar({ label, value, invert }: { label: string; value: number | null; invert?: boolean }) {
  // For effort/risk a lower number is better; invert the bar colouring.
  const good = value === null ? null : invert ? 100 - value : value;
  const color = good === null ? "var(--muted)" : good >= 70 ? "var(--ok)" : good >= 40 ? "var(--warn)" : "var(--err)";
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
        <span>{label}</span>
        <span style={{ color }}>{value === null ? "UNKNOWN" : `${value}/100`}</span>
      </div>
      <div style={{ height: 6, background: "#1f2330", borderRadius: 3, marginTop: 4 }}>
        <div style={{ width: `${value ?? 0}%`, height: "100%", borderRadius: 3, background: color }} />
      </div>
    </div>
  );
}

export default async function CampaignDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const repos = getRepos();
  const campaign = repos.campaigns.getById(id);
  if (!campaign) notFound();
  const history = repos.campaigns.getHistory(id);
  const events = repos.events.listEvents(campaign.correlationId);
  const rules = repos.intelligence.getRules(id);
  const score = repos.intelligence.getLatestScore(id);
  const decisions = repos.intelligence.getDecisions(id);
  const latestDecision = decisions[0];
  const observed = rules.filter((r) => r.evidence === "OBSERVED").length;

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
            <tr><th>CPM (advertised)</th><td>{campaign.cpmAdvertised !== null ? `$${(campaign.cpmAdvertised / 100).toFixed(2)} / 1k views` : "UNKNOWN"}</td></tr>
            <tr><th>Deadline</th><td>{campaign.deadline ? new Date(campaign.deadline).toLocaleString() : "UNKNOWN"}</td></tr>
          </tbody>
        </table>
        {campaign.description && (
          <p style={{ color: "var(--muted)", marginTop: 12, whiteSpace: "pre-wrap" }}>{campaign.description}</p>
        )}
        {campaign.requirements && (
          <p style={{ color: "var(--muted)", whiteSpace: "pre-wrap" }}><strong style={{ color: "var(--text)" }}>Requirements:</strong> {campaign.requirements}</p>
        )}
      </div>

      <div className="panel">
        <h3>Agent decision</h3>
        {latestDecision ? (
          <div>
            <span
              className={`badge ${latestDecision.decision === "JOIN" ? "ok" : latestDecision.decision === "SKIP" ? "err" : "warn"}`}
              style={{ fontSize: 14, padding: "4px 12px" }}
            >
              {latestDecision.decision}
            </span>
            <span style={{ color: "var(--muted)", marginLeft: 10, fontSize: 13 }}>
              {new Date(latestDecision.createdAt).toLocaleString()}
            </span>
            <p style={{ marginTop: 10 }}>{latestDecision.reasoning}</p>
            {decisions.length > 1 && (
              <p style={{ color: "var(--muted)", fontSize: 13 }}>
                {decisions.length - 1} earlier decision(s) recorded (re-analyses append, never overwrite).
              </p>
            )}
          </div>
        ) : (
          <div className="empty">
            No decision yet. The scoring engine records a JOIN/SKIP/REVIEW decision once the agent
            processes this campaign.
          </div>
        )}
      </div>

      <div className="panel">
        <h3>Scores {score && score.confidence !== null && <span className="badge" style={{ marginLeft: 8 }}>confidence {score.confidence}%</span>}</h3>
        {score ? (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 20 }}>
              <div>
                <ScoreBar label="Trust" value={score.trustScore} />
                <ScoreBar label="Economic" value={score.economicScore} />
                <ScoreBar label="Audience fit" value={score.audienceFitScore} />
              </div>
              <div>
                <ScoreBar label="Effort (higher = more work)" value={score.effortScore} invert />
                <ScoreBar label="Risk (higher = riskier)" value={score.riskScore} invert />
                <ScoreBar label="Total (higher = better)" value={score.totalScore} />
              </div>
            </div>
            <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 12, whiteSpace: "pre-wrap" }}>{score.reasoning}</p>
            <p style={{ color: "var(--muted)", fontSize: 12 }}>
              Scored {new Date(score.createdAt).toLocaleString()} · trust/economic/effort/risk are independent
              engines; audience fit stays UNKNOWN until platform accounts are connected.
            </p>
          </>
        ) : (
          <div className="empty">
            No scores yet. Scores are computed by the trust, economic, effort and risk engines when the
            agent analyzes this campaign — no score is ever fabricated.
          </div>
        )}
      </div>

      <div className="panel">
        <h3>Extracted rules <span className="badge" style={{ marginLeft: 8 }}>{rules.length} · {observed} observed</span></h3>
        {rules.length === 0 ? (
          <div className="empty">
            No rules extracted yet. The rule extractor runs on description, requirements and reward text.
          </div>
        ) : (
          <table>
            <thead><tr><th>Rule</th><th>Value</th><th>Evidence</th><th>Source</th></tr></thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td><code>{r.ruleKey}</code></td>
                  <td>{r.value}</td>
                  <td><span className={`badge ${EVIDENCE_CLASS[r.evidence] ?? ""}`}>{r.evidence}</span></td>
                  <td style={{ color: "var(--muted)", maxWidth: 320 }}>{r.sourceReference ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
