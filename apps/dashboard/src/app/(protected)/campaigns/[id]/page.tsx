import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepos } from "@/lib/repos";
import { CONTENT_MODE_LABELS, type ContentMode } from "@amolos/content";
import CampaignActions from "./campaign-actions";

async function ResearchStrip({ campaignId }: { campaignId: string }) {
  const repos = getRepos();
  const report = repos.research.getByCampaignId(campaignId);
  if (!report) return null;
  return (
    <div className="panel">
      <h3>
        Research <span className={`badge ${report.researchStatus === "COMPLETED" ? "ok" : "warn"}`}>{report.researchStatus}</span>
        <span className="badge" style={{ marginLeft: 8 }}>confidence {report.confidence}%</span>
        {report.recommendedMode && <span className="badge" style={{ marginLeft: 8 }}>recommends: {report.recommendedMode}</span>}
        <Link href={`/campaigns/${campaignId}/research`} style={{ marginLeft: 10, fontSize: 13 }}>full report →</Link>
      </h3>
      <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
        {(JSON.parse(report.observations) as string[]).slice(0, 2).join(" ")}
        {(JSON.parse(report.unknowns) as string[]).length > 0 ? ` Unknowns: ${(JSON.parse(report.unknowns) as string[]).length}.` : ""}
      </p>
    </div>
  );
}

export const dynamic = "force-dynamic";

const EVIDENCE_CLASS: Record<string, string> = {
  OBSERVED: "ok",
  INFERRED: "warn",
  UNKNOWN: "",
};

function tri(v: boolean | null): { label: string; cls: string } {
  if (v === true) return { label: "YES", cls: "ok" };
  if (v === false) return { label: "NO", cls: "err" };
  return { label: "UNKNOWN", cls: "" };
}

