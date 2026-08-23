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

  try {
    for (const [key, value] of updates) {
      const min = key === SETTING_KEYS.autonomyLevel ? 0 : 0;
      const max = key === SETTING_KEYS.autonomyLevel ? 4 : 100;
      repos.settings.setValidatedNumber(key, value, min, max);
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
