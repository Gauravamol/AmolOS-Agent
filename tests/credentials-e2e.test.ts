import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTokenCipher } from "@amolos/security";
import { CredentialVault } from "@amolos/credentials";
import { createJobHandlers } from "../apps/agent/src/jobs.js";
import { makeTestDb, testKey, type TestDb } from "./helpers.js";

/**
 * E2E: the operator's exact requirement — "credentials kabhi bhi add/change
 * kar sake, agent ko turant mil jayein". These scenarios run the REAL
 * publishing / analytics / email jobs against a REAL temp SQLite database
 * with a REAL vault; only the platform HTTP endpoints are mocked (the calls
 * are the genuine documented endpoints; mock responses are never presented
 * as live success anywhere).
 */

/** Recorded request log per test. */
interface Recorded {
  method: string;
  url: string;
  auth: string | null;
  body: string;
}

function makeFetch(log: Recorded[], routes: Array<{ pattern: string; status: number; body: unknown }>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers ?? {});
    let bodyText = "";
    if (typeof init?.body === "string") bodyText = init.body;
    else if (init?.body instanceof URLSearchParams) bodyText = init.body.toString();
    else if (init?.body) bodyText = String(init.body);
    log.push({
      method: init?.method ?? "GET",
      url,
      auth: headers.get("authorization"),
      body: bodyText,
    });
    for (const route of routes) {
      if (url.includes(route.pattern)) {
        return new Response(JSON.stringify(route.body), {
          status: route.status,
          headers: { "Content-Type": "application/json", ...(route.pattern.includes("upload") ? { Location: "https://upload.youtube.com/session/123" } : {}) },
        });
      }
    }
    return new Response(JSON.stringify({ error: "no route" }), { status: 404 });
  }) as typeof fetch;
}

function makeVault(db: TestDb, fetchImpl: typeof fetch): CredentialVault {
  return new CredentialVault({ repos: db.repos, cipher: createTokenCipher(testKey()), fetchImpl });
}

/** The full YouTube publish flow over the real endpoints (token → resumable upload → verify → analytics). */
function youtubeRoutes(log: Recorded[], uploadStatus: number): Array<{ pattern: string; status: number; body: unknown }> {
  return [
    { pattern: "oauth2.googleapis.com/token", status: 200, body: { access_token: `ya29.tok-${log.length}`, expires_in: 3600 } },
    { pattern: "googleapis.com/upload/youtube", status: 200, body: {} }, // init → Location header
    { pattern: "upload.youtube.com/session", status: uploadStatus, body: { id: `vid-${log.length}` } },
    { pattern: "youtube/v3/videos", status: 200, body: { items: [{ status: { uploadStatus: "uploaded", privacyStatus: "public" } }] } },
    { pattern: "youtube/analytics", status: 200, body: { columnHeaders: [], rows: [] } },
  ];
}

function seedCampaignWithAsset(db: TestDb): { campaignId: string; assetId: string } {
  const campaign = db.repos.campaigns.create(
    {
      source: "manual",
      name: "Vault Publishing Campaign",
      platforms: ["youtube"],
      description: "Post a short about the product",
      requirements: "",
      cpmAdvertised: 500,
      rewardModel: "CPM $5.00",
      deadline: null,
    },
    "tester",
  );
  const dir = mkdtempSync(join(tmpdir(), "amolos-asset-"));
  const assetPath = join(dir, "video.mp4");
  writeFileSync(assetPath, "fake-mp4-bytes");
  const asset = db.repos.content.addAsset({
    campaignId: campaign.id,
    strategyId: null,
    sourceType: "generated",
    sourceReference: "test",
    checksum: "abc123",
    provider: "test",
    metadata: {},
    status: "READY",
    assetPath,
  });
  return { campaignId: campaign.id, assetId: asset.id };
}

async function runPublishing(db: TestDb, handlers: ReturnType<typeof createJobHandlers>, campaignId: string, assetId: string) {
  return handlers.publishing({
    repos: db.repos,
    task: { id: "t", correlationId: "corr-vault" } as never,
    payload: { campaignId, assetId, platform: "youtube" },
  } as Parameters<typeof handlers.publishing>[0]);
}

