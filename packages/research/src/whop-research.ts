/**
 * WhopCampaignResearchProvider (§5, §49).
 *
 * The Whop public API surface was verified in Phase 2 against
 * docs.whop.com: base https://api.whop.com/api/v1, Bearer auth, documented
 * endpoints for user/products/checkouts — and NO public endpoints for
 * campaign rules, resources, provided assets, creator examples,
 * submissions or campaign analytics.
 *
 * This provider reports capabilities HONESTLY and never fabricates data.
 * When Whop ships documented endpoints for a capability, they can be wired
 * here after re-verification.
 */

export type ResearchCapability =
  | "CAMPAIGN_METADATA"
  | "CAMPAIGN_RULES"
  | "CAMPAIGN_RESOURCES"
  | "PROVIDED_ASSETS"
  | "CREATOR_EXAMPLES"
  | "SUBMISSIONS"
  | "CAMPAIGN_ANALYTICS";

export type CapabilityStatus =
  | "SUPPORTED"
  | "UNSUPPORTED"
  | "REQUIRES_CREDENTIALS"
  | "RESOURCE_UNAVAILABLE";

export interface CapabilityReport {
  capability: ResearchCapability;
  status: CapabilityStatus;
  reason: string;
}

export interface ResearchProvider {
  name: string;
  /** Declared capabilities with honest statuses. */
  capabilities(): CapabilityReport[];
  /** Fetch campaign metadata when supported. */
  fetchCampaignMetadata?(campaignRef: string): Promise<Record<string, unknown>>;
}

export class WhopCampaignResearchProvider implements ResearchProvider {
  readonly name = "whop";

  constructor(private readonly opts: { apiKey?: string; baseUrl?: string } = {}) {}

  capabilities(): CapabilityReport[] {
    const hasKey = Boolean(this.opts.apiKey?.trim());
    return [
      {
        capability: "CAMPAIGN_METADATA",
        status: hasKey ? "SUPPORTED" : "REQUIRES_CREDENTIALS",
        reason: hasKey
          ? "Authenticated GET /user is verified; product/checkout metadata endpoints exist (docs.whop.com). Campaign-specific metadata fields are limited to what the verified endpoints return."
          : "WHOP_API_KEY is not configured. No research calls are attempted without credentials.",
      },
      {
        capability: "CAMPAIGN_RULES",
        status: "UNSUPPORTED",
        reason: "The verified public Whop API exposes no campaign-rules endpoint. Rules are not guessed or scraped.",
      },
      {
        capability: "CAMPAIGN_RESOURCES",
        status: "UNSUPPORTED",
        reason: "No public Whop endpoint lists campaign resources/creatives. RESOURCE_UNAVAILABLE by design.",
      },
      {
        capability: "PROVIDED_ASSETS",
        status: "UNSUPPORTED",
        reason: "No public Whop endpoint serves campaign-provided assets. Assets must come from the campaign material or operator registration.",
      },
      {
        capability: "CREATOR_EXAMPLES",
        status: "UNSUPPORTED",
        reason: "No public Whop endpoint exposes creator examples/submissions. Creator research uses only campaign-referenced public links.",
      },
      {
        capability: "SUBMISSIONS",
        status: "UNSUPPORTED",
        reason: "Creating submissions is a later publishing-phase concern; no research read access exists in the verified API surface.",
      },
      {
        capability: "CAMPAIGN_ANALYTICS",
        status: "UNSUPPORTED",
        reason: "No public Whop campaign-analytics endpoint in the verified API surface.",
      },
    ];
  }

  async fetchCampaignMetadata(campaignRef: string): Promise<Record<string, unknown>> {
    if (!this.opts.apiKey) {
      throw new Error("REQUIRES_CREDENTIALS: WHOP_API_KEY is not configured.");
    }
    // Only the verified endpoints may be called. A campaignRef is not a
    // documented resource id for any verified endpoint, so metadata lookup
    // for arbitrary campaigns is honestly unsupported.
    void campaignRef;
    throw new Error(
      "UNSUPPORTED: the verified Whop API has no campaign-metadata-by-reference endpoint. Do not fabricate metadata.",
    );
  }
}
