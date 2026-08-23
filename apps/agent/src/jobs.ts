import type { Repos } from "@amolos/db";
import type { TaskRow } from "@amolos/db";
import { SETTING_KEYS } from "@amolos/db";
import { toAppError } from "@amolos/core";
import {
  RuleExtractionEngine,
  ScoringService,
  DecisionEngine,
  DEFAULT_THRESHOLDS,
  type ScoringThresholds,
} from "@amolos/intelligence";

export interface JobContext {
  repos: Repos;
  task: TaskRow;
  payload: Record<string, unknown>;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

/** Read decision thresholds from system_settings (validated, with defaults). */
export function loadThresholds(repos: Repos): ScoringThresholds {
  const num = (key: string, fallback: number, min: number, max: number): number => {
    const v = repos.settings.getNumber(key);
    if (v === null || Number.isNaN(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  };
  return {
    joinThreshold: num(SETTING_KEYS.joinThreshold, DEFAULT_THRESHOLDS.joinThreshold, 0, 100),
    skipThreshold: num(SETTING_KEYS.skipThreshold, DEFAULT_THRESHOLDS.skipThreshold, 0, 100),
    minTrust: num(SETTING_KEYS.minTrust, DEFAULT_THRESHOLDS.minTrust, 0, 100),
    minConfidence: num(SETTING_KEYS.minConfidence, DEFAULT_THRESHOLDS.minConfidence, 0, 100),
  };
}

/**
 * Phase 2 job handlers.
 *
 * campaign_intake: DISCOVERED -> ANALYZING, then chains the scoring task.
 * campaign_scoring: rule extraction -> scoring -> JOIN/SKIP/REVIEW decision
 *   -> CANDIDATE (JOIN) / PAUSED (SKIP) / stays ANALYZING (REVIEW).
 *   Fully idempotent: re-runs re-extract and re-score honestly and append
 *   new results rather than fabricating state.
 */
export function createJobHandlers(): Record<string, JobHandler> {
  const extractor = new RuleExtractionEngine();
  const scorer = new ScoringService();

  return {
    health_check: async ({ repos, task }): Promise<Record<string, unknown>> => {
      const counts = repos.tasks.countByState();
      return {
        ok: true,
        taskCounts: counts,
        checkedAt: new Date().toISOString(),
        workerTaskId: task.id,
      };
    },

    campaign_intake: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(
          new Error("campaign_intake requires payload.campaignId"),
          "agent.jobs.campaign_intake",
          task.correlationId,
        );
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) {
        throw toAppError(
          new Error(`Campaign ${campaignId} not found`),
          "agent.jobs.campaign_intake",
          task.correlationId,
        );
      }
      if (campaign.status !== "DISCOVERED") {
        // Idempotent re-run after crash/retry: intake already happened.
        return { ok: true, skipped: true, status: campaign.status };
      }
      // Basic normalization: trim, canonical platform list.
      const platforms: string[] = JSON.parse(campaign.platforms) as string[];
      const normalized = platforms.map((p) => p.trim().toLowerCase()).filter(Boolean);
      repos.stateMachine.transition(
        campaignId,
        "ANALYZING",
        {
          actor: "agent:campaign_intake",
          reason:
            "Campaign normalized (source, platforms, deadline recorded). Rule extraction and scoring follow immediately.",
          correlationId: task.correlationId,
        },
      );
      // Chain the intelligence stage.
      await repos.tasks.enqueue({
        jobType: "campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        idempotencyKey: `campaign_scoring:${campaignId}`,
        payload: { campaignId },
      });
      return { ok: true, platforms: normalized, status: "ANALYZING", chained: "campaign_scoring" };
    },

    campaign_scoring: async ({ repos, task, payload }): Promise<Record<string, unknown>> => {
      const campaignId = String(payload.campaignId ?? "");
      if (!campaignId) {
        throw toAppError(
          new Error("campaign_scoring requires payload.campaignId"),
          "agent.jobs.campaign_scoring",
          task.correlationId,
        );
      }
      const campaign = repos.campaigns.getById(campaignId);
      if (!campaign) {
        throw toAppError(
          new Error(`Campaign ${campaignId} not found`),
          "agent.jobs.campaign_scoring",
          task.correlationId,
        );
      }
      if (!["ANALYZING", "PAUSED", "CANDIDATE", "ELIGIBILITY_CHECK"].includes(campaign.status)) {
        // Idempotent guard: nothing to analyze (e.g. terminal or later stage).
        return { ok: true, skipped: true, status: campaign.status };
      }

      const platforms = JSON.parse(campaign.platforms) as string[];

      // 1. Rule extraction (evidence-tagged, deterministic).
      const rules = extractor.extract({
        name: campaign.name,
        description: campaign.description,
        requirements: campaign.requirements,
        rewardModel: campaign.rewardModel,
        cpmAdvertised: campaign.cpmAdvertised,
        deadline: campaign.deadline,
        platforms,
        sourceUrl: campaign.sourceUrl,
      });
      const gaps = extractor.gaps(rules);
      repos.intelligence.saveRules(
        campaignId,
        rules.map((r) => ({
          ruleKey: r.ruleKey,
          value: r.value,
          evidence: r.evidence,
          sourceReference: r.sourceReference,
        })),
        task.correlationId,
      );
      repos.events.emitEvent({
        eventType: "CAMPAIGN_RULES_EXTRACTED",
        actor: "agent:campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        payload: { ruleCount: rules.length, evidence: Object.fromEntries(
          ["OBSERVED", "INFERRED", "UNKNOWN"].map((k) => [
            k,
            rules.filter((r) => r.evidence === k).length,
          ]),
        ), uncoveredRuleKeys: gaps },
      });

      // 2. Scoring.
      const score = scorer.score({
        source: campaign.source,
        sourceUrl: campaign.sourceUrl,
        name: campaign.name,
        description: campaign.description,
        requirements: campaign.requirements,
        rewardModel: campaign.rewardModel,
        cpmAdvertised: campaign.cpmAdvertised,
        deadline: campaign.deadline,
        platforms,
        rules,
      });
      const scoreRow = repos.intelligence.saveScore(
        campaignId,
        {
          trustScore: score.trustScore,
          economicScore: score.economicScore,
          effortScore: score.effortScore,
          riskScore: score.riskScore,
          audienceFitScore: score.audienceFitScore,
          totalScore: score.totalScore,
          reasoning: score.reasoning,
          confidence: score.confidence,
        },
        task.correlationId,
      );
      repos.events.emitEvent({
        eventType: "CAMPAIGN_SCORED",
        actor: "agent:campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        payload: {
          total: score.totalScore,
          trust: score.trustScore,
          economic: score.economicScore,
          effort: score.effortScore,
          risk: score.riskScore,
          confidence: score.confidence,
        },
      });

