import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { SESSION_COOKIE, verifySessionToken } from "@amolos/security";
import { getRepos } from "@/lib/repos";

async function requireAuth(req: NextRequest): Promise<string | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const secret = process.env.AUTH_SECRET;
  if (!token || !secret) return null;
  const payload = await verifySessionToken(secret, token);
  return payload ? payload.username : null;
}

const actionSchema = z.object({
  action: z.enum(["approve", "join", "pause"]),
});

/**
 * Human campaign actions (autonomy level 2): the operator approves every
 * join. Transitions are applied through the canonical state machine with
 * audit records — never by direct state mutation.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const username = await requireAuth(req);
  if (!username) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await ctx.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "action must be 'approve' | 'join' | 'pause'" }, { status: 400 });
  }

  const repos = getRepos();
  const campaign = repos.campaigns.getById(id);
  if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });

  const correlationId = `human-${username}-${Date.now()}`;
  try {
    switch (parsed.data.action) {
      case "approve": {
        // ANALYZING → CANDIDATE → APPROVED (or direct CANDIDATE → APPROVED).
        if (campaign.status === "ANALYZING") {
          repos.stateMachine.transition(id, "CANDIDATE", {
            actor: `human:${username}`,
            reason: "Human promotion of a REVIEW-gated campaign after inspecting the analysis.",
            correlationId,
          });
        }
        if (!["CANDIDATE"].includes(repos.campaigns.getById(id)!.status)) {
          return NextResponse.json({ error: `Cannot approve from status ${campaign.status}` }, { status: 409 });
        }
        repos.stateMachine.transition(id, "APPROVED", {
          actor: `human:${username}`,
          reason: "Human approved joining this campaign (autonomy level 2: every join is human-approved).",
          correlationId,
        });
        break;
      }
      case "join": {
        if (campaign.status !== "APPROVED") {
          return NextResponse.json({ error: `Cannot join from status ${campaign.status}` }, { status: 409 });
        }
        repos.stateMachine.transition(id, "JOINING", {
          actor: `human:${username}`,
          reason: "Human confirmed the campaign has been joined externally; content operations may begin.",
          correlationId,
        });
        repos.stateMachine.transition(id, "ACTIVE", {
          actor: `human:${username}`,
          reason: "Campaign is active: the agent will now plan content per its execution plan.",
          correlationId,
        });
        break;
      }
      case "pause": {
        repos.stateMachine.transition(id, "PAUSED", {
          actor: `human:${username}`,
          reason: "Human paused the campaign.",
          correlationId,
        });
        break;
      }
    }
    repos.events.audit({
      action: `campaign.${parsed.data.action}`,
      actor: username,
      targetType: "campaign",
      targetId: id,
      correlationId,
    });
    return NextResponse.json({ ok: true, status: repos.campaigns.getById(id)?.status });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Transition failed" },
      { status: 409 },
    );
  }
}
