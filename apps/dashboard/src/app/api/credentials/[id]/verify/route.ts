import { NextRequest, NextResponse } from "next/server";
import { AppError } from "@amolos/core";
import { requireAuth } from "@/lib/api-auth";
import { getVault } from "@/lib/vault";
import { getRepos } from "@/lib/repos";

/** In-memory cooldown so the UI cannot hammer platform APIs (per credential). */
const VERIFY_COOLDOWN_MS = 20_000;
const globalForCooldown = globalThis as unknown as { __amolosVerifyCooldown?: Map<string, number> };
const cooldowns: Map<string, number> = (globalForCooldown.__amolosVerifyCooldown ??= new Map());

/**
 * POST /api/credentials/[id]/verify — run a REAL verification against the
 * platform's official endpoint (Google token refresh + API call, Graph API,
 * Whop /user, bot getMe, SMTP handshake…). Records status + audit event.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const vault = getVault();
  if (!vault) {
    return NextResponse.json({ error: "Credential vault unavailable." }, { status: 503 });
  }
  const { id } = await ctx.params;
  const credential = vault.get(id);
  if (!credential) return NextResponse.json({ error: "Credential not found" }, { status: 404 });

  const lastRun = cooldowns.get(id) ?? 0;
  const waitMs = lastRun + VERIFY_COOLDOWN_MS - Date.now();
  if (waitMs > 0) {
    return NextResponse.json(
      { error: `Verification cooldown — try again in ${Math.ceil(waitMs / 1000)}s.` },
      { status: 429 },
    );
  }
  cooldowns.set(id, Date.now());

  try {
    const outcome = await vault.verify(id, `operator:${auth.username}`);
    getRepos().events.audit({
      action: "credentials.verify",
      actor: auth.username,
      targetType: "credential",
      targetId: id,
      details: { platform: credential.platform, mode: outcome.mode, ok: outcome.supported ? outcome.ok : null },
    });
    return NextResponse.json({ outcome, credential: vault.get(id) });
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    return NextResponse.json(
      { error: appErr?.message ?? (err instanceof Error ? err.message : "Verification failed") },
      { status: 400 },
    );
  }
}