      // 3. Decision (thresholds from settings; operator-tunable).
      const thresholds = loadThresholds(repos);
      const decision = new DecisionEngine(thresholds).decide(score);
      repos.intelligence.saveDecision(
        campaignId,
        { decision: decision.decision, reasoning: decision.reasoning, scoreId: scoreRow.id },
        task.correlationId,
      );
      repos.events.emitEvent({
        eventType: "AGENT_DECISION",
        actor: "agent:campaign_scoring",
        correlationId: task.correlationId,
        campaignId,
        payload: { decision: decision.decision, thresholds },
      });

      // 4. State transition per decision (idempotent: never transition to
      //    the state the campaign is already in).
      if (decision.decision === "JOIN" && campaign.status !== "CANDIDATE") {
        repos.stateMachine.transition(campaignId, "CANDIDATE", {
          actor: "agent:campaign_scoring",
          reason: `JOIN: ${decision.reasoning}`,
          correlationId: task.correlationId,
        });
      } else if (decision.decision === "SKIP" && campaign.status !== "PAUSED") {
        repos.stateMachine.transition(campaignId, "PAUSED", {
          actor: "agent:campaign_scoring",
          reason: `SKIP: ${decision.reasoning}`,
          correlationId: task.correlationId,
        });
      }
      // REVIEW: stays ANALYZING awaiting human input (autonomy level 2).

      const finalStatus = repos.campaigns.getById(campaignId)?.status ?? campaign.status;

      return {
        ok: true,
        status: finalStatus,
        decision: decision.decision,
        totalScore: score.totalScore,
        confidence: score.confidence,
        rulesExtracted: rules.length,
        ruleGaps: gaps.length,
      };
    },
  };
}
