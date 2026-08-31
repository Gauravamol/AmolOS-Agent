import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDotEnvFile, ensureRuntimeSecrets, loadEnv, resetEnvCache } from "@amolos/config";

/**
 * Root-detection regression tests for the fresh-local-clone case (no .env at
 * all — exactly what a Windows machine sees after copying the project).
 *
 * Before the fix: with no .env, the dashboard (cwd apps/dashboard) and the
 * agent (cwd repo root) each self-healed into their OWN cwd — different
 * secrets, different relative DATABASE_PATH values → split-brain databases.
 * After: the npm-workspaces marker identifies the repo root, .env.runtime is
 * shared and paths resolve identically from any workspace.
 */
describe("loadDotEnvFile repo-root detection (no .env anywhere)", () => {
  const savedCwd = process.cwd();
  const original = { ...process.env };
  const KEYS = ["AUTH_SECRET", "DB_ENCRYPTION_KEY", "ADMIN_USERNAME", "ADMIN_PASSWORD", "DATABASE_PATH"];
  let dir: string;

  afterEach(() => {
    process.chdir(savedCwd);
    for (const key of KEYS) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
    resetEnvCache();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** Fake monorepo: root with a workspaces package.json + apps/dashboard. */
  function makeFakeRepo(): string {
    const root = mkdtempSync(join(tmpdir(), "amolos-repo-"));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "fake-monorepo", private: true, workspaces: ["apps/*", "packages/*"] }),
    );
    mkdirSync(join(root, "apps", "dashboard"), { recursive: true });
    return root;
  }

  function clearKeys(): void {
    for (const key of KEYS) delete process.env[key];
  }

  it("loads .env.runtime from the workspace root when cwd is a nested workspace and no .env exists", () => {
    dir = makeFakeRepo();
    writeFileSync(
      join(dir, ".env.runtime"),
      [
        "AUTH_SECRET=shared-secret-0123456789abcdef01",
        "DB_ENCRYPTION_KEY=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      ].join("\n"),
    );
    process.chdir(join(dir, "apps", "dashboard"));
    clearKeys();
    loadDotEnvFile();
    expect(process.env.AUTH_SECRET).toBe("shared-secret-0123456789abcdef01");
    expect(process.env.DB_ENCRYPTION_KEY).toBe(
      "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    );
  });

  it("ensureRuntimeSecrets writes to the workspace root, NOT the nested cwd (no split-brain)", () => {
    dir = makeFakeRepo();
    process.chdir(join(dir, "apps", "dashboard"));
    clearKeys();
    loadDotEnvFile();
    ensureRuntimeSecrets();
    // One shared runtime file at the repo root…
    expect(existsSync(join(dir, ".env.runtime"))).toBe(true);
    // …and none next to the dashboard's own cwd.
    expect(existsSync(join(dir, "apps", "dashboard", ".env.runtime"))).toBe(false);
    const content = readFileSync(join(dir, ".env.runtime"), "utf8");
    expect(content).toContain("AUTH_SECRET=");
    expect(content).toContain("DB_ENCRYPTION_KEY=");
    expect(process.env.ADMIN_PASSWORD).toBeDefined();
  });

  it("both workspaces resolve the SAME secrets and the same absolute DATABASE_PATH", () => {
    dir = makeFakeRepo();
    process.env.DATABASE_PATH = "./data/amolos.db";
    clearKeys();
    process.env.DATABASE_PATH = "./data/amolos.db";
    resetEnvCache();

    // Dashboard process: cwd = nested workspace.
    process.chdir(join(dir, "apps", "dashboard"));
    loadDotEnvFile();
    ensureRuntimeSecrets();
    const dashboardView = { auth: process.env.AUTH_SECRET, dbKey: process.env.DB_ENCRYPTION_KEY };
    resetEnvCache();

    // Agent process: cwd = repo root — must observe the SAME values (fresh
    // process-like state: unset the keys again, .env.runtime is the source).
    const generated = { auth: process.env.AUTH_SECRET, dbKey: process.env.DB_ENCRYPTION_KEY };
    clearKeys();
    resetEnvCache();
    process.chdir(dir);
    loadDotEnvFile();
    expect(process.env.AUTH_SECRET).toBe(generated.auth);
    expect(process.env.DB_ENCRYPTION_KEY).toBe(generated.dbKey);
    expect(dashboardView.auth).toBe(process.env.AUTH_SECRET);
    expect(dashboardView.dbKey).toBe(process.env.DB_ENCRYPTION_KEY);

    const env = loadEnv();
    expect(env.DATABASE_PATH).toBe(join(dir, "data", "amolos.db"));
  });

  it("a nested .env still wins over the repo root (closest-file behavior unchanged)", () => {
    dir = makeFakeRepo();
    writeFileSync(join(dir, ".env"), "AUTH_SECRET=root-env-secret-0123456789abcdef0\n");
    writeFileSync(
      join(dir, ".env.runtime"),
      "DB_ENCRYPTION_KEY=abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789\n",
    );
    clearKeys();
    process.chdir(join(dir, "apps", "dashboard"));
    loadDotEnvFile();
    expect(process.env.AUTH_SECRET).toBe("root-env-secret-0123456789abcdef0");
    // .env found → its directory is the root, and its sibling .env.runtime
    // still merges (fill-only).
    expect(process.env.DB_ENCRYPTION_KEY).toBe(
      "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
    );
  });
});
