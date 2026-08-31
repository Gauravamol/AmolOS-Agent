import { NextRequest, NextResponse } from "next/server";
import { getVault } from "@/lib/vault";
import { requireAuth } from "@/lib/api-auth";
import { getRepos } from "@/lib/repos";

export const dynamic = "force-dynamic";

const BROWSER_FLOWS = new Set(["whop"]);

/**
 * POST /api/accounts/login — queue a REAL browser login attempt (Phase 10).
 *
 * The agent worker executes the browser_login task: it opens the platform
 * in a real browser with the operator's stored email+password (persistent
 * profile) and records the honest outcome. Challenges (CAPTCHA/OTP/2FA) are
 * never bypassed — they become a one-time human checkpoint.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  let body: { platform?: string } = {};
  try {
    body = (await req.json()) as { platform?: string };
  } catch {
    // empty body defaults below
  }
  const platform = String(body.platform ?? "whop").trim().toLowerCase();
  if (!BROWSER_FLOWS.has(platform)) {
    return NextResponse.json(
      { error: `No browser login flow for "${platform}" (available: ${[...BROWSER_FLOWS].join(", ")}).` },
      { status: 400 },
    );
  }
  const repos = getRepos();
  const vault = getVault();
  const credential = vault ? vault.resolve(platform, { kind: "username_password" }) : null;
  if (!credential) {
    return NextResponse.json(
      {
        error: `No ${platform} account credential in the vault — add the email+password on the Credentials page first (platform: ${platform}, kind: "Account credentials").`,
      },
      { status: 409 },
    );
  }
  const agentOnline = (() => {
    const heartbeat = repos.settings.get("agent.heartbeat");
    if (!heartbeat) return false;
    return Date.now() - Date.parse(heartbeat) < 30_000;
  })();
  const task = await repos.tasks.enqueue({
    jobType: "browser_login",
    payload: { platform },
    idempotencyKey: `browser_login:manual:${platform}:${Date.now()}`,
    correlationId: `accounts-login-${platform}-${Date.now()}`,
  });
  repos.events.audit({
    action: "accounts.test_login",
    actor: auth.username,
    targetType: "platform_session",
    targetId: platform,
    details: { platform, taskId: task.id }, // no secret values
  });
  return NextResponse.json({
    ok: true,
    taskId: task.id,
    platform,
    agentOnline,
    note: agentOnline
      ? "Test login queued — the agent runs it within a few seconds; refresh this page for the honest outcome."
      : "Queued, but the agent worker is NOT online (start it with `npm run agent`) — the task will run once it is.",
  });
}
