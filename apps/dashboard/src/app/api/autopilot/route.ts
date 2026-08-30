import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getRepos } from "@/lib/repos";
import { requireAuth } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/**
 * Autopilot control API.
 *
 * POST /api/autopilot        → start a new one-click run (or action=resume|cancel)
 * GET  /api/autopilot        → latest run + stages + agent online + lessons
 */

/** Agent liveness: heartbeat setting fresh within 60s → worker executing jobs. */
function agentOnline(repos: ReturnType<typeof getRepos>): { online: boolean; heartbeat: string | null } {
  const hb = repos.settings.get("agent.heartbeat");
  if (!hb) return { online: false, heartbeat: null };
  const age = Date.now() - new Date(hb).getTime();
  return { online: Number.isFinite(age) && age < 60_000, heartbeat: hb };
}

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const repos = getRepos();
  const id = new URL(req.url).searchParams.get("id");
  const run = id ? repos.autopilot.get(id) : repos.autopilot.latest();
  const lessons = repos.autopilot.listLessons(20);
  const campaigns = repos.campaigns.list();
  const candidates = campaigns.filter((c) => c.status === "CANDIDATE").length;
  const autonomyLevel = repos.settings.getNumber("agent.autonomy_level") ?? 2;
  return NextResponse.json({
    run,
    lessons,
    agent: agentOnline(repos),
    readiness: {
      candidateCampaigns: candidates,
      totalCampaigns: campaigns.length,
      autonomyLevel,
    },
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const repos = getRepos();

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const action = String(body.action ?? "start");

  if (action === "cancel") {
    const runId = String(body.runId ?? "");
    const run = runId ? repos.autopilot.get(runId) : repos.autopilot.latest();
    if (!run) return NextResponse.json({ error: "No run to cancel" }, { status: 404 });
    const ok = repos.autopilot.requestCancel(run.id);
    if (!ok) {
      return NextResponse.json({ error: `Run is ${run.status} — nothing to cancel` }, { status: 409 });
    }
    repos.events.audit({
      action: "autopilot.cancel_requested",
      actor: auth.username,
      targetType: "autopilot_run",
      targetId: run.id,
    });
    return NextResponse.json({ ok: true, runId: run.id });
  }

  if (action === "resume") {
    const runId = String(body.runId ?? "");
    const run = runId ? repos.autopilot.get(runId) : repos.autopilot.latest();
    if (!run) return NextResponse.json({ error: "No run to resume" }, { status: 404 });
    if (!["AWAITING_HUMAN", "FAILED", "CANCELLED"].includes(run.status)) {
      return NextResponse.json({ error: `Run is ${run.status} — only paused/failed runs can resume` }, { status: 409 });
    }
    if (repos.autopilot.hasActiveRun()) {
      return NextResponse.json({ error: "Another run is already active" }, { status: 409 });
    }
    const correlationId = `autopilot-resume-${randomUUID().slice(0, 8)}`;
    await repos.tasks.enqueue({
      jobType: "autopilot_start",
      correlationId,
      campaignId: run.campaignId ?? undefined,
      payload: { runId: run.id, resume: true },
    });
    repos.autopilot.patch(run.id, { status: "PENDING", error: null, finishedAt: null, correlationId });
    repos.events.audit({
      action: "autopilot.resume_requested",
      actor: auth.username,
      targetType: "autopilot_run",
      targetId: run.id,
    });
    return NextResponse.json({ ok: true, runId: run.id });
  }

  // Default action: start a fresh run.
  if (repos.autopilot.hasActiveRun()) {
    return NextResponse.json(
      { error: "A run is already active — wait for it to finish, resume it, or cancel it first." },
      { status: 409 },
    );
  }
  const correlationId = `autopilot-${randomUUID().slice(0, 8)}`;
  const run = repos.autopilot.createRun({ trigger: `operator:${auth.username}`, correlationId });
  await repos.tasks.enqueue({
    jobType: "autopilot_start",
    correlationId,
    payload: { runId: run.id },
  });
  repos.events.audit({
    action: "autopilot.start_requested",
    actor: auth.username,
    targetType: "autopilot_run",
    targetId: run.id,
    details: { trigger: run.trigger },
  });
  return NextResponse.json({ ok: true, runId: run.id }, { status: 201 });
}
