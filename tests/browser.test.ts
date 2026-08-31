import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTestDb, testKey, type TestDb } from "./helpers.js";
import {
  BrowserSessionManager,
  BrowserWhopSubmissionProvider,
  whopJoin,
  type BrowserDriver,
  type LoginCredential,
  type PageHandle,
  type PageRenderer,
} from "@amolos/browser";
import { CampaignDiscoveryService } from "@amolos/operations";
import { CredentialVault } from "@amolos/credentials";
import { createTokenCipher } from "@amolos/security";
import { createJobHandlers } from "../apps/agent/src/jobs.js";
import type { TaskRow, Repos } from "@amolos/db";

/**
 * Browser automation layer (Phase 10) — the operator's own platform logins.
 *
 * All browser interactions run against a SCRIPTED PageHandle (clearly a
 * mock — no real browser in tests); every assertion checks the HONEST
 * outcome classification and persistence, never a fabricated success.
 * Also covers the Phase 9 discovery browser-render path (JS-shell source
 * re-rendered → the SAME extraction pipeline creates real campaigns).
 */

// ---------- scripted page + driver ----------

interface PageSpec {
  /** Visible text of the page. */
  text: string;
  /** Where goto() lands (redirect), defaults to the requested URL. */
  finalUrl?: string;
  /** HTML returned by content(). */
  html?: string;
}

interface ScriptedConfig {
  /** URL-substring → page spec (longest match wins). */
  pages: Record<string, PageSpec>;
  /** Page spec swapped in after a password was filled (post-submit state). */
  afterPassword?: Record<string, PageSpec>;
  /** fill() result override. */
  fillResult?: boolean;
  /** clickText() result override. */
  clickResult?: boolean;
  /** Screenshots return this path (null disables). */
  screenshotPath?: string | null;
}

class ScriptedPage implements PageHandle {
  private readonly config: ScriptedConfig;
  private pageUrl = "";
  private currentText = "";
  private currentHtml = "";
  private passwordFilled = false;
  readonly fills: Array<{ selectors: string[]; value: string }> = [];
  readonly clicks: RegExp[][] = [];

  constructor(config: ScriptedConfig) {
    this.config = config;
  }

  private matchPage(url: string): PageSpec | null {
    const table = this.passwordFilled && this.config.afterPassword ? this.config.afterPassword : this.config.pages;
    const keys = Object.keys(table).sort((a, b) => b.length - a.length);
    for (const key of keys) {
      if (url.includes(key)) return table[key]!;
    }
    return null;
  }

  async goto(url: string): Promise<{ ok: boolean; finalUrl: string; status: number | null }> {
    const spec = this.matchPage(url);
    this.pageUrl = spec?.finalUrl ?? url;
    this.currentText = spec?.text ?? "";
    this.currentHtml = spec?.html ?? "";
    return { ok: true, finalUrl: this.pageUrl, status: 200 };
  }

  async content(): Promise<string> {
    return this.currentHtml;
  }

  async text(): Promise<string> {
    return this.currentText;
  }

  currentUrl(): string {
    return this.pageUrl;
  }

  async title(): Promise<string> {
    return this.currentText.slice(0, 80);
  }

  async fill(selectors: string[], value: string): Promise<boolean> {
    this.fills.push({ selectors, value });
    if (selectors.some((s) => s.includes("password"))) this.passwordFilled = true;
    return this.config.fillResult ?? true;
  }

  async clickText(patterns: RegExp[]): Promise<boolean> {
    this.clicks.push(patterns);
    return this.config.clickResult ?? true;
  }

  async click(_selectors: string[]): Promise<boolean> {
    return true;
  }

  async findText(patterns: RegExp[]): Promise<RegExp | null> {
    for (const pattern of patterns) {
      if (pattern.test(this.currentText)) return pattern;
    }
    return null;
  }

  async count(_selectors: string[]): Promise<number> {
    return this.currentText.includes("input") ? 1 : 0;
  }

  async screenshot(label: string): Promise<string | null> {
    return this.config.screenshotPath === null ? null : `/mock-evidence/${label}.png`;
  }

  async settle(): Promise<void> {}

  async close(): Promise<void> {}
}

class MockDriver implements BrowserDriver {
  readonly name = "mock";
  private readonly config: ScriptedConfig;
  availableResult: { ok: boolean; reason: string } = { ok: true, reason: "mock driver" };
  readonly openedProfiles: string[] = [];

