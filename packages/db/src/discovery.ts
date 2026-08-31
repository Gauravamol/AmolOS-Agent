import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { AppError } from "@amolos/core";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { discoverySources } from "./schema.js";

export interface DiscoverySourceRow {
  id: string;
  url: string;
  label: string | null;
  enabled: number;
  createdBy: string | null;
  lastScanAt: string | null;
  lastStatus: string;
  lastSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScanSummary {
  found: number;
  created: number;
  duplicates: number;
  errors: string[];
  reason?: string;
  /** Phase 10: pages re-rendered in the real browser during this scan. */
  rendered?: number;
}

/**
 * Repository for operator-configured public listing sources (Phase 9
 * automated campaign discovery). Scans are executed by the
 * campaign_discovery agent job; this repo persists sources and their last
 * scan outcome so the dashboard shows honest per-source status.
 */
export class DiscoveryRepo {
  constructor(private readonly db: DB) {}

  list(): DiscoverySourceRow[] {
    return this.db
      .select()
      .from(discoverySources)
      .orderBy(desc(discoverySources.createdAt))
      .all() as DiscoverySourceRow[];
  }

  listEnabled(): DiscoverySourceRow[] {
    return this.db
      .select()
      .from(discoverySources)
      .where(eq(discoverySources.enabled, 1))
      .orderBy(desc(discoverySources.createdAt))
      .all() as DiscoverySourceRow[];
  }

  getById(id: string): DiscoverySourceRow | null {
    const rows = this.db.select().from(discoverySources).where(eq(discoverySources.id, id)).all();
    return (rows[0] as DiscoverySourceRow | undefined) ?? null;
  }

  getByUrl(url: string): DiscoverySourceRow | null {
    const rows = this.db.select().from(discoverySources).where(eq(discoverySources.url, url)).all();
    return (rows[0] as DiscoverySourceRow | undefined) ?? null;
  }

  add(input: { url: string; label?: string | null; createdBy?: string | null }): DiscoverySourceRow {
    const url = input.url.trim();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: "Source URL is not a valid absolute URL (include https://)",
        source: "discovery-repo",
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: "Source URL must use http or https",
        source: "discovery-repo",
      });
    }
    if (this.getByUrl(url)) {
      throw new AppError({
        code: "CONFLICT_ERROR",
        message: "This source URL is already configured",
        source: "discovery-repo",
      });
    }
    const now = nowIso();
    const row = {
      id: randomUUID(),
      url,
      label: input.label?.trim() || null,
      enabled: 1,
      createdBy: input.createdBy ?? null,
      lastScanAt: null,
      lastStatus: "NEVER_SCANNED",
      lastSummary: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(discoverySources).values(row).run();
    return row as DiscoverySourceRow;
  }

  remove(id: string): boolean {
    const existing = this.getById(id);
    if (!existing) return false;
    this.db.delete(discoverySources).where(eq(discoverySources.id, id)).run();
    return true;
  }

  setEnabled(id: string, enabled: boolean): DiscoverySourceRow | null {
    const existing = this.getById(id);
    if (!existing) return null;
    this.db
      .update(discoverySources)
      .set({ enabled: enabled ? 1 : 0, updatedAt: nowIso() })
      .where(eq(discoverySources.id, id))
      .run();
    return this.getById(id);
  }

  /** Record the honest outcome of a scan (called by the discovery job). */
  recordScan(id: string, status: "OK" | "EMPTY" | "ERROR", summary: ScanSummary): void {
    this.db
      .update(discoverySources)
      .set({
        lastScanAt: nowIso(),
        lastStatus: status,
        lastSummary: JSON.stringify(summary),
        updatedAt: nowIso(),
      })
      .where(eq(discoverySources.id, id))
      .run();
  }
}
