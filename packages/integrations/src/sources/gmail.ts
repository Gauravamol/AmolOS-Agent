import type { EmailProvider, ProviderHealth, ProviderInfo } from "../providers.js";
import { AppError } from "@amolos/core";

/**
 * GmailReader — read-only campaign-relevant email access (Phase 2).
 *
 * Uses Google's documented endpoints only:
 *   - OAuth 2.0 authorization: https://accounts.google.com/o/oauth2/v2/auth
 *   - Token exchange:           https://oauth2.googleapis.com/token
 *   - Gmail API v1 messages:    https://gmail.googleapis.com/gmail/v1/users/me/messages
 *
 * Status discipline: without GMAIL_CLIENT_ID/SECRET the provider reports
 * REQUIRES_CREDENTIALS and every operation throws honestly. Nothing is
 * mocked. The OAuth connect flow (dashboard callback route) ships with the
 * Phase 5 account-connection work; this client already speaks the real API
 * for any caller that supplies an access token.
 */

const GMAIL_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GMAIL_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
] as const;

export interface GmailClientOptions {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  /** Pre-obtained access token (from a completed OAuth flow). */
  accessToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface GmailMessageSummary {
  id: string;
  subject: string;
  receivedAt: string;
  snippet: string;
}

export class GmailReader implements EmailProvider {
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly redirectUri?: string;
  private accessToken?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: GmailClientOptions = {}) {
    this.clientId = opts.clientId?.trim() || undefined;
    this.clientSecret = opts.clientSecret?.trim() || undefined;
    this.redirectUri = opts.redirectUri?.trim() || undefined;
    this.accessToken = opts.accessToken?.trim() || undefined;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  private credentialsConfigured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  info(): ProviderInfo {
    if (!this.credentialsConfigured()) {
      return {
        name: "gmail",
        status: "REQUIRES_CREDENTIALS",
        costClass: "FREE_WITH_LIMITS",
        capabilities: [],
        statusReason:
          "GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are not configured. The client speaks the documented Gmail API v1 (read-only scope); it activates once credentials are supplied and the OAuth connect flow ships in the account-connection phase.",
        configurationRequirements: ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET"],
      };
    }
    return {
      name: "gmail",
      status: "NOT_CONNECTED",
      costClass: "FREE_WITH_LIMITS",
      capabilities: ["fetchCampaignEmails"],
      statusReason:
        "Credentials are configured but no Google account has authorized access yet. The OAuth connect flow (with encrypted token storage) ships with the publishing phase; this client then reads campaign emails read-only.",
      configurationRequirements: ["Google account authorization (OAuth consent)"],
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.credentialsConfigured()) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: "Gmail OAuth client credentials are not configured.",
      };
    }
    if (!this.accessToken) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: "Credentials configured, but no account is connected yet (OAuth flow pending).",
      };
    }
    try {
      const res = await this.api("/messages", { maxResults: 1 });
      return {
        healthy: res.ok,
        checkedAt: new Date().toISOString(),
        detail: res.ok
          ? "Live Gmail API check succeeded."
          : `Gmail API check failed with HTTP ${res.status}.`,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: `Gmail API check could not be completed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** Build the Google OAuth consent URL for this client. */
  buildAuthorizeUrl(state: string): string {
    if (!this.credentialsConfigured() || !this.redirectUri) {
      throw new AppError({
        code: "CONFIGURATION_ERROR",
        message: "Gmail OAuth requires GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and a redirect URI",
        source: "gmail",
      });
    }
    const url = new URL(GMAIL_AUTH_URL);
    url.searchParams.set("client_id", this.clientId!);
    url.searchParams.set("redirect_uri", this.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", GMAIL_SCOPES.join(" "));
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("state", state);
    return url.toString();
  }

  /** Exchange an OAuth authorization code for tokens (documented endpoint). */
  async exchangeCode(code: string): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
    if (!this.credentialsConfigured() || !this.redirectUri) {
      throw new AppError({
        code: "CONFIGURATION_ERROR",
        message: "Gmail OAuth client is not fully configured",
        source: "gmail",
      });
    }
    const body = new URLSearchParams({
      client_id: this.clientId!,
      client_secret: this.clientSecret!,
      code,
      grant_type: "authorization_code",
      redirect_uri: this.redirectUri,
    });
    const res = await this.fetchImpl(GMAIL_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Google token exchange failed with HTTP ${res.status}`,
        source: "gmail",
      });
    }
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: "Google token exchange response contained no access_token",
        source: "gmail",
      });
    }
    this.accessToken = json.access_token;
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresIn: json.expires_in,
    };
  }

  async fetchCampaignEmails(query = "newer_than:30d (campaign OR sponsor OR partnership OR brand deal)"): Promise<
    Array<{ subject: string; receivedAt: string; snippet: string }>
  > {
    if (!this.credentialsConfigured()) {
      throw new AppError({
        code: "CONFIGURATION_ERROR",
        message:
          "Gmail integration is REQUIRES_CREDENTIALS: GMAIL_CLIENT_ID/SECRET are not configured. No emails are fabricated.",
        source: "gmail",
      });
    }
    if (!this.accessToken) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message:
          "Gmail is configured but no Google account has been connected yet (OAuth authorization pending). Connect an account to enable email reading.",
        source: "gmail",
      });
    }
    const listRes = await this.api(`/messages?${new URLSearchParams({ q: query, maxResults: "25" })}`);
    if (!listRes.ok) {
      throw new AppError({
        code: "EXTERNAL_SERVICE_ERROR",
        message: `Gmail messages.list failed with HTTP ${listRes.status}`,
        source: "gmail",
      });
    }
    const list = (await listRes.json()) as { messages?: Array<{ id: string }> };
    const out: GmailMessageSummary[] = [];
    for (const m of list.messages ?? []) {
      const detailRes = await this.api(`/messages/${m.id}`, { format: "metadata" });
      if (!detailRes.ok) continue;
      const detail = (await detailRes.json()) as {
        snippet?: string;
        internalDate?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      };
      const headers = detail.payload?.headers ?? [];
      const subject = headers.find((h) => h.name.toLowerCase() === "subject")?.value ?? "(no subject)";
      out.push({
        id: m.id,
        subject,
        receivedAt: detail.internalDate
          ? new Date(Number(detail.internalDate)).toISOString()
          : new Date().toISOString(),
        snippet: detail.snippet ?? "",
      });
    }
    return out;
  }

  private async api(path: string, params?: Record<string, string | number>): Promise<Response> {
    const url = new URL(`${GMAIL_API_BASE}${path.startsWith("/") ? path : `/${path}`}`);
    if (params) {
      if ("format" in params) url.searchParams.set("format", String(params.format));
      if ("maxResults" in params) url.searchParams.set("maxResults", String(params.maxResults));
    }
    return this.fetchImpl(url.toString(), {
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }
}
