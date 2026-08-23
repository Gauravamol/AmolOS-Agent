import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@amolos/security";
import { getRepos } from "@/lib/repos";
import { manualCampaignSchema } from "@/lib/campaign-schema";

async function requireAuth(req: NextRequest): Promise<string | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const secret = process.env.AUTH_SECRET;
  if (!token || !secret) return null;
  const payload = await verifySessionToken(secret, token);
  return payload ? payload.username : null;
}

export async function GET(req: NextRequest) {
  const username = await requireAuth(req);
  if (!username) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const campaigns = getRepos().campaigns.list();
  return NextResponse.json({ campaigns });
}

/** Manual campaign entry (spec §10): validated, then into the shared pipeline. */
export async function POST(req: NextRequest) {
  const username = await requireAuth(req);
  if (!username) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = manualCampaignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  const input = parsed.data;
  try {
    const repos = getRepos();
    const campaign = repos.campaigns.create(
      {
        source: "manual",
        sourceUrl: input.sourceUrl || null,
        name: input.name,
        description: input.description || null,
        platforms: [...input.platforms],
        rewardModel: input.rewardModel || null,
        // Convert decimal dollars to integer cents for storage.
        cpmAdvertised:
          input.cpmAdvertised !== undefined ? Math.round(input.cpmAdvertised * 100) : null,
        deadline: input.deadline ? new Date(input.deadline).toISOString() : null,
        requirements: input.requirements || null,
      },
      username,
    );
    return NextResponse.json({ ok: true, campaignId: campaign.id }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create campaign" },
      { status: 409 },
    );
  }
}
