import Link from "next/link";
import { notFound } from "next/navigation";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/**
 * Submission detail (Phase 6 §33): campaign, content, platforms, proof,
 * validation, package, status history, external status, rejection analysis,
 * remediation, reward, timeline, correlation ID.
 */
export default async function SubmissionDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const repos = getRepos();
  const submission = repos.submissions.getById(id);
  if (!submission) notFound();

  const campaign = repos.campaigns.getById(submission.campaignId);
  const history = repos.submissions.listHistory(submission.id);
  const proofs = repos.submissionProofs.listBySubmission(submission.id);
  const rejections = repos.rejectionAnalyses.listBySubmission(submission.id);
  const reward = repos.rewards.getByCampaign(submission.campaignId);
  const pkg = JSON.parse(submission.packageData) as {
    platformPosts?: Array<{ platform: string; platformPostId: string; url: string | null }>;
    proofItems?: Array<{ proofType: string; source: string; verificationStatus: string }>;
    requiredFields?: Record<string, string>;
    submissionText?: string | null;
    submissionHash?: string;
  };
  const validation = JSON.parse(submission.validation) as { verdict?: string; checks?: Array<{ check: string; status: string; detail: string }>; summary?: string };
  const deadline = JSON.parse(submission.deadlineAssessment) as { risk?: string; note?: string; timeRemainingLabel?: string };
  const rejection = rejections[0] as { reason?: string; category?: string; retryable?: number; recommendedFix?: string | null; severity?: string; rawExternalReason?: string | null; remediation?: string | null } | undefined;

  const stateBadge = (state: string) =>
    state === "ACCEPTED" ? "ok" : state === "REJECTED" || state === "HUMAN_ACTION_REQUIRED" ? "err" : state === "SUBMITTED" || state === "UNDER_REVIEW" ? "warn" : "";

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <h1>
          Submission <span className={`badge ${stateBadge(submission.state)}`}>{submission.state}</span>
        </h1>
        <Link href="/submissions">← all submissions</Link>
      </div>
      <p className="muted" style={{ fontFamily: "monospace", fontSize: 12 }}>
        correlation {submission.correlationId} · hash {submission.submissionHash.slice(0, 16)}… · attempt {submission.attempt}/{submission.maxAttempts}
      </p>

      <div style={{ display: "grid", gap: 20, maxWidth: 1000 }}>
        <section className="panel">
          <h3>Campaign</h3>
          <table>
            <tbody>
              <tr><td style={{ width: 180 }}><strong>Campaign</strong></td><td>{campaign ? <Link href={`/campaigns/${campaign.id}`}>{campaign.name}</Link> : submission.campaignId}</td></tr>
              <tr><td><strong>Submission mode</strong></td><td>{submission.submissionMode}</td></tr>
              <tr><td><strong>Submission platform</strong></td><td>{submission.submissionPlatform ?? "UNKNOWN"}</td></tr>
              <tr><td><strong>External reference</strong></td><td style={{ fontFamily: "monospace" }}>{submission.externalRef ?? "—"}</td></tr>
              <tr><td><strong>External status</strong></td><td>{submission.externalStatus ?? "—"} {submission.externalStatusRaw ? <span className="muted">({submission.externalStatusRaw})</span> : null}</td></tr>
              <tr><td><strong>Deadline</strong></td><td>{deadline.risk ?? "UNKNOWN"} — {deadline.note ?? ""}</td></tr>
              <tr><td><strong>Created</strong></td><td>{new Date(submission.createdAt).toLocaleString()}</td></tr>
              <tr><td><strong>Submitted</strong></td><td>{submission.submittedAt ? new Date(submission.submittedAt).toLocaleString() : "—"}</td></tr>
              <tr><td><strong>Resolved</strong></td><td>{submission.resolvedAt ? new Date(submission.resolvedAt).toLocaleString() : "—"}</td></tr>
            </tbody>
          </table>
        </section>

        <section className="panel">
          <h3>Published platform posts in package</h3>
          {(pkg.platformPosts ?? []).length === 0 ? (
            <div className="empty">No published posts recorded.</div>
          ) : (
            <table>
              <thead><tr><th>Platform</th><th>Post ID</th><th>URL</th></tr></thead>
              <tbody>
                {(pkg.platformPosts ?? []).map((p, i) => (
                  <tr key={i}>
                    <td><span className="badge">{p.platform}</span></td>
                    <td style={{ fontFamily: "monospace", fontSize: 12 }}>{p.platformPostId}</td>
                    <td style={{ fontSize: 12 }}>{p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.url}</a> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <h3>Proof ({proofs.length})</h3>
          <p className="muted" style={{ fontSize: 13 }}>Every proof carries provenance: source, reference, checksum, verification status.</p>
          {proofs.length === 0 ? (
            <div className="empty">No proof collected yet.</div>
          ) : (
            <table>
              <thead><tr><th>Type</th><th>Source</th><th>Value</th><th>Verification</th><th>Confidence</th></tr></thead>
              <tbody>
                {proofs.map((p) => (
                  <tr key={p.id}>
                    <td><code>{p.proofType}</code></td>
                    <td><span className="badge">{p.source}</span></td>
                    <td style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", fontSize: 12 }} title={p.value}>{p.value.slice(0, 80)}</td>
                    <td><span className={`badge ${p.verificationStatus === "PASS" ? "ok" : p.verificationStatus === "FAIL" ? "err" : "warn"}`}>{p.verificationStatus}</span></td>
                    <td>{p.confidence}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <h3>Pre-submission validation</h3>
          <p><span className={`badge ${validation.verdict === "PASS" ? "ok" : validation.verdict === "FAIL" ? "err" : "warn"}`}>{validation.verdict ?? "—"}</span> <span className="muted" style={{ fontSize: 13 }}>{validation.summary ?? ""}</span></p>
          <table>
            <thead><tr><th>Check</th><th>Status</th><th>Detail</th></tr></thead>
            <tbody>
              {(validation.checks ?? []).map((c, i) => (
                <tr key={i}>
                  <td><code>{c.check}</code></td>
                  <td><span className={`badge ${c.status === "PASS" ? "ok" : c.status === "FAIL" ? "err" : "warn"}`}>{c.status}</span></td>
                  <td style={{ fontSize: 12 }}>{c.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {rejection && (
          <section className="panel">
            <h3>Rejection analysis</h3>
            <table>
              <tbody>
                <tr><td style={{ width: 180 }}><strong>Category</strong></td><td><span className="badge err">{rejection.category}</span> <span className="muted">severity {rejection.severity}</span></td></tr>
                <tr><td><strong>Reason</strong></td><td>{rejection.reason}</td></tr>
                <tr><td><strong>Raw external reason</strong></td><td style={{ fontSize: 12 }}>{rejection.rawExternalReason ?? "—"}</td></tr>
                <tr><td><strong>Retryable</strong></td><td>{rejection.retryable ? "yes (bounded resubmission)" : "no — human action required"}</td></tr>
                <tr><td><strong>Recommended fix</strong></td><td style={{ fontSize: 12 }}>{rejection.recommendedFix ?? "—"}</td></tr>
              </tbody>
            </table>
          </section>
        )}

        {reward && (
          <section className="panel">
            <h3>Reward</h3>
            <table>
              <tbody>
                <tr><td style={{ width: 180 }}><strong>State</strong></td><td><span className={`badge ${reward.state === "PAID" ? "ok" : reward.state === "REJECTED" ? "err" : ""}`}>{reward.state}</span></td></tr>
                <tr><td><strong>Advertised</strong></td><td>{reward.advertisedRewardCents != null ? `$${(reward.advertisedRewardCents / 100).toFixed(2)}` : "UNKNOWN"}</td></tr>
                <tr><td><strong>Approved</strong></td><td>{reward.approvedRewardCents != null ? `$${(reward.approvedRewardCents / 100).toFixed(2)}` : "—"}</td></tr>
                <tr><td><strong>Paid</strong></td><td>{reward.paidRewardCents != null ? `$${(reward.paidRewardCents / 100).toFixed(2)}` : "—"}</td></tr>
              </tbody>
            </table>
          </section>
        )}

        <section className="panel">
          <h3>Status history ({history.length})</h3>
          <table>
            <thead><tr><th>From</th><th>To</th><th>Reason</th><th>Actor</th><th>At</th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{h.fromState ?? "—"}</td>
                  <td><strong>{h.toState}</strong></td>
                  <td style={{ fontSize: 12, maxWidth: 380 }}>{h.reason}</td>
                  <td style={{ fontSize: 11 }}>{h.actor}</td>
                  <td style={{ fontSize: 11 }}>{new Date(h.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