  constructor(config: ScriptedConfig) {
    this.config = config;
  }

  async available(): Promise<{ ok: boolean; reason: string }> {
    return this.availableResult;
  }

  async open(profile: string): Promise<{ newPage: () => Promise<PageHandle>; close: () => Promise<void> }> {
    this.openedProfiles.push(profile);
    const config = this.config;
    return {
      newPage: async () => new ScriptedPage(config),
      close: async () => {},
    };
  }
}

// ---------- shared fixtures ----------

let db: TestDb;
let vault: CredentialVault;

function makeVault(repos: Repos): CredentialVault {
  return new CredentialVault({ repos, cipher: createTokenCipher(testKey()) });
}

function addWhopCredential(username = "amol@example.com", password = "hunter2secret"): LoginCredential {
  const created = vault.create({
    platform: "whop",
    kind: "username_password",
    label: "Whop account",
    fields: { username, password },
    actor: "test",
  });
  return { credentialId: created.id, username, password };
}

const SIGNED_IN_DASHBOARD: PageSpec = {
  text: "Your dashboard — welcome back. Log out Settings",
};
const SIGNED_OUT: Record<string, PageSpec> = {
  "whop.com/dashboard": { text: "Log in Sign up Continue with Google", finalUrl: "https://whop.com/login" },
  "whop.com/login": { text: "Log in to Whop Continue with Google Email Password" },
};

const CAPTCHA_LOGIN: Record<string, PageSpec> = {
  "whop.com/dashboard": { text: "Log in Sign up", finalUrl: "https://whop.com/login" },
  "whop.com/login": { text: "Verify you are human — security check in progress" },
};

const INVALID_LOGIN: ScriptedConfig = {
  pages: {
    "whop.com/dashboard": { text: "Log in Sign up", finalUrl: "https://whop.com/login" },
    "whop.com/login": { text: "Log in to Whop Email Password Continue" },
  },
  // After the password submit, the dashboard check redirects to the login
  // page which now carries the rejection message.
  afterPassword: {
    "whop.com/dashboard": { text: "Incorrect password. Please try again.", finalUrl: "https://whop.com/login" },
    "whop.com/login": { text: "Incorrect password. Please try again." },
  },
};

const FREE_JOIN_PAGE: ScriptedConfig = {
  pages: {
    "whop.com/project/creator-rewards": {
      text: "Creator Rewards — Get access. Total: $0.00 Free. Complete purchase. You're in! Enjoy your membership.",
      html: "<html><body>Creator Rewards</body></html>",
    },
  },
};

const PAID_JOIN_PAGE: ScriptedConfig = {
  pages: {
    "whop.com/project/creator-rewards": {
      text: "Creator Rewards — Get access. Total: $29.99 per month. Complete purchase.",
    },
  },
};

const ALREADY_MEMBER_PAGE: ScriptedConfig = {
  pages: {
    "whop.com/project/creator-rewards": {
      text: "You already have access to this project. Go to your dashboard.",
    },
  },
};

const DRIFT_PAGE: ScriptedConfig = {
  pages: {
    "whop.com/project/creator-rewards": { text: "Creator Rewards — a redesigned page with no recognizable action." },
  },
  // No join button is clickable on the redesigned page.
  clickResult: false,
};

function makeManager(repos: Repos, config: ScriptedConfig, resolveCredential: (platform: string) => LoginCredential | null): BrowserSessionManager {
  return new BrowserSessionManager({ repos, driver: new MockDriver(config), resolveCredential });
}

beforeEach(() => {
  db = makeTestDb();
  vault = makeVault(db.repos);
});

afterEach(() => {
  db.cleanup();
});

// ---------- session manager ----------

