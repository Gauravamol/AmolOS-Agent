/**
 * Real Playwright driver (Phase 10).
 *
 * - One PERSISTENT browser profile per platform (data/browser-profiles/<name>)
 *   — cookies and localStorage survive restarts, so ONE successful login
 *   (including one manual CAPTCHA/OTP solve by the operator) keeps working.
 * - Evidence screenshots are saved to data/browser-evidence/.
 * - Every navigation is SSRF-guarded (private/loopback/metadata IPs blocked,
 *   exactly like the HTTP resource fetcher).
 * - Playwright itself is imported lazily: when it is not installed the driver
 *   reports BROWSER_UNAVAILABLE honestly — nothing is ever faked.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { lookup } from "node:dns/promises";
import { isPrivateIp } from "@amolos/content";
import { AppError } from "@amolos/core";
import type {
  BrowserContextHandle,
  BrowserDriver,
  NavOutcome,
  PageHandle,
} from "./types.js";

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** Locate the monorepo root (workspaces marker), like the config package. */
function findRepoRoot(startDir = process.cwd()): string {
  let dir = startDir;
  for (let i = 0; i < 12; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { workspaces?: unknown };
      if (Array.isArray(pkg.workspaces) || (typeof pkg.workspaces === "object" && pkg.workspaces !== null)) return dir;
    } catch {
      // not a package dir — keep walking
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}

/** Root for browser profiles/evidence (override: BROWSER_PROFILES_DIR). */
export function browserDataDir(): string {
  const override = process.env.BROWSER_PROFILES_DIR?.trim();
  if (override) return override;
  return join(findRepoRoot(), "data");
}

export function profileDir(profile: string): string {
  const safe = profile.replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
  return join(browserDataDir(), "browser-profiles", safe);
}

function evidenceDir(): string {
  return join(browserDataDir(), "browser-evidence");
}

// ---- SSRF guard (mirrors the HTTP fetcher's rules) ----

const dnsCache = new Map<string, { ips: string[]; at: number }>();
const DNS_TTL_MS = 5 * 60_000;

async function resolveHost(host: string): Promise<string[]> {
  const cached = dnsCache.get(host);
  if (cached && Date.now() - cached.at < DNS_TTL_MS) return cached.ips;
  try {
    const result = await lookup(host, { all: true });
    const ips = result.map((r) => r.address);
    dnsCache.set(host, { ips, at: Date.now() });
    return ips;
  } catch {
    return [];
  }
}

/** A URL the browser may navigate to (public http/https only). */
export async function assertNavigable(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new AppError({ code: "VALIDATION_ERROR", message: `Invalid URL: ${url}`, source: "browser.driver" });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError({ code: "VALIDATION_ERROR", message: `Only http/https URLs can be opened in the browser (got ${parsed.protocol})`, source: "browser.driver" });
  }
  if (parsed.hostname === "localhost" || parsed.hostname.endsWith(".local")) {
    throw new AppError({ code: "VALIDATION_ERROR", message: `Local addresses are blocked from automated browser navigation (${parsed.hostname})`, source: "browser.driver" });
  }
  const ips = await resolveHost(parsed.hostname);
  if (ips.length > 0 && ips.every((ip) => isPrivateIp(ip))) {
    throw new AppError({ code: "VALIDATION_ERROR", message: `Automated browser navigation to private/internal addresses is blocked (${parsed.hostname} → ${ips[0]})`, source: "browser.driver" });
  }
}

// ---- Playwright module loading (lazy, honest) ----

type PlaywrightModule = typeof import("playwright");

let playwrightProbe: Promise<PlaywrightModule | null> | null = null;

function loadPlaywright(): Promise<PlaywrightModule | null> {
  if (!playwrightProbe) {
    playwrightProbe = (async () => {
      try {
        const mod = (await import("playwright")) as PlaywrightModule;
        return mod && mod.chromium ? mod : null;
      } catch {
        return null;
      }
    })();
  }
  return playwrightProbe;
}

// ---- driver implementation ----

