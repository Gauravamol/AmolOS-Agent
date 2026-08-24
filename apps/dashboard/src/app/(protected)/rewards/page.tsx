import Link from "next/link";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/**
 * Reward dashboard (Phase 6 §34): expected / pending / approved / paid /
 * rejected rewards + actual value/hour. Estimated values are NEVER labeled
 * "earned" — only externally confirmed figures are.
 */
export default async function RewardsPage() {
  const repos = getRepos();
  const rewards = repos.rewards.listRecent(200);
  const campaigns = new Map(repos.campaigns.list().map((c) => [c.id, c.name]));
  const submissions = new Map(repos.submissions.listRecent(200).map((s) => [s.campaignId, s]));
  const reliability = repos.sourceReliability.list();
  const postmortems = repos.campaignPostmortems.listRecent(20);

  const money = (cents: number | null | undefined) => (cents != null ? `$${(cents / 100).toFixed(2)}` : "—");
  const rewardBadge = (state: string) =>
    state === "PAID" ? "ok" : state === "PARTIALLY_PAID" ? "warn" : state === "REJECTED" || state === "CANCELLED" ? "err" : "";

  const totals = rewards.reduce(
    (acc, r) => ({
      expected: acc.expected + (r.expectedRewardCents ?? 0),
      approved: acc.approved + (r.approvedRewardCents ?? 0),
      paid: acc.paid + (r.paidRewardCents ?? 0),
    }),
    { expected: 0, approved: 0, paid: 0 },
  );

  return (
    <div>
      <h1>Rewards</h1>
      <p className="muted" style={{ maxWidth: 760 }}>
        Advertised reward ≠ expected reward ≠ paid reward. Every figure below comes from external
        confirmation or is explicitly UNKNOWN. Estimated values are never called &quot;earned&quot;.
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, marginBottom: 28, maxWidth: 900 }}>
        <div className="panel" style={{ padding: 16 }}>
          <div className="muted" style={{ fontSize: 12 }}>Expected (all campaigns)</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{money(totals.expected)}</div>
          <div className="muted" style={{ fontSize: 11 }}>probability-adjusted, not guaranteed</div>
        </div>
        <div className="panel" style={{ padding: 16 }}>
          <div className="muted" style={{ fontSize: 12 }}>Approved</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{money(totals.approved)}</div>
          <div className="muted" style={{ fontSize: 11 }}>externally confirmed, payment pending</div>
        </div>
        <div className="panel" style={{ padding: 16 }}>
          <div className="muted" style={{ fontSize: 12 }}>Paid (actually earned)</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: "#2e7d32" }}>{money(totals.paid)}</div>
          <div className="muted" style={{ fontSize: 11 }}>externally confirmed payment only</div>
        </div>
      </div>

      <section style={{ marginBottom: 32 }}>
        <h2>Reward tracking ({rewards.length})</h2>
        {rewards.length === 0 ? (
          <div className="empty">No reward records yet — rewards are tracked after submissions.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Campaign</th>
                <th>State</th>
                <th>Advertised</th>
                <th>Expected</th>
                <th>Approved</th>
                <th>Paid</th>
                <th>Actual $/h</th>
                <th>Expected $/h</th>
                <th>Δ</th>
              </tr>
            </thead>
            <tbody>
              {rewards.map((r) => {
                const econ = r.economics ? (JSON.parse(r.economics) as { actualValuePerHourCents?: number | null; expectedValuePerHourCents?: number | null; performanceDelta?: number | null }) : null;
                const submission = submissions.get(r.campaignId);
                return (
                  <tr key={r.id}>
                    <td>
                      {submission ? <Link href={`/submissions/${submission.id}`}>{campaigns.get(r.campaignId) ?? r.campaignId.slice(0, 8)}</Link> : campaigns.get(r.campaignId) ?? r.campaignId.slice(0, 8)}
                    </td>
                    <td><span className={`badge ${rewardBadge(r.state)}`}>{r.state}</span></td>
                    <td>{money(r.advertisedRewardCents)}</td>
                    <td>{money(r.expectedRewardCents)}</td>
                    <td>{money(r.approvedRewardCents)}</td>
                    <td><strong>{money(r.paidRewardCents)}</strong></td>
                    <td>{econ?.actualValuePerHourCents != null ? money(econ.actualValuePerHourCents) : <span className="muted">—</span>}</td>
                    <td>{econ?.expectedValuePerHourCents != null ? money(econ.expectedValuePerHourCents) : <span className="muted">—</span>}</td>
                    <td style={{ color: econ?.performanceDelta != null ? (econ.performanceDelta >= 0 ? "#2e7d32" : "#c62828") : undefined }}>
                      {econ?.performanceDelta != null ? `${econ.performanceDelta >= 0 ? "+" : ""}${econ.performanceDelta}%` : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section style={{ marginBottom: 32 }}>
        <h2>Source reliability</h2>
        {reliability.length === 0 ? (
          <div className="empty">No source reliability yet — aggregated after campaigns complete (min 3 campaigns for a score).</div>
        ) : (
          <table>
            <thead>
              <tr><th>Source</th><th>Campaigns</th><th>Approval rate</th><th>Rejection rate</th><th>Avg $/h</th><th>Completion rate</th><th>Reliability</th></tr>
            </thead>
            <tbody>
              {reliability.map((r) => (
                <tr key={r.id}>
                  <td><strong>{r.source}</strong></td>
                  <td>{r.campaignCount}</td>
                  <td>{r.approvalRate != null ? `${r.approvalRate}%` : "—"}</td>
                  <td>{r.rejectionRate != null ? `${r.rejectionRate}%` : "—"}</td>
                  <td>{r.averageValuePerHourCents != null ? money(r.averageValuePerHourCents) : "—"}</td>
                  <td>{r.completionRate != null ? `${r.completionRate}%` : "—"}</td>
                  <td>{r.reliabilityScore != null ? <span className="badge ok">{r.reliabilityScore}/100</span> : <span className="badge">insufficient data</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Campaign postmortems</h2>
        {postmortems.length === 0 ? (
          <div className="empty">No campaign postmortems yet — generated when capacity is released at terminal states.</div>
        ) : (
          <table>
            <thead>
              <tr><th>Campaign</th><th>Planned reward</th><th>Actual reward</th><th>Approval</th><th>Attempts</th><th>Lessons</th><th>Confidence</th></tr>
            </thead>
            <tbody>
              {postmortems.map((pm) => {
                const lessons = JSON.parse(pm.lessons) as string[];
                return (
                  <tr key={pm.id}>
                    <td><Link href={`/campaigns/${pm.campaignId}`}>{campaigns.get(pm.campaignId) ?? pm.campaignId.slice(0, 8)}</Link></td>
                    <td>{money(pm.plannedRewardCents)}</td>
                    <td>{money(pm.actualRewardCents)}</td>
                    <td><span className={`badge ${pm.actualApproval === "APPROVED" ? "ok" : pm.actualApproval === "REJECTED" ? "err" : ""}`}>{pm.actualApproval}</span></td>
                    <td>{pm.submissionAttempts}</td>
                    <td style={{ maxWidth: 320, fontSize: 12 }}>{lessons.length > 0 ? lessons[0] : "—"}</td>
                    <td>{pm.confidence}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