describe("BrowserSessionManager — the operator's own Whop login", () => {
  it("fast path: persistent profile already signed in → LOGGED_IN session row, no checkpoint", async () => {
    const credential = addWhopCredential();
    const manager = makeManager(
      db.repos,
      { pages: { "whop.com/dashboard": SIGNED_IN_DASHBOARD } },
      () => credential,
    );
    const outcome = await manager.ensureLogin("whop");
    expect(outcome.status).toBe("OK");
    const session = db.repos.browserSessions.get("whop");
    expect(session?.status).toBe("LOGGED_IN");
    expect(session?.credentialId).toBe(credential.credentialId);
    expect(db.repos.humanCheckpoints.open()).toHaveLength(0);
  });

  it("no credential → honest NOT_LOGGED_IN with vault guidance (never a fake login)", async () => {
    const manager = makeManager(db.repos, { pages: SIGNED_OUT }, () => null);
    const outcome = await manager.ensureLogin("whop");
    expect(outcome.status).toBe("NOT_LOGGED_IN");
    expect(outcome.note).toContain("username_password");
    expect(db.repos.browserSessions.get("whop")?.status).toBe("NEVER_LOGGED_IN");
  });

  it("CAPTCHA challenge → NEEDS_HUMAN + one live human checkpoint (never bypassed) + session row + notification", async () => {
    const credential = addWhopCredential();
    const manager = makeManager(db.repos, { pages: CAPTCHA_LOGIN }, () => credential);
    const outcome = await manager.ensureLogin("whop");
    expect(outcome.status).toBe("NEEDS_HUMAN");
    expect(outcome.humanReason).toBe("CAPTCHA_REQUIRED");
    expect(db.repos.browserSessions.get("whop")?.status).toBe("NEEDS_HUMAN");
    const open = db.repos.humanCheckpoints.open();
    expect(open).toHaveLength(1);
    expect(open[0]!.checkpoint).toBe("BROWSER_LOGIN");
    expect(open[0]!.reason).toBe("CAPTCHA_REQUIRED");
    expect(open[0]!.question).toContain("login:whop");
    // A second check does not stack duplicate checkpoints.
    await manager.ensureLogin("whop");
    expect(db.repos.humanCheckpoints.open()).toHaveLength(1);
  });

  it("platform rejects the password → INVALID_CREDENTIALS session row", async () => {
    const credential = addWhopCredential();
    const manager = makeManager(db.repos, INVALID_LOGIN, () => credential);
    const outcome = await manager.ensureLogin("whop");
    expect(outcome.status).toBe("INVALID_CREDENTIALS");
    expect(db.repos.browserSessions.get("whop")?.status).toBe("INVALID_CREDENTIALS");
  });

  it("driver unavailable → honest BROWSER_UNAVAILABLE with install guidance", async () => {
    const credential = addWhopCredential();
    const driver = new MockDriver({ pages: SIGNED_OUT });
    driver.availableResult = { ok: false, reason: "Playwright is not installed — run `npm run browser:install`." };
    const manager = new BrowserSessionManager({ repos: db.repos, driver, resolveCredential: () => credential });
    const outcome = await manager.ensureLogin("whop");
    expect(outcome.status).toBe("BROWSER_UNAVAILABLE");
    expect(outcome.note).toContain("browser:install");
    expect(db.repos.browserSessions.get("whop")?.status).toBe("BROWSER_UNAVAILABLE");
  });

  it("unsupported platform → honest UNSUPPORTED (no browser flow invented)", async () => {
    const manager = makeManager(db.repos, { pages: {} }, () => null);
    const outcome = await manager.ensureLogin("youtube");
    expect(outcome.status).toBe("UNSUPPORTED");
    expect(outcome.note).toContain("official APIs");
  });
});

// ---------- whop join flow ----------

describe("whopJoin — real campaign join with the logged-in session", () => {
  const input = { campaignUrl: "https://whop.com/project/creator-rewards", campaignName: "Creator Rewards" };

  async function runJoin(config: ScriptedConfig) {
    const driver = new MockDriver(config);
    const context = await driver.open("whop");
    const page = await context.newPage();
    return whopJoin(page, input);
  }

  it("FREE checkout completes → OK with success evidence", async () => {
    const outcome = await runJoin(FREE_JOIN_PAGE);
    expect(outcome.status).toBe("OK");
    expect(outcome.note).toContain("Joined");
  });

  it("already a member → ALREADY_DONE", async () => {
    const outcome = await runJoin(ALREADY_MEMBER_PAGE);
    expect(outcome.status).toBe("ALREADY_DONE");
  });

  it("PAID checkout → PAID_ACTION_BLOCKED + payment approval (nothing is ever paid automatically)", async () => {
    const outcome = await runJoin(PAID_JOIN_PAGE);
    expect(outcome.status).toBe("PAID_ACTION_BLOCKED");
    expect(outcome.humanReason).toBe("PAYMENT_APPROVAL_REQUIRED");
    expect(outcome.detail?.priceHint).toBe("$29.99");
  });

  it("page shape unknown → SELECTOR_DRIFT with screenshot evidence (never a guess)", async () => {
    const outcome = await runJoin(DRIFT_PAGE);
    expect(outcome.status).toBe("SELECTOR_DRIFT");
    expect(outcome.screenshot).toBeTruthy();
  });
});

