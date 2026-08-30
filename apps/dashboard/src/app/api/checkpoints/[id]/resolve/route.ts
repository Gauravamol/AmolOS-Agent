import { NextRequest, NextResponse } from "next/server";
import { getRepos } from "@/lib/repos";
import { requireAuth } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/**
 * Resolve a human checkpoint (Phase 5 §20–§21 pause/resume completion).
 *
 * The operator's response is recorded, the checkpoint is marked RESUMED, and
 * the paused workflow is genuinely re-enqueued from the persisted state:
 *   - TASK_COMPILATION / SUBMISSION_* → submission_pipeline / task_intelligence
 *   - MANUAL_SUBMISSION → submission_status_check path continues
 * Nothing is reset — the workflow resumes from the exact checkpoint.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const repos = getRepos();

  let body: { response?: string; outcome?: "RESUMED" | "CANCELLED" | "ESCALATED_FURTHER" };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const response = (body.response ?? "").trim();
  const outcome = body.outcome ?? "RESUMED";
  if (outcome === "RESUMED" && response.length === 0) {
    return NextResponse.json(
      { error: "A response is required to resume the workflow (the agent never resumes on an empty answer)." },
      { status: 400 },
    );
  }

  const checkpoint = repos.humanCheckpoints.getById(id);
  if (!checkpoint) return NextResponse.json({ error: "Checkpoint not found" }, { status: 404 });
  if (checkpoint.resolvedAt) {
    return NextResponse.json({ error: `Checkpoint already resolved at ${checkpoint.resolvedAt}` }, { status: 409 });
  }

  const resolved = repos.humanCheckpoints.resolve(id, response, outcome);
  if (!resolved) return NextResponse.json({ error: "Failed to resolve checkpoint" }, { status: 500 });

  // Audit + event with full correlation propagation.
  repos.events.audit({
    action: "checkpoint.resolve",
    actor: `user:${auth.username}`,
    targetType: "human_checkpoint",
    targetId: id,
    correlationId: checkpoint.correlationId,
    details: { checkpoint: checkpoint.checkpoint, reason: checkpoint.reason, outcome },
  });
  repos.events.emitEvent({
    eventType: "CHECKPOINT_RESOLVED",
    actor: `user:${auth.username}`,
    correlationId: checkpoint.correlationId,
    campaignId: checkpoint.campaignId,
    payload: { checkpoint: checkpoint.checkpoint, outcome, responsePreview: response.slice(0, 200) },
  });

  // Genuine resume: re-enqueue the paused workflow from persisted state.
  const resumed: string[] = [];
  if (outcome === "RESUMED" && checkpoint.campaignId) {
    const campaignId = checkpoint.campaignId;
    const state = JSON.parse(checkpoint.workflowState) as { submissionId?: string; mode?: string };
    const needsSubmission = checkpoint.checkpoint.startsWith("SUBMISSION") || checkpoint.checkpoint === "MANUAL_SUBMISSION";
    if (needsSubmission) {
      const submission = state.submissionId ? repos.submissions.getById(state.submissionId) : repos.submissions.listByCampaign(campaignId)[0] ?? null;
      if (submission) {
        // Manual-submission checkpoints resume into status tracking (the
        // operator records the external reference in the response).
        await repos.tasks.enqueue({
          jobType: "submission_status_check",
          correlationId: checkpoint.correlationId,
          campaignId,
          idempotencyKey: `submission_status_check:${submission.id}:resume:${Date.now()}`,
          payload: { campaignId, submissionId: submission.id },
        });
        resumed.push("submission_status_check");
      }
      // Re-run the pipeline to re-validate after the human action.
      await repos.tasks.enqueue({
        jobType: "submission_pipeline",
        correlationId: checkpoint.correlationId,
        campaignId,
        idempotencyKey: `submission_pipeline:${campaignId}:resume:${Date.now()}`,
        payload: { campaignId },
      });
      resumed.push("submission_pipeline");
    } else if (checkpoint.checkpoint === "TASK_COMPILATION") {
      await repos.tasks.enqueue({
        jobType: "task_intelligence",
        correlationId: checkpoint.correlationId,
        campaignId,
        idempotencyKey: `task_intelligence:${campaignId}:resume:${Date.now()}`,
        payload: { campaignId },
      });
      resumed.push("task_intelligence");
    } else if (checkpoint.checkpoint === "PUBLISH_APPROVAL") {
      // Operator approved the publish: temporarily allow the publish by
      // re-running the publishing job at an approved level.
      const assetId = (state as { assetId?: string }).assetId ?? null;
      const platform = (state as { platform?: string }).platform ?? "youtube";
      if (assetId) {
        await repos.tasks.enqueue({
          jobType: "publishing",
          correlationId: checkpoint.correlationId,
          campaignId,
          idempotencyKey: `publish:${platform}:${assetId}:approved:${Date.now()}`,
          payload: { campaignId, assetId, platform, humanApproved: true },
        });
        resumed.push("publishing");
      }
    }
  }

  return NextResponse.json({ ok: true, checkpoint: resolved, resumedJobs: resumed });
}
