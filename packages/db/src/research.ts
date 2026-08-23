import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { AppError } from "@amolos/core";
import type { ResearchReport } from "@amolos/research";
import type { ContentSelfEvaluation } from "@amolos/content";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import {
  campaignResearchReports,
  contentSelfEvaluations,
  contentPostmortems,
  contentLearningHypotheses,
  campaigns,
} from "./schema.js";

export interface ResearchReportRow {
  id: string;
  campaignId: string;
  researchStatus: string;
  sources: string;
  rules: string;
  resources: string;
  providedAssets: string;
  creatorExamples: string;
  patterns: string;
  observations: string;
  inferences: string;
  unknowns: string;
  conflicts: string;
  recommendations: string;
  recommendedMode: string | null;
  recommendedModeReasoning: string | null;
  modeConfidenceDelta: number;
  estimatedEffort: string | null;
  confidence: number;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface SelfEvaluationRow {
  id: string;
  contentId: string;
  campaignId: string | null;
  assetId: string | null;
  technicalScore: number | null;
  visualScore: number | null;
  audioScore: number | null;
  hookScore: number | null;
  campaignFitScore: number | null;
  platformFitScore: number | null;
  brandFitScore: number | null;
  originalityScore: number | null;
  complianceScore: number | null;
  overallScore: number | null;
  decision: string;
  issues: string;
  recommendations: string;
  complianceStatus: string;
  confidence: number;
  attempt: number;
  correlationId: string;
  createdAt: string;
}

export interface PostmortemRow {
  id: string;
  contentId: string;
  campaignId: string | null;
  strategyId: string | null;
  expectedResult: string;
  actualResult: string | null;
  performanceMetrics: string | null;
  observedOutcome: string | null;
  comparisonToCampaignExamples: string | null;
  hypotheses: string;
  confidence: number;
  recommendations: string;
  status: string;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearningHypothesisRow {
  id: string;
  hypothesis: string;
  evidence: string;
  evidenceCount: number;
  confidence: number;
  status: string;
  strategyId: string | null;
  campaignId: string | null;
  correlationId: string;
  createdAt: string;
  updatedAt: string;
}

/** Campaign research reports (upsert per campaign). */
export class ResearchRepo {
  constructor(private readonly db: DB) {}

  save(report: ResearchReport, correlationId: string): ResearchReportRow {
    return this.db.transaction(() => {
      const exists = this.db
        .select({ id: campaignResearchReports.id })
        .from(campaignResearchReports)
        .where(eq(campaignResearchReports.campaignId, report.campaignId))
        .all();
      const now = nowIso();
      const values = {
        campaignId: report.campaignId,
        researchStatus: report.researchStatus,
        sources: JSON.stringify(report.sources),
        rules: JSON.stringify(report.rules),
        resources: JSON.stringify(report.resources),
        providedAssets: JSON.stringify(report.providedAssets),
        creatorExamples: JSON.stringify(report.creatorExamples),
        patterns: JSON.stringify(report.patterns),
        observations: JSON.stringify(report.observations),
        inferences: JSON.stringify(report.inferences),
        unknowns: JSON.stringify(report.unknowns),
        conflicts: JSON.stringify(report.conflicts),
        recommendations: JSON.stringify(report.recommendations),
        recommendedMode: report.recommendedMode,
        recommendedModeReasoning: report.recommendedModeReasoning,
        modeConfidenceDelta: Math.round(report.modeConfidenceDelta * 100),
        estimatedEffort: report.estimatedEffort ? JSON.stringify(report.estimatedEffort) : null,
        confidence: Math.round(report.confidence * 100),
        correlationId,
        updatedAt: now,
      };
      let id: string;
      if (exists.length > 0) {
        id = exists[0]!.id;
        this.db.update(campaignResearchReports).set(values).where(eq(campaignResearchReports.id, id)).run();
      } else {
        id = randomUUID();
        this.db.insert(campaignResearchReports).values({ id, ...values, createdAt: now }).run();
      }
      return this.getByCampaignId(report.campaignId)!;
    });
  }

  getByCampaignId(campaignId: string): ResearchReportRow | null {
    const rows = this.db
      .select()
      .from(campaignResearchReports)
      .where(eq(campaignResearchReports.campaignId, campaignId))
      .all();
    return (rows[0] as ResearchReportRow | undefined) ?? null;
  }

  listRecent(limit = 20): Array<ResearchReportRow & { campaignName: string | null }> {
    const rows = this.db
      .select()
      .from(campaignResearchReports)
      .orderBy(desc(campaignResearchReports.updatedAt))
      .limit(limit)
      .all() as ResearchReportRow[];
    const names = new Map(
      this.db.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).all().map((c) => [c.id, c.name]),
    );
    return rows.map((r) => ({ ...r, campaignName: names.get(r.campaignId) ?? null }));
  }
}

/** Self-evaluation results (append per attempt). */
export class SelfEvaluationRepo {
  constructor(private readonly db: DB) {}