// ---------- agent job handlers ----------

function makeTask(id: string): TaskRow {
  return {
    id,
    correlationId: `test-${id}`,
    jobType: "test",
    state: "RUNNING",
    payload: "{}",
    result: null,
    error: null,
    attempts: 0,
    maxAttempts: 1,
    idempotencyKey: `test-${id}`,
    claimedBy: null,
    claimedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    scheduledFor: new Date().toISOString(),
    completedAt: null,
    campaignId: null,
  } as unknown as TaskRow;
}

describe("browser_login / browser_join agent jobs", () => {
  it("browser_login: real login attempt runs through the vault credential → LOGGED_IN", async () => {
    addWhopCredential();
    const handlers = createJobHandlers({
      llm: null,
      vaultFactory: () => vault,
      browserDriver: new MockDriver({ pages: { "whop.com/dashboard": SIGNED_IN_DASHBOARD } }),
    });
    const result = (await handlers.browser_login!({ repos: db.repos, task: makeTask("bl1"), payload: { platform: "whop" } })) as {
      results: Array<{ status: string }>;
    };
    expect(result.results[0]!.status).toBe("OK");
    expect(db.repos.browserSessions.get("whop")?.status).toBe("LOGGED_IN");
  });

  it("browser_login: no credential → honest NOT_LOGGED_IN result", async () => {
    const handlers = createJobHandlers({
      llm: null,
      vaultFactory: () => vault,
      browserDriver: new MockDriver({ pages: SIGNED_OUT }),
    });
    const result = (await handlers.browser_login!({ repos: db.repos, task: makeTask("bl2"), payload: { platform: "whop" } })) as {
      results: Array<{ status: string; note: string }>;
    };
    expect(result.results[0]!.status).toBe("NOT_LOGGED_IN");
    expect(result.results[0]!.note).toContain("vault");
  });

  it("browser_join: not logged in and no credential → honest failure code, campaign NOT joined externally", async () => {
    const campaign = db.repos.campaigns.create(
      {
        source: "discovery",
        sourceUrl: "https://whop.com/project/creator-rewards",
        externalId: "join-test-1",
        name: "Creator Rewards",
        platforms: ["youtube"],
        requirements: "Post a video",
        rewardModel: null,
        cpmAdvertised: null,
      },
      "test",
    );
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault, browserDriver: new MockDriver({ pages: SIGNED_OUT }) });
    const result = (await handlers.browser_join!({
      repos: db.repos,
      task: makeTask("bj1"),
      payload: { campaignId: campaign.id },
    })) as { ok: boolean; code: string; reason: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe("NOT_LOGGED_IN");
    expect(result.reason).toContain("login");
  });

  it("browser_join: logged-in session + free checkout → joined for real", async () => {
    const credential = addWhopCredential();
    db.repos.browserSessions.record({
      platform: "whop",
      profileDir: "/mock/profile",
      status: "LOGGED_IN",
      evidence: "test session",
    });
    const campaign = db.repos.campaigns.create(
      {
        source: "discovery",
        sourceUrl: "https://whop.com/project/creator-rewards",
        externalId: "join-test-2",
        name: "Creator Rewards",
        platforms: ["youtube"],
        requirements: "Post a video",
        rewardModel: null,
        cpmAdvertised: null,
      },
      "test",
    );
    const handlers = createJobHandlers({
      llm: null,
      vaultFactory: () => vault,
      browserDriver: new MockDriver(FREE_JOIN_PAGE),
    });
    const result = (await handlers.browser_join!({
      repos: db.repos,
      task: makeTask("bj2"),
      payload: { campaignId: campaign.id },
    })) as { ok: boolean; code: string; reason: string };
    expect(result.ok).toBe(true);
    expect(result.code).toBe("OK");
    expect(result.reason).toContain("Joined");
    void credential;
  });

  it("browser_join: paid checkout → checkpoint raised for payment approval", async () => {
    addWhopCredential();
    db.repos.browserSessions.record({ platform: "whop", profileDir: "/mock", status: "LOGGED_IN", evidence: "t" });
    const campaign = db.repos.campaigns.create(
      {
        source: "discovery",
        sourceUrl: "https://whop.com/project/creator-rewards",
        externalId: "join-test-3",
        name: "Creator Rewards",
        platforms: ["youtube"],
        requirements: "Post a video",
        rewardModel: null,
        cpmAdvertised: null,
      },
      "test",
    );
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault, browserDriver: new MockDriver(PAID_JOIN_PAGE) });
    const result = (await handlers.browser_join!({
      repos: db.repos,
      task: makeTask("bj3"),
      payload: { campaignId: campaign.id },
    })) as { ok: boolean; code: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe("PAID_ACTION_BLOCKED");
    const open = db.repos.humanCheckpoints.open();
    expect(open.some((c) => c.checkpoint === "BROWSER_JOIN" && c.campaignId === campaign.id)).toBe(true);
  });

  it("browser_join: non-Whop campaign → honest NOT_BROWSER_CAMPAIGN (no invented flow)", async () => {
    const campaign = db.repos.campaigns.create(
      {
        source: "manual",
        sourceUrl: "https://example.com/campaign",
        externalId: "join-test-4",
        name: "Other Campaign",
        platforms: ["youtube"],
        requirements: null,
        rewardModel: null,
        cpmAdvertised: null,
      },
      "test",
    );
    const handlers = createJobHandlers({ llm: null, vaultFactory: () => vault, browserDriver: new MockDriver({ pages: {} }) });
    const result = (await handlers.browser_join!({
      repos: db.repos,
      task: makeTask("bj4"),
      payload: { campaignId: campaign.id },
    })) as { ok: boolean; code: string };
    expect(result.ok).toBe(false);
    expect(result.code).toBe("NOT_BROWSER_CAMPAIGN");
  });
});

