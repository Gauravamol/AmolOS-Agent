import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";

const envSchema = z.object({
  DATABASE_PATH: z.string().min(1).default("./data/amolos.db"),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  DB_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "DB_ENCRYPTION_KEY must be 64 hex chars (32 bytes)"),
  ADMIN_USERNAME: z.string().min(1).default("admin"),
  ADMIN_PASSWORD: z.string().min(8, "ADMIN_PASSWORD must be at least 8 characters"),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(24),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  ZAI_API_KEY: z.string().optional(),
  ZAI_BASE_URL: z.string().url().default("https://api.z.ai/api/paas/v4"),
  ZAI_MODEL: z.string().min(1).default("glm-4.5"),
  OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),
  OLLAMA_MODEL: z.string().min(1).default("llama3.1"),
  YOUTUBE_CLIENT_ID: z.string().optional(),
  YOUTUBE_CLIENT_SECRET: z.string().optional(),
  INSTAGRAM_CLIENT_ID: z.string().optional(),
  INSTAGRAM_CLIENT_SECRET: z.string().optional(),
  GMAIL_CLIENT_ID: z.string().optional(),
  GMAIL_CLIENT_SECRET: z.string().optional(),
  WHOP_API_KEY: z.string().optional(),
  TIKTOK_ACCESS_TOKEN: z.string().optional(),
  X_ACCESS_TOKEN: z.string().optional(),
  YOUTUBE_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_USER_ID: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Directory of the repository-root .env once found (see loadDotEnvFile). */
let dotenvRoot: string | undefined;

/** Name of the self-healing secrets file (gitignored; survives .env wipes). */
export const RUNTIME_ENV_FILE = ".env.runtime";

function parseEnvFile(path: string, apply: (key: string, value: string) => void): void {
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    apply(key, value);
  }
}

/** Cached workspace-root detection (package.json with a workspaces field). */
const workspaceRootCache = new Map<string, boolean>();

/** True when dir looks like the monorepo root (npm workspaces marker). */
function isWorkspaceRoot(dir: string): boolean {
  const cached = workspaceRootCache.get(dir);
  if (cached !== undefined) return cached;
  let result = false;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      workspaces?: unknown;
    };
    result =
      Array.isArray(pkg.workspaces) ||
      (typeof pkg.workspaces === "object" && pkg.workspaces !== null);
  } catch {
    result = false;
  }
  workspaceRootCache.set(dir, result);
  return result;
}

/** Merge .env.runtime values (fill-only) from the given root directory. */
function mergeRuntimeEnvFile(root: string): void {
  const runtimeFile = join(root, RUNTIME_ENV_FILE);
  if (!existsSync(runtimeFile)) return;
  parseEnvFile(runtimeFile, (key, value) => {
    if (process.env[key] === undefined) process.env[key] = value;
  });
}

/**
 * Load the first `.env` file found walking up from cwd (or the module's own
 * repository root) without overriding variables already present in the real
 * environment. Hand-rolled (no dependency) so the agent, scripts, dashboard
 * and tests all share one configuration source. Explicitly exported vars
 * always win over file values.
 *
 * Root detection (why a plain walk-up is not enough):
 * - The closest `.env` still wins and stops the search immediately.
 * - With NO `.env` anywhere (a fresh clone on a local machine — exactly the
 *   Windows local-setup case), the walk previously found nothing, so
 *   ensureRuntimeSecrets() wrote `.env.runtime` next to each process's OWN
 *   cwd. The dashboard (cwd apps/dashboard) and the agent (cwd repo root)
 *   then generated DIFFERENT secrets and DIFFERENT relative database paths —
 *   a split-brain: two databases, two encryption keys. We therefore also
 *   detect the repository root via the npm-workspaces marker in package.json
 *   and use it as the root when no `.env` exists, so `.env.runtime` is shared
 *   and relative DATABASE_PATH values resolve identically from any workspace.
 * - The walk stops at the repository boundary; a stray `.env` above the repo
 *   is never picked up.
 *
 * After the root is resolved, the sibling `.env.runtime` file (if present) is
 * merged the same way — that file is written by ensureRuntimeSecrets() and
 * holds the generated secrets that keep the system bootable after a platform
 * `.env` wipe. Real environment variables always win over both files.
 */
