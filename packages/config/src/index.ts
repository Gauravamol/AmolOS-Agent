import { existsSync, readFileSync } from "node:fs";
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
  YOUTUBE_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_ACCESS_TOKEN: z.string().optional(),
  INSTAGRAM_USER_ID: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Directory of the repository-root .env once found (see loadDotEnvFile). */
let dotenvRoot: string | undefined;

/**
 * Load the first `.env` file found walking up from cwd (or the module's own
 * repository root) without overriding variables already present in the real
 * environment. Hand-rolled (no dependency) so the agent, scripts, dashboard
 * and tests all share one configuration source. Explicitly exported vars
 * always win over file values.
 */
export function loadDotEnvFile(explicitPath?: string): void {
  const candidates: string[] = [];
  if (explicitPath) candidates.push(resolve(explicitPath));
  // Walk up from cwd looking for the repository-root .env
  let dir = process.cwd();
  for (let i = 0; i < 8; i++) {
    candidates.push(join(dir, ".env"));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    for (const line of readFileSync(candidate, "utf8").split(/\r?\n/)) {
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
      if (process.env[key] === undefined) process.env[key] = value;
    }
    dotenvRoot = dirname(candidate);
    return;
  }
}

/** Parse environment once; throws (fail-fast) on invalid required configuration. */
export function loadEnv(env: Record<string, string | undefined> = process.env): Env {
  if (cached) return cached;
  if (env === process.env) loadDotEnvFile();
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
