import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepos } from "@/lib/repos";
import { loadEnv } from "@amolos/config";
import { CONTENT_MODE_LABELS, type ContentMode } from "@amolos/content";

export const dynamic = "force-dynamic";

interface ResourceItem {
  resourceId: string;
  resourceType: string;
  title: string;
  description: string | null;
  sourceUrl: string | null;
  accessStatus: string;
  provenance: string;
  mimeType: string | null;
}

interface ExampleItem {
  creatorExampleId: string;
  source: string;
  platform: string | null;
  contentReference: string | null;
  contentType: string;
  analysisStatus: string;
  observedMetadata: Record<string, unknown>;
}

interface PatternItem {
  pattern: string;
  evidenceCount: number;
  sourceCount: number;
  confidence: number;
  classification: string;
  recommendation: string;
}

interface SourceItem {
  name: string;
  status: string;
  note: string;
}

interface InferenceItem {
  classification: string;
  statement: string;
  evidence: string;
  confidence: number;
}

const EVIDENCE_CLASS: Record<string, string> = {
  OBSERVED: "ok",
  INFERRED: "warn",
  UNKNOWN: "",
};

const ACCESS_CLASS: Record<string, string> = {
  ACCESSIBLE: "ok",
  SUPPORTED: "ok",
  NOT_CHECKED: "warn",
  REQUIRES_CREDENTIALS: "warn",
  UNSUPPORTED: "",
  RESOURCE_UNAVAILABLE: "",
};

