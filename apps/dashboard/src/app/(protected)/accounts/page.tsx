import Link from "next/link";
import { getRepos } from "@/lib/repos";
import { getVault } from "@/lib/vault";
import TestLoginButton from "./test-login-button";

export const dynamic = "force-dynamic";

/**
 * Accounts (Phase 5 addendum §13–§14, §18 + Phase 10 browser logins).
 *
 * Shows the operator's OWN platform logins — the agent signs into Whop with
 * the stored email+password in a REAL browser (persistent profile) — plus
 * the official-API account connections and the account-creation safety
 * policy. The agent NEVER bypasses CAPTCHA/OTP/2FA/identity verification
 * and never creates accounts to evade platform restrictions.
 */

const SESSION_BADGES: Record<string, { label: string; className: string }> = {
  LOGGED_IN: { label: "LOGGED IN", className: "ok" },
  NEEDS_HUMAN: { label: "NEEDS ONE-TIME STEP", className: "warn" },
  INVALID_CREDENTIALS: { label: "REJECTED", className: "err" },
  SELECTOR_DRIFT: { label: "PAGE CHANGED", className: "warn" },
  BROWSER_UNAVAILABLE: { label: "BROWSER MISSING", className: "err" },
  NEVER_LOGGED_IN: { label: "NOT LOGGED IN", className: "" },
};

export default async function AccountsPage() {
  const repos = getRepos();
  const connections = repos.oauth.list();
  const vault = getVault();
  const session = repos.browserSessions.get("whop");
  const whopCredential = vault
    ? vault
        .list()
        .find((c) => c.platform === "whop" && c.kind === "username_password" && c.enabled) ?? null
    : null;
  const loginCheckpoint = repos.humanCheckpoints
    .open()
    .filter((c) => c.checkpoint === "BROWSER_LOGIN" || c.checkpoint === "BROWSER_JOIN")[0] ?? null;
  const badge = session ? SESSION_BADGES[session.status] ?? { label: session.status, className: "" } : null;

  return (
    <div>
      <h1>Accounts</h1>

      <section style={{ marginBottom: 32 }}>
        <h2>Your own logins — the agent works AS YOU</h2>
        <p className="note" style={{ maxWidth: 860 }}>
          Whop par agent tumhare account se hi kaam karta hai: stored email+password se REAL browser me sign-in,
          persistent profile ke saath. Join/discover/submit sab usi session se hote hain. Agar Whop ek baar
          CAPTCHA/email-code/2FA maangta hai — agent kabhi bypass NAHI karta; tum ek baar{" "}
          <code>npm run login:whop</code> window me complete kar dete ho, session persist ho jaati hai.
        </p>
        <div className="card" style={{ maxWidth: 860, padding: 16 }}>
          <table>
            <thead>
              <tr>
                <th>Platform</th>
                <th>Login status</th>
                <th>Credential</th>
                <th>Last checked</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>Whop</strong> (browser login)
                </td>
                <td>
                  {session && badge ? (
                    <>
                      <span className={`badge ${badge.className}`}>{badge.label}</span>
                      {session.evidence ? (
                        <div className="note" style={{ marginTop: 6, maxWidth: 480, fontSize: 12 }}>
                          {session.evidence.slice(0, 240)}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <span className="badge">NEVER LOGGED IN</span>
                  )}
                </td>
                <td>
                  {whopCredential ? (
                    <span>
                      ✓ {whopCredential.label}
                      {whopCredential.accountIdentifier ? ` (${whopCredential.accountIdentifier})` : ""}
                    </span>
                  ) : (
                    <span>
                      ✗ Missing —{" "}
                      <Link href="/credentials">add Whop email+password</Link> (kind: &quot;Your Whop account login&quot;)
                    </span>
                  )}
                </td>
                <td>{session?.lastCheckAt ? new Date(session.lastCheckAt).toLocaleString() : "—"}</td>
                <td>
                  <TestLoginButton platform="whop" />
                </td>
              </tr>
            </tbody>
          </table>
          {loginCheckpoint ? (
            <div className="note warn" style={{ marginTop: 12, padding: 10 }}>
              <strong>One-time step pending:</strong> {loginCheckpoint.question}{" "}
              <Link href="/human-checkpoints">Open checkpoints →</Link>
            </div>
          ) : null}
          <div className="note" style={{ marginTop: 10, fontSize: 12 }}>
            Local machine par one-time window: <code>npm run login:whop</code> (headful browser, same profile).
            Browser missing? <code>npm run browser:install</code>. Agent login checks repeat automatically every{" "}
            {repos.settings.getNumber("browser.login_interval_minutes") ?? 30}m.
          </div>
        </div>
      </section>

      <section style={{ marginBottom: 32 }}>
        <h2>Official-API publishing accounts (YouTube / Instagram / …)</h2>
        <div className="card" style={{ maxWidth: 860, padding: 16 }}>
          <p className="note" style={{ margin: 0 }}>
            YouTube/Instagram khud password-automation block karte hain (2FA/device verification) — isliye unka
            REAL working tareeka hai one-time OAuth connect: <Link href="/credentials">Credentials page</Link> par
            refresh token paste karo (guided steps me hain). Uske baad agent tumhare channel/account se official
            Data API/Graph API ke through upload karta hai — fully automatic.
          </p>
        </div>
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
            <li><strong>Never pay automatically</strong> — paid Whop checkouts stop for your approval (free joins only).</li>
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
