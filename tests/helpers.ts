import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, createRepos, type DbHandle, type Repos } from "@amolos/db";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { fileURLToPath } from "node:url";

export function testKey(): string {
  return "a".repeat(64);
}

export interface TestDb {
  repos: Repos;
  handle: DbHandle;
  cleanup(): void;
}

export function makeTestDb(): TestDb {
  const dir = mkdtempSync(join(tmpdir(), "amolos-test-"));
  const handle = openDatabase(join(dir, "test.db"));
  const migrationsFolder = fileURLToPath(new URL("../packages/db/drizzle", import.meta.url));
  migrate(handle.db, { migrationsFolder });
  const repos = createRepos(handle);
  return {
    repos,
    handle,
    cleanup() {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
