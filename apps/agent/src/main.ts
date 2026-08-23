import { openDatabase, createRepos } from "@amolos/db";
import { loadEnv } from "@amolos/config";
import { createLlmRegistry } from "@amolos/integrations";
import { Scheduler } from "./scheduler.js";
import { createJobHandlers } from "./jobs.js";
import { redactString } from "@amolos/security";

const env = loadEnv();
const handle = openDatabase(env.DATABASE_PATH);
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

const scheduler = new Scheduler(repos, createJobHandlers({ llm }));

const recovered = scheduler.startupRecovery();
if (recovered > 0) {
  console.log(`[agent] recovered ${recovered} stale task(s) from a previous run`);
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

scheduler.start(2000);
console.log(`[agent] worker ${scheduler.workerId} running on ${redactString(env.DATABASE_PATH)}`);

// Report LLM availability honestly at startup.
llm
  .health()
  .then((h) => {
    console.log(`[agent] LLM primary (zai): ${h.healthy ? "healthy" : "unavailable"} — ${h.detail}`);
  })
  .catch(() => console.log("[agent] LLM primary (zai): unavailable"));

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
    const idem = `daily_planning:${new Date().toISOString().slice(0, 10)}`;
    repos.tasks.enqueue({
      jobType: "daily_planning",
      correlationId: `daily-${idem}`,
      idempotencyKey: idem,
      payload: {},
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
