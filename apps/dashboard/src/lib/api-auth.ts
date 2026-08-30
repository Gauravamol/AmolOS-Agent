import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { SESSION_COOKIE, verifySessionToken } from "@amolos/security";

/** Shared API-route auth: returns the username or a 401 response. */
export async function requireAuth(req: NextRequest): Promise<{ username: string } | { error: NextResponse }> {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  const secret = process.env.AUTH_SECRET;
  if (!token || !secret) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const payload = await verifySessionToken(secret, token);
  if (!payload) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  return { username: payload.username };
}
