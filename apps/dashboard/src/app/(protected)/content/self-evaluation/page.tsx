import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const DECISION_CLASS: Record<string, string> = {
  PASS: "ok",
  REVISE: "warn",
  REGENERATE: "err",
  HUMAN_ACTION_REQUIRED: "warn",
};

export default async function SelfEvaluationPage() {
  const repos = getRepos();
  const evaluations = repos.selfEvaluations.listRecent(100);
  const assets = new Map(repos.content.listAssets(200).map((a) => [a.id, a]));
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));

  return (
    <div>
      <h1>Self-Evaluation <Link href="/content" className="badge">← Content</Link></h1>
      <p style={{ color: "var(--muted)" }}>
        Mandatory pre-publication inspection: technical + vision analysis + compliance.
        FAILED content is revised/regenerated (max 3 attempts) — never auto-published.
      </p>
      {evaluations.length === 0 ? (
        <div className="empty">No self-evaluations yet. They run when generated assets are registered.</div>
      ) : (
        evaluations.map((e) => {
          const issues = JSON.parse(e.issues) as Array<{ severity: string; dimension: string; issue: string; recommendation: string }>;
          const asset = assets.get(e.assetId ?? "");
          return (
            <div className="panel" key={e.id}>
              <h3>
                <span className={`badge ${DECISION_CLASS[e.decision] ?? ""}`}>{e.decision}</span>{" "}
                {asset ? <code>{asset.sourceType}</code> : "content"}{" "}
                {e.campaignId ? <Link href={`/campaigns/${e.campaignId}`}>{campaigns.get(e.campaignId) ?? "campaign"}</Link> : null}{" "}
                <span className="badge" style={{ marginLeft: 6 }}>overall {e.overallScore ?? "?"}/100</span>
                <span className="badge" style={{ marginLeft: 6 }}>compliance {e.complianceStatus}</span>
                <span className="badge" style={{ marginLeft: 6 }}>attempt {e.attempt}</span>
              </h3>
              <table>
                <tbody>
                  <tr>
                    <th>Scores</th>
                    <td style={{ fontSize: 13 }}>
                      technical {e.technicalScore ?? "?"} · visual {e.visualScore ?? "?"} · audio {e.audioScore ?? "?"} · hook {e.hookScore ?? "?"} ·
                      campaign-fit {e.campaignFitScore ?? "?"} · platform-fit {e.platformFitScore ?? "?"} · brand-fit {e.brandFitScore ?? "?"} ·
                      compliance {e.complianceScore ?? "?"} (null = UNKNOWN, never guessed)
                    </td>
                  </tr>
                  {issues.length > 0 && (
                    <tr>
                      <th>Issues</th>
                      <td>
                        <ul style={{ margin: 0, paddingLeft: 18 }}>
                          {issues.map((i, idx) => (
                            <li key={idx}>
                              <span className={`badge ${i.severity === "high" ? "err" : "warn"}`}>{i.severity}</span>{" "}
                              <strong>{i.dimension}:</strong> {i.issue} — <em>{i.recommendation}</em>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  )}
                  {asset && (
                    <tr>
                      <th>Asset</th>
                      <td style={{ fontSize: 12 }}>
                        checksum <code>{(asset.checksum ?? "").slice(0, 16)}…</code>
                        {asset.perceptualHash ? <> · dHash <code>{asset.perceptualHash}</code></> : null}
                        {asset.assetPath ? <> · path <code>{asset.assetPath}</code></> : null}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          );
        })
      )}
    </div>
  );
}
