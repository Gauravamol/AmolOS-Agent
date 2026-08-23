import { openDatabase, createRepos } from "@amolos/db";
import { loadEnv } from "@amolos/config";
import { Scheduler } from "./scheduler.js";
import { createJobHandlers } from "./jobs.js";
import { redactString } from "@amolos/security";

const env = loadEnv();
const handle = openDatabase(env.DATABASE_PATH);
const repos = createRepos(handle);
const scheduler = new Scheduler(repos, createJobHandlers());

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

scheduler.start(2000);
console.log(`[agent] worker ${scheduler.workerId} running on ${redactString(env.DATABASE_PATH)}`);

async function scheduleHealthChecks(): Promise<void> {
  setInterval(() => {
    const idem = `health_check:${Math.floor(Date.now() / 300_000)}`;
    repos.tasks.enqueue({
      jobType: "health_check",
      correlationId: `health-${idem}`,
      idempotencyKey: idem,
    });
  }, 60_000).unref?.();
}
void scheduleHealthChecks();

process.on("SIGINT", () => {
  console.log("[agent] shutting down");
  scheduler.stop();
  handle.close();
  process.exit(0);
});