export function loadDotEnvFile(explicitPath?: string): void {
  const apply = (key: string, value: string): void => {
    if (process.env[key] === undefined) process.env[key] = value;
  };
  if (explicitPath) {
    const path = resolve(explicitPath);
    if (!existsSync(path)) return;
    parseEnvFile(path, apply);
    dotenvRoot = dirname(path);
    mergeRuntimeEnvFile(dotenvRoot);
    return;
  }
  // Walk up from cwd: closest .env wins; otherwise stop at the repo root.
  let dir = process.cwd();
  let envDir: string | undefined;
  let repoRoot: string | undefined;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, ".env"))) {
      envDir = dir;
      break;
    }
    if (repoRoot === undefined && isWorkspaceRoot(dir)) repoRoot = dir;
    if (repoRoot !== undefined) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const root = envDir ?? repoRoot;
  if (!root) return;
  if (envDir !== undefined) {
    parseEnvFile(join(root, ".env"), apply);
  }
  dotenvRoot = root;
  mergeRuntimeEnvFile(root);
}

/**
 * Self-healing secrets (non-production only): the hosting platform resets
 * `.env` to a stub, which previously left the system unbootable. When a
 * REQUIRED secret is ABSENT we generate it once and persist it to
 * `.env.runtime` (gitignored) next to the root `.env`, then apply it to the
 * process environment. Existing values are NEVER overridden, and an INVALID
 * value (wrong length/format) still fails fast in loadEnv() — this helper
 * only fills gaps, it never repairs broken configuration silently.
 */
export function ensureRuntimeSecrets(): void {
  if (process.env.NODE_ENV === "production") return;
  const root = dotenvRoot ?? process.cwd();
  const runtimeFile = join(root, RUNTIME_ENV_FILE);
  const fileValues = new Map<string, string>();
  if (existsSync(runtimeFile)) {
    try {
      parseEnvFile(runtimeFile, (key, value) => fileValues.set(key, value));
    } catch {
      // Unreadable runtime file — treat as absent; generation re-appends.
    }
  }
  const generators: Array<[string, () => string]> = [
    ["AUTH_SECRET", () => randomBytes(48).toString("hex")],
    ["DB_ENCRYPTION_KEY", () => randomBytes(32).toString("hex")],
    ["ADMIN_USERNAME", () => "admin"],
    // Documented sandbox default (dev convenience; production must set its own).
    ["ADMIN_PASSWORD", () => "AmolAdmin!2026"],
  ];
  const missing: Array<[string, string]> = [];
  for (const [key, generate] of generators) {
    if (process.env[key] !== undefined) continue;
    const fromFile = fileValues.get(key);
    if (fromFile !== undefined) {
      process.env[key] = fromFile;
      continue;
    }
    missing.push([key, generate()]);
  }
  if (missing.length === 0) return;
  try {
    const lines = ["", "# Auto-generated by ensureRuntimeSecrets() — survives .env resets. Delete to rotate."];
    for (const [key, value] of missing) {
      lines.push(`${key}=${value}`);
      process.env[key] = value;
    }
    appendFileSync(runtimeFile, `${lines.join("\n")}\n`, "utf8");
  } catch {
    // Read-only filesystem: apply to the process environment only.
  }
}

/** Parse environment once; throws (fail-fast) on invalid required configuration. */
export function loadEnv(env: Record<string, string | undefined> = process.env): Env {
  if (cached) return cached;
  if (env === process.env) {
    loadDotEnvFile();
    ensureRuntimeSecrets();
  }
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${details}`);
  }
  // Resolve a relative DATABASE_PATH against the repository root (where the
  // root .env was found) so the dashboard (cwd apps/dashboard), the agent
  // (cwd repo root) and scripts all open the SAME database file.
  const data = parsed.data;
  if (!isAbsolute(data.DATABASE_PATH) && dotenvRoot) {
    data.DATABASE_PATH = join(dotenvRoot, data.DATABASE_PATH);
  }
  cached = data;
  return cached;
}

/** Test helper: reset cached config. */
export function resetEnvCache(): void {
  cached = undefined;
}

/** Which external credentials are currently configured (names/booleans only). */
export function credentialStatus(env: Env) {
  return {
    zai: Boolean(env.ZAI_API_KEY),
    youtube: Boolean(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET),
    instagram: Boolean(env.INSTAGRAM_CLIENT_ID && env.INSTAGRAM_CLIENT_SECRET),
    gmail: Boolean(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET),
    whop: Boolean(env.WHOP_API_KEY),
  };
}
