import { getRepos } from "@/lib/repos";
import { credentialStatus } from "@/lib/repos";
import { loadEnv } from "@amolos/config";
import SettingsForm from "./settings-form";
import CapacityForm from "./capacity-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const env = loadEnv();
  const repos = getRepos();
  const settings = repos.settings.listKnown();
  const creds = credentialStatus(env);
  const byKey = new Map(settings.map((s) => [s.key, s]));

  const thresholds = {
    joinThreshold: Number(byKey.get("decision.join_threshold")?.value ?? 65),
    skipThreshold: Number(byKey.get("decision.skip_threshold")?.value ?? 40),
    minTrust: Number(byKey.get("decision.min_trust")?.value ?? 50),
    minConfidence: Number(byKey.get("decision.min_confidence")?.value ?? 40),
    autonomyLevel: Number(byKey.get("agent.autonomy_level")?.value ?? 2),
  };

  return (
    <div>
      <h1>Settings</h1>
      <div className="panel">
        <h3>Decision thresholds</h3>
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          These thresholds drive the agent&apos;s JOIN / SKIP / REVIEW decisions on every campaign
          analysis. Changes apply to future scoring runs and are audit-logged.
        </p>
        <SettingsForm initial={thresholds} />
      </div>

      <div className="panel">
        <h3>Capacity limits &amp; daily planner</h3>
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          Hard daily limits enforced by the scheduler (content items, generations, AI requests) and
          the configurable planner window. The agent never exceeds these limits.
        </p>
        <CapacityForm
          initial={{
            maxDailyContent: Number(byKey.get("capacity.max_daily_content")?.value ?? 20),
            maxDailyGenerations: Number(byKey.get("capacity.max_daily_generations")?.value ?? 5),
            maxDailyVideos: Number(byKey.get("capacity.max_daily_videos")?.value ?? 2),
            maxDailyImages: Number(byKey.get("capacity.max_daily_images")?.value ?? 10),
            maxDailyStories: Number(byKey.get("capacity.max_daily_stories")?.value ?? 5),
            maxDailyMemes: Number(byKey.get("capacity.max_daily_memes")?.value ?? 2),
            maxDailyAiRequests: Number(byKey.get("capacity.max_daily_ai_requests")?.value ?? 50),
            plannerDayStart: Number(byKey.get("planner.day_start_hour")?.value ?? 8),
            plannerDayEnd: Number(byKey.get("planner.day_end_hour")?.value ?? 22),
          }}
        />
      </div>

      <div className="panel">
        <h3>Autonomy</h3>
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          Current level <strong>{thresholds.autonomyLevel}</strong> of 4. At level 2 the agent analyzes and
          recommends, but a human approves every campaign join and every publish. Higher levels
          (automatic joins, auto-publish with budgets) arrive in later phases and are opt-in.
        </p>
      </div>

      <div className="panel">
        <h3>Secrets &amp; credentials</h3>
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          Platform credentials (YouTube, Instagram, Gmail, Whop…) are managed on the{" "}
          <a href="/credentials">Credentials</a> page — add or replace them at any time; the agent picks
          changes up immediately. They are encrypted at rest (AES-256-GCM) and never displayed again.
        </p>
        <table>
          <thead><tr><th>Integration (env-based fallback)</th><th>Configured?</th></tr></thead>
          <tbody>
            {Object.entries(creds).map(([name, ok]) => (
              <tr key={name}>
                <td>{name}</td>
                <td><span className={`badge ${ok ? "ok" : "warn"}`}>{ok ? "env credentials present" : "not configured"}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p style={{ color: "var(--muted)" }}>
          The table above shows legacy .env-based configuration only — vault credentials (Credentials page)
          always take precedence when present. OAuth tokens, when connected, are encrypted with AES-256-GCM.
        </p>
      </div>
    </div>
  );
}
