import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const STATUS_CLASS: Record<string, string> = {
  PUBLISHED: "ok",
  PUBLISH_FAILED: "err",
  PUBLISHING: "warn",
  PUBLISH_RETRY_WAIT: "warn",
};

export default async function PublishingPage() {
  const repos = getRepos();
  const posts = repos.platformPosts.list(100);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));

  return (
    <div>
      <h1>Publishing</h1>
      <p style={{ color: "var(--muted)" }}>
        Official platform APIs only (YouTube Data API v3, Instagram Graph API).
        Every publish is idempotent, audit-logged, and verified. No browser
        automation is used to bypass platform restrictions.
      </p>
      {posts.length === 0 ? (
        <div className="empty">
          No published posts yet. Posts appear when content passes self-evaluation
          and credentials are configured (YOUTUBE_ACCESS_TOKEN / INSTAGRAM_ACCESS_TOKEN).
        </div>
      ) : (
        <table>
          <thead><tr><th>Platform</th><th>Campaign</th><th>Content</th><th>Status</th><th>Platform ID</th><th>URL</th><th>Verification</th><th>Published</th></tr></thead>
          <tbody>
            {posts.map((p) => (
              <tr key={p.id}>
                <td><span className="badge">{p.platform}</span></td>
                <td>{p.campaignId ? <Link href={`/campaigns/${p.campaignId}`}>{campaigns.get(p.campaignId) ?? "campaign"}</Link> : "—"}</td>
                <td><code>{p.contentId.slice(0, 12)}…</code></td>
                <td><span className={`badge ${STATUS_CLASS[p.status] ?? ""}`}>{p.status}</span></td>
                <td style={{ fontFamily: "monospace", fontSize: 12 }}>{p.platformPostId === "pending" ? "—" : p.platformPostId.slice(0, 20)}</td>
                <td>{p.url ? <a href={p.url} target="_blank" rel="noreferrer">open ↗</a> : "—"}</td>
                <td><span className={`badge ${p.verificationStatus === "VERIFIED" ? "ok" : p.verificationStatus ? "warn" : ""}`}>{p.verificationStatus ?? "—"}</span></td>
                <td style={{ color: "var(--muted)", fontSize: 12 }}>{p.publishedAt ? new Date(p.publishedAt).toLocaleString() : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
