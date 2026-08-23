import type { CampaignSourceProvider, DiscoveredCampaign, ProviderInfo } from "../providers.js";

/**
 * ManualCampaignSource — fully functional in Phase 1. Campaigns arrive via
 * the dashboard form (validated by zod at the API boundary) and are pushed
 * through this source into the shared pipeline.
 */
export class ManualCampaignSource implements CampaignSourceProvider {
  private queue: DiscoveredCampaign[] = [];

  info(): ProviderInfo {
    return {
      name: "manual",
      status: "READY" as const,
      costClass: "FREE" as const,
      capabilities: ["manual-entry"],
    };
  }

  async health() {
    return { healthy: true, checkedAt: new Date().toISOString() };
  }

  /** Called by the manual-entry API after validation. */
  push(campaign: DiscoveredCampaign): void {
    this.queue.push(campaign);
  }

  async discover(): Promise<DiscoveredCampaign[]> {
    const drained = this.queue;
    this.queue = [];
    return drained;
  }
}
