/**
 * BrowserPageRenderer (Phase 10) — the discovery pipeline's window into
 * JavaScript-rendered pages.
 *
 * Phase 9 verified live that whop.com/discover is a client-side app (static
 * fetch returns a JS shell). This renderer re-renders such pages in a REAL
 * browser (the operator's logged-in profile when one exists, otherwise an
 * anonymous persistent profile) and hands the post-JS HTML to the SAME
 * deterministic extraction + LLM-validation pipeline — no new parsing path,
 * no fabricated data.
 *
 * Safety: the driver's SSRF guard blocks private/internal targets, and the
 * discovery service checks robots.txt BEFORE asking for a render (the same
 * gate as the static fetch).
 */
import type { BrowserDriver, PageRenderer } from "./types.js";

interface CachedContext {
  context: Awaited<ReturnType<BrowserDriver["open"]>>;
  lastUsed: number;
  queue: Promise<unknown>;
}

const IDLE_REAP_MS = 5 * 60_000;

export interface RendererDeps {
  driver: BrowserDriver;
  /** isLoggedIn(platform) — routes whop.com renders onto the logged-in profile. */
  isLoggedIn: (platform: string) => boolean;
  /** Enabled check (settings) — renderer reports unavailable when disabled. */
  enabled?: () => boolean;
}

export class BrowserPageRenderer implements PageRenderer {
  readonly name: string;
  private readonly driver: BrowserDriver;
  private readonly isLoggedIn: (platform: string) => boolean;
  private readonly enabled: () => boolean;
  private readonly contexts = new Map<string, CachedContext>();
  private reaper: ReturnType<typeof setInterval> | null = null;

  constructor(deps: RendererDeps) {
    this.name = `browser:${deps.driver.name}`;
    this.driver = deps.driver;
    this.isLoggedIn = deps.isLoggedIn;
    this.enabled = deps.enabled ?? (() => true);
  }

  async available(): Promise<{ ok: boolean; reason: string }> {
    if (!this.enabled()) return { ok: false, reason: "Browser automation is disabled (browser.enabled=false)." };
    return this.driver.available();
  }

  /** Which profile renders a host: the logged-in platform profile, else the
   * shared anonymous profile (public pages). */
  profileForHost(host: string): string | null {
    const clean = host.trim().toLowerCase();
    if (/(^|\.)whop\.com$/.test(clean) && this.isLoggedIn("whop")) return "whop";
    return "public-render";
  }

  async render(
    url: string,
    opts: { timeoutMs?: number; settleMs?: number } = {},
  ): Promise<{ ok: boolean; html: string; finalUrl: string; status: number | null; error?: string }> {
    const host = (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return "";
      }
    })();
    const profile = this.profileForHost(host);
    if (!profile) {
      return { ok: false, html: "", finalUrl: url, status: null, error: "no render profile" };
    }
    const availability = await this.available();
    if (!availability.ok) {
      return { ok: false, html: "", finalUrl: url, status: null, error: availability.reason };
    }
    const timeoutMs = opts.timeoutMs ?? 30_000;
    try {
      const html = await this.withPage(profile, async (page) => {
        const nav = await page.goto(url, { timeoutMs, waitUntil: "domcontentloaded" });
        if (!nav.ok && !nav.finalUrl) throw new Error(nav.error ?? `HTTP ${nav.status ?? "?"}`);
        await page.settle(Math.min(timeoutMs, 10_000));
        return { html: await page.content(), finalUrl: page.currentUrl(), status: nav.status };
      });
      return { ok: true, ...html };
    } catch (err) {
      return { ok: false, html: "", finalUrl: url, status: null, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Serialized access per profile (persistent contexts are exclusive). */
  private async withPage<T>(profile: string, fn: (page: Awaited<ReturnType<Awaited<ReturnType<BrowserDriver["open"]>>["newPage"]>>) => Promise<T>): Promise<T> {
    const cached = this.contexts.get(profile) ?? (await this.createContext(profile));
    cached.lastUsed = Date.now();
    this.startReaper();
    const run = cached.queue.then(async () => {
      const page = await cached.context.newPage();
      try {
        return await fn(page);
      } finally {
        await page.close();
      }
    });
    cached.queue = run.catch(() => undefined);
    return run;
  }

  private async createContext(profile: string): Promise<CachedContext> {
    const context = await this.driver.open(profile, { headless: true });
    const cached: CachedContext = { context, lastUsed: Date.now(), queue: Promise.resolve() };
    this.contexts.set(profile, cached);
    return cached;
  }

  private startReaper(): void {
    if (this.reaper) return;
    this.reaper = setInterval(() => {
      for (const [profile, cached] of this.contexts) {
        if (Date.now() - cached.lastUsed > IDLE_REAP_MS) {
          this.contexts.delete(profile);
          void cached.context.close().catch(() => undefined);
        }
      }
      if (this.contexts.size === 0 && this.reaper) {
        clearInterval(this.reaper);
        this.reaper = null;
      }
    }, 60_000);
    this.reaper.unref?.();
  }

  /** Close all cached contexts (called at process shutdown / after scans). */
  async closeAll(): Promise<void> {
    for (const [, cached] of this.contexts) {
      await cached.context.close().catch(() => undefined);
    }
    this.contexts.clear();
    if (this.reaper) {
      clearInterval(this.reaper);
      this.reaper = null;
    }
  }
}
