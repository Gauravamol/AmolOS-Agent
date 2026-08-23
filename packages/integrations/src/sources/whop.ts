import type { CampaignSourceProvider, DiscoveredCampaign, ProviderHealth, ProviderInfo } from "../providers.js";
import { AppError } from "@amolos/core";

/**
 * WhopCampaignSource — API surface VERIFIED against docs.whop.com (2026-08-24).
 *
 * Verified facts:
 *   - Public API base: https://api.whop.com/api/v1
 *   - Auth: `Authorization: Bearer <api key>` (keys created in Whop dashboard)
 *   - Documented endpoints include: user profile, products (paginated),
 *     checkout configurations, authorized users, waitlist entries.
 *   - NO public campaign/brand-deal discovery endpoint exists.
 *
 * Consequences (honest reporting, no scraping fallback):
 *   - health() performs a REAL authenticated GET /user check when a key is
 *     configured; without a key it reports REQUIRES_CREDENTIALS.
 *   - discover() remains UNSUPPORTED_OPERATION: there is nothing in the
 *     verified public API surface that lists creator campaigns/brand deals.
 */

const WHOP_API_BASE = "https://api.whop.com/api/v1";

export interface WhopClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class WhopCampaignSource implements CampaignSourceProvider {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: WhopClientOptions = {}) {
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.baseUrl = opts.baseUrl ?? WHOP_API_BASE;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  info(): ProviderInfo {
    if (!this.apiKey) {
      return {
        name: "whop",
        status: "REQUIRES_CREDENTIALS",
        costClass: "FREE_WITH_LIMITS",
        capabilities: [],
        statusReason:
          "WHOP_API_KEY is not configured. The API surface (api.whop.com/api/v1, Bearer auth) is verified against docs.whop.com; health checking activates once a key is supplied.",
        configurationRequirements: ["WHOP_API_KEY"],
      };
    }
    return {
      name: "whop",
      status: "UNVERIFIED",
      costClass: "FREE_WITH_LIMITS",
      capabilities: ["health-check"],
      statusReason:
        "API surface verified against docs.whop.com, but the key has not passed a live health check yet. Campaign discovery is UNSUPPORTED: the public Whop API exposes no campaign/brand-deal listing endpoint.",
      configurationRequirements: ["WHOP_API_KEY"],
    };
  }

  async health(): Promise<ProviderHealth> {
    if (!this.apiKey) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: "WHOP_API_KEY not configured (REQUIRES_CREDENTIALS).",
      };
    }
    try {
      const res = await this.request("/user");
      const ok = res.ok;
      return {
        healthy: ok,
        checkedAt: new Date().toISOString(),
        detail: ok
          ? "Live check against GET /api/v1/user succeeded (key valid)."
          : `Live check failed: HTTP ${res.status} from GET /api/v1/user.`,
      };
    } catch (err) {
      return {
        healthy: false,
        checkedAt: new Date().toISOString(),
        detail: `Live check could not be completed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** Authenticated GET; the caller inspects the Response. */
  private async request(path: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: "application/json",
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async discover(): Promise<DiscoveredCampaign[]> {
    throw new AppError({
      code: "UNSUPPORTED_OPERATION",
      message:
        "Whop campaign discovery is UNSUPPORTED: the verified public Whop API (api.whop.com/api/v1) has no campaign/brand-deal listing endpoint. Use manual campaign entry; no scraping fallback is used.",
      source: "whop",
    });
  }
}
