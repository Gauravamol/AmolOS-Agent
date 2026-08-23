import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

export default async function CampaignsPage() {
  const campaigns = getRepos().campaigns.list();
  return (
    <div>
      <h1>Campaigns <Link href="/campaigns/new" className="badge">+ New</Link></h1>
      {campaigns.length === 0 ? (
        <div className="empty">No campaigns yet. Add one manually or wait for a verified discovery source.</div>
      ) : (
        <table>
          <thead>
            <tr><th>Name</th><th>Source</th><th>Status</th><th>Deadline</th><th>CPM</th><th></th></tr>
          </thead>
          <tbody>
            {campaigns.map((c) => (
              <tr key={c.id}>
                <td>{c.name}</td>
                <td>{c.source}</td>
                <td><span className="badge">{c.status}</span></td>
                <td>{c.deadline ? new Date(c.deadline).toLocaleDateString() : "—"}</td>
                <td>{c.cpmAdvertised ?? "—"}</td>
                <td><Link href={`/campaigns/${c.id}`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
