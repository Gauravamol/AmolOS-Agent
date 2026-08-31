/**
 * REAL credential verification — every mode performs a genuine call against
 * the platform's official, documented endpoint. There is no "assumed valid":
 * a credential is only marked VERIFIED when the platform itself accepted it.
 *
 * All HTTP URLs are fixed official endpoints (never operator-supplied), so
 * this module is SSRF-safe by construction. The single operator-supplied
 * network target — the SMTP server — goes through an explicit private-address
 * guard below.
 */

import { lookup } from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import { AppError } from "@amolos/core";
import type { VerifyMode, VerifyOutcome } from "./types.js";

const DEFAULT_TIMEOUT_MS = 12_000;

export interface VerifyContext {
  platform: string;
  kind: string;
  /** Verification mode resolved from the platform spec by the caller (vault). */
  mode: VerifyMode;
  fields: Record<string, string>;
}

export interface VerifierOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  clock?: () => Date;
}

/** Token-refresh outcome of the Google OAuth endpoint. */
export interface GoogleRefreshResult {
  ok: boolean;
  status: number;
  accessToken?: string;
  expiresIn?: number;
  error?: string;
  errorDescription?: string;
}

interface HttpOutcome {
  ok: boolean;
  status: number;
  body: string;
}

async function httpJson(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    const body = await res.text().catch(() => "");
    return { ok: res.ok, status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function bearerHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token.trim()}` };
}

function requireToken(ctx: VerifyContext): string {
  const field = ctx.fields.access_token ?? ctx.fields.api_key ?? ctx.fields.refresh_token ?? "";
  if (!field.trim()) {
    throw new AppError({
      code: "VALIDATION_ERROR",
      message: "Credential has no token/key field to verify",
      source: "credentials.verify",
    });
  }
  return field.trim();
}

/** Guard against connecting SMTP verification to private/internal addresses. */
function assertPublicSmtpHost(host: string): void {
  const hostname = host.trim().toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".local")
  ) {
    throw new AppError({
      code: "VALIDATION_ERROR",
      message: "SMTP host must be a public server (private/internal hosts are blocked)",
      source: "credentials.verify.smtp",
    });
  }
}

function isPrivateAddress(addr: string): boolean {
  if (net.isIPv4(addr)) {
    const [a, b] = addr.split(".").map(Number) as [number, number, number, number];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  const v6 = addr.toLowerCase();
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("fc") || v6.startsWith("fd")) return true; // unique local
  if (v6.startsWith("fe8") || v6.startsWith("fe9") || v6.startsWith("fea") || v6.startsWith("feb")) return true; // link-local
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return false;
}

async function resolvePublicHost(host: string): Promise<void> {
  let results: Array<{ address: string }>;
  try {
    results = await lookup(host, { all: true });
  } catch {
    throw new AppError({
      code: "VALIDATION_ERROR",
      message: `SMTP host '${host}' could not be resolved`,
      source: "credentials.verify.smtp",
    });
  }
  const privateHit = results.find((r) => isPrivateAddress(r.address));
  if (privateHit) {
    throw new AppError({
      code: "VALIDATION_ERROR",
      message: "SMTP host resolves to a private address — blocked (SSRF protection)",
      source: "credentials.verify.smtp",
    });
  }
}

/** Minimal line-oriented SMTP client: TLS connect → EHLO → AUTH LOGIN → QUIT. */
function smtpAuthLogin(
  host: string,
  port: number,
  username: string,
  password: string,
  timeoutMs: number,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = tls.connect(
      { host, port, servername: host, rejectUnauthorized: true, timeout: timeoutMs },
      () => {
        const stepNames = ["greeting", "EHLO", "AUTH LOGIN", "username", "password"] as const;
        const steps: Array<{ send: () => string; expect: number[] }> = [
          { send: () => "EHLO amolos-agent\r\n", expect: [250] },
          { send: () => "AUTH LOGIN\r\n", expect: [334] },
          { send: () => `${Buffer.from(username, "utf8").toString("base64")}\r\n`, expect: [334] },
          { send: () => `${Buffer.from(password, "utf8").toString("base64")}\r\n`, expect: [235] },
        ];
        let stepIndex = 0;
        let buffer = "";
        let settled = false;
        const finish = (err: Error | null, detail: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            socket.write("QUIT\r\n");
            socket.end();
          } catch {
            // socket already gone
          }
          if (err) reject(err);
          else resolve(detail);
        };
        const timer = setTimeout(() => finish(new Error("SMTP handshake timed out"), ""), timeoutMs);
        const advance = () => {
          if (stepIndex >= steps.length) {
            finish(null, "SMTP AUTH LOGIN accepted — credentials are valid.");
            return;
          }
          socket.write(steps[stepIndex]!.send());
        };
        socket.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          const lines = buffer.split("\r\n");
          const last = lines[lines.length - 1] === "" ? lines[lines.length - 2] : lines[lines.length - 1];
          if (!last || last.length < 3) return;
          if (last[3] === "-") return; // multiline continuation
          buffer = "";
          const code = Number(last.slice(0, 3));
          const step = steps[stepIndex];
          if (step && !step.expect.includes(code)) {
            finish(new Error(`SMTP rejected the ${stepNames[stepIndex] ?? "step"} step (code ${code})`), "");
            return;
          }
          stepIndex++;
          advance();
        });
        socket.on("error", (err: Error) => finish(err, ""));
        socket.on("timeout", () => finish(new Error("SMTP connection timed out"), ""));
        advance();
      },
    );
    socket.on("error", (err: Error) => reject(err));
  });
}

/** Google OAuth: exchange the refresh token for a real access token. */
export async function googleTokenRefresh(
  fetchImpl: typeof fetch,
  fields: Record<string, string>,
  timeoutMs: number,
): Promise<GoogleRefreshResult> {
  const body = new URLSearchParams({
    client_id: fields.client_id ?? "",
    client_secret: fields.client_secret ?? "",
    refresh_token: fields.refresh_token ?? "",
    grant_type: "refresh_token",
  });
  const res = await httpJson(
    fetchImpl,
    "https://oauth2.googleapis.com/token",
    { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body },
    timeoutMs,
  );
  if (!res.ok) {
    try {
      const parsed = JSON.parse(res.body) as { error?: string; error_description?: string };
      return { ok: false, status: res.status, error: parsed.error, errorDescription: parsed.error_description };
    } catch {
      return { ok: false, status: res.status };
    }
  }
  const parsed = JSON.parse(res.body) as { access_token?: string; expires_in?: number };
  return { ok: true, status: res.status, accessToken: parsed.access_token, expiresIn: parsed.expires_in };
}

/**
 * Verify a credential for real. Throws only on configuration-level problems
 * (missing fields, private SMTP targets); network/auth failures are returned
 * as ok:false outcomes so they can be recorded honestly.
 */
export async function verifyCredential(
  ctx: VerifyContext,
  opts: VerifierOptions = {},
): Promise<VerifyOutcome> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = (opts.clock ?? (() => new Date()))();
  const checkedAt = now.toISOString();
  const finish = (ok: boolean, detail: string, expiresAt: string | null = null): VerifyOutcome => ({
    supported: true,
    ok,
    detail,
    mode: ctx.mode,
    checkedAt,
    expiresAt,
  });
  const expiresFrom = (seconds: number): string => new Date(now.getTime() + seconds * 1000).toISOString();

  switch (ctx.mode) {
    case "none":
      return {
        supported: false,
        ok: false,
        detail: "No automated verification exists for this credential type — stored securely, status stays UNVERIFIED.",
        mode: "none",
        checkedAt,
      };

    case "browser_session":
      // The only genuine check for an account login is the login itself — a
      // real browser sign-in performed by the agent (browser_login job).
      return {
        supported: false,
        ok: false,
        detail:
          "Account credentials are verified by a REAL browser login, not an HTTP call — use the Accounts page → Test Login (the agent opens the platform in a real browser with these credentials and records the honest outcome).",
        mode: "browser_session",
        checkedAt,
      };

    case "google_oauth": {
      if (ctx.kind === "access_token" || (ctx.fields.access_token && !ctx.fields.refresh_token)) {
        const token = requireToken(ctx);
        const me = await httpJson(fetchImpl, "https://www.googleapis.com/oauth2/v3/tokeninfo", { headers: bearerHeaders(token) }, timeoutMs).catch(() => null);
        if (!me) return finish(false, "Google tokeninfo endpoint unreachable (network error).");
        if (!me.ok) return finish(false, `Access token rejected (HTTP ${me.status}) — expired or revoked.`);
        return finish(true, "Access token accepted by Google's tokeninfo endpoint.");
      }
      const refresh: GoogleRefreshResult = await googleTokenRefresh(fetchImpl, ctx.fields, timeoutMs).catch(
        (err: Error): GoogleRefreshResult => ({ ok: false, status: 0, error: "network_error", errorDescription: err.message }),
      );
      if (!refresh.ok || !refresh.accessToken) {
        const reason =
          refresh.error === "invalid_grant"
            ? "Refresh token rejected (invalid_grant) — it was revoked, expired, or belongs to a different client. Re-authorize and paste the new refresh token."
            : refresh.error === "invalid_client"
              ? "OAuth client rejected (invalid_client) — check the client ID/secret."
              : `Google token endpoint returned HTTP ${refresh.status}${refresh.errorDescription ? `: ${refresh.errorDescription}` : ""}.`;
        return finish(false, reason);
      }
      // Confirm the token actually works for the target platform's API.
      if (ctx.platform === "youtube") {
        const ch = await httpJson(fetchImpl, "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: bearerHeaders(refresh.accessToken) }, timeoutMs).catch(() => null);
        if (!ch) return finish(false, "Token refreshed, but the YouTube channels endpoint was unreachable (network error) — not marking verified.", expiresFrom(refresh.expiresIn ?? 3600));
        if (ch.status === 403) return finish(false, "Token refreshed, but it lacks the YouTube scope (403) — re-authorize with the youtube.upload scope.", expiresFrom(refresh.expiresIn ?? 3600));
        if (!ch.ok) return finish(false, `Token refreshed, but the YouTube API rejected it (HTTP ${ch.status}).`, expiresFrom(refresh.expiresIn ?? 3600));
        try {
          const parsed = JSON.parse(ch.body) as { items?: Array<{ snippet?: { title?: string } }> };
          const title = parsed.items?.[0]?.snippet?.title;
          return finish(true, `Verified against the YouTube Data API${title ? ` as channel '${title}'` : ""}.`, expiresFrom(refresh.expiresIn ?? 3600));
        } catch {
          return finish(true, "Verified against the YouTube Data API.", expiresFrom(refresh.expiresIn ?? 3600));
        }
      }
      if (ctx.platform === "gmail") {
        const profile = await httpJson(fetchImpl, "https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: bearerHeaders(refresh.accessToken) }, timeoutMs).catch(() => null);
        if (!profile) return finish(false, "Token refreshed, but the Gmail profile endpoint was unreachable (network error) — not marking verified.", expiresFrom(refresh.expiresIn ?? 3600));
        if (!profile.ok) return finish(false, `Token refreshed, but the Gmail API rejected it (HTTP ${profile.status}).`, expiresFrom(refresh.expiresIn ?? 3600));
        try {
          const parsed = JSON.parse(profile.body) as { emailAddress?: string };
          return finish(true, `Verified against the Gmail API${parsed.emailAddress ? ` as ${parsed.emailAddress}` : ""}.`, expiresFrom(refresh.expiresIn ?? 3600));
        } catch {
          return finish(true, "Verified against the Gmail API.", expiresFrom(refresh.expiresIn ?? 3600));
        }
      }
      return finish(true, "Refresh token accepted by Google's OAuth endpoint.", expiresFrom(refresh.expiresIn ?? 3600));
    }

    case "youtube_api_key": {
      const key = requireToken(ctx);
      const res = await httpJson(fetchImpl, `https://www.googleapis.com/youtube/v3/videoCategories?part=snippet&regionCode=US&key=${encodeURIComponent(key)}`, {}, timeoutMs).catch(() => null);
      if (!res) return finish(false, "YouTube API unreachable (network error).");
      if (!res.ok) return finish(false, `API key rejected (HTTP ${res.status}) — invalid, restricted, or quota exceeded.`);
      return finish(true, "API key accepted by the YouTube Data API (public-data call).");
    }

    case "graph_instagram": {
      const token = requireToken(ctx);
      const igUserId = ctx.fields.ig_user_id?.trim();
      const target = igUserId || "me";
      const res = await httpJson(fetchImpl, `https://graph.facebook.com/v21.0/${encodeURIComponent(target)}?fields=username,name&access_token=${encodeURIComponent(token)}`, {}, timeoutMs).catch(() => null);
      if (!res) return finish(false, "Graph API unreachable (network error).");
      if (!res.ok) return finish(false, `Graph API rejected the token (HTTP ${res.status}) — expired or invalid.`);
      try {
        const parsed = JSON.parse(res.body) as { username?: string; name?: string };
        return finish(true, `Verified against the Instagram Graph API${parsed.username ? ` as @${parsed.username}` : ""}.`);
      } catch {
        return finish(true, "Verified against the Instagram Graph API.");
      }
    }

    case "graph_facebook": {
      const token = requireToken(ctx);
      const res = await httpJson(fetchImpl, `https://graph.facebook.com/v21.0/me?access_token=${encodeURIComponent(token)}`, {}, timeoutMs).catch(() => null);
      if (!res) return finish(false, "Graph API unreachable (network error).");
      if (!res.ok) return finish(false, `Graph API rejected the token (HTTP ${res.status}).`);
      try {
        const parsed = JSON.parse(res.body) as { name?: string };
        return finish(true, `Verified against the Facebook Graph API${parsed.name ? ` as '${parsed.name}'` : ""}.`);
      } catch {
        return finish(true, "Verified against the Facebook Graph API.");
      }
    }

    case "whop": {
      const key = requireToken(ctx);
      const res = await httpJson(fetchImpl, "https://api.whop.com/api/v1/user", { headers: bearerHeaders(key) }, timeoutMs).catch(() => null);
      if (!res) return finish(false, "Whop API unreachable (network error).");
      if (!res.ok) return finish(false, `Whop API rejected the key (HTTP ${res.status}).`);
      return finish(true, "Verified with an authenticated GET /user call against the Whop API.");
    }

    case "twitter_me": {
      const token = requireToken(ctx);
      const res = await httpJson(fetchImpl, "https://api.twitter.com/2/users/me", { headers: bearerHeaders(token) }, timeoutMs).catch(() => null);
      if (!res) return finish(false, "X API unreachable (network error).");
      if (!res.ok) return finish(false, `X API rejected the token (HTTP ${res.status}).`);
      try {
        const parsed = JSON.parse(res.body) as { data?: { username?: string } };
        return finish(true, `Verified against the X API v2${parsed.data?.username ? ` as @${parsed.data.username}` : ""}.`);
      } catch {
        return finish(true, "Verified against the X API v2.");
      }
    }

    case "linkedin_me": {
      const token = requireToken(ctx);
      const res = await httpJson(fetchImpl, "https://api.linkedin.com/v2/userinfo", { headers: bearerHeaders(token) }, timeoutMs).catch(() => null);
      if (!res) return finish(false, "LinkedIn API unreachable (network error).");
      if (!res.ok) return finish(false, `LinkedIn API rejected the token (HTTP ${res.status}).`);
      try {
        const parsed = JSON.parse(res.body) as { name?: string };
        return finish(true, `Verified against LinkedIn's userinfo endpoint${parsed.name ? ` as '${parsed.name}'` : ""}.`);
      } catch {
        return finish(true, "Verified against LinkedIn's userinfo endpoint.");
      }
    }

    case "tiktok_me": {
      const token = requireToken(ctx);
      const res = await httpJson(fetchImpl, "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name", { headers: bearerHeaders(token) }, timeoutMs).catch(() => null);
      if (!res) return finish(false, "TikTok API unreachable (network error).");
      if (!res.ok) return finish(false, `TikTok API rejected the token (HTTP ${res.status}).`);
      return finish(true, "Verified against the TikTok open API user endpoint.");
    }

    case "discord_me": {
      const token = requireToken(ctx);
      const res = await httpJson(fetchImpl, "https://discord.com/api/v10/users/@me", { headers: { Authorization: `Bot ${token}` } }, timeoutMs).catch(() => null);
      if (!res) return finish(false, "Discord API unreachable (network error).");
      if (!res.ok) return finish(false, `Discord API rejected the bot token (HTTP ${res.status}).`);
      try {
        const parsed = JSON.parse(res.body) as { username?: string };
        return finish(true, `Verified against the Discord API${parsed.username ? ` as bot '${parsed.username}'` : ""}.`);
      } catch {
        return finish(true, "Verified against the Discord API.");
      }
    }

    case "telegram_me": {
      const token = requireToken(ctx);
      const res = await httpJson(fetchImpl, `https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`, {}, timeoutMs).catch(() => null);
      if (!res) return finish(false, "Telegram API unreachable (network error).");
      try {
        const parsed = JSON.parse(res.body) as { ok?: boolean; result?: { username?: string }; description?: string };
        if (parsed.ok) {
          return finish(true, `Verified against the Telegram Bot API${parsed.result?.username ? ` as @${parsed.result.username}` : ""}.`);
        }
        return finish(false, `Telegram rejected the token${parsed.description ? `: ${parsed.description}` : "."}`);
      } catch {
        return finish(false, `Telegram API returned an unreadable response (HTTP ${res.status}).`);
      }
    }

    case "smtp": {
      const host = ctx.fields.host?.trim();
      const port = Number(ctx.fields.port ?? 465);
      const username = ctx.fields.username ?? "";
      const password = ctx.fields.password ?? "";
      if (!host || !username || !password) {
        return finish(false, "SMTP verification needs host, port, username and password fields.");
      }
      try {
        assertPublicSmtpHost(host);
        await resolvePublicHost(host);
        const detail = await smtpAuthLogin(host, port, username, password, timeoutMs);
        return finish(true, detail);
      } catch (err) {
        return finish(false, err instanceof Error ? err.message : String(err));
      }
    }
  }
}
