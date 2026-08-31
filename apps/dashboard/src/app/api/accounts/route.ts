import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getVault } from "@/lib/vault";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

/**
 * GET /api/accounts — platform login overview (Phase 10).
 *
 * Combines three REAL sources (no fabrication):
 *   - browser_sessions rows: the honest login outcome per platform,
 *   - the credential vault (masked): whether an account email+password
 *     credential exists for the platform,
 *   - open human checkpoints of type BROWSER_LOGIN (one-time challenges).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const repos = getRepos();
  const vault = getVault();

  const sessions = repos.browserSessions.list();
  const credentials = vault
    ? vault
        .list()
        .filter((c) => c.kind === "username_password" && c.enabled)
        .map((c) => ({
          id: c.id,
          platform: c.platform,
          label: c.label,
          status: c.status,
          accountIdentifier: c.accountIdentifier,
          maskedPreview: c.maskedPreview,
          version: c.version,
        }))
    : [];
  const checkpoints = repos.humanCheckpoints
    .open()
    .filter((c) => c.checkpoint === "BROWSER_LOGIN" || c.checkpoint === "BROWSER_JOIN")
    .map((c) => ({
      id: c.id,
      checkpoint: c.checkpoint,
      reason: c.reason,
      question: c.question,
      createdAt: c.createdAt,
    }));

  return NextResponse.json({
    platforms: [
      {
        platform: "whop",
        flow: "browser",
        session: sessions.find((s) => s.platform === "whop") ?? null,
        credential: credentials.find((c) => c.platform === "whop") ?? null,
      },
    ],
    publishing: {
      note: "YouTube/Instagram publishing runs through their OFFICIAL APIs with your own account (one-time OAuth connect on the Credentials page) — those platforms block password automation by design, and the agent never fakes a login.",
    },
    checkpoints,
  });
}
