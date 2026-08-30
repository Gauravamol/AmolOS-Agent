import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { AnalyticsSnapshot, RawPlatformMetric } from "@amolos/integrations";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { platformPosts, analyticsSnapshots } from "./schema.js";

export interface PlatformPostRow {
  id: string;
  platformPostId: string;
  platform: string;
  accountId: string | null;
  campaignId: string | null;
  contentId: string;
  assetId: string | null;
  url: string | null;
  status: string;
  publishedAt: string | null;
  idempotencyKey: string;
  correlationId: string;
  metadata: string;
  verificationStatus: string | null;
  verificationDetail: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AnalyticsSnapshotRow {
  id: string;
  platformPostId: string;
  platform: string;
  campaignId: string | null;
  contentId: string | null;
  capturedAt: string;
  ageLabel: string;
  metrics: string;
  notes: string | null;
  correlationId: string;
  createdAt: string;
}

/** Platform post repository — idempotency-keyed, immutable once PUBLISHED. */
export class PlatformPostRepo {
  constructor(private readonly db: DB) {}

  /** Idempotency contract: returns any existing record for the key. */
  getByIdempotencyKey(key: string): PlatformPostRow | null {
    const rows = this.db.select().from(platformPosts).where(eq(platformPosts.idempotencyKey, key)).all();
    return (rows[0] as PlatformPostRow | undefined) ?? null;
  }

  insert(input: {
    platformPostId: string;
    platform: string;
    accountId?: string | null;
    campaignId?: string | null;
    contentId: string;
    assetId?: string | null;
    url?: string | null;
    status: string;
    publishedAt?: string | null;
    idempotencyKey: string;
    correlationId: string;
    metadata?: Record<string, unknown>;
  }): PlatformPostRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      platformPostId: input.platformPostId,
      platform: input.platform,
      accountId: input.accountId ?? null,
      campaignId: input.campaignId ?? null,
      contentId: input.contentId,
      assetId: input.assetId ?? null,
      url: input.url ?? null,
      status: input.status,
      publishedAt: input.publishedAt ?? null,
      idempotencyKey: input.idempotencyKey,
      correlationId: input.correlationId,
      metadata: JSON.stringify(input.metadata ?? {}),
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(platformPosts).values(row).run();
    return row as unknown as PlatformPostRow;
  }

  updateStatus(id: string, status: string, extra?: { verificationStatus?: string; verificationDetail?: string; errorCode?: string; errorMessage?: string; publishedAt?: string | null; url?: string | null }): void {
    this.db
      .update(platformPosts)
      .set({ status, updatedAt: nowIso(), ...extra })
      .where(eq(platformPosts.id, id))
      .run();
  }

  list(limit = 50): PlatformPostRow[] {
    return this.db.select().from(platformPosts).orderBy(desc(platformPosts.createdAt)).limit(limit).all() as PlatformPostRow[];
  }

  listByCampaign(campaignId: string): PlatformPostRow[] {
    return this.db.select().from(platformPosts).where(eq(platformPosts.campaignId, campaignId)).orderBy(desc(platformPosts.createdAt)).all() as PlatformPostRow[];
  }

  getById(id: string): PlatformPostRow | null {
    const rows = this.db.select().from(platformPosts).where(eq(platformPosts.id, id)).all();
    return (rows[0] as PlatformPostRow | undefined) ?? null;
  }
}

/** Analytics snapshots — append-only, historical data is immutable (§27). */
export class AnalyticsRepo {
  constructor(private readonly db: DB) {}

  appendSnapshot(snapshot: AnalyticsSnapshot, campaignId: string | null, contentId: string | null): AnalyticsSnapshotRow {
    const row = {
      id: randomUUID(),
      platformPostId: snapshot.platformPostId,
      platform: snapshot.platform,
      campaignId,
      contentId,
      capturedAt: snapshot.capturedAt,
      ageLabel: snapshot.ageLabel,
      metrics: JSON.stringify(snapshot.metrics),
      notes: snapshot.notes,
      correlationId: snapshot.correlationId,
      createdAt: nowIso(),
    };
    this.db.insert(analyticsSnapshots).values(row).run();
    return row as unknown as AnalyticsSnapshotRow;
  }

  listByPost(platformPostId: string): AnalyticsSnapshotRow[] {
    return this.db
      .select()
      .from(analyticsSnapshots)
      .where(eq(analyticsSnapshots.platformPostId, platformPostId))
      .orderBy(analyticsSnapshots.capturedAt)
      .all() as AnalyticsSnapshotRow[];
  }

  listByCampaign(campaignId: string, limit = 100): AnalyticsSnapshotRow[] {
    return this.db
      .select()
      .from(analyticsSnapshots)
      .where(eq(analyticsSnapshots.campaignId, campaignId))
      .orderBy(desc(analyticsSnapshots.capturedAt))
      .limit(limit)
      .all() as AnalyticsSnapshotRow[];
  }

  listRecent(limit = 50): AnalyticsSnapshotRow[] {
    return this.db.select().from(analyticsSnapshots).orderBy(desc(analyticsSnapshots.capturedAt)).limit(limit).all() as AnalyticsSnapshotRow[];
  }

  countToday(): number {
    const today = new Date().toISOString().slice(0, 10);
    return this.db.select({ id: analyticsSnapshots.id }).from(analyticsSnapshots).all().filter((r) => (r as AnalyticsSnapshotRow).createdAt.slice(0, 10) === today).length;
  }
}
