import { NextRequest, NextResponse } from "next/server";
import { getRepos } from "@/lib/repos";
import { requireAuth } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/** Mark a notification read (audit-logged). */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth(req);
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const repos = getRepos();
  const existing = repos.notifications.listRecent(500).find((n) => n.id === id);
  if (!existing) return NextResponse.json({ error: "Notification not found" }, { status: 404 });
  repos.notifications.markRead(id);
  repos.events.audit({
    action: "notification.read",
    actor: `user:${auth.username}`,
    targetType: "notification",
    targetId: id,
    correlationId: existing.correlationId,
  });
  return NextResponse.json({ ok: true, id });
}
