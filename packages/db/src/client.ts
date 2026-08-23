import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AppError } from "@amolos/core";

export type DB = BetterSQLite3Database<typeof schema>;

export interface DbHandle {
  db: DB;
  raw: Database.Database;
  close(): void;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Open (and create if needed) the SQLite database with WAL mode and
 * foreign keys enforced. Both pragmas are verified after being set —
 * the platform refuses to run without them (spec §17).
 */
export function openDatabase(dbPath: string): DbHandle {
  const abs = resolve(dbPath);
  mkdirSync(dirname(abs), { recursive: true });
  let raw: Database.Database;
  try {
    raw = new Database(abs);
  } catch (err) {
    throw new AppError({
      code: "DATABASE_ERROR",
      message: `Failed to open database at ${abs}: ${err instanceof Error ? err.message : String(err)}`,
      source: "db",
    });
  }
  raw.pragma("journal_mode = WAL");
  raw.pragma("foreign_keys = ON");
  raw.pragma("busy_timeout = 5000");

  const journalMode = raw.pragma("journal_mode", { simple: true });
  const foreignKeys = raw.pragma("foreign_keys", { simple: true });
  if (String(journalMode).toLowerCase() !== "wal") {
    raw.close();
    throw new AppError({ code: "DATABASE_ERROR", message: `WAL mode could not be enabled (got ${String(journalMode)})`, source: "db" });
  }
  if (Number(foreignKeys) !== 1) {
    raw.close();
    throw new AppError({ code: "DATABASE_ERROR", message: "Foreign keys could not be enabled", source: "db" });
  }

  const db = drizzle(raw, { schema });
  return {
    db,
    raw,
    close() {
      raw.close();
    },
  };
}
