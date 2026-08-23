import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { EvidenceKind } from "@amolos/core";
import { AppError } from "@amolos/core";
import type { DB } from "./client.js";
import { nowIso } from "./client.js";
import { campaignRules, campaignScores, agentDecisions, campaigns } from "./schema.js";

export interface RuleRow {
  id: string;
  campaignId: string;
  ruleKey: string;
  value: string | null;
  evidence: string;
  sourceReference: string | null;
  createdAt: string;
}

export interface ScoreRow {
  id: string;
  campaignId: string;
  trustScore: number | null;
  economicScore: number | null;
  effortScore: number | null;
  riskScore: number | null;
  audienceFitScore: number | null;
  totalScore: number | null;
  reasoning: string | null;
  confidence: number | null;
  correlationId: string;
  createdAt: string;
}

export interface DecisionRow {
  id: string;
  campaignId: string;
  decision: string;
  reasoning: string;
  scoreId: string | null;
  correlationId: string;
  createdAt: string;
}

export interface NewRuleInput {
  ruleKey: string;
  value: string;
  evidence: EvidenceKind;
  sourceReference: string | null;
}

export interface NewScoreInput {
  trustScore: number;
  economicScore: number | null;
  effortScore: number;
  riskScore: number;
  audienceFitScore: number | null;
  totalScore: number | null;
  reasoning: string;
  confidence: number;
}

export interface NewDecisionInput {
  decision: string;
  reasoning: string;
  scoreId: string | null;
}

/**
 * Persistence for the Phase 2 intelligence outputs: extracted rules,
 * computed scores and agent decisions. Scores are append-only (a campaign
 * can be re-scored when rules change); readers use the latest row.
 */
export class IntelligenceRepo {
  constructor(private readonly db: DB) {}

  /** Replace the rule set for a campaign (idempotent re-analysis). */
  saveRules(campaignId: string, rules: NewRuleInput[], correlationId: string): void {
    this.db.transaction(() => {
      const campaign = this.db
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(eq(campaigns.id, campaignId))
        .all();
      if (campaign.length === 0) {
        throw new AppError({
          code: "DATABASE_ERROR",
          message: `Campaign not found: ${campaignId}`,
          source: "intelligence-repo",
          correlationId,
        });
      }
      this.db.delete(campaignRules).where(eq(campaignRules.campaignId, campaignId)).run();
      const now = nowIso();
      for (const r of rules) {
        this.db
          .insert(campaignRules)
          .values({
            id: randomUUID(),
            campaignId,
            ruleKey: r.ruleKey,
            value: r.value,
            evidence: r.evidence,
            sourceReference: r.sourceReference,
            createdAt: now,
          })
          .run();
      }
    });
  }

  getRules(campaignId: string): RuleRow[] {
    return this.db
      .select()
      .from(campaignRules)
      .where(eq(campaignRules.campaignId, campaignId))
      .orderBy(campaignRules.ruleKey)
      .all() as RuleRow[];
  }

  saveScore(campaignId: string, score: NewScoreInput, correlationId: string): ScoreRow {
    const row = {
      id: randomUUID(),
      campaignId,
      trustScore: score.trustScore,
      economicScore: score.economicScore,
      effortScore: score.effortScore,
      riskScore: score.riskScore,
      audienceFitScore: score.audienceFitScore,
      totalScore: score.totalScore,
      reasoning: score.reasoning,
      confidence: score.confidence,
      correlationId,
      createdAt: nowIso(),
    };
    this.db.insert(campaignScores).values(row).run();
    return row as unknown as ScoreRow;
  }

  getLatestScore(campaignId: string): ScoreRow | null {
    const rows = this.db
      .select()
      .from(campaignScores)
      .where(eq(campaignScores.campaignId, campaignId))
      .orderBy(desc(campaignScores.createdAt))
      .limit(1)
      .all();
    return (rows[0] as ScoreRow | undefined) ?? null;
  }

  listScores(campaignId: string): ScoreRow[] {
    return this.db
      .select()
      .from(campaignScores)
      .where(eq(campaignScores.campaignId, campaignId))
      .orderBy(desc(campaignScores.createdAt))
      .all() as ScoreRow[];
  }

  saveDecision(campaignId: string, decision: NewDecisionInput, correlationId: string): DecisionRow {
    const row = {
      id: randomUUID(),
      campaignId,
      decision: decision.decision,
      reasoning: decision.reasoning,
      scoreId: decision.scoreId,
      correlationId,
      createdAt: nowIso(),
    };
    this.db.insert(agentDecisions).values(row).run();
    return row as unknown as DecisionRow;
  }

  getDecisions(campaignId: string): DecisionRow[] {
    return this.db
      .select()
      .from(agentDecisions)
      .where(eq(agentDecisions.campaignId, campaignId))
      .orderBy(desc(agentDecisions.createdAt))
      .all() as DecisionRow[];
  }

  /** Latest decision per campaign (for list views). */
  latestDecisionByCampaign(): Map<string, DecisionRow> {
    const rows = this.db
      .select()
      .from(agentDecisions)
      .orderBy(desc(agentDecisions.createdAt))
      .all() as DecisionRow[];
    const out = new Map<string, DecisionRow>();
    for (const row of rows) {
      if (!out.has(row.campaignId)) out.set(row.campaignId, row);
    }
    return out;
  }

  /** Latest total score per campaign (for list views). */
  latestScoreByCampaign(): Map<string, ScoreRow> {
    const rows = this.db
      .select()
      .from(campaignScores)
      .orderBy(desc(campaignScores.createdAt))
      .all() as ScoreRow[];
    const out = new Map<string, ScoreRow>();
    for (const row of rows) {
      if (!out.has(row.campaignId)) out.set(row.campaignId, row);
    }
    return out;
  }
}
