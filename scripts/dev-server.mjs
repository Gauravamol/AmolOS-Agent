#!/usr/bin/env node
/**
 * Cross-platform dashboard launcher (Windows PowerShell/cmd, macOS, Linux).
 *
 * Replaces the old Unix-only dev script:
 *   cd apps/dashboard && next dev -p 3000 2>&1 | tee ../../dev.log
 * `tee` does not exist on Windows, so `npm run dev` crashed there with
 * "'tee' is not recognized as an internal or external command".
 *
 * What it does:
 * - Runs the REAL Next.js CLI (node node_modules/next/dist/bin/next) with the
 *   same arguments — no shell, no .cmd wrapper, so it works identically on
 *   every platform and arguments never need quoting.
 * - Streams the child's output to the console AND to dev.log at the repo root
 *   (the old `tee` behavior).
 * - Forwards SIGINT/SIGTERM to the child so Ctrl+C stops Next cleanly.
 *
 * Usage:
 *   npm run dev                       # next dev -p 3000 (logs to dev.log)
 *   npm run dev -- -p 3001            # passthrough args
 *   node scripts/dev-server.mjs dev|build|start [...args]
 */
import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dashboardDir = join(repoRoot, "apps", "dashboard");

/** Resolve Next's real CLI entry without a shell (no .cmd, no quoting). */
function resolveNextCli() {
  try {
    const require = createRequire(join(dashboardDir, "package.json"));
    const pkgJsonPath = require.resolve("next/package.json");
    return join(dirname(pkgJsonPath), "dist", "bin", "next");
  } catch {
    return null;
  }
}

const argv = process.argv.slice(2);
const COMMANDS = new Set(["dev", "build", "start"]);
const command = COMMANDS.has(argv[0]) ? argv[0] : "dev";
const extra = COMMANDS.has(argv[0]) ? argv.slice(1) : argv;

const DEFAULT_ARGS = {
  dev: ["dev", "-p", "3000"],
  build: ["build"],
  start: ["start", "-p", "3000"],
};
const nextArgs = extra.length > 0 ? [command, ...extra] : DEFAULT_ARGS[command];

const nextCli = resolveNextCli();
if (!nextCli || !existsSync(nextCli)) {
  console.error(
    "[dev-server] Next.js CLI nahi mila — pehle repository root par `npm install` chalao.",
  );
  process.exit(1);
}

// Dev output is tee'd to dev.log (matching the old `tee ../../dev.log`).
const logStream =
  command === "dev" ? createWriteStream(join(repoRoot, "dev.log"), { flags: "w" }) : null;
if (logStream) {
  logStream.write(
    `\n=== AmolOS-Agent dashboard dev server — ${new Date().toISOString()} ===\n`,
  );
}

const child = spawn(process.execPath, [nextCli, ...nextArgs], {
  cwd: dashboardDir,
  // Dev pipes stdout/stderr so we can tee; build/start inherit directly.
  stdio: logStream ? ["inherit", "pipe", "pipe"] : "inherit",
  env: {
    ...process.env,
    // The child's stdout is a pipe, so Next would disable colors even though
    // our own stdout is an interactive terminal — force them back on.
    FORCE_COLOR: process.stdout.isTTY ? "1" : process.env.FORCE_COLOR,
  },
});

if (logStream) {
  // 2>&1 | tee: stderr merges into stdout, everything lands in dev.log too.
  // (dev.log is closed in the exit handler below, after the last write.)
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      process.stdout.write(chunk);
      logStream.write(chunk);
    });
  }
}

const forward = (signal) => {
  try {
    child.kill(signal);
  } catch {
    /* child already gone */
  }
};
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));

child.on("error", (err) => {
  console.error("[dev-server] Next.js start nahi ho paya:", err.message);
  if (logStream) logStream.end();
  process.exit(1);
});

child.on("exit", (code, signal) => {
  const exitWith = () => process.exit(code ?? (signal ? 1 : 0));
  if (logStream) logStream.end(() => exitWith());
  else exitWith();
});
