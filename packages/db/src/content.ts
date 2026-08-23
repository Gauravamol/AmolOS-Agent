import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { ContentQualityScore, ComplianceResult, ContentIdea } from "@amolos/content";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import {
  contentStrategies,
  contentCalendarItems,
  contentIdeas,
  contentAssets,
  contentExperiments,
  contentQualityScores,
  complianceChecks,
} from "./schema.js";

export interface ContentStrategyRow {
  id: string;
  campaignId: string;
  executionPlanId: string | null;
  objective: string | null;
  audience: string | null;
  concept: string | null;
  hook: string | null;
  format: string | null;
  durationSeconds: number | null;
  storyStructure: string | null;
  visualDirection: string | null;
  script: string | null;
  cta: string | null;
  caption: string | null;
  hashtags: string;
  thumbnail: string | null;
  videoPrompt: string | null;
  imagePrompt: string | null;
  postingRecommendation: string | null;
  experimentHypothesis: string | null;
  status: string;
  provider: string | null;
  model: string | null;
  promptVersion: string | null;
  attempts: number;
  qualityScore: number | null;
  qualityReasoning: string | null;
  complianceStatus: string;
  complianceSummary: string | null;
  reasoning: string | null;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarItemRow {
  id: string;
  type: string;
  platform: string | null;
  campaignId: string | null;
  strategyId: string | null;
  scheduledAt: string | null;
  status: string;
  priority: number;
  reason: string;
  executionPlanId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentIdeaRow {
  id: string;
  type: string;
  concept: string;
  source: string;
  rationale: string;
  campaignId: string | null;
  status: string;
  createdAt: string;
}

export interface ContentAssetRow {
  id: string;
  campaignId: string | null;
  strategyId: string | null;
  sourceType: string;
  sourceReference: string | null;
  checksum: string | null;
  perceptualHash: string | null;
  provider: string | null;
  parentAssetId: string | null;
  assetPath: string | null;
  metadata: string;
  status: string;
  createdAt: string;
}

export interface ComplianceCheckRow {
  id: string;
  campaignId: string;
  targetType: string;
  targetId: string;
  status: string;
  checks: string;
  summary: string;
  correlationId: string;
  createdAt: string;
}

export interface SaveStrategyInput {
  campaignId: string;
  executionPlanId: string | null;
  promptVersion: string;
  strategy: {
    objective: string | null;
    audience: string | null;
    concept: string | null;
    hook: string | null;
    format: string | null;
    durationSeconds: number | null;
    storyStructure: string | null;
    visualDirection: string | null;
    script: string | null;
    cta: string | null;
    caption: string | null;
    hashtags: string[];
    thumbnail: string | null;
    videoPrompt: string | null;
    imagePrompt: string | null;
    postingRecommendation: string | null;
    experimentHypothesis: string | null;
  };
  status: string;
  provider: string | null;
  model: string | null;
  attempts: number;
  quality: ContentQualityScore | null;
  compliance: ComplianceResult | null;
  reasoning: string;
}

/** Strategies, calendar, ideas, assets, experiments, quality, compliance. */
export class ContentRepo {
  constructor(private readonly db: DB) {}

  // --- Strategies ---

  saveStrategy(input: SaveStrategyInput, correlationId: string): ContentStrategyRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      campaignId: input.campaignId,
      executionPlanId: input.executionPlanId,
      objective: input.strategy.objective,
      audience: input.strategy.audience,
      concept: input.strategy.concept,
      hook: input.strategy.hook,
      format: input.strategy.format,
      durationSeconds: input.strategy.durationSeconds,
      storyStructure: input.strategy.storyStructure,
      visualDirection: input.strategy.visualDirection,
      script: input.strategy.script,
      cta: input.strategy.cta,
      caption: input.strategy.caption,
      hashtags: JSON.stringify(input.strategy.hashtags),
      thumbnail: input.strategy.thumbnail,
      videoPrompt: input.strategy.videoPrompt,
      imagePrompt: input.strategy.imagePrompt,
      postingRecommendation: input.strategy.postingRecommendation,
      experimentHypothesis: input.strategy.experimentHypothesis,
      status: input.status,
      provider: input.provider,
      model: input.model,
      promptVersion: input.promptVersion,
      attempts: input.attempts,
      qualityScore: input.quality?.total ?? null,
      qualityReasoning: input.quality?.reasoning ?? null,
      complianceStatus: input.compliance?.status ?? "PENDING",
      complianceSummary: input.compliance?.summary ?? null,
      reasoning: input.reasoning,
      correlationId,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(contentStrategies).values(row).run();

    if (input.quality) {
      this.db
        .insert(contentQualityScores)
        .values({
          id: randomUUID(),
          targetType: "STRATEGY",
          targetId: row.id,
          factors: JSON.stringify(input.quality.factors),
          total: input.quality.total,
          reasoning: input.quality.reasoning,
          correlationId,
          createdAt: now,
        })
        .run();
    }
    if (input.compliance) {
      this.db
        .insert(complianceChecks)
        .values({
          id: randomUUID(),
          campaignId: input.campaignId,
          targetType: "STRATEGY",
          targetId: row.id,
          status: input.compliance.status,
          checks: JSON.stringify(input.compliance.checks),
          summary: input.compliance.summary,
          correlationId,
          createdAt: now,
        })
        .run();
    }
    return row as unknown as ContentStrategyRow;
  }

  getLatestStrategy(campaignId: string): ContentStrategyRow | null {
    const rows = this.db
      .select()
      .from(contentStrategies)
      .where(eq(contentStrategies.campaignId, campaignId))
      .orderBy(desc(contentStrategies.createdAt))
      .limit(1)
      .all();
    return (rows[0] as ContentStrategyRow | undefined) ?? null;
  }

  listStrategies(limit = 50): ContentStrategyRow[] {
    return this.db
      .select()
      .from(contentStrategies)
      .orderBy(desc(contentStrategies.createdAt))
      .limit(limit)
      .all() as ContentStrategyRow[];
  }

  // --- Calendar ---

  addCalendarItem(input: {
    type: string;
    platform: string | null;
    campaignId: string | null;
    strategyId: string | null;
    scheduledAt: string | null;
    status: string;
    priority: number;
    reason: string;
    executionPlanId: string | null;
  }): CalendarItemRow {
    const now = nowIso();
    const row = { id: randomUUID(), ...input, createdAt: now, updatedAt: now };
    this.db.insert(contentCalendarItems).values(row).run();
    return row as unknown as CalendarItemRow;
  }

  listCalendar(limit = 100): CalendarItemRow[] {
    return this.db
      .select()
      .from(contentCalendarItems)
      .orderBy(desc(contentCalendarItems.createdAt))
      .limit(limit)
      .all() as CalendarItemRow[];
  }

  /** Items created on the given date (YYYY-MM-DD) — capacity accounting. */
  calendarItemsOnDate(dateIso: string): CalendarItemRow[] {
    return this.db
      .select()
      .from(contentCalendarItems)
      .all()
      .filter((r) => (r as CalendarItemRow).createdAt.slice(0, 10) === dateIso) as CalendarItemRow[];
  }

  countCalendarTodayByType(dateIso: string): Record<string, number> {
    const rows = this.calendarItemsOnDate(dateIso);
    const out: Record<string, number> = {};
    for (const r of rows) out[r.type] = (out[r.type] ?? 0) + 1;
    return out;
  }

  updateCalendarItemStatus(id: string, status: string): void {
    this.db
      .update(contentCalendarItems)
      .set({ status, updatedAt: nowIso() })
      .where(eq(contentCalendarItems.id, id))
      .run();
  }

  // --- Ideas ---

  addIdea(idea: ContentIdea): ContentIdeaRow {
    const row = {
      id: idea.id,
      type: idea.type,
      concept: idea.concept,
      source: idea.source,
      rationale: idea.rationale,
      campaignId: idea.campaignId,
      status: idea.status,
      createdAt: nowIso(),
    };
    this.db.insert(contentIdeas).values(row).run();
    return row as unknown as ContentIdeaRow;
  }

  listIdeas(limit = 50): ContentIdeaRow[] {
    return this.db
      .select()
      .from(contentIdeas)
      .orderBy(desc(contentIdeas.createdAt))
      .limit(limit)
      .all() as ContentIdeaRow[];
  }

  // --- Assets ---

  addAsset(input: {
    campaignId: string | null;
    strategyId: string | null;
    sourceType: string;
    sourceReference: string | null;
    checksum: string | null;
    provider: string | null;
    metadata: Record<string, unknown>;
    status: string;
    assetPath?: string | null;
    perceptualHash?: string | null;
    parentAssetId?: string | null;
  }): ContentAssetRow {
    const row = {
      id: randomUUID(),
      ...input,
      assetPath: input.assetPath ?? null,
      perceptualHash: input.perceptualHash ?? null,
      parentAssetId: input.parentAssetId ?? null,
      metadata: JSON.stringify(input.metadata),
      createdAt: nowIso(),
    };
    this.db.insert(contentAssets).values(row).run();
    return row as unknown as ContentAssetRow;
  }

  listAssets(limit = 50): ContentAssetRow[] {
    return this.db
      .select()
      .from(contentAssets)
      .orderBy(desc(contentAssets.createdAt))
      .limit(limit)
      .all() as ContentAssetRow[];
  }

  // --- Experiments ---

  addExperiment(input: {
    name: string;
    hypothesis: string;
    variants: string[];
    metric: string;
    strategyId: string | null;
  }): string {
    const id = randomUUID();
    const now = nowIso();
    this.db
      .insert(contentExperiments)
      .values({
        id,
        name: input.name,
        hypothesis: input.hypothesis,
        variants: JSON.stringify(input.variants),
        metric: input.metric,
        status: "PROPOSED",
        strategyId: input.strategyId,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return id;
  }

  listExperiments(limit = 50) {
    return this.db
      .select()
      .from(contentExperiments)
      .orderBy(desc(contentExperiments.createdAt))
      .limit(limit)
      .all();
  }

  // --- Compliance ---

  listCompliance(limit = 50): ComplianceCheckRow[] {
    return this.db
      .select()
      .from(complianceChecks)
      .orderBy(desc(complianceChecks.createdAt))
      .limit(limit)
      .all() as ComplianceCheckRow[];
  }

  latestComplianceByCampaign(): Map<string, ComplianceCheckRow> {
    const rows = this.db
      .select()
      .from(complianceChecks)
      .orderBy(desc(complianceChecks.createdAt))
      .all() as ComplianceCheckRow[];
    const out = new Map<string, ComplianceCheckRow>();
    for (const row of rows) {
      if (!out.has(row.campaignId)) out.set(row.campaignId, row);
    }
    return out;
  }
}
