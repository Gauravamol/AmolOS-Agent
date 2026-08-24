import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/**
 * Accounts (Phase 5 addendum §13–§14, §18).
 *
 * Shows connected platform accounts and the account-creation safety policy:
 * the agent never bypasses CAPTCHA/OTP/2FA/identity verification and never
 * creates accounts to evade platform restrictions.
 */
export default async function AccountsPage() {
  const repos = getRepos();
  const connections = repos.oauth.list();

  return (
    <div>
      <h1>Accounts</h1>
      <section style={{ marginBottom: 32 }}>
        <h2>Connected platform accounts</h2>
        {connections.length === 0 ? (
          <div className="empty">No account rows. See Integrations for connection status and credential requirements.</div>
        ) : (
          <table>
            <thead>
              <tr><th>Provider</th><th>Status</th><th>Account</th><th>Last checked</th></tr>
            </thead>
            <tbody>
              {connections.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.provider}</strong></td>
                  <td>
                    <span className={`badge ${c.status === "CONNECTED" ? "ok" : c.status === "REQUIRES_CREDENTIALS" || c.status === "EXPIRED" || c.status === "ERROR" ? "err" : ""}`}>
                      {c.status}
                    </span>
                  </td>
                  <td>{c.accountName ?? "—"}</td>
                  <td>{c.lastCheckedAt ? new Date(c.lastCheckedAt).toLocaleString() : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>Account safety policy</h2>
        <div className="card" style={{ maxWidth: 760, padding: 16 }}>
          <ul style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7 }}>
            <li><strong>Never bypass</strong> CAPTCHA, OTP, 2FA, identity verification, payment verification, anti-abuse controls, or platform security.</li>
            <li><strong>Never create accounts</strong> to evade bans, limits, monetization restrictions, platform enforcement, or campaign eligibility restrictions.</li>
            <li><strong>Reuse authorized accounts</strong> before creating new ones; prefer stable legitimate accounts with consistent identity.</li>
            <li>New account creation requires <strong>explicit operator authorization</strong> — the agent pauses at a human checkpoint otherwise.</li>
            <li>A new email identity is provisioned only through an <strong>authorized mechanism</strong>, never blindly.</li>
            <li>When a checkpoint is hit, the workflow <strong>pauses exactly there</strong> and resumes after you act — nothing is reset.</li>
          </ul>
        </div>
      </section>
    </div>
  );
}