// ---------- discovery: JS-shell source re-rendered in the browser ----------

const JS_SHELL_HTML = "<html><body><div id=root></div><script src=/app.js></script></body></html>";

const RENDERED_DISCOVER_HTML = `
<html><head><title>Whop Discover</title><meta name=description content="Programs and campaigns creators can join for rewards"></head>
<body>
<a href="https://whop.com/project/creator-rewards">Creator Rewards — $5 CPM per 1,000 views campaign for creators</a>
<a href="https://whop.com/project/meme-bounty">Meme Bounty — earn per post campaign</a>
</body></html>`;

const RENDERED_DETAIL_HTML = `
<html><head><title>Creator Rewards Program</title>
<meta name=description content="UGC campaign: post a video about the product, earn $5 CPM per 1,000 views. YouTube or Instagram."></head>
<body>Post a video. $4.50 per 1,000 views. YouTube Instagram. campaign rewards creators earn.</body></html>`;

function staticFetchImpl(url: string): Promise<Response> {
  if (url.endsWith("/robots.txt")) {
    return Promise.resolve(new Response("not found", { status: 404 }));
  }
  // The static fetch of the JS app returns the shell (no anchors).
  return Promise.resolve(
    new Response(JS_SHELL_HTML, { status: 200, headers: { "Content-Type": "text/html" } }),
  );
}

function makeRenderer(opts: { ok: boolean; html?: string }): PageRenderer {
  return {
    name: "browser:mock",
    available: async () => ({ ok: opts.ok, reason: opts.ok ? "mock renderer" : "browser disabled" }),
    render: async (url: string) => {
      if (!opts.ok) return { ok: false, html: "", finalUrl: url, status: null, error: "disabled" };
      const html = url.includes("/discover") ? RENDERED_DISCOVER_HTML : RENDERED_DETAIL_HTML;
      return { ok: true, html, finalUrl: url, status: 200 };
    },
    profileForHost: () => "public-render",
  };
}

