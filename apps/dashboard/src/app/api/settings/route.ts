import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { SESSION_COOKIE, verifySessionToken } from "@amolos/security";
import { AppError } from "@amolos/core";
import { SETTING_KEYS } from "@amolos/db";
import { getRepos } from "@/lib/repos";

async function requireAuth(req: NextRequest): Promise<string | null> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const secret = process.env.AUTH_SECRET;
  if (!token || !secret) return null;
  const payload = await verifySessionToken(secret, token);
  return payload ? payload.username : null;
}

const updateSchema = z.object({
  joinThreshold: z.coerce.number().int().min(0).max(100).optional(),
  skipThreshold: z.coerce.number().int().min(0).max(100).optional(),
  minTrust: z.coerce.number().int().min(0).max(100).optional(),
  minConfidence: z.coerce.number().int().min(0).max(100).optional(),
  autonomyLevel: z.coerce.number().int().min(0).max(4).optional(),
  // Capacity limits (§40)
  maxDailyContent: z.coerce.number().int().min(0).max(500).optional(),
  maxDailyGenerations: z.coerce.number().int().min(0).max(100).optional(),
  maxDailyVideos: z.coerce.number().int().min(0).max(50).optional(),
  maxDailyImages: z.coerce.number().int().min(0).max(200).optional(),
  maxDailyStories: z.coerce.number().int().min(0).max(100).optional(),
  maxDailyMemes: z.coerce.number().int().min(0).max(50).optional(),
  maxDailyAiRequests: z.coerce.number().int().min(0).max(1000).optional(),
  // Daily planner window (hours)
  plannerDayStart: z.coerce.number().int().min(0).max(12).optional(),
  plannerDayEnd: z.coerce.number().int().min(13).max(23).optional(),
});

export async function GET(req: NextRequest) {
  const username = await requireAuth(req);
  if (!username) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const settings = getRepos().settings.listKnown();
  return NextResponse.json({ settings });
}

/** Operator-tunable decision thresholds (applied to future scoring runs). */
export async function PUT(req: NextRequest) {
  const username = await requireAuth(req);
  if (!username) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  const repos = getRepos();
  const updates: Array<[string, number]> = [];
  if (parsed.data.joinThreshold !== undefined) updates.push([SETTING_KEYS.joinThreshold, parsed.data.joinThreshold]);
  if (parsed.data.skipThreshold !== undefined) updates.push([SETTING_KEYS.skipThreshold, parsed.data.skipThreshold]);
  if (parsed.data.minTrust !== undefined) updates.push([SETTING_KEYS.minTrust, parsed.data.minTrust]);
  if (parsed.data.minConfidence !== undefined) updates.push([SETTING_KEYS.minConfidence, parsed.data.minConfidence]);
  if (parsed.data.autonomyLevel !== undefined) updates.push([SETTING_KEYS.autonomyLevel, parsed.data.autonomyLevel]);
  const capacityMap: Array<[string, keyof typeof parsed.data]> = [
    ["capacity.max_daily_content", "maxDailyContent"],
    ["capacity.max_daily_generations", "maxDailyGenerations"],
    ["capacity.max_daily_videos", "maxDailyVideos"],
    ["capacity.max_daily_images", "maxDailyImages"],
    ["capacity.max_daily_stories", "maxDailyStories"],
    ["capacity.max_daily_memes", "maxDailyMemes"],
    ["capacity.max_daily_ai_requests", "maxDailyAiRequests"],
    ["planner.day_start_hour", "plannerDayStart"],
    ["planner.day_end_hour", "plannerDayEnd"],
  ];
  for (const [key, field] of capacityMap) {
    const value = parsed.data[field];
    if (value !== undefined) updates.push([key, value]);
  }

  try {
    for (const [key, value] of updates) {
      if (key === SETTING_KEYS.autonomyLevel) {
        repos.settings.setValidatedNumber(key, value, 0, 4);
      } else if (key.startsWith("capacity.") || key.startsWith("planner.")) {
        const isPlanner = key.startsWith("planner.");
        const min = isPlanner ? 0 : 0;
        const max = isPlanner ? 23 : 1000;
        repos.settings.setValidatedNumber(key, value, min, max);
      } else {
        repos.settings.setValidatedNumber(key, value, 0, 100);
      }
    }
    if (updates.length > 0) {
      repos.events.audit({
        action: "settings.update",
        actor: username,
        targetType: "settings",
        details: Object.fromEntries(updates),
      });
    }
    return NextResponse.json({ ok: true, updated: updates.length, settings: repos.settings.listKnown() });
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    return NextResponse.json({ error: appErr?.message ?? "Failed to update settings" }, { status: 400 });
  }
}
