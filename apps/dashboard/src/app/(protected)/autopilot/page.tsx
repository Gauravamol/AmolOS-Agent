import { getRepos } from "@/lib/repos";
import { getVault } from "@/lib/vault";
import AutopilotConsole from "./autopilot-console";
import type { AutopilotStageRecord, AutopilotContext } from "@amolos/operations";

export const dynamic = "force-dynamic";

/**
 * Autopilot (Phase 8): ONE CLICK → the agent runs the whole pipeline on the
 * best campaign — join → requirement-doc analysis → video creation →
 * self-inspection → upload to your account → proof attachment → submission —
 * and learns from every failure. Every stage shown here is REAL work done by
 * the real job pipeline; anything the agent cannot do honestly (e.g. Whop has
 * no public submission API) pauses the run with exact instructions instead of
 * being faked.
 */
export default async function AutopilotPage() {
  const repos = getRepos();
  const run = repos.autopilot.latest();
  const lessons = repos.autopilot.listLessons(20);
  const campaigns = repos.campaigns.list();
  const candidates = campaigns.filter((c) => c.status === "CANDIDATE").length;
  const autonomyLevel = repos.settings.getNumber("agent.autonomy_level") ?? 2;
  const heartbeat = repos.settings.get("agent.heartbeat");
  const agentOnline =
    heartbeat !== null && Date.now() - new Date(heartbeat).getTime() < 60_000;
  const vault = getVault();
  const publishCredential = vault
    ? vault.list().find((c) => c.platform === "youtube" && c.enabled) ?? null
    : null;
  const whopSession = repos.browserSessions.get("whop");
  const whopSessionOk = whopSession?.status === "LOGGED_IN";

  let stages: AutopilotStageRecord[] = [];
  let context: AutopilotContext = {};
  if (run) {
    try {
      stages = JSON.parse(run.stages) as AutopilotStageRecord[];
    } catch {
      stages = [];
    }
    try {
      context = JSON.parse(run.context) as AutopilotContext;
    } catch {
      context = {};
    }
  }

  return (
    <div>
      <h1>Autopilot</h1>
      <div className="panel">
        <p style={{ color: "var(--muted)", marginTop: 0 }}>
          Press <strong>RUN</strong> and the agent does everything on the best available campaign:
          select → join → read the requirement doc → plan → <strong>create the video</strong> →
          self-inspect → <strong>upload to your account</strong> → attach the video link as proof →
          submit. When a step needs you (credentials, approvals, or a platform with no official
          API), the run pauses with exact instructions — then press <strong>Resume</strong>.
        </p>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 13 }}>
          <span>
            Agent worker:{" "}
            <span className={`badge ${agentOnline ? "ok" : "err"}`}>{agentOnline ? "ONLINE" : "OFFLINE"}</span>
            {!agentOnline && <span className="muted"> — start it with <code>npm run agent</code></span>}
          </span>
          <span>
            Campaign candidates: <span className={`badge ${candidates > 0 ? "ok" : "warn"}`}>{candidates}</span>
            {candidates === 0 && <span className="muted"> — add a campaign first (Campaigns page)</span>}
          </span>
          <span>
            YouTube credential:{" "}
            <span className={`badge ${publishCredential ? "ok" : "warn"}`}>
              {publishCredential ? "configured" : "missing"}
            </span>
            {!publishCredential && <span className="muted"> — add on the Credentials page</span>}
          </span>
          <span>
            Whop login: {""}
            <span className={`badge ${whopSessionOk ? "ok" : whopSession ? "warn" : "warn"}`}>
              {whopSessionOk ? "signed in" : whopSession ? whopSession.status.replace(/_/g, " ").toLowerCase() : "not set up"}
            </span>
            {!whopSessionOk && (
              <span className="muted"> — Accounts page: Whop email+password → Test login (browser joins need it)</span>
            )}
          </span>
          <span>
            Autonomy: <span className={`badge ${autonomyLevel >= 4 ? "ok" : "warn"}`}>Level {autonomyLevel}</span>
            {autonomyLevel < 4 && (
              <span className="muted"> — set 4 in Settings for fully automatic runs</span>
            )}
          </span>
        </div>
      </div>

      <AutopilotConsole
        initialRun={
          run
            ? {
                id: run.id,
                status: run.status,
                summary: run.summary,
                error: run.error,
                campaignId: run.campaignId,
                currentStage: run.currentStage,
                finishedAt: run.finishedAt,
                createdAt: run.createdAt,
              }
            : null
        }
        initialStages={stages}
        initialContext={context}
        initialLessons={lessons.map((l) => ({
          id: l.id,
          category: l.category,
          lesson: l.lesson,
          timesApplied: l.timesApplied,
          createdAt: l.createdAt,
        }))}
        agentOnline={agentOnline}
      />
    </div>
  );
}
