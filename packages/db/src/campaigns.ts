import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { AppError, newCorrelationId } from "@amolos/core";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { campaigns, campaignStateHistory } from "./schema.js";
import { ObservabilityRepo } from "./observability.js";
import { TaskRepository } from "./task-repo.js";

export interface NewCampaignInput {
  source: string;
  sourceUrl?: string | null;
  externalId?: string | null;
  name: string;
  description?: string | null;
  deadline?: string | null;
  rewardModel?: string | null;
  cpmAdvertised?: number | null;
  platforms: string[];
  requirements?: string | null;
}

export interface CampaignRow {
  id: string;
  source: string;
  sourceUrl: string | null;
  externalId: string | null;
  name: string;
  description: string | null;
  status: string;
  deadline: string | null;
  rewardModel: string | null;
  cpmAdvertised: number | null;
  platforms: string;
  requirements: string | null;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Campaign repository. Every new campaign — manual or discovered by a
 * future CampaignSource — enters the SAME pipeline: persisted as
 * DISCOVERED with history, an event, an audit record, and an intake
 * task enqueued for the agent worker (spec §10).
 */
export class CampaignRepository {
  constructor(
    private readonly db: DB,
    private readonly tasks: TaskRepository,
    private readonly events: ObservabilityRepo,
  ) {}

  create(input: NewCampaignInput, actor: string): CampaignRow {
    return this.db.transaction(() => {
      const correlationId = newCorrelationId();
      const now = nowIso();
      const row = {
        id: randomUUID(),
        source: input.source,
        sourceUrl: input.sourceUrl ?? null,
        externalId: input.externalId ?? null,
        name: input.name,
        description: input.description ?? null,
        status: "DISCOVERED",
        deadline: input.deadline ?? null,
        rewardModel: input.rewardModel ?? null,
        cpmAdvertised: input.cpmAdvertised ?? null,
        platforms: JSON.stringify(input.platforms),
        requirements: input.requirements ?? null,
        correlationId,
        createdAt: now,
        updatedAt: now,
      };
      try {
        this.db.insert(campaigns).values(row).run();
      } catch (err) {
        throw new AppError({
          code: "CONFLICT_ERROR",
          message:
            err instanceof Error && err.message.includes("UNIQUE")
              ? "A campaign with the same source and external id already exists"
              : `Failed to create campaign: ${err instanceof Error ? err.message : String(err)}`,
          source: "campaign-repo",
          correlationId,
          cause: err,
        });
      }
      this.db
        .insert(campaignStateHistory)
        .values({
          id: randomUUID(),
          campaignId: row.id,
          fromState: null,
          toState: "DISCOVERED",
          transitionReason: `Campaign entered via ${input.source} source`,
          actor,
          correlationId,
          createdAt: now,
        })
        .run();
      this.events.emitEvent({
        eventType: "CAMPAIGN_DISCOVERED",
        actor,
        correlationId,
        campaignId: row.id,
        payload: { source: input.source, name: input.name },
      });
      this.events.audit({
        action: "campaign.create",
        actor,
        targetType: "campaign",
        targetId: row.id,
        correlationId,
      });
      this.tasks.enqueue({
        jobType: "campaign_intake",
        correlationId,
        campaignId: row.id,
        idempotencyKey: `campaign_intake:${row.id}`,
        payload: { campaignId: row.id },
      });
      return row as unknown as CampaignRow;
    }) as unknown as CampaignRow;
  }

  getById(id: string): CampaignRow | null {
    const rows = this.db.select().from(campaigns).where(eq(campaigns.id, id)).all();
    return (rows[0] as CampaignRow | undefined) ?? null;
  }

  list(): CampaignRow[] {
    return this.db
      .select()
      .from(campaigns)
      .orderBy(desc(campaigns.createdAt))
      .all() as CampaignRow[];
  }

  listByStatus(status: string): CampaignRow[] {
    return this.db
      .select()
      .from(campaigns)
      .where(eq(campaigns.status, status))
      .all() as CampaignRow[];
  }

  getHistory(campaignId: string) {
    return this.db
      .select()
      .from(campaignStateHistory)
      .where(eq(campaignStateHistory.campaignId, campaignId))
      .orderBy(campaignStateHistory.createdAt)
      .all();
  }

  /** Discovery dedupe: does a campaign already exist for this source URL? */
  getBySourceUrl(sourceUrl: string): CampaignRow | null {
    const rows = this.db
      .select()
      .from(campaigns)
      .where(eq(campaigns.sourceUrl, sourceUrl))
      .limit(1)
      .all();
    return (rows[0] as CampaignRow | undefined) ?? null;
  }
}