describe("E2E: vault-first publishing (add credential → publish)", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("publishes through a vault credential (refresh-token flow) and records usage", async () => {
    const log: Recorded[] = [];
    const vault = makeVault(db, makeFetch(log, youtubeRoutes(log, 200)));
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault });

    const credential = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "Main channel",
      fields: { client_id: "cid.apps", client_secret: "secret", refresh_token: "refresh-token-1" },
      actor: "operator:admin",
    });

    const { campaignId, assetId } = seedCampaignWithAsset(db);
    const result = await runPublishing(db, handlers, campaignId, assetId);

    expect(result.ok).toBe(true);
    expect(result.status).toBe("PUBLISHED");
    // The access token came from the vault's refresh-token exchange.
    const tokenCall = log.find((r) => r.url.includes("oauth2.googleapis.com/token"));
    expect(tokenCall).toBeTruthy();
    expect(tokenCall!.body).toContain("refresh-token-1");
    const uploadCall = log.find((r) => r.url.includes("upload.youtube.com"));
    expect(uploadCall).toBeTruthy();
    // The resumable-upload INIT carries the vault-derived Bearer token (the
    // session URL itself is pre-authorized, so the PUT has no auth header).
    const initCall = log.find((r) => r.url.includes("googleapis.com/upload/youtube"));
    expect(initCall?.auth).toMatch(/^Bearer ya29\.tok-/);
    // Usage recorded honestly on the credential.
    const updated = vault.get(credential.id)!;
    expect(updated.lastUsedAt).not.toBeNull();
    expect(vault.history(credential.id).some((e) => e.action === "usage_result")).toBe(true);
    // The event trail contains no secrets.
    expect(JSON.stringify(vault.history(credential.id))).not.toContain("refresh-token-1");
  });

  it("replacing the secret takes effect on the very next job run (no restart)", async () => {
    const log: Recorded[] = [];
    const vault = makeVault(db, makeFetch(log, youtubeRoutes(log, 200)));
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault });

    const credential = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "Main channel",
      fields: { client_id: "cid.apps", client_secret: "secret", refresh_token: "OLD-refresh-token" },
      actor: "operator:admin",
    });
    const { campaignId, assetId } = seedCampaignWithAsset(db);

    // First publish uses the ORIGINAL refresh token.
    const first = await runPublishing(db, handlers, campaignId, assetId);
    expect(first.ok).toBe(true);
    const firstRefresh = log.find((r) => r.url.includes("oauth2.googleapis.com/token"))!;
    expect(firstRefresh.body).toContain("OLD-refresh-token");

    // …the operator changes the password/token on the platform and pastes the new one.
    vault.replaceSecret(credential.id, {
      fields: { client_id: "cid.apps", client_secret: "secret", refresh_token: "NEW-refresh-token" },
      actor: "operator:admin",
    });
    log.length = 0;

    // Second publish (a NEW asset — idempotency would return the prior one) uses the NEW token.
    const dir2 = mkdtempSync(join(tmpdir(), "amolos-asset2-"));
    const assetPath2 = join(dir2, "video2.mp4");
    writeFileSync(assetPath2, "fake-mp4-bytes-2");
    const asset2 = db.repos.content.addAsset({
      campaignId,
      strategyId: null,
      sourceType: "generated",
      sourceReference: "test",
      checksum: "def456",
      provider: "test",
      metadata: {},
      status: "READY",
      assetPath: assetPath2,
    });
    const second = await runPublishing(db, handlers, campaignId, asset2.id);
    expect(second.ok).toBe(true);
    const secondRefresh = log.find((r) => r.url.includes("oauth2.googleapis.com/token"))!;
    expect(secondRefresh.body).toContain("NEW-refresh-token");
    expect(secondRefresh.body).not.toContain("OLD-refresh-token");
  });

  it("a real 401 from the platform marks the credential INVALID and notifies the operator", async () => {
    const log: Recorded[] = [];
    const vault = makeVault(db, makeFetch(log, youtubeRoutes(log, 401)));
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault });

    const credential = vault.create({
      platform: "youtube",
      kind: "oauth_refresh",
      label: "Rejected channel",
      fields: { client_id: "cid.apps", client_secret: "secret", refresh_token: "revoked-token" },
      actor: "operator:admin",
    });
    const { campaignId, assetId } = seedCampaignWithAsset(db);

    const result = await runPublishing(db, handlers, campaignId, assetId);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("PUBLISH_FAILED");

    // The credential is honestly INVALID now…
    expect(vault.get(credential.id)!.status).toBe("INVALID");
    // …and the operator was notified with actionable guidance.
    const notifications = db.repos.notifications.listRecent(50);
    expect(
      notifications.some(
        (n) =>
          n.kind === "CREDENTIAL_INVALID" &&
          n.severity === "critical" &&
          n.body.includes("Credentials page"),
      ),
    ).toBe(true);
    // Until it is replaced, publishing honestly refuses instead of retrying blindly.
    const blocked = await runPublishing(db, handlers, campaignId, assetId);
    expect(blocked.ok).toBe(false);
    expect((blocked as { reason?: string }).reason).toContain("failed verification");
    expect((blocked as { status?: string }).status).toBe("REQUIRES_CREDENTIALS");
  });

  it("without a vault credential the env/static provider path is unchanged", async () => {
    let called = false;
    const staticPublisher = {
      platform: "youtube",
      info: () => ({ name: "youtube", status: "READY", costClass: "FREE_WITH_LIMITS", capabilities: [], statusReason: "test", configurationRequirements: [] }),
      health: async () => ({ healthy: true, checkedAt: new Date().toISOString(), detail: "test" }),
      capabilities: () => [],
      publish: async () => {
        called = true;
        return { platformPostId: "static-vid", url: "https://youtu.be/static-vid", status: "PUBLISHED" as const, raw: {} };
      },
      verify: async () => ({ exists: true, status: "public", url: "x", detail: "verified" }),
    };
    const handlers = createJobHandlers({ llm: null, publishers: { youtube: staticPublisher as never }, vaultFactory: () => null });
    const { campaignId, assetId } = seedCampaignWithAsset(db);
    const result = await runPublishing(db, handlers, campaignId, assetId);
    expect(result.ok).toBe(true);
    expect(called).toBe(true);
  });

  it("a youtube api_key credential honestly cannot publish (public reads only)", async () => {
    const log: Recorded[] = [];
    const vault = makeVault(db, makeFetch(log, []));
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault });
    vault.create({
      platform: "youtube",
      kind: "api_key",
      label: "Read-only key",
      fields: { api_key: "AIzaKEY" },
      actor: "operator:admin",
    });
    const { campaignId, assetId } = seedCampaignWithAsset(db);
    const result = await runPublishing(db, handlers, campaignId, assetId);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("REQUIRES_CREDENTIALS");
    expect((result as { reason?: string }).reason).toContain("API key only reads public data");
    // No upload was attempted.
    expect(log.some((r) => r.url.includes("upload"))).toBe(false);
  });
});

