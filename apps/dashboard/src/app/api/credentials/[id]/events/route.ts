import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getVault } from "@/lib/vault";

/** GET /api/credentials/[id]/events — append-only audit history (no secrets). */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const vault = getVault();
  if (!vault) {
    return NextResponse.json({ error: "Credential vault unavailable." }, { status: 503 });
  }
  const { id } = await ctx.params;
  const credential = vault.get(id);
  if (!credential) return NextResponse.json({ error: "Credential not found" }, { status: 404 });
  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? 100);
  const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.floor(limitParam), 1), 200) : 100;
  return NextResponse.json({ events: vault.history(id, limit) });
}
