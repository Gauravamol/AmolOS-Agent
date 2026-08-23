import { getRepos, credentialStatus } from "@/lib/repos";
import { loadEnv } from "@amolos/config";
import { WhopCampaignSource, ManualCampaignSource, GmailReader } from "@amolos/integrations";

export const dynamic = "force-dynamic";

const COST_LABEL: Record<string, string> = {
  FREE: "FREE",
  FREE_WITH_LIMITS: "FREE WITH LIMITS",
  OPTIONAL_PAID: "OPTIONAL PAID",
  REQUIRED_PAID: "REQUIRED PAID",
  LOCAL_FREE: "LOCAL FREE",
};

export default async function IntegrationsPage() {
  const env = loadEnv();
  const repos = getRepos();
  const creds = credentialStatus(env);
  repos.oauth.ensureProviders([
    { provider: "youtube", credentialsConfigured: creds.youtube },
    { provider: "instagram", credentialsConfigured: creds.instagram },
    { provider: "gmail", credentialsConfigured: creds.gmail },
    { provider: "whop", credentialsConfigured: creds.whop },
    { provider: "zai", credentialsConfigured: creds.zai },
  ]);
  const connections = repos.oauth.list();
  const sources = [
    new ManualCampaignSource(),
    new WhopCampaignSource({ apiKey: env.WHOP_API_KEY }),
  ];
  const emailProvider = new GmailReader({
    clientId: env.GMAIL_CLIENT_ID,
    clientSecret: env.GMAIL_CLIENT_SECRET,
  });

  return (
    <div>
      <h1>Integrations</h1>
      <div className="panel">
        <h3>OAuth connections</h3>
        <table>
          <thead><tr><th>Provider</th><th>Status</th><th>Account</th><th>Cost class</th></tr></thead>
          <tbody>
            {connections.map((c) => {
              const isZai = c.provider === "zai";
              const cost = isZai ? (creds.zai ? "FREE WITH LIMITS" : "OPTIONAL PAID") : "FREE WITH LIMITS";
              const status = c.status === "REQUIRES_CREDENTIALS" ? "warn" : "";
              return (
                <tr key={c.id}>
                  <td>{c.provider}</td>
                  <td><span className={`badge ${status}`}>{c.status}</span></td>
                  <td>{c.accountName ?? "—"}</td>
                  <td>{cost}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p style={{ color: "var(--muted)" }}>
          Tokens are stored AES-256-GCM encrypted and are never sent to the browser. Live OAuth
          adapters are activated only after credentials are configured and verified.
        </p>
      </div>
      <div className="panel">
        <h3>Campaign sources</h3>
        <table>
          <thead><tr><th>Source</th><th>Status</th><th>Cost</th><th>Notes</th></tr></thead>
          <tbody>
            {sources.map((s) => {
              const info = s.info();
              return (
                <tr key={info.name}>
                  <td>{info.name}</td>
                  <td><span className="badge">{info.status}</span></td>
                  <td>{COST_LABEL[info.costClass]}</td>
                  <td style={{ color: "var(--muted)" }}>{info.statusReason ?? (info.configurationRequirements ? `Requires: ${info.configurationRequirements.join(", ")}` : "")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h3>Email (campaign inbox monitoring)</h3>
        <table>
          <thead><tr><th>Provider</th><th>Status</th><th>Cost</th><th>Notes</th></tr></thead>
          <tbody>
            {(() => {
              const info = emailProvider.info();
              return (
                <tr>
                  <td>{info.name}</td>
                  <td><span className={`badge ${info.status === "REQUIRES_CREDENTIALS" ? "warn" : ""}`}>{info.status}</span></td>
                  <td>{COST_LABEL[info.costClass]}</td>
                  <td style={{ color: "var(--muted)" }}>{info.statusReason}</td>
                </tr>
              );
            })()}
          </tbody>
        </table>
      </div>
    </div>
  );
}
