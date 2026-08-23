import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

interface ComplianceCheckItem {
  rule: string;
  observed: string;
  expected: string;
  status: string;
  severity: string;
  fix: string | null;
}

export default async function CompliancePage() {
  const repos = getRepos();
  const checks = repos.content.listCompliance(100);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c]));

  return (
    <div>
      <h1>Compliance</h1>
      <p style={{ color: "var(--muted)" }}>
        Every check explains itself: rule, observed, expected, severity and recommended fix.
        UNKNOWN never passes automatically; failures trigger bounded regeneration (max 3) then
        escalate to a human.
      </p>
      {checks.length === 0 ? (
        <div className="empty">No compliance checks yet — they run when content drafts are created.</div>
      ) : (
        checks.map((c) => {
          const items = JSON.parse(c.checks) as ComplianceCheckItem[];
          return (
            <div className="panel" key={c.id}>
              <h3>
                <span className={`badge ${c.status === "PASS" ? "ok" : c.status === "FAIL" ? "err" : "warn"}`}>{c.status}</span>{" "}
                <Link href={`/campaigns/${c.campaignId}`}>{campaigns.get(c.campaignId)?.name ?? c.campaignId.slice(0, 8)}</Link>{" "}
                <span style={{ color: "var(--muted)", fontSize: 13 }}>{c.targetType} · {new Date(c.createdAt).toLocaleString()}</span>
              </h3>
              <p style={{ marginTop: 4 }}>{c.summary}</p>
              <table>
                <thead><tr><th>Rule</th><th>Observed</th><th>Expected</th><th>Status</th><th>Fix</th></tr></thead>
                <tbody>
                  {items.map((item, i) => (
                    <tr key={i}>
                      <td>{item.rule}</td>
                      <td style={{ color: "var(--muted)" }}>{item.observed}</td>
                      <td style={{ color: "var(--muted)" }}>{item.expected}</td>
                      <td><span className={`badge ${item.status === "PASS" ? "ok" : item.status === "FAIL" ? "err" : "warn"}`}>{item.status}</span></td>
                      <td style={{ color: "var(--muted)" }}>{item.fix ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })
      )}
    </div>
  );
}
