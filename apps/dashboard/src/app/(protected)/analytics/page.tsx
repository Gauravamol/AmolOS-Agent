import Link from "next/link";
import { getRepos } from "@/lib/repos";
import { YouTubeAnalyticsAdapter, InstagramAnalyticsAdapter, normalizeMetric } from "@amolos/integrations";
import { loadEnv } from "@amolos/config";

export const dynamic = "force-dynamic";

export default async function AnalyticsPage() {
  const repos = getRepos();
  const env = loadEnv();
  const adapters = [
    new YouTubeAnalyticsAdapter({ accessToken: env.YOUTUBE_ACCESS_TOKEN || undefined }),
    new InstagramAnalyticsAdapter({ accessToken: env.INSTAGRAM_ACCESS_TOKEN || undefined, igUserId: env.INSTAGRAM_USER_ID }),
  ];
  const snapshots = repos.analytics.listRecent(100);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));

  return (
    <div>
      <h1>Analytics</h1>
      <div className="panel">
        <h3>Platform analytics capabilities</h3>
        <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 0 }}>
          Metrics are NEVER compared as raw numbers across platforms — YouTube views
          ≠ Instagram reach. Normalized metrics preserve platform-specific semantics.
        </p>
        {adapters.map((adapter) => (
          <div key={adapter.platform} style={{ marginBottom: 16 }}>
            <h4 style={{ margin: "8px 0" }}>{adapter.platform}</h4>
            <table>
              <thead><tr><th>Capability</th><th>Status</th><th>Reason</th></tr></thead>
              <tbody>
                {adapter.capabilities().map((c) => (
                  <tr key={c.capability}>
                    <td><code>{c.capability}</code></td>
                    <td><span className={`badge ${c.status === "SUPPORTED" ? "ok" : c.status === "UNSUPPORTED" ? "err" : "warn"}`}>{c.status}</span></td>
                    <td style={{ color: "var(--muted)", fontSize: 13 }}>{c.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>

      <div className="panel">
        <h3>Snapshots ({snapshots.length})</h3>
        <p style={{ color: "var(--muted)", fontSize: 13 }}>
          Append-only; historical data is immutable. Empty snapshots are
          INSUFFICIENT_DATA — never fabricated.
        </p>
        {snapshots.length === 0 ? (
          <div className="empty">No snapshots captured yet.</div>
        ) : (
          snapshots.map((snap) => {
            const metrics = JSON.parse(snap.metrics) as Array<{ platform: string; metric: string; value: number; timestamp: string; source: string; confidence: number; correlationId: string }>;
            const normalized = metrics.map((m) => normalizeMetric(m));
            return (
              <div key={snap.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 12, marginBottom: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>
                    <span className="badge">{snap.platform}</span> ·{" "}
                    <span className="badge">{snap.ageLabel}</span>{" "}
                    {snap.campaignId ? <Link href={`/campaigns/${snap.campaignId}`}>{campaigns.get(snap.campaignId) ?? "campaign"}</Link> : null}
                  </span>
                  <span style={{ color: "var(--muted)", fontSize: 12 }}>{new Date(snap.capturedAt).toLocaleString()}</span>
                </div>
                {metrics.length === 0 ? (
                  <p style={{ color: "var(--muted)", fontSize: 13, margin: "6px 0 0" }}>{snap.notes ?? "INSUFFICIENT_DATA"}</p>
                ) : (
                  <table style={{ marginTop: 8 }}>
                    <thead><tr><th>Metric</th><th>Value</th><th>Category</th><th>Semantic</th><th>Cross-platform comparable?</th></tr></thead>
                    <tbody>
                      {normalized.map((n, i) => (
                        <tr key={i}>
                          <td><code>{n.platformSpecificMetric}</code></td>
                          <td>{n.value}</td>
                          <td><span className="badge">{n.category}</span></td>
                          <td style={{ color: "var(--muted)", fontSize: 13 }}>{n.semantic}</td>
                          <td>{n.crossPlatformComparable ? <span className="badge ok">yes</span> : <span className="badge">no</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