export interface PlaywrightDriverOptions {
  /** Headless by default; the local login window passes false. */
  headless?: boolean;
  /** Navigation timeout (default 30s). */
  navigationTimeoutMs?: number;
  /** Set false in tests to skip the DNS SSRF guard. */
  ssrfGuard?: boolean;
}

export class PlaywrightDriver implements BrowserDriver {
  readonly name = "playwright";
  private readonly headless: boolean;
  private readonly navigationTimeoutMs: number;
  private readonly ssrfGuard: boolean;
  /** Per-profile in-process mutex (persistent contexts are exclusive). */
  private readonly openProfiles = new Map<string, Promise<BrowserContextHandle>>();

  constructor(opts: PlaywrightDriverOptions = {}) {
    this.headless = opts.headless ?? true;
    this.navigationTimeoutMs = opts.navigationTimeoutMs ?? 30_000;
    this.ssrfGuard = opts.ssrfGuard ?? true;
  }

  async available(): Promise<{ ok: boolean; reason: string }> {
    const mod = await loadPlaywright();
    if (!mod) {
      return {
        ok: false,
        reason:
          "Playwright is not installed in this environment. Run `npm install` (brings the playwright package) and `npm run browser:install` (downloads the Chromium browser) to activate real browser automation.",
      };
    }
    return { ok: true, reason: "Playwright + Chromium available." };
  }

  async open(profile: string, opts: { headless?: boolean } = {}): Promise<BrowserContextHandle> {
    const headless = opts.headless ?? this.headless;
    const dir = profileDir(profile);
    const existing = this.openProfiles.get(profile);
    if (existing) return existing;
    const opening = this.openProfile(dir, profile, headless).finally(() => {
      this.openProfiles.delete(profile);
    });
    this.openProfiles.set(profile, opening);
    return opening;
  }

  private async openProfile(dir: string, profile: string, headless: boolean): Promise<BrowserContextHandle> {
    const mod = await loadPlaywright();
    if (!mod) {
      throw new AppError({
        code: "UNSUPPORTED_OPERATION",
        message: "Playwright is not installed — run `npm run browser:install` to enable the real browser layer (no browser action is faked).",
        source: "browser.driver",
      });
    }
    mkdirSync(dir, { recursive: true });
    let context: import("playwright").BrowserContext;
    try {
      context = await mod.chromium.launchPersistentContext(dir, {
        headless,
        viewport: { width: 1280, height: 800 },
        userAgent: DEFAULT_UA,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/locked|in use|LockError/i.test(message)) {
        throw new AppError({
          code: "CONFLICT_ERROR",
          message: `The browser profile for "${profile}" is already open in another process (likely the login window) — close it and retry.`,
          source: "browser.driver",
        });
      }
      throw new AppError({ code: "UNSUPPORTED_OPERATION", message: `Chromium could not start: ${message}`, source: "browser.driver" });
    }
    return new PlaywrightContextHandle(context, {
      navigationTimeoutMs: this.navigationTimeoutMs,
      ssrfGuard: this.ssrfGuard,
    });
  }
}

interface PageOpts {
  navigationTimeoutMs: number;
  ssrfGuard: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class PlaywrightContextHandle implements BrowserContextHandle {
  constructor(
    private readonly context: import("playwright").BrowserContext,
    private readonly opts: PageOpts,
  ) {}

  async newPage(): Promise<PageHandle> {
    const page = await this.context.newPage();
    return new PlaywrightPage(page, this.opts);
  }

  async close(): Promise<void> {
    await this.context.close().catch(() => undefined);
  }
}

class PlaywrightPage implements PageHandle {
  constructor(
    private readonly page: import("playwright").Page,
    private readonly opts: PageOpts,
  ) {}