  save(evaluation: ContentSelfEvaluation, campaignId: string | null, assetId: string | null, attempt: number, correlationId: string): SelfEvaluationRow {
    const row = {
      id: randomUUID(),
      contentId: evaluation.contentId,
      campaignId,
      assetId,
      technicalScore: evaluation.technicalScore,
      visualScore: evaluation.visualScore,
      audioScore: evaluation.audioScore,
      hookScore: evaluation.hookScore,
      campaignFitScore: evaluation.campaignFitScore,
      platformFitScore: evaluation.platformFitScore,
      brandFitScore: evaluation.brandFitScore,
      originalityScore: evaluation.originalityScore,
      complianceScore: evaluation.complianceScore,
      overallScore: evaluation.overallScore,
      decision: evaluation.decision,
      issues: JSON.stringify(evaluation.issues),
      recommendations: JSON.stringify(evaluation.recommendations),
      complianceStatus: evaluation.complianceStatus,
      confidence: evaluation.confidence,
      attempt,
      correlationId,
      createdAt: nowIso(),
    };
    this.db.insert(contentSelfEvaluations).values(row).run();
    return row as unknown as SelfEvaluationRow;
  }

  latestByContent(contentId: string): SelfEvaluationRow | null {
    const rows = this.db
      .select()
      .from(contentSelfEvaluations)
      .where(eq(contentSelfEvaluations.contentId, contentId))
      .orderBy(desc(contentSelfEvaluations.createdAt))
      .limit(1)
      .all();
    return (rows[0] as SelfEvaluationRow | undefined) ?? null;
  }

  countAttempts(contentId: string): number {
    return this.db
      .select({ id: contentSelfEvaluations.id })
      .from(contentSelfEvaluations)
      .where(eq(contentSelfEvaluations.contentId, contentId))
      .all().length;
  }

  listRecent(limit = 50): SelfEvaluationRow[] {
    return this.db
      .select()
      .from(contentSelfEvaluations)
      .orderBy(desc(contentSelfEvaluations.createdAt))
      .limit(limit)
      .all() as SelfEvaluationRow[];
  }
}

/** Postmortems + learning hypotheses (§28–§29). */
export class LearningRepo {
  constructor(private readonly db: DB) {}

  savePostmortem(input: {
    contentId: string;
    campaignId: string | null;
    strategyId: string | null;
    expectedResult: string;
    hypotheses: string[];
    comparisonToCampaignExamples?: string | null;
    status?: string;
  }, correlationId: string): PostmortemRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      contentId: input.contentId,
      campaignId: input.campaignId,
      strategyId: input.strategyId,
      expectedResult: input.expectedResult,
      actualResult: null,
      performanceMetrics: null,
      observedOutcome: null,
      comparisonToCampaignExamples: input.comparisonToCampaignExamples ?? null,
      hypotheses: JSON.stringify(input.hypotheses),
      confidence: 0,
      recommendations: JSON.stringify([]),
      status: input.status ?? "INSUFFICIENT_DATA",
      correlationId,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(contentPostmortems).values(row).run();
    return row as unknown as PostmortemRow;
  }

  listPostmortems(limit = 50): PostmortemRow[] {
    return this.db
      .select()
      .from(contentPostmortems)
      .orderBy(desc(contentPostmortems.createdAt))
      .limit(limit)
      .all() as PostmortemRow[];
  }

  saveHypothesis(input: {
    hypothesis: string;
    evidence: string;
    evidenceCount: number;
    confidence: number;
    status?: string;
    strategyId?: string | null;
    campaignId?: string | null;
  }, correlationId: string): LearningHypothesisRow {
    const now = nowIso();
    const row = {
      id: randomUUID(),
      hypothesis: input.hypothesis,
      evidence: input.evidence,
      evidenceCount: input.evidenceCount,
      confidence: Math.round(input.confidence * 100),
      status: input.status ?? "PROPOSED",
      strategyId: input.strategyId ?? null,
      campaignId: input.campaignId ?? null,
      correlationId,
      createdAt: now,
      updatedAt: now,
    };
    this.db.insert(contentLearningHypotheses).values(row).run();
    return row as unknown as LearningHypothesisRow;
  }

  listHypotheses(limit = 50): LearningHypothesisRow[] {
    return this.db
      .select()
      .from(contentLearningHypotheses)
      .orderBy(desc(contentLearningHypotheses.createdAt))
      .limit(limit)
      .all() as LearningHypothesisRow[];
  }

  updateHypothesisStatus(id: string, status: string, evidenceCount: number, confidence: number): void {
    this.db
      .update(contentLearningHypotheses)
      .set({ status, evidenceCount, confidence: Math.round(confidence * 100), updatedAt: nowIso() })
      .where(eq(contentLearningHypotheses.id, id))
      .run();
  }
}

export function assertCampaignExistsP4(db: DB, campaignId: string): void {
  const rows = db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.id, campaignId)).all();
  if (rows.length === 0) {
    throw new AppError({ code: "DATABASE_ERROR", message: `Campaign not found: ${campaignId}`, source: "research-repo" });
  }
}
