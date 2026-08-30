import { NextRequest, NextResponse } from "next/server";
import { getRepos } from "@/lib/repos";
import { requireAuth } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/** List notifications (unread first, newest first). */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const repos = getRepos();
  const limit = Number(new URL(req.url).searchParams.get("limit") ?? 100);
  const all = repos.notifications.listRecent(Math.min(Math.max(limit, 1), 500));
  const unread = all.filter((n) => n.readAt === null);
  return NextResponse.json({
    notifications: all,
    unreadCount: unread.length,
    totalCount: all.length,
  });
}
