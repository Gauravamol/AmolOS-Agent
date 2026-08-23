import type { Repos } from "@amolos/db";
import type { TaskRow } from "@amolos/db";
import { toAppError } from "@amolos/core";

export interface JobContext {
  repos: Repos;
  task: TaskRow;
  payload: Record<string, unknown>;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown>>;

/**
 * Phase 1 job handlers.
 *
 * campaign_intake: the first stage of the SHARED campaign pipeline. A
 * newly discovered campaign (manual now, Whop later) transitions
 * DISCOVERED -> ANALYZING. The analysis engines themselves land in
 * Phase 2; until then campaigns honestly remain in ANALYZING and the
 * dashboard says so. No fake scoring.
 */
export function createJobHandlers(): Record<string, JobHandler> {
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
      await repos.stateMachine.transition(
        campaignId,
        "ANALYZING",
        {
          actor: "agent:campaign_intake",
          reason:
            "Campaign normalized (source, platforms, deadline recorded). Trust/economic/effort analysis is performed by the Phase 2 intelligence engines.",
          correlationId: task.correlationId,
        },
      );
      return { ok: true, platforms: normalized, status: "ANALYZING" };
    },
  };
}