function ScoreBar({ label, value, invert }: { label: string; value: number | null; invert?: boolean }) {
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
  const events = repos.events.listEventsForCampaign(campaign.id);
  const rules = repos.intelligence.getRules(id);
  const score = repos.intelligence.getLatestScore(id);
  const decisions = repos.intelligence.getDecisions(id);
  const latestDecision = decisions[0];

  // Phase 3 intelligence.
  const reqRow = repos.requirements.getByCampaignId(id);
  const evidence = repos.requirements.getEvidence(id);
  const planRow = repos.executionPlans.getByCampaignId(id);
  const strategy = repos.content.getLatestStrategy(id);

  const req = reqRow
    ? (JSON.parse(reqRow.requirements) as {
        newContentRequired: boolean | null;
        originalContentRequired: boolean | null;
        aiAllowed: boolean | null;
        aiRequired: boolean | null;
        providedAssetsRequired: boolean | null;
        editingAllowed: boolean | null;
        editingRequired: boolean | null;
        repostingAllowed: boolean | null;
        platforms: string[];
        requiredHashtags: string[];
        requiredMentions: string[];
        forbiddenContent: string[];
        frequency: string | null;
        unknownRequirements: string[];
      })
    : null;
  const conflicts = reqRow ? (JSON.parse(reqRow.conflicts) as Array<{ description: string; severity: string; conflictingRules: string[]; possibleInterpretations: string[]; recommendedAction: string }>) : [];
  const plan = planRow
    ? {
        workflow: JSON.parse(planRow.workflow) as string[],
        requiredAssets: JSON.parse(planRow.requiredAssets) as Array<{ type: string; description: string; source: string | null; optional: boolean }>,
        humanActions: JSON.parse(planRow.humanActions) as string[],
        unknowns: JSON.parse(planRow.unknowns) as string[],
        complianceRequirements: JSON.parse(planRow.complianceRequirements) as string[],
        submissionPlan: JSON.parse(planRow.submissionPlan) as string[],
      }
    : null;

  return (
    <div>
      <h1>{campaign.name} <Link href={`/campaigns/${id}/research`} className="badge">Research →</Link></h1>

      <div className="panel">
        <table>
          <tbody>
            <tr><th>Source</th><td>{campaign.source}{campaign.sourceUrl ? <> · <a href={campaign.sourceUrl} target="_blank" rel="noreferrer">open source page</a></> : null}</td></tr>
            <tr><th>Status</th><td><span className="badge">{campaign.status}</span></td></tr>
            <tr><th>Platforms</th><td>{(JSON.parse(campaign.platforms) as string[]).join(", ") || "—"}</td></tr>
            <tr><th>CPM (advertised)</th><td>{campaign.cpmAdvertised !== null ? `$${(campaign.cpmAdvertised / 100).toFixed(2)} / 1k views` : "UNKNOWN"}</td></tr>
            <tr><th>Deadline</th><td>{campaign.deadline ? new Date(campaign.deadline).toLocaleString() : "UNKNOWN"}</td></tr>
          </tbody>
        </table>
        <div style={{ marginTop: 12 }}>
          <CampaignActions campaignId={campaign.id} status={campaign.status} />
        </div>
      </div>

      <div className="panel">
        <h3>Agent decision</h3>
        {latestDecision ? (
          <div>
            <span className={`badge ${latestDecision.decision === "JOIN" ? "ok" : latestDecision.decision === "SKIP" ? "err" : "warn"}`} style={{ fontSize: 14, padding: "4px 12px" }}>
              {latestDecision.decision}
            </span>
            <p style={{ marginTop: 10 }}>{latestDecision.reasoning}</p>
          </div>
        ) : (
          <div className="empty">No decision yet — the scoring engine records JOIN/SKIP/REVIEW once the agent processes this campaign.</div>
        )}
      </div>

      <ResearchStrip campaignId={id} />

      {reqRow && (
        <div className="panel">
          <h3>
            What this campaign requires <span className={`badge ${reqRow.humanActionRequired ? "warn" : "ok"}`} style={{ marginLeft: 8 }}>
              {CONTENT_MODE_LABELS[reqRow.contentMode as ContentMode] ?? reqRow.contentMode} · confidence {reqRow.contentModeConfidence}%
            </span>
          </h3>
          <p style={{ marginTop: 0 }}>{reqRow.contentModeReasoning}</p>
          {req && (
            <table>
              <thead><tr><th>Requirement</th><th>Value</th><th>Detail</th></tr></thead>
              <tbody>
                {([
                  ["New content required", req.newContentRequired],
                  ["Original content required", req.originalContentRequired],
                  ["AI allowed", req.aiAllowed],
                  ["AI required", req.aiRequired],
                  ["Provided assets required", req.providedAssetsRequired],
                  ["Editing allowed", req.editingAllowed],
                  ["Editing required", req.editingRequired],
                  ["Reposting allowed", req.repostingAllowed],
                ] as Array<[string, boolean | null]>).map(([label, v]) => {
                  const t = tri(v);
                  return (
                    <tr key={label}>
                      <td>{label}</td>
                      <td><span className={`badge ${t.cls}`}>{t.label}</span></td>
                      <td style={{ color: "var(--muted)" }}>
                        {label === "AI allowed" && v === false && "AI generation will NEVER be requested for this campaign"}
                        {label === "New content required" && v === false && "The agent will not generate content — existing/supplied material is sufficient"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {conflicts.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <h4 style={{ color: "var(--err)" }}>Rule conflicts ({conflicts.length})</h4>
              {conflicts.map((c, i) => (
                <div key={i} style={{ border: "1px solid var(--err)", borderRadius: 8, padding: 12, marginBottom: 8 }}>
                  <span className="badge err">{c.severity}</span> {c.description}
                  <div style={{ color: "var(--muted)", marginTop: 6, fontSize: 13 }}>
                    Contradicting rules: <code>{c.conflictingRules.join("</code> vs <code>")}</code>
                  </div>
                  <div style={{ marginTop: 6, fontSize: 13 }}>
                    <strong>Possible interpretations:</strong>
                    <ul style={{ margin: "4px 0", paddingLeft: 20 }}>
                      {c.possibleInterpretations.map((p, j) => <li key={j}>{p}</li>)}
                    </ul>
                    <strong>Recommended action:</strong> {c.recommendedAction}
                  </div>
                </div>
              ))}
            </div>
          )}
          {req && req.unknownRequirements.length > 0 && (
            <p style={{ color: "var(--muted)", fontSize: 13 }}>
              Unknown requirement dimensions (never guessed): {req.unknownRequirements.join(", ")}
            </p>
          )}
        </div>
      )}

      {evidence.length > 0 && (
        <div className="panel">
          <h3>Requirement evidence ({evidence.length})</h3>
          <table>
            <thead><tr><th>Field</th><th>Value</th><th>Evidence</th><th>Source text</th></tr></thead>
            <tbody>
              {evidence.map((e) => (
                <tr key={e.id}>
                  <td><code>{e.field}</code></td>
                  <td>{e.value}</td>
                  <td><span className={`badge ${EVIDENCE_CLASS[e.classification] ?? ""}`}>{e.classification}</span></td>
                  <td style={{ color: "var(--muted)", maxWidth: 340 }}>
                    {e.sourceText ? <>&ldquo;{e.sourceText}&rdquo; <em style={{ display: "block", fontSize: 12 }}>({e.sourceReference})</em></> : <em>({e.sourceReference})</em>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {planRow && plan && (
        <div className="panel">
          <h3>
            Execution plan <span className={`badge ${planRow.status === "ACTIVE" ? "ok" : "warn"}`} style={{ marginLeft: 8 }}>{planRow.status}</span>
            {planRow.generationRequired && <span className="badge warn" style={{ marginLeft: 8 }}>generation required · {planRow.generationProviderStatus}</span>}
            {!planRow.generationRequired && planRow.strategyRequired && <span className="badge" style={{ marginLeft: 8 }}>strategy required</span>}
          </h3>
          <p style={{ color: "var(--muted)", marginTop: 0 }}>{planRow.reasoning}</p>
          <p style={{ fontSize: 13 }}>
            <strong>Workflow:</strong> {plan.workflow.join(" → ")}
          </p>
          {plan.requiredAssets.length > 0 && (
            <table>
              <thead><tr><th>Required assets</th><th>Type</th><th>Source</th></tr></thead>
              <tbody>
                {plan.requiredAssets.map((a, i) => (
                  <tr key={i}>
                    <td>{a.description}</td>
                    <td><span className={`badge ${a.type === "AI_GENERATED" ? "warn" : a.type === "CAMPAIGN_PROVIDED" ? "ok" : ""}`}>{a.type}</span></td>
                    <td style={{ color: "var(--muted)" }}>{a.source ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {plan.complianceRequirements.length > 0 && (
            <p style={{ fontSize: 13 }}><strong>Compliance requirements:</strong> {plan.complianceRequirements.join(" · ")}</p>
          )}
          {plan.submissionPlan.length > 0 && (
            <p style={{ fontSize: 13 }}><strong>Submission:</strong> {plan.submissionPlan.join(" · ")}</p>
          )}
          {plan.humanActions.length > 0 && (
            <div>
              <h4>Human actions required</h4>
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {plan.humanActions.map((h, i) => <li key={i}>{h}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      {strategy && (
        <div className="panel">
          <h3>
            Content strategy <span className={`badge ${strategy.status === "DRAFT" ? "ok" : "warn"}`} style={{ marginLeft: 8 }}>{strategy.status}</span>
            {strategy.complianceStatus !== "PENDING" && (
              <span className={`badge ${strategy.complianceStatus === "PASS" ? "ok" : strategy.complianceStatus === "FAIL" ? "err" : "warn"}`} style={{ marginLeft: 8 }}>
                compliance {strategy.complianceStatus}
              </span>
            )}
            {strategy.qualityScore !== null && <span className="badge" style={{ marginLeft: 8 }}>quality {strategy.qualityScore}/100</span>}
          </h3>
          {strategy.status === "DRAFT" ? (
            <div>
              <table>
                <tbody>
                  <tr><th>Objective</th><td>{strategy.objective}</td></tr>
                  <tr><th>Audience</th><td>{strategy.audience}</td></tr>
                  <tr><th>Concept</th><td>{strategy.concept}</td></tr>
                  <tr><th>Hook</th><td><strong>{strategy.hook}</strong></td></tr>
                  <tr><th>Format</th><td>{strategy.format}{strategy.durationSeconds ? ` · ${strategy.durationSeconds}s` : ""}</td></tr>
                  <tr><th>Caption</th><td>{strategy.caption}</td></tr>
                  <tr><th>Hashtags</th><td>{(JSON.parse(strategy.hashtags) as string[]).join(" ") || "—"}</td></tr>
                  {strategy.videoPrompt && <tr><th>AI video prompt</th><td><code>{strategy.videoPrompt}</code></td></tr>}
                  {strategy.imagePrompt && <tr><th>AI image prompt</th><td><code>{strategy.imagePrompt}</code></td></tr>}
                  <tr><th>Posting recommendation</th><td>{strategy.postingRecommendation}</td></tr>
                  <tr><th>Generated by</th><td>{strategy.provider} · {strategy.model} · {strategy.promptVersion} · {strategy.attempts} attempt(s)</td></tr>
                </tbody>
              </table>
              {strategy.script && (
                <details style={{ marginTop: 10 }}>
                  <summary style={{ cursor: "pointer", color: "var(--muted)" }}>Script</summary>
                  <p style={{ whiteSpace: "pre-wrap" }}>{strategy.script}</p>
                </details>
              )}
              {strategy.complianceSummary && <p style={{ color: "var(--muted)", fontSize: 13 }}>{strategy.complianceSummary}</p>}
              {strategy.qualityReasoning && <p style={{ color: "var(--muted)", fontSize: 13 }}>{strategy.qualityReasoning}</p>}
            </div>
          ) : (
            <div>
              <p>{strategy.reasoning}</p>
              <p style={{ color: "var(--muted)", fontSize: 13 }}>
                Strategy is pending: status {strategy.status}. Nothing is fabricated — the deterministic
                execution plan above remains authoritative.
              </p>
            </div>
          )}
        </div>
      )}

      {score && (
        <div className="panel">
          <h3>Scores {score.confidence !== null && <span className="badge" style={{ marginLeft: 8 }}>confidence {score.confidence}%</span>}</h3>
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
        </div>
      )}

      <div className="panel">
        <h3>Extracted rules <span className="badge" style={{ marginLeft: 8 }}>{rules.length}</span></h3>
        {rules.length === 0 ? (
          <div className="empty">No rules extracted yet.</div>
        ) : (
          <table>
            <thead><tr><th>Rule</th><th>Value</th><th>Evidence</th></tr></thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td><code>{r.ruleKey}</code></td>
                  <td>{r.value}</td>
                  <td><span className={`badge ${EVIDENCE_CLASS[r.evidence] ?? ""}`}>{r.evidence}</span></td>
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
        <h3>Workflow trace ({events.length} events across all correlations)</h3>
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
