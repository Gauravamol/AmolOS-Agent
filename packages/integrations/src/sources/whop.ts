import type { CampaignSourceProvider, DiscoveredCampaign, ProviderInfo } from "../providers.js";
import { AppError } from "@amolos/core";

/**
 * WhopCampaignSource — UNVERIFIED in Phase 1.
 *
 * Whop's current public API surface has NOT yet been verified against
 * official documentation in this workspace. Per spec §9/#2, no endpoints
 * are invented and no scraping fallback is used. discover() throws
 * UNSUPPORTED_OPERATION until verification is done in Phase 2.
 */
export class WhopCampaignSource implements CampaignSourceProvider {
  info(): ProviderInfo {
    return {
      name: "whop",
      status: "UNVERIFIED" as const,
      costClass: "FREE_WITH_LIMITS" as const,
      capabilities: [],
      statusReason:
        "Whop public API capabilities have not been verified against current official documentation yet. Discovery is disabled (Phase 2). No scraping fallback.",
      configurationRequirements: ["WHOP_API_KEY"],
    };
  }

  async health() {
    return {
      healthy: false,
      checkedAt: new Date().toISOString(),
      detail: "Unverified: requires documentation review before any live capability is enabled.",
    };
  }

  async discover(): Promise<DiscoveredCampaign[]> {
    throw new AppError({
      code: "UNSUPPORTED_OPERATION",
      message:
        "Whop campaign discovery is UNSUPPORTED until the current Whop API is verified. Use manual campaign entry.",
      source: "whop",
    });
  }
}
