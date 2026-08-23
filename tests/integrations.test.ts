import { describe, it, expect } from "vitest";
import { WhopCampaignSource } from "@amolos/integrations";
import { GmailReader } from "@amolos/integrations";
import { AppError } from "@amolos/core";

describe("WhopCampaignSource (verified API surface)", () => {
  it("reports REQUIRES_CREDENTIALS without a key and never fabricates discovery", async () => {
    const whop = new WhopCampaignSource();
    expect(whop.info().status).toBe("REQUIRES_CREDENTIALS");
    const health = await whop.health();
    expect(health.healthy).toBe(false);
    await expect(whop.discover()).rejects.toThrow(AppError);
  });

  it("performs a real authenticated health check when a key exists", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const whop = new WhopCampaignSource({
      apiKey: "test-key",
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return new Response(JSON.stringify({ user: { id: "user_1" } }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    const health = await whop.health();
    expect(health.healthy).toBe(true);
    expect(calls[0]?.url).toBe("https://api.whop.com/api/v1/user");
    expect(calls[0]?.headers.Authorization).toBe("Bearer test-key");
    expect(whop.info().status).toBe("UNVERIFIED");
  });

  it("reports unhealthy when the key is rejected", async () => {
    const whop = new WhopCampaignSource({
      apiKey: "bad-key",
      fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as unknown as typeof fetch,
    });
    const health = await whop.health();
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain("401");
  });
});

describe("GmailReader (documented endpoints, honest status)", () => {
  it("reports REQUIRES_CREDENTIALS without client credentials", () => {
    const gmail = new GmailReader();
    expect(gmail.info().status).toBe("REQUIRES_CREDENTIALS");
  });

  it("refuses to fetch emails without configuration (no invention)", async () => {
    const gmail = new GmailReader();
    await expect(gmail.fetchCampaignEmails()).rejects.toThrow(AppError);
  });

  it("reports NOT_CONNECTED when configured but not authorized", async () => {
    const gmail = new GmailReader({ clientId: "id", clientSecret: "secret" });
    expect(gmail.info().status).toBe("NOT_CONNECTED");
    await expect(gmail.fetchCampaignEmails()).rejects.toThrow(/connected/);
    const health = await gmail.health();
    expect(health.healthy).toBe(false);
  });

  it("builds a correct Google OAuth consent URL", () => {
    const gmail = new GmailReader({
      clientId: "client-123",
      clientSecret: "secret",
      redirectUri: "https://app.example.com/api/integrations/gmail/callback",
    });
    const url = new URL(gmail.buildAuthorizeUrl("state-xyz"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("state")).toBe("state-xyz");
    expect(url.searchParams.get("scope")).toContain("gmail.readonly");
  });
});
