import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { loadEnv } from "@amolos/config";
import { createSessionToken, sessionCookieOptions, SESSION_COOKIE, verifyPassword } from "@amolos/security";
import { AppError } from "@amolos/core";
import { getRepos } from "@/lib/repos";

const loginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(1000),
});

/** Simple in-memory rate limiting for the login endpoint (per username). */
const attempts = new Map<string, { count: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 10;

function rateLimited(key: string): boolean {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.first > WINDOW_MS) {
    attempts.set(key, { count: 1, first: now });
    return false;
  }
  rec.count++;
  return rec.count > MAX_ATTEMPTS;
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Username and password are required" }, { status: 400 });
  }
  const { username, password } = parsed.data;
  if (rateLimited(username)) {
    return NextResponse.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  }

  try {
    const repos = getRepos();
    const user = repos.users.findByUsername(username);
    // Constant-ish response regardless of user existence.
    const valid = user !== null && (await verifyPassword(password, user.passwordHash));
    if (!valid) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }
    const env = loadEnv();
    const ttlSeconds = env.SESSION_TTL_HOURS * 3600;
    const token = await createSessionToken(
      env.AUTH_SECRET,
      { sub: user.id, username: user.username },
      ttlSeconds,
    );
    repos.events.audit({
      action: "auth.login",
      actor: user.username,
      targetType: "user",
      targetId: user.id,
    });
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(ttlSeconds, env.NODE_ENV === "production"));
    return res;
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    return NextResponse.json(
      { error: appErr?.message ?? "Login failed" },
      { status: 500 },
    );
  }
}