export default async function CampaignResearchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const repos = getRepos();
  const campaign = repos.campaigns.getById(id);
  if (!campaign) notFound();

  const report = repos.research.getByCampaignId(id);
  const env = loadEnv();

  return (
    <div>
      <h1>Research: {campaign.name}</h1>
      <p><Link href={`/campaigns/${id}`}>← Campaign detail</Link></p>

      {!report ? (
        <div className="empty">
          No research report yet. The agent researches each campaign after requirement compilation
          (resources, provided assets, accessible examples, patterns).
        </div>
      ) : (
        <>
          <div className="panel">
            <h3>
              Research status <span className={`badge ${report.researchStatus === "COMPLETED" ? "ok" : "warn"}`}>{report.researchStatus}</span>
              <span className="badge" style={{ marginLeft: 8 }}>confidence {report.confidence}%</span>
              {report.estimatedEffort && (
                <span className="badge" style={{ marginLeft: 8 }}>
                  effort: {JSON.parse(report.estimatedEffort).effort}
                </span>
              )}
            </h3>
            <table>
              <tbody>
                <tr><th>Recommended mode</th><td><strong>{report.recommendedMode ? (CONTENT_MODE_LABELS[report.recommendedMode as ContentMode] ?? report.recommendedMode) : "—"}</strong></td></tr>
                <tr><th>Why</th><td>{report.recommendedModeReasoning ?? "—"}</td></tr>
                <tr><th>Mode confidence delta</th><td>{report.modeConfidenceDelta > 0 ? `+${report.modeConfidenceDelta}` : report.modeConfidenceDelta} (research evidence vs rule-derived confidence)</td></tr>
                <tr><th>Research confidence</th><td>{report.confidence}% (source/example/resource coverage)</td></tr>
                {report.estimatedEffort && (
                  <tr>
                    <th>Estimated effort</th>
                    <td>{(() => {
                      const e = JSON.parse(report.estimatedEffort) as { effort: string; confidence: number; reasoning: string };
                      return <>{e.effort} (confidence {Math.round(e.confidence * 100)}%) — {e.reasoning}</>;
                    })()}</td>
                  </tr>
                )}
              </tbody>
            </table>
            <p style={{ color: "var(--muted)", fontSize: 13 }}>
              Updated {new Date(report.updatedAt).toLocaleString()}
            </p>
          </div>

          <div className="panel">
            <h3>Rules recap</h3>
            {(JSON.parse(report.rules) as string[]).length === 0 ? (
              <div className="empty">No explicit rules extracted.</div>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 20 }}>
                {(JSON.parse(report.rules) as string[]).map((rule, i) => <li key={i}>{rule}</li>)}
              </ul>
            )}
          </div>

          <div className="panel">
            <h3>Sources &amp; capability audit</h3>
            <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 0 }}>
              Whop research capabilities are reported honestly: the verified public API
              (api.whop.com/api/v1) exposes no campaign rules/resources/examples/submissions/analytics
              endpoints — those are UNSUPPORTED and never fabricated. Credentials: {env.WHOP_API_KEY ? "configured" : "not configured"}.
            </p>
            <table>
              <thead><tr><th>Source</th><th>Status</th><th>Note</th></tr></thead>
              <tbody>
                {(JSON.parse(report.sources) as SourceItem[]).map((s, i) => (
                  <tr key={i}>
                    <td><code>{s.name}</code></td>
                    <td><span className={`badge ${ACCESS_CLASS[s.status] ?? ""}`}>{s.status}</span></td>
                    <td style={{ color: "var(--muted)" }}>{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="panel">
            <h3>Discovered resources ({(JSON.parse(report.resources) as ResourceItem[]).length})</h3>
            {(JSON.parse(report.resources) as ResourceItem[]).length === 0 ? (
              <div className="empty">No resource references found in the campaign material.</div>
            ) : (
              <table>
                <thead><tr><th>Type</th><th>Title</th><th>Source</th><th>Access</th><th>Provenance</th></tr></thead>
                <tbody>
                  {(JSON.parse(report.resources) as ResourceItem[]).map((r) => (
                    <tr key={r.resourceId}>
                      <td><span className="badge">{r.resourceType}</span></td>
                      <td>{r.sourceUrl ? <a href={r.sourceUrl} target="_blank" rel="noreferrer">{r.title}</a> : r.title}</td>
                      <td style={{ color: "var(--muted)" }}>{r.mimeType ?? "—"}</td>
                      <td><span className={`badge ${ACCESS_CLASS[r.accessStatus] ?? ""}`}>{r.accessStatus}</span></td>
                      <td style={{ color: "var(--muted)" }}>{r.provenance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="panel">
            <h3>Provided assets ({(JSON.parse(report.providedAssets) as ResourceItem[]).length})</h3>
            {(JSON.parse(report.providedAssets) as ResourceItem[]).length === 0 ? (
              <div className="empty">No downloadable campaign assets referenced. Provided-content usage is not assumed.</div>
            ) : (
              <table>
                <thead><tr><th>Asset</th><th>Type</th><th>Reference</th></tr></thead>
                <tbody>
                  {(JSON.parse(report.providedAssets) as ResourceItem[]).map((r) => (
                    <tr key={r.resourceId}>
                      <td>{r.title}</td>
                      <td><span className="badge ok">{r.resourceType}</span></td>
                      <td>{r.sourceUrl ? <a href={r.sourceUrl} target="_blank" rel="noreferrer">open</a> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="panel">
            <h3>Accessible creator examples ({(JSON.parse(report.creatorExamples) as ExampleItem[]).length})</h3>
            {(JSON.parse(report.creatorExamples) as ExampleItem[]).length === 0 ? (
              <div className="empty">
                No legitimately accessible creator examples. Platform APIs do not expose them
                (UNSUPPORTED) — none are fabricated or scraped.
              </div>
            ) : (
              <table>
                <thead><tr><th>Example</th><th>Source</th><th>Platform</th><th>Observed</th></tr></thead>
                <tbody>
                  {(JSON.parse(report.creatorExamples) as ExampleItem[]).map((e) => (
                    <tr key={e.creatorExampleId}>
                      <td>{e.contentReference ? <a href={e.contentReference} target="_blank" rel="noreferrer">{e.creatorExampleId}</a> : e.creatorExampleId}</td>
                      <td style={{ color: "var(--muted)" }}>{e.source}</td>
                      <td>{e.platform ?? "—"}</td>
                      <td><code style={{ fontSize: 11 }}>{JSON.stringify(e.observedMetadata).slice(0, 120)}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="panel">
            <h3>Observed patterns</h3>
            {(JSON.parse(report.patterns) as PatternItem[]).length === 0 ? (
              <div className="empty">No patterns — no accessible examples to analyze.</div>
            ) : (
              <table>
                <thead><tr><th>Pattern</th><th>Evidence</th><th>Confidence</th><th>Classification</th><th>Recommendation</th></tr></thead>
                <tbody>
                  {(JSON.parse(report.patterns) as PatternItem[]).map((p, i) => (
                    <tr key={i}>
                      <td>{p.pattern}</td>
                      <td>{p.evidenceCount}/{p.sourceCount}</td>
                      <td>{Math.round(p.confidence * 100)}%</td>
                      <td><span className={`badge ${EVIDENCE_CLASS[p.classification] ?? ""}`}>{p.classification}</span></td>
                      <td style={{ color: "var(--muted)" }}>{p.recommendation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="panel">
            <h3>Observations vs inferences</h3>
            <h4>Observations (directly supported)</h4>
            <ul style={{ margin: "4px 0 12px", paddingLeft: 20 }}>
              {(JSON.parse(report.observations) as string[]).map((o, i) => <li key={i}>{o}</li>)}
            </ul>
            <h4>Inferences (never represented as fact)</h4>
            {(JSON.parse(report.inferences) as InferenceItem[]).length === 0 ? (
              <p style={{ color: "var(--muted)" }}>None.</p>
            ) : (
              <ul style={{ margin: "4px 0 12px", paddingLeft: 20 }}>
                {(JSON.parse(report.inferences) as InferenceItem[]).map((inf, i) => (
                  <li key={i}>
                    <span className="badge warn">INFERRED</span> {inf.statement}{" "}
                    <em style={{ color: "var(--muted)" }}>(evidence: {inf.evidence}; confidence {Math.round(inf.confidence * 100)}%)</em>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="panel">
            <h3>Unknowns &amp; conflicts</h3>
            <h4>Unknowns</h4>
            <ul style={{ margin: "4px 0 12px", paddingLeft: 20 }}>
              {(JSON.parse(report.unknowns) as string[]).map((u, i) => <li key={i} style={{ color: "var(--muted)" }}>{u}</li>)}
            </ul>
            <h4>Conflicts</h4>
            {(JSON.parse(report.conflicts) as string[]).length === 0 ? (
              <p style={{ color: "var(--muted)" }}>None detected.</p>
            ) : (
              <ul style={{ margin: "4px 0", paddingLeft: 20 }}>
                {(JSON.parse(report.conflicts) as string[]).map((c, i) => <li key={i} style={{ color: "var(--err)" }}>{c}</li>)}
              </ul>
            )}
          </div>

          <div className="panel">
            <h3>Recommendations</h3>
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {(JSON.parse(report.recommendations) as string[]).map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
