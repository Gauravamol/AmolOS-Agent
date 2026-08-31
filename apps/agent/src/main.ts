import { openDatabase, createRepos, ensureDatabase, SETTING_KEYS } from "@amolos/db";
import { loadEnv, credentialStatus } from "@amolos/config";
import { createLlmRegistry, MediaProviderRegistry, ZaiVisionAnalyzer } from "@amolos/integrations";
import { probeChromiumInstalled } from "@amolos/browser";
import { Scheduler } from "./scheduler.js";
import { createJobHandlers } from "./jobs.js";
import { redactString } from "@amolos/security";

const env = loadEnv();
const handle = openDatabase(env.DATABASE_PATH);
// Self-healing boot: apply migrations + ensure the admin user exists so a
// sandbox reset never leaves the agent (or the dashboard) unusable.
const boot = ensureDatabase(handle, {
  adminUsername: env.ADMIN_USERNAME,
  adminPassword: env.ADMIN_PASSWORD,
  providers: Object.entries(credentialStatus(env)).map(([provider, configured]) => ({
    provider,
    credentialsConfigured: configured,
  })),
});
if (boot.migrated || boot.seededAdmin || boot.ensuredProviders > 0) {
  console.log(
    `[agent] database bootstrap: migrated=${boot.migrated} adminSeeded=${boot.seededAdmin} providersEnsured=${boot.ensuredProviders}`,
  );
}
const repos = createRepos(handle);

// LLM registry: Z.AI primary (SDK session, zero-cost-first; HTTP when a key
// is configured) with Ollama fallback. May be unusable in this environment —
// every consumer degrades honestly in that case.
const llm = createLlmRegistry({
  zaiApiKey: env.ZAI_API_KEY || undefined,
  zaiBaseUrl: env.ZAI_BASE_URL,
  zaiModel: env.ZAI_MODEL,
  ollamaBaseUrl: env.OLLAMA_BASE_URL,
  ollamaModel: env.OLLAMA_MODEL,
});

// Phase 4 media stack: real Z.AI image/video generation + vision analysis.
const media = new MediaProviderRegistry();
const vision = new ZaiVisionAnalyzer();
const scheduler = new Scheduler(repos, createJobHandlers({ llm, media, vision }));

const recovered = scheduler.startupRecovery();
if (recovered > 0) {
  console.log(`[agent] recovered ${recovered} stale task(s) from a previous run`);
}

// Autopilot: runs stranded RUNNING by a previous crash are honestly FAILED
// (they stay resumable — enqueue idempotency skips completed stage work).
const stranded = repos.autopilot.failStaleRunning("agent process restarted mid-run");
if (stranded > 0) {
  console.log(`[agent] marked ${stranded} stranded autopilot run(s) FAILED (resumable)`);
}

// Recurring health check every 5 minutes, idempotent per scheduled slot.
const healthIdem = `health_check:${Math.floor(Date.now() / 300_000)}`;
repos.tasks.enqueue({
  jobType: "health_check",
  correlationId: `health-${healthIdem}`,
  idempotencyKey: healthIdem,
});

// Content planning scan every 60s (idempotent per minute slot): plans content
// for human-approved (ACTIVE) campaigns and backfills requirement compilation.
const planningIdem = `content_planning:scan:${Math.floor(Date.now() / 60_000)}`;
repos.tasks.enqueue({
  jobType: "content_planning",
  correlationId: `planning-${planningIdem}`,
  idempotencyKey: planningIdem,
  payload: {},
});

// Daily operations plan once per day (idempotent per date).
const dailyIdem = `daily_planning:${new Date().toISOString().slice(0, 10)}`;
repos.tasks.enqueue({
  jobType: "daily_planning",
  correlationId: `daily-${dailyIdem}`,
  idempotencyKey: dailyIdem,
  payload: {},
});

// Phase 5: expiry + replacement check every 10 minutes.
const expiryIdem = `campaign_expiry_check:${Math.floor(Date.now() / 600_000)}`;
repos.tasks.enqueue({
  jobType: "campaign_expiry_check",
  correlationId: `expiry-${expiryIdem}`,
  idempotencyKey: expiryIdem,
});

// Phase 5 addendum: email intelligence every 10 minutes (skips honestly
// when Gmail is not connected — never fabricates classifications).
const emailIdem = `email_classification:${Math.floor(Date.now() / 600_000)}`;
repos.tasks.enqueue({
  jobType: "email_classification",
  correlationId: `email-${emailIdem}`,
  idempotencyKey: emailIdem,
  payload: {},
});

// Phase 6: submission status checks + reward tracking + completion engine
// scan every 5 minutes (submission_pipeline is chained from publishing).
const submissionIdem = `submission_scan:${Math.floor(Date.now() / 300_000)}`;
repos.tasks.enqueue({
  jobType: "submission_scan",
  correlationId: `submission-${submissionIdem}`,
  idempotencyKey: submissionIdem,
  payload: {},
});

scheduler.start(2000);
console.log(`[agent] worker ${scheduler.workerId} running on ${redactString(env.DATABASE_PATH)}`);

// Report LLM availability honestly at startup.
llm
  .health()
  .then((h) => {
    console.log(`[agent] LLM primary (zai): ${h.healthy ? "healthy" : "unavailable"} — ${h.detail}`);
  })
  .catch(() => console.log("[agent] LLM primary (zai): unavailable"));