describe("E2E: vault-first gmail + whop wiring", () => {
  let db: TestDb;
  beforeEach(() => (db = makeTestDb()));
  afterEach(() => db.cleanup());

  it("a stored gmail refresh token activates email classification through the real Gmail API surface", async () => {
    const log: Recorded[] = [];
    const fetchImpl = makeFetch(log, [
      { pattern: "oauth2.googleapis.com/token", status: 200, body: { access_token: "ya29.gmail", expires_in: 3600 } },
      { pattern: "gmail/v1/users/me/messages?", status: 200, body: { messages: [] } },
    ]);
    const vault = makeVault(db, fetchImpl);
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault });

    vault.create({
      platform: "gmail",
      kind: "oauth_refresh",
      label: "Gmail account",
      fields: { client_id: "cid.apps", client_secret: "cs", refresh_token: "gmail-refresh" },
      actor: "operator:admin",
    });

    const result = await handlers.email_classification({
      repos: db.repos,
      task: { id: "t", correlationId: "corr-gmail" } as never,
      payload: {},
    } as Parameters<typeof handlers.email_classification>[0]);

    // Not skipped for a missing connection — the vault credential connected it.
    expect(result.skipped ?? (result as { skipped?: boolean }).skipped).not.toBe(true);
    expect(log.some((r) => r.url.includes("oauth2.googleapis.com/token"))).toBe(true);
    expect(log.some((r) => r.url.includes("gmail.googleapis.com") && r.auth === "Bearer ya29.gmail")).toBe(true);
  });

  it("without a gmail credential the job skips honestly (nothing fabricated)", async () => {
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => null });
    const result = await handlers.email_classification({
      repos: db.repos,
      task: { id: "t", correlationId: "corr" } as never,
      payload: {},
    } as Parameters<typeof handlers.email_classification>[0]);
    expect((result as { skipped?: boolean }).skipped).toBe(true);
    expect((result as { reason?: string }).reason).toContain("Credentials page");
  });
});
