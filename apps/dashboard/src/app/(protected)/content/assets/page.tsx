import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const SOURCE_CLASS: Record<string, string> = {
  CAMPAIGN_PROVIDED: "ok",
  AI_GENERATED: "warn",
  USER_CREATED: "ok",
  IMPORTED: "",
  DERIVED: "warn",
};

export default async function AssetsPage() {
  const repos = getRepos();
  const assets = repos.content.listAssets(200);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c]));

  return (
    <div>
      <h1>Content Assets</h1>
      <p style={{ color: "var(--muted)" }}>
        Every asset tracks full provenance (source type, reference, checksum, provider). The asset
        generation pipeline itself ships in Phase 4 — nothing here is faked.
      </p>
      {assets.length === 0 ? (
        <div className="empty">No assets yet. Supplied-asset imports and AI generation arrive with the Phase 4 asset pipeline.</div>
      ) : (
        <table>
          <thead><tr><th>Source type</th><th>Campaign</th><th>Reference</th><th>Provider</th><th>Checksum</th><th>Status</th></tr></thead>
          <tbody>
            {assets.map((a) => (
              <tr key={a.id}>
                <td><span className={`badge ${SOURCE_CLASS[a.sourceType] ?? ""}`}>{a.sourceType}</span></td>
                <td>{a.campaignId ? <Link href={`/campaigns/${a.campaignId}`}>{campaigns.get(a.campaignId)?.name ?? "campaign"}</Link> : "—"}</td>
                <td style={{ color: "var(--muted)", maxWidth: 260 }}>{a.sourceReference ?? "—"}</td>
                <td>{a.provider ?? "—"}</td>
                <td style={{ fontFamily: "monospace", fontSize: 12 }}>{a.checksum ? a.checksum.slice(0, 16) + "…" : "—"}</td>
                <td>{a.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
