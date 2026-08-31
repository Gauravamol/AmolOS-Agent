import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { browserSessions } from "./schema.js";

export interface BrowserSessionRow {
  id: string;
  platform: string;
  profileDir: string;
  status: string;
  evidence: string | null;
  screenshot: string | null;
  credentialId: string | null;
  lastCheckAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Real observed login outcomes — see schema.ts browserSessions docs. */
export const BROWSER_SESSION_STATUSES = [
  "NEVER_LOGGED_IN",
  "LOGGED_IN",
  "NEEDS_HUMAN",
  "INVALID_CREDENTIALS",
  "SELECTOR_DRIFT",
  "BROWSER_UNAVAILABLE",
] as const;

export type BrowserSessionStatus = (typeof BROWSER_SESSION_STATUSES)[number];

/**
 * Repository for per-platform browser login sessions (Phase 10).
 *
 * The agent logs into platforms with the operator's OWN account (email +
 * password from the credential vault) through a real browser with a
 * persistent profile. This repo persists the honest, observed login state so
 * the dashboard, discovery, join and submission flows can consult it.
 */
export class BrowserSessionRepo {
  constructor(private readonly db: DB) {}

  list(): BrowserSessionRow[] {
    return this.db.select().from(browserSessions).orderBy(desc(browserSessions.updatedAt)).all() as BrowserSessionRow[];
  }

  get(platform: string): BrowserSessionRow | null {
    const rows = this.db
      .select()
      .from(browserSessions)
      .where(eq(browserSessions.platform, platform.trim().toLowerCase()))
      .all();
    return (rows[0] as BrowserSessionRow | undefined) ?? null;
  }

  /** The observed login outcome for a platform (null when never attempted). */
  status(platform: string): BrowserSessionStatus | null {
    const row = this.get(platform);
    return row ? (row.status as BrowserSessionStatus) : null;
  }

  /** True only when the platform's own UI showed the account signed in. */
  isLoggedIn(platform: string): boolean {
    return this.get(platform)?.status === "LOGGED_IN";
  }

  /** Upsert the session row with a fresh, real observation. */
  record(input: {
    platform: string;
    profileDir: string;
    status: BrowserSessionStatus;
    evidence: string;
    screenshot?: string | null;
    credentialId?: string | null;
  }): BrowserSessionRow {
    const platform = input.platform.trim().toLowerCase();
    const now = nowIso();
    const existing = this.get(platform);
    if (existing) {
      this.db
        .update(browserSessions)
        .set({
          profileDir: input.profileDir,
          status: input.status,
          evidence: input.evidence,
          screenshot: input.screenshot ?? null,
          credentialId: input.credentialId ?? existing.credentialId,
          lastCheckAt: now,
          updatedAt: now,
        })
        .where(eq(browserSessions.id, existing.id))
        .run();
      return this.get(platform)!;
    }
    const row = {
      id: randomUUID(),
      platform,
      profileDir: input.profileDir,
      status: input.status,
      evidence: input.evidence,
      screenshot: input.screenshot ?? null,
      credentialId: input.credentialId ?? null,
      lastCheckAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(browserSessions).values(row).run();
    return row as BrowserSessionRow;
  }

  /** Forget a platform session (credential deleted / operator reset). */
  remove(platform: string): boolean {
    const existing = this.get(platform);
    if (!existing) return false;
    this.db.delete(browserSessions).where(eq(browserSessions.id, existing.id)).run();
    return true;
  }
}
