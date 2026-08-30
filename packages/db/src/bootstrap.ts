/**
 * Self-healing database bootstrap.
 *
 * The hosting sandbox can be reset at any time (the `.env` stub and a missing
 * data directory previously left both the agent and the dashboard unbootable).
 * `ensureDatabase()` makes every entry point self-sufficient:
 *
 *   1. If the schema is missing, drizzle migrations are applied — guarded by
 *      a directory lock so the agent and the dashboard racing on first boot
 *      cannot migrate concurrently.
 *   2. If no admin user exists, one is created from the supplied credentials
 *      (the documented sandbox default when nothing better is configured).
 *   3. The provider connection rows are ensured so the Accounts page renders
 *      an honest REQUIRES_CREDENTIALS / NOT_CONNECTED state.
 *
 * Everything here is idempotent and safe to call on every boot.
 */

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { DbHandle } from "./client.js";
import { hashPasswordSync } from "@amolos/security";

export interface EnsureDatabaseOptions {
  /** Admin credentials for first-boot seeding (skipped when a user exists). */
  adminUsername?: string;
  adminPassword?: string;
  /** Provider rows to ensure (defaults to the five known integrations). */
  providers?: Array<{ provider: string; credentialsConfigured: boolean }>;
}

const DEFAULT_PROVIDERS: Array<{ provider: string; credentialsConfigured: boolean }> = [
  { provider: "youtube", credentialsConfigured: false },
  { provider: "instagram", credentialsConfigured: false },
  { provider: "gmail", credentialsConfigured: false },
  { provider: "whop", credentialsConfigured: false },
  { provider: "zai", credentialsConfigured: false },
];

/** Locate packages/db/drizzle from cwd by walking up (works from any workspace). */
function findMigrationsFolder(): string {
  // Preferred: relative to this module (works under tsx/bun and Next server).
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    for (let dir = here; ; ) {
      const candidate = join(dir, "drizzle");
      if (existsSync(join(candidate, "meta", "_journal.json"))) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // import.meta.url unavailable — fall through to the cwd walk.
  }
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "packages", "db", "drizzle");
    if (existsSync(join(candidate, "meta", "_journal.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    "Drizzle migrations folder not found (expected packages/db/drizzle) — run `npm run db:generate` first.",
  );
}

function sleepSyncMs(ms: number): void {
  // A true synchronous sleep (Node allows Atomics.wait on the main thread) —
  // no busy-wait while the other process finishes migrating.
  const cell = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(cell, 0, 0, ms);
}

function acquireMigrationLock(dbFile: string): string | null {
  const lockDir = join(dirname(resolve(dbFile)), ".amolos-migrate.lock");
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      mkdirSync(lockDir);
      return lockDir;
    } catch {
      if (Date.now() > deadline) return null;
      sleepSyncMs(400);
    }
  }
}

function releaseMigrationLock(lockDir: string | null): void {
  if (!lockDir) return;
  try {
    rmSync(lockDir, { recursive: true, force: true });
  } catch {
    // Stale lock dir left behind; harmless (never blocks beyond deadline).
  }
}

/**
 * Apply migrations + seed first-boot essentials. Returns what happened so
 * callers can log it honestly. Safe to call on every process start —
 * drizzle's journal-based migrate() is a fast no-op when current.
 */
export function ensureDatabase(
  handle: DbHandle,
  opts: EnsureDatabaseOptions = {},
): { migrated: boolean; seededAdmin: boolean; ensuredProviders: number } {
  const db = handle.raw;
  const tableNames = () =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name);
  const before = tableNames();

  // Always run the journal-based migrate under the cross-process lock — it
  // applies only PENDING migrations (fresh schema AND later additions like
  // the credential-vault tables on an existing database).
  const lockDir = acquireMigrationLock(db.name);
  try {
    migrate(handle.db, { migrationsFolder: findMigrationsFolder() });
  } finally {
    releaseMigrationLock(lockDir);
  }
  const after = tableNames();
  const migrated = before.length !== after.length || after.length !== new Set(after).size;

  let seededAdmin = false;
  const userCount = (db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number } | undefined)?.c ?? 0;
  if (userCount === 0 && opts.adminUsername && opts.adminPassword) {
    db.prepare(
      "INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, 'admin', ?, ?)",
    ).run(
      crypto.randomUUID(),
      opts.adminUsername,
      hashPasswordSync(opts.adminPassword),
      new Date().toISOString(),
      new Date().toISOString(),
    );
    seededAdmin = true;
  }

  const providers = opts.providers ?? DEFAULT_PROVIDERS;
  let ensuredProviders = 0;
  const existing = new Set(
    (db.prepare("SELECT provider FROM oauth_connections").all() as Array<{ provider: string }>).map(
      (r) => r.provider,
    ),
  );
  for (const p of providers) {
    if (existing.has(p.provider)) continue;
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO oauth_connections (id, provider, status, encrypted_credentials, account_name, scopes, last_checked_at, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)",
    ).run(
      crypto.randomUUID(),
      p.provider,
      p.credentialsConfigured ? "NOT_CONNECTED" : "REQUIRES_CREDENTIALS",
      now,
      now,
    );
    ensuredProviders++;
  }

  return { migrated, seededAdmin, ensuredProviders };
}