// Honest startup status of the media stack (§47 final report inputs).
void media
  .selectImageProvider()
  ?.health()
  .then((h) => console.log(`[agent] image provider: ${h.healthy ? "healthy" : "unavailable"} — ${h.detail}`))
  .catch(() => console.log("[agent] image provider: unavailable"));
try {
  const vi = vision.info();
  console.log(`[agent] vision analyzer: ${vi.status} — ${vi.statusReason}`);
} catch {
  console.log("[agent] vision analyzer: unavailable");
}

// Phase 10: honest startup status of the browser automation layer (the
// operator's own platform logins). A missing browser is reported with the
// exact fix — never faked.
if (repos.settings.get(SETTING_KEYS.browserEnabled) !== "false") {
  probeChromiumInstalled()
    .then((ok) => {
      console.log(
        ok
          ? "[agent] browser layer: ready (Playwright + Chromium) — platform logins, Whop discovery/join/submit active"
          : "[agent] browser layer: UNAVAILABLE — run `npm run browser:install` (downloads Chromium) to enable platform logins and Whop browser flows",
      );
    })
    .catch(() => console.log("[agent] browser layer: unavailable"));
} else {
  console.log("[agent] browser layer: disabled (browser.enabled=false)");
}

async function scheduleRecurring(): Promise<void> {
  setInterval(() => {
    const idem = `health_check:${Math.floor(Date.now() / 300_000)}`;
    repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: `health-${idem}`,
      idempotencyKey: idem,
    });
  }, 60_000).unref?.();

  setInterval(() => {
    const idem = `content_planning:scan:${Math.floor(Date.now() / 60_000)}`;
    repos.tasks.enqueue({
      jobType: "content_planning",
      correlationId: `planning-${idem}`,
      idempotencyKey: idem,
      payload: {},
    });
  }, 60_000).unref?.();

  setInterval(() => {
    const idem = `campaign_expiry_check:${Math.floor(Date.now() / 600_000)}`;
    repos.tasks.enqueue({
      jobType: "campaign_expiry_check",
      correlationId: `expiry-${idem}`,
      idempotencyKey: idem,
    });
  }, 10 * 60_000).unref?.();

  setInterval(() => {
    const idem = `email_classification:${Math.floor(Date.now() / 600_000)}`;
    repos.tasks.enqueue({
      jobType: "email_classification",
      correlationId: `email-${idem}`,
      idempotencyKey: idem,
      payload: {},
    });
  }, 10 * 60_000).unref?.();

  setInterval(() => {
    const idem = `submission_scan:${Math.floor(Date.now() / 300_000)}`;
    repos.tasks.enqueue({
      jobType: "submission_scan",
      correlationId: `submission-${idem}`,
      idempotencyKey: idem,
      payload: {},
    });
  }, 5 * 60_000).unref?.();

  setInterval(() => {
    const idem = `daily_planning:${new Date().toISOString().slice(0, 10)}`;
    repos.tasks.enqueue({
      jobType: "daily_planning",
      correlationId: `daily-${idem}`,
      idempotencyKey: idem,
      payload: {},
    });
  }, 60_000).unref?.();

  // Phase 9: automated campaign discovery — scans the operator-configured
  // public listing sources. The task is idempotent per scan-interval slot
  // (computed from the CURRENT discovery.interval_minutes setting each tick,
  // so settings changes apply without a restart); the handler additionally
  // checks due-ness via discovery.last_scan_at.
  setInterval(() => {
    const intervalMin = Math.max(10, repos.settings.getNumber("discovery.interval_minutes") ?? 60);
    const slot = Math.floor(Date.now() / (intervalMin * 60_000));
    const idem = `campaign_discovery:scan:${slot}`;
    repos.tasks.enqueue({
      jobType: "campaign_discovery",
      correlationId: `discovery-${idem}`,
      idempotencyKey: idem,
      payload: {},
    });
  }, 60_000).unref?.();

  // Phase 9: continuous autopilot loop — when the previous run ended and
  // CANDIDATE campaigns exist, the next run starts by itself (cooldown +
  // await-human rules enforced inside the job). Idempotent per minute.
  setInterval(() => {
    const idem = `autopilot_loop:${Math.floor(Date.now() / 60_000)}`;
    repos.tasks.enqueue({
      jobType: "autopilot_loop",
      correlationId: `loop-${idem}`,
      idempotencyKey: idem,
      payload: {},
    });
  }, 60_000).unref?.();

  // Phase 10: keep the operator's platform logins alive — a real browser
  // login check per connected platform (persistent profiles make ONE
  // successful login — including one manual challenge solve — keep working).
  // Idempotent per interval slot; the handler skips honestly when the
  // browser layer is disabled or no credential exists.
  setInterval(() => {
    const intervalMin = Math.max(10, repos.settings.getNumber(SETTING_KEYS.browserLoginInterval) ?? 30);
    const slot = Math.floor(Date.now() / (intervalMin * 60_000));
    const idem = `browser_login:slot:${slot}`;
    repos.tasks.enqueue({
      jobType: "browser_login",
      correlationId: `browser-login-${idem}`,
      idempotencyKey: idem,
      payload: { all: true },
    });
  }, 60_000).unref?.();
}
void scheduleRecurring();

process.on("SIGINT", () => {
  console.log("[agent] shutting down");
  scheduler.stop();
  handle.close();
  process.exit(0);
});