  async goto(url: string, gotoOpts: { timeoutMs?: number; waitUntil?: "load" | "domcontentloaded" | "networkidle" } = {}): Promise<NavOutcome> {
    if (this.opts.ssrfGuard) await assertNavigable(url);
    try {
      const res = await this.page.goto(url, {
        timeout: gotoOpts.timeoutMs ?? this.opts.navigationTimeoutMs,
        waitUntil: gotoOpts.waitUntil ?? "domcontentloaded",
      });
      return { ok: (res?.status() ?? 200) < 400, finalUrl: this.page.url(), status: res?.status() ?? null };
    } catch (err) {
      return { ok: false, finalUrl: this.page.url(), status: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async content(): Promise<string> {
    return this.page.content();
  }

  async text(): Promise<string> {
    // The evaluate callback runs INSIDE the browser page; the DOM global is
    // typed through a local cast because this package compiles without the
    // DOM lib (Node project).
    return this.page
      .evaluate(() => {
        const doc = (globalThis as unknown as { document?: { body?: { innerText?: string } } }).document;
        return doc?.body?.innerText ?? "";
      })
      .catch(() => "");
  }

  currentUrl(): string {
    return this.page.url();
  }

  async title(): Promise<string> {
    return this.page.title().catch(() => "");
  }

  async fill(selectors: string[], value: string): Promise<boolean> {
    for (const selector of selectors) {
      try {
        const locator = this.page.locator(selector).first();
        await locator.waitFor({ state: "visible", timeout: 2_500 });
        await locator.fill(value, { timeout: 2_500 });
        return true;
      } catch {
        // try the next candidate
      }
    }
    return false;
  }

  async clickText(patterns: RegExp[], clickOpts: { timeoutMs?: number } = {}): Promise<boolean> {
    const timeout = clickOpts.timeoutMs ?? 3_000;
    for (const pattern of patterns) {
      const candidates = [
        this.page.getByRole("button", { name: pattern }),
        this.page.getByRole("link", { name: pattern }),
        this.page.locator("a", { hasText: pattern }),
        this.page.locator("button", { hasText: pattern }),
        this.page.getByText(pattern),
      ];
      for (const locator of candidates) {
        try {
          await locator.first().click({ timeout });
          return true;
        } catch {
          // try the next strategy
        }
      }
    }
    return false;
  }

  async click(selectors: string[]): Promise<boolean> {
    for (const selector of selectors) {
      try {
        await this.page.locator(selector).first().click({ timeout: 3_000 });
        return true;
      } catch {
        // try the next candidate
      }
    }
    return false;
  }

  async findText(patterns: RegExp[], timeoutMs = 4_000): Promise<RegExp | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const text = await this.text();
      for (const pattern of patterns) {
        if (pattern.test(text)) return pattern;
      }
      if (Date.now() >= deadline) return null;
      await sleep(300);
    }
  }

  async count(selectors: string[]): Promise<number> {
    let max = 0;
    for (const selector of selectors) {
      try {
        const n = await this.page.locator(selector).count();
        if (n > max) max = n;
      } catch {
        // ignore
      }
    }
    return max;
  }

  async screenshot(label: string): Promise<string | null> {
    try {
      mkdirSync(evidenceDir(), { recursive: true });
      const safe = label.replace(/[^a-z0-9_-]/gi, "_").slice(0, 60);
      const path = join(evidenceDir(), `${Date.now()}-${safe}.png`);
      await this.page.screenshot({ path, fullPage: false });
      return path;
    } catch {
      return null;
    }
  }

  async settle(timeoutMs = 10_000): Promise<void> {
    await this.page.waitForLoadState("networkidle", { timeout: timeoutMs }).catch(() => undefined);
    await sleep(1_200);
  }

  async close(): Promise<void> {
    await this.page.close().catch(() => undefined);
  }
}

/** True when the Chromium browser binary itself is present (install probe). */
export async function probeChromiumInstalled(): Promise<boolean> {
  const mod = await loadPlaywright();
  if (!mod) return false;
  try {
    const browser = await mod.chromium.launch({ headless: true, args: ["--no-sandbox"] });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

/** Dir existence helper exported for the login-window script. */
export function profileExists(profile: string): boolean {
  return existsSync(profileDir(profile));
}