describe("campaign discovery — JavaScript-rendered sources (Phase 10)", () => {
  it("static shell extracts nothing → the REAL browser render feeds the same pipeline → campaign created", async () => {
    const service = new CampaignDiscoveryService({
      fetchImpl: staticFetchImpl as unknown as typeof fetch,
      renderer: makeRenderer({ ok: true }),
    });
    const result = await service.scanSource(db.repos, { id: "s1", url: "https://whop.com/discover", label: null }, { maxCandidates: 5 });
    expect(result.status).toBe("OK");
    expect(result.summary.created).toBeGreaterThan(0);
    expect(result.summary.rendered).toBeGreaterThan(0);
    const created = db.repos.campaigns.getBySourceUrl("https://whop.com/project/creator-rewards");
    expect(created).not.toBeNull();
    expect(created!.name).toContain("Creator Rewards");
    expect(JSON.parse(created!.platforms) as string[]).toContain("youtube");
  });

  it("renderer unavailable → honest EMPTY with the JS-rendered reason (never fabricated)", async () => {
    const service = new CampaignDiscoveryService({
      fetchImpl: staticFetchImpl as unknown as typeof fetch,
      renderer: makeRenderer({ ok: false }),
    });
    const result = await service.scanSource(db.repos, { id: "s2", url: "https://whop.com/discover", label: null }, { maxCandidates: 5 });
    expect(result.status).toBe("EMPTY");
    expect(result.summary.reason ?? "").toMatch(/JavaScript-rendered|browser/i);
    expect(result.summary.created).toBe(0);
  });

  it("duplicates: a second scan of the rendered source dedupes honestly", async () => {
    const service = new CampaignDiscoveryService({
      fetchImpl: staticFetchImpl as unknown as typeof fetch,
      renderer: makeRenderer({ ok: true }),
    });
    await service.scanSource(db.repos, { id: "s3", url: "https://whop.com/discover", label: null }, { maxCandidates: 5 });
    const second = await service.scanSource(db.repos, { id: "s3", url: "https://whop.com/discover", label: null }, { maxCandidates: 5 });
    expect(second.summary.duplicates).toBeGreaterThan(0);
    expect(second.summary.created).toBe(0);
  });
});

// ---------- credentials: whop account spec ----------

describe("whop username_password credential (the operator's account in the vault)", () => {
  it("stores encrypted, resolves for the browser login, never echoes secrets", () => {
    const credential = addWhopCredential("amol@example.com", "SuperSecret123");
    expect(credential.credentialId).toBeTruthy();
    const publicRow = vault.get(credential.credentialId)!;
    expect(publicRow.fieldNames).toEqual(["username", "password"]);
    expect(publicRow.maskedPreview.password).not.toContain("SuperSecret123");
    const resolved = vault.resolve("whop", { kind: "username_password" });
    expect(resolved?.fields.username).toBe("amol@example.com");
    expect(resolved?.fields.password).toBe("SuperSecret123");
  });
});

// ---------- browser Whop submission provider ----------

describe("BrowserWhopSubmissionProvider — honest status by real session state", () => {
  const driver = new MockDriver(FREE_JOIN_PAGE);
  const credentialResolver = () => null;

  it("no session → NOT_CONNECTED with setup guidance (never READY by assumption)", () => {
    const provider = new BrowserWhopSubmissionProvider({ repos: db.repos, driver, resolveCredential: credentialResolver });
    expect(provider.info().status).toBe("NOT_CONNECTED");
    expect(provider.info().statusReason).toContain("Test Login");
    expect(provider.supportsStatusLookup()).toBe(false);
  });

  it("LOGGED_IN session → READY (submission through the real UI)", () => {
    db.repos.browserSessions.record({ platform: "whop", profileDir: "/mock", status: "LOGGED_IN", evidence: "t" });
    const provider = new BrowserWhopSubmissionProvider({ repos: db.repos, driver, resolveCredential: credentialResolver });
    expect(provider.info().status).toBe("READY");
    expect(provider.info().statusReason).toContain("real browser session");
  });

  it("submit without a sourceUrl → honest HUMAN_ACTION_REQUIRED error", async () => {
    db.repos.browserSessions.record({ platform: "whop", profileDir: "/mock", status: "LOGGED_IN", evidence: "t" });
    const provider = new BrowserWhopSubmissionProvider({ repos: db.repos, driver, resolveCredential: credentialResolver });
    const campaign = db.repos.campaigns.create(
      {
        source: "manual",
        sourceUrl: null,
        externalId: "sub-1",
        name: "No URL Campaign",
        platforms: ["youtube"],
        requirements: null,
        rewardModel: null,
        cpmAdvertised: null,
      },
      "test",
    );
    await expect(
      provider.submit({
        campaignId: campaign.id,
        submissionId: "s",
        contentIds: [],
        platformPosts: [{ platform: "youtube", platformPostId: "p1", url: "https://youtu.be/x", publishedAt: null, verificationStatus: null }],
        proofItems: [],
        metadata: {},
        submissionText: null,
        requiredFields: {},
        deadline: null,
        complianceStatus: "PASS",
        proofStatus: "COMPLETE",
        confidence: 80,
        correlationId: "t",
        submissionHash: "hash",
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/sourceUrl/i);
  });
});
