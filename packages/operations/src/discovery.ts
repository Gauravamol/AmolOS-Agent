/**
 * Automated campaign discovery (Phase 9): the agent finds campaigns itself.
 *
 * The operator configures PUBLIC listing sources (any server-rendered HTML
 * page or JSON API that lists content-reward opportunities — the Discovery
 * page in the dashboard). The agent then:
 *
 *   1. Respects robots.txt (per host, cached per scan; disallowed paths are
 *      skipped honestly — no access control is ever bypassed).
 *   2. Fetches the listing through the SSRF-safe ResourceFetcher.
 *   3. Extracts candidate links deterministically (anchor text + meta).
 *   4. Scores candidates on reward-signal keywords, fetches the TOP N detail
 *      pages, and extracts the real campaign text (title, meta description,
 *      de-tagged page text) — that text feeds the existing deterministic
 *      rule-extraction pipeline downstream.
 *   5. Optionally uses the LLM to refine name/description/requirements —
 *      every LLM claim must be backed by evidence quotes present VERBATIM in
 *      the fetched text (the classifier convention); otherwise the
 *      deterministic extraction stands.
 *   6. Deduplicates against existing campaigns by sourceUrl and creates new
 *      campaigns via repos.campaigns.create — which enqueues campaign_intake,
 *      so scoring → requirements → planning → generation → publishing →
 *      submission all continue automatically.
 *
 * Honesty notes (Phase 9, verified live 2026-09-01):
 *   - Whop's public site is a JavaScript-rendered app: whop.com/discover
 *     returns a JS shell with no server-rendered listings. Phase 10 closes
 *     exactly this gap: when the static fetch extracts NOTHING, the page is
 *     re-rendered in a REAL browser (the operator's logged-in Whop profile
 *     when connected, else an anonymous profile) and the SAME extraction
 *     pipeline runs on the rendered DOM — nothing fabricated.
 *   - A source that yields nothing is reported as EMPTY with the most likely
 *     reason; it is never treated as success.
 */
import { createHash } from "node:crypto";
import { extractJson } from "@amolos/core";
import { ResourceFetcher, type LlmClient } from "@amolos/content";
import type { Repos } from "@amolos/db";
import type { ScanSummary } from "@amolos/db";
import type { PageRenderer } from "@amolos/browser";

// ---- deterministic HTML/JSON parsing (exported for tests) ----

export interface AnchorLink {
  url: string;
  text: string;
}

const ASSET_OR_NAV_EXTENSIONS =
  /\.(js|mjs|css|png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|eot|mp4|webm|mov|zip|gz|xml|pdf|json|rss|atom)$/i;
const NAV_PATH_PATTERNS = [
  /^\/(login|signin|signup|register|logout|privacy|terms|tos|about|careers|contact|faq|help|support|settings|account|profile|cart|checkout|search|tags|categories|sitemap)(\/|$)/i,
  /^(https?:\/\/[^/]+\/(login|signin|signup|register|logout|privacy|terms|tos|about|careers|contact|faq|help|support|settings|account|profile|cart|checkout|sitemap))/i,
];

/** Decode the handful of entities that appear in titles/meta/anchor text. */
function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = Number(code);
      return n > 0 && n < 0x10_000 ? String.fromCodePoint(n) : " ";
    });
}

/**
 * Extract candidate hyperlinks from HTML. Deterministic regex parsing — no
 * DOM dependency. Asset links, fragment links and obvious navigation paths
 * are filtered out; relative URLs are resolved against the base.
 */
export function extractAnchors(html: string, baseUrl: string): AnchorLink[] {
  const out: AnchorLink[] = [];
  const seen = new Set<string>();
  const anchorRe = /<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null) {
    const rawHref = decodeEntities(match[1]!).trim();
    const text = decodeEntities(
      match[2]!
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    if (text.length < 3 || text.length > 200) continue;
    if (/^(mailto:|tel:|javascript:|data:)/i.test(rawHref)) continue;
    if (ASSET_OR_NAV_EXTENSIONS.test(rawHref)) continue;
    let resolved: URL;
    try {
      resolved = new URL(rawHref, baseUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
    if (NAV_PATH_PATTERNS.some((re) => re.test(resolved.pathname))) continue;
    if (seen.has(resolved.href)) continue;
    seen.add(resolved.href);
    out.push({ url: resolved.href, text });
  }
  return out;
}

/** Extract <title>, meta description and Open Graph description fields. */
export function extractMeta(html: string): { title: string; description: string; siteName: string } {
  const pick = (pattern: RegExp): string => {
    const m = pattern.exec(html);
    return m ? decodeEntities(m[1]!.replace(/\s+/g, " ").trim()).slice(0, 500) : "";
  };
  const title =
    pick(/<title[^>]*>([\s\S]*?)<\/title>/i) ||
    pick(/<meta\s+property=["']og:title["'][^>]*content=["']([^"']*)["']/i) ||
    pick(/<meta\s+name=["']twitter:title["'][^>]*content=["']([^"']*)["']/i);
  const description =
    pick(/<meta\s+name=["']description["'][^>]*content=["']([^"']*)["']/i) ||
    pick(/<meta\s+property=["']og:description["'][^>]*content=["']([^"']*)["']/i) ||
    pick(/<meta\s+name=["']twitter:description["'][^>]*content=["']([^"']*)["']/i);
  const siteName = pick(/<meta\s+property=["']og:site_name["'][^>]*content=["']([^"']*)["']/i);
  return { title, description, siteName };
}

/** Strip scripts/styles/tags and collapse whitespace — real page text. */
export function extractText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n")
      .trim(),
  );
}

/**
 * Extract a listing from a JSON body: find the first array of objects that
 * look like listing items (each with a name/title and a url/link/href).
 * Handles the common { data: { items: [...] } } / { products: [...] } /
 * top-level array shapes.
 */
export function extractJsonListing(json: unknown, baseUrl: string): AnchorLink[] {
  const out: AnchorLink[] = [];
  const seen = new Set<string>();
  const visit = (node: unknown, depth: number): void => {
    if (depth > 6 || node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      const items = node.filter(
        (it): it is Record<string, unknown> =>
          typeof it === "object" && it !== null && !Array.isArray(it),
      );
      const hasUrlField = items.some((it) => {
        const v = it["url"] ?? it["link"] ?? it["href"] ?? it["sourceUrl"];
        return typeof v === "string" && v.length > 0;
      });
      const hasNameField = items.some((it) => {
        const v = it["name"] ?? it["title"] ?? it["label"];
        return typeof v === "string" && v.length >= 3;
      });
      if (items.length > 0 && hasUrlField && hasNameField) {
        for (const it of items) {
          const url = it["url"] ?? it["link"] ?? it["href"] ?? it["sourceUrl"];
          const text = (it["name"] ?? it["title"] ?? it["label"]) as unknown;
          if (typeof url !== "string" || typeof text !== "string") continue;
          let resolved: URL;
          try {
            resolved = new URL(url, baseUrl);
          } catch {
            continue;
          }
          if (resolved.protocol !== "http:" && resolved.protocol !== "https:") continue;
          if (seen.has(resolved.href)) continue;
          seen.add(resolved.href);
          out.push({ url: resolved.href, text: text.replace(/\s+/g, " ").trim().slice(0, 200) });
        }
        return; // first suitable array wins
      }
      for (const it of node) visit(it, depth + 1);
      return;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      visit(value, depth + 1);
    }
  };
  visit(json, 0);
  return out;
}

// ---- robots.txt (minimal, honest) ----

/** Parse robots.txt for User-agent: * Disallow/Allow rules (longest match wins). */
export function parseRobots(robotsTxt: string, userAgent = "*"): Array<{ path: string; allow: boolean }> {
  const rules: Array<{ path: string; allow: boolean }> = [];
  let applies = false;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(":");
    const key = rawKey?.trim().toLowerCase();
    const value = rest.join(":").trim();
    if (key === "user-agent") {
      applies = value.toLowerCase() === userAgent.toLowerCase();
      continue;
    }
    if (!applies || !value) continue;
    if (key === "disallow") rules.push({ path: value, allow: false });
    else if (key === "allow") rules.push({ path: value, allow: true });
  }
  return rules;
}

/** True when the URL path is permitted by the parsed rules (empty = allowed). */
export function robotsAllows(rules: Array<{ path: string; allow: boolean }>, url: URL): boolean {
  let best: { path: string; allow: boolean } | null = null;
  for (const rule of rules) {
    const path = url.pathname + (url.search || "");
    if (path.startsWith(rule.path) && (best === null || rule.path.length > best.path.length)) {
      best = rule;
    }
  }
  return best === null || best.allow;
}

// ---- reward-signal scoring (deterministic, priority over LLM) ----

const REWARD_SIGNALS: Array<[RegExp, number]> = [
  [/\bcpm\b/i, 6],
  [/per\s+[0-9][0-9,.]*\s*(k|thousand|,000)/i, 6],
  [/\$[0-9][0-9.,]*\s*(per|\/|each)?\s*(1k|1000|view|post|video|creator|submission)/i, 6],
  [/\b(reward|rewards|payout|payouts|earn|earning)\b/i, 3],
  [/\b(creator|creators|u?gc|influencer|brand\s*deal|sponsorship|affiliate)\b/i, 3],
  [/\b(content|video|post|reel|short)\b/i, 1],
  [/\b(campaign|program|bounty|challenge)\b/i, 2],
];

/** Deterministic reward-signal score for candidate ranking. */
export function rewardSignalScore(text: string): number {
  let score = 0;
  for (const [re, weight] of REWARD_SIGNALS) {
    if (re.test(text)) score += weight;
  }
  return score;
}

/** Deterministic platform detection from real text. */
export function detectPlatforms(text: string): string[] {
  const platforms: string[] = [];
  if (/youtube/i.test(text)) platforms.push("youtube");
  if (/instagram|\big\s*(post|reel)?\b/i.test(text)) platforms.push("instagram");
  if (/tiktok/i.test(text)) platforms.push("tiktok");
  if (/\btwitter\b|\bx\.com\b|\bon\s+x\b/i.test(text)) platforms.push("x");
  return platforms.length > 0 ? platforms : ["other"];
}

/** Deterministic CPM extraction in DOLLARS (e.g. "$4.50 per 1,000 views"). */
export function detectCpmUsd(text: string): number | null {
  const patterns: RegExp[] = [
    /\$\s*([0-9]+(?:[.,][0-9]+)?)\s*(?:usd)?\s*(?:cpm|per\s*(?:1k|1\s*k|1000|1,000|one\s*thousand)\s*(?:views?|impressions?))?/i,
    /(?:cpm|per\s*(?:1k|1\s*k|1000|1,000))\s*(?:of|:|\s)?\s*\$\s*([0-9]+(?:[.,][0-9]+)?)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const usd = Number(m[1]!.replace(",", "."));
      if (Number.isFinite(usd) && usd > 0 && usd < 1000) return usd;
    }
  }
  return null;
}

// ---- LLM-assisted refinement (quote-validated, deterministic-first) ----

export interface LlmEnrichment {
  isContentCampaign: boolean;
  name: string;
  description?: string;
  requirements?: string;
  rewardModel?: string;
  platforms?: string[];
  cpmUsd?: number;
  evidenceQuotes: string[];
}

const ENRICHMENT_SYSTEM_PROMPT =
  "You extract structured campaign data from a fetched web page for a content-rewards operations agent. " +
  "Every extracted text field MUST be backed by quotes copied VERBATIM from the page text — never invent details. " +
  "If the page is not a content-reward campaign (e.g. navigation, a blog post, a product store), set isContentCampaign=false. " +
  "Return ONLY JSON.";

/** Validate LLM evidence quotes verbatim against the real fetched text. */
function quotesValidate(quotes: string[], text: string): boolean {
  if (!Array.isArray(quotes) || quotes.length === 0) return false;
  const haystack = text.replace(/\s+/g, " ").toLowerCase();
  for (const quote of quotes) {
    if (typeof quote !== "string" || quote.length < 8) return false;
    if (!haystack.includes(quote.replace(/\s+/g, " ").trim().toLowerCase())) return false;
  }
  return true;
}

// ---- shared publishing platform ordering ----

/** Platforms with a real publishing provider, in preference order. */
export const PUBLISHABLE_PLATFORMS = ["youtube", "instagram", "tiktok", "x"] as const;

/**
 * Order a campaign's platform list for publishing: real providers first
 * (youtube → instagram → tiktok → x), then any remaining platform verbatim
 * (e.g. "other" — the publishing job reports its honest status for it).
 */
export function publishPlatformOrder(campaignPlatforms: string[]): string[] {
  const ordered: string[] = [];
  for (const p of PUBLISHABLE_PLATFORMS) {
    if (campaignPlatforms.includes(p)) ordered.push(p);
  }
  for (const p of campaignPlatforms) {
    if (!ordered.includes(p)) ordered.push(p);
  }
  return ordered.length > 0 ? ordered : ["youtube"];
}

// ---- service ----

export interface DiscoveryCandidate {
  url: string;
  title: string;
  score: number;
}

export interface SourceScanResult {
  sourceId: string;
  sourceUrl: string;
  status: "OK" | "EMPTY" | "ERROR";
  summary: ScanSummary;
  createdCampaignIds: string[];
}

export interface ScanAllResult {
  scanned: number;
  created: number;
  duplicates: number;
  perSource: SourceScanResult[];
}

export interface DiscoveryDeps {
  /** Shared fetcher (tests inject one backed by a scripted fetchImpl). */
  fetcher?: ResourceFetcher;
  llm?: LlmClient | null;
  /** Per-fetch fetch implementation override (tests). */
  fetchImpl?: typeof fetch;
  /** Phase 10: real-browser renderer for JavaScript-only pages (e.g.
   * whop.com/discover). Consulted when the static fetch extracts NOTHING —
   * the rendered HTML then flows through the SAME extraction pipeline. */
  renderer?: PageRenderer | null;
}

const LISTING_MIME_PREFIXES = ["text/html", "application/json", "text/plain"];
const LISTING_MAX_BYTES = 5 * 1024 * 1024;
const LISTING_TIMEOUT_MS = 30_000;
const DETAIL_MAX_BYTES = 3 * 1024 * 1024;
const DETAIL_TIMEOUT_MS = 20_000;
/** Candidates below this reward-signal score are not worth a detail fetch. */
const MIN_CANDIDATE_SCORE = 4;

export class CampaignDiscoveryService {
  private readonly fetcher: ResourceFetcher;
  private readonly llm: LlmClient | null;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly renderer: PageRenderer | null;

  constructor(deps: DiscoveryDeps = {}) {
    this.fetcher = deps.fetcher ?? new ResourceFetcher();
    this.llm = deps.llm ?? null;
    this.fetchImpl = deps.fetchImpl;
    this.renderer = deps.renderer ?? null;
  }

  /** Render a page in the real browser and extract anchors from the
   * post-JavaScript DOM (Phase 10). Returns null when rendering is
   * unavailable or produced nothing — the honest static result stands. */
  private async tryRender(url: string): Promise<{ links: AnchorLink[]; pageContext: string } | null> {
    if (!this.renderer) return null;
    const availability = await this.renderer.available().catch(() => ({ ok: false, reason: "renderer probe failed" }));
    if (!availability.ok) return null;
    let rendered: Awaited<ReturnType<PageRenderer["render"]>>;
    try {
      rendered = await this.renderer.render(url, { timeoutMs: 45_000 });
    } catch {
      return null;
    }
    if (!rendered.ok || !rendered.html.trim()) return null;
    const base = rendered.finalUrl || url;
    const links = extractAnchors(rendered.html, base);
    const meta = extractMeta(rendered.html);
    return { links, pageContext: [meta.title, meta.description].filter(Boolean).join(" — ") };
  }

  /** Fetch a text/HTML/JSON resource through the SSRF-safe fetcher. */
  private async fetchText(url: string, opts: { maxBytes: number; timeoutMs: number }): Promise<{ body: string; mime: string; finalUrl: string; tempPath: string }> {
    const res = await this.fetcher.fetch(url, {
      allowedMimePrefixes: LISTING_MIME_PREFIXES,
      maxBytes: opts.maxBytes,
      timeoutMs: opts.timeoutMs,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    const body = res.buffer.toString("utf8");
    return { body, mime: res.mimeType, finalUrl: res.url, tempPath: res.tempPath };
  }

  /** robots.txt for a host, cached per scan run. 404/unreadable = allowed. */
  private async robotsFor(origin: URL, cache: Map<string, Array<{ path: string; allow: boolean }>>): Promise<Array<{ path: string; allow: boolean }>> {
    const cached = cache.get(origin.origin);
    if (cached) return cached;
    let rules: Array<{ path: string; allow: boolean }> = [];
    try {
      const res = await this.fetchText(`${origin.origin}/robots.txt`, { maxBytes: 256 * 1024, timeoutMs: 10_000 });
      rules = parseRobots(res.body);
      ResourceFetcher.cleanup(res.tempPath);
    } catch {
      rules = []; // no robots.txt = everything allowed
    }
    cache.set(origin.origin, rules);
    return rules;
  }

  /** Scan one source URL and create campaigns for its candidates. */
  async scanSource(
    repos: Repos,
    source: { id: string; url: string; label: string | null },
    opts: { maxCandidates: number },
  ): Promise<SourceScanResult> {
    const summary: ScanSummary = { found: 0, created: 0, duplicates: 0, errors: [] };
    const createdCampaignIds: string[] = [];
    const robotsCache = new Map<string, Array<{ path: string; allow: boolean }>>();
    const result: SourceScanResult = { sourceId: source.id, sourceUrl: source.url, status: "OK", summary, createdCampaignIds };

    // 1. robots.txt for the listing page itself.
    let listingUrl: URL;
    try {
      listingUrl = new URL(source.url);
    } catch {
      result.status = "ERROR";
      summary.errors.push(`Invalid source URL: ${source.url}`);
      return result;
    }
    const listingRobots = await this.robotsFor(listingUrl, robotsCache);
    if (!robotsAllows(listingRobots, listingUrl)) {
      result.status = "ERROR";
      summary.errors.push(`robots.txt at ${listingUrl.origin} disallows ${listingUrl.pathname} — the agent will not fetch it (no access control is bypassed).`);
      return result;
    }

    // 2. Fetch + parse the listing.
    let listing: { body: string; mime: string; finalUrl: string; tempPath: string };
    try {
      listing = await this.fetchText(source.url, { maxBytes: LISTING_MAX_BYTES, timeoutMs: LISTING_TIMEOUT_MS });
    } catch (err) {
      result.status = "ERROR";
      summary.errors.push(`Listing fetch failed: ${err instanceof Error ? err.message : String(err)}`);
      return result;
    }
    let candidates: DiscoveryCandidate[];
    let usedRenderer = false;
    try {
      const base = listing.finalUrl;
      let links: AnchorLink[];
      let pageContext = "";
      if (listing.mime.includes("json") || listing.body.trimStart().startsWith("{") || listing.body.trimStart().startsWith("[")) {
        links = extractJsonListing(extractJson(listing.body) ?? JSON.parse(listing.body), base);
        pageContext = listing.body.slice(0, 2000);
      } else {
        links = extractAnchors(listing.body, base);
        const meta = extractMeta(listing.body);
        pageContext = [meta.title, meta.description].filter(Boolean).join(" — ");
        // Phase 10: a JS-rendered app returns a shell with ZERO anchors —
        // re-render the page in the REAL browser (the operator's logged-in
        // profile when available) and re-extract from the rendered DOM.
        if (links.length === 0) {
          const rendered = await this.tryRender(source.url);
          if (rendered) {
            links = rendered.links;
            pageContext = rendered.pageContext || pageContext;
            usedRenderer = true;
          }
        }
      }
      ResourceFetcher.cleanup(listing.tempPath);
      candidates = links
        .map((link) => {
          const context = `${link.text} ${pageContext}`;
          return { url: link.url, title: link.text, score: rewardSignalScore(context) };
        })
        .filter((c) => c.score >= MIN_CANDIDATE_SCORE)
        .sort((a, b) => b.score - a.score)
        .slice(0, opts.maxCandidates);
      summary.found = links.length;
    } catch (err) {
      ResourceFetcher.cleanup(listing.tempPath);
      result.status = "ERROR";
      summary.errors.push(`Listing parse failed: ${err instanceof Error ? err.message : String(err)}`);
      return result;
    }

    if (candidates.length === 0) {
      result.status = "EMPTY";
      summary.reason =
        summary.found === 0
          ? usedRenderer
            ? `The page was re-rendered in a real browser (${this.renderer?.name ?? "browser"}) and still yielded no listing links — the page may require a login (add the platform account on the Accounts page) or simply lists nothing right now.`
            : "No listing links extracted — the page is likely JavaScript-rendered (client-side app, e.g. whop.com/discover) or requires authentication. Use a server-rendered page or a public JSON API as the source."
          : `No candidates matched reward signals (page context: ${listing.finalUrl}). Lower the bar by choosing a page that lists content-reward programs.`;
      if (usedRenderer) summary.reason += " [browser-rendered]";
      return result;
    }

    // 3. Fetch each candidate's detail page + create the campaign.
    const seenInScan = new Set<string>();
    for (const candidate of candidates) {
      if (seenInScan.has(candidate.url)) continue;
      seenInScan.add(candidate.url);

      // Dedupe against existing campaigns (same sourceUrl).
      const existing = repos.campaigns.getBySourceUrl(candidate.url);
      if (existing) {
        summary.duplicates++;
        continue;
      }

      let title = candidate.title;
      let description = "";
      let pageText = "";
      let detailRobotsOk = true;
      try {
        const detailUrl = new URL(candidate.url);
        const rules = await this.robotsFor(detailUrl, robotsCache);
        detailRobotsOk = robotsAllows(rules, detailUrl);
        if (detailRobotsOk) {
          // Phase 10: when the listing needed a real browser (JS app), detail
          // pages on the same site are rendered the same way; the static
          // fetch remains the fallback when rendering fails.
          let meta = { title: "", description: "", siteName: "" };
          let text = "";
          let renderedDetail = false;
          if (usedRenderer && this.renderer) {
            const rendered = await this.renderer.render(candidate.url, { timeoutMs: 30_000 }).catch(() => null);
            if (rendered && rendered.ok && rendered.html) {
              meta = extractMeta(rendered.html);
              text = extractText(rendered.html);
              renderedDetail = true;
            }
          }
          if (!renderedDetail) {
            const detail = await this.fetchText(candidate.url, { maxBytes: DETAIL_MAX_BYTES, timeoutMs: DETAIL_TIMEOUT_MS });
            meta = extractMeta(detail.body);
            text = extractText(detail.body);
            ResourceFetcher.cleanup(detail.tempPath);
          }
          title = meta.title || candidate.title;
          description = meta.description;
          pageText = text;
          if (renderedDetail) summary.rendered = (summary.rendered ?? 0) + 1;
        }
      } catch (err) {
        // Honest: detail fetch failed — the campaign is still created from
        // the listing anchor text, with the failure recorded.
        summary.errors.push(`Detail fetch failed for ${candidate.url}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!detailRobotsOk) {
        summary.errors.push(`robots.txt disallows ${candidate.url} — skipped honestly.`);
        continue;
      }

      // Deterministic extraction (always wins over the LLM).
      const combinedText = [title, description, pageText].filter(Boolean).join("\n\n");
      const platforms = detectPlatforms(combinedText);
      const cpmUsd = detectCpmUsd(combinedText);

      // LLM refinement — quote-validated, deterministic-first.
      let name = title.trim().slice(0, 200) || candidate.url;
      let finalDescription = description;
      let requirements = combinedText.slice(0, 8000);
      let rewardModel: string | null = null;
      if (this.llm && combinedText.length > 200) {
        const enrichment = await this.tryLlmEnrichment(repos, candidate, combinedText);
        if (enrichment && enrichment.isContentCampaign && quotesValidate(enrichment.evidenceQuotes, combinedText)) {
          if (enrichment.name && enrichment.name.length >= 3) name = enrichment.name.slice(0, 200);
          if (enrichment.description) finalDescription = enrichment.description.slice(0, 3000);
          if (enrichment.requirements) requirements = enrichment.requirements.slice(0, 8000);
          if (enrichment.rewardModel) rewardModel = enrichment.rewardModel.slice(0, 200);
        }
      }
      if (name.length < 3) name = candidate.title.slice(0, 200) || candidate.url.slice(0, 200);

      try {
        const row = repos.campaigns.create(
          {
            source: "discovery",
            sourceUrl: candidate.url,
            externalId: createHash("sha256").update(candidate.url).digest("hex").slice(0, 32),
            name,
            description: finalDescription ? `Discovered from ${source.url}${source.label ? ` (${source.label})` : ""}. ${finalDescription}` : `Discovered from ${source.url}${source.label ? ` (${source.label})` : ""}.`,
            platforms,
            requirements: requirements || null,
            rewardModel: rewardModel ?? (cpmUsd !== null ? `CPM $${cpmUsd}` : null),
            cpmAdvertised: cpmUsd !== null ? Math.round(cpmUsd * 100) : null,
          },
          "agent:campaign_discovery",
        );
        summary.created++;
        createdCampaignIds.push(row.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("already exists")) {
          summary.duplicates++;
        } else {
          summary.errors.push(`Campaign create failed for ${candidate.url}: ${message}`);
        }
      }
    }

    result.status = summary.created > 0 ? "OK" : summary.duplicates > 0 ? "OK" : "EMPTY";
    if (result.status === "EMPTY") {
      summary.reason = `${summary.found} link(s) found but all ${candidates.length} candidate(s) were duplicates or failed.`;
    }
    return result;
  }

  /** One LLM enrichment attempt; failures degrade honestly to deterministic data. */
  private async tryLlmEnrichment(repos: Repos, candidate: DiscoveryCandidate, pageText: string): Promise<LlmEnrichment | null> {
    if (!this.llm) return null;
    try {
      const prompt =
        `Page URL: ${candidate.url}\n\nPage text (first 5000 chars):\n${pageText.slice(0, 5000)}\n\n` +
        `Return JSON: {"isContentCampaign": boolean, "name": string (3-200 chars), "description": string (<=300 chars), ` +
        `"requirements": string (the campaign's posting/reward requirements, <=1500 chars, only text from the page), ` +
        `"rewardModel": string (<=200 chars, e.g. "CPM $4.50"), "platforms": string[] (subset of youtube, instagram, tiktok, x, other), ` +
        `"cpmUsd": number, "evidenceQuotes": string[] (2-5 quotes copied VERBATIM from the page text backing your extraction)}`;
      const res = await this.llm.complete({ system: ENRICHMENT_SYSTEM_PROMPT, prompt, jsonOutput: true, timeoutMs: 60_000 });
      const parsed = extractJson(res.text) as LlmEnrichment | null;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null; // LLM unavailable → deterministic extraction stands
    } finally {
      void repos; // correlation recorded by the calling job
    }
  }

  /** Scan every enabled source + record honest per-source results. */
  async scanAll(repos: Repos, opts?: { maxCandidates?: number }): Promise<ScanAllResult> {
    const sources = repos.discovery.listEnabled();
    const maxCandidates = Math.max(1, Math.min(20, opts?.maxCandidates ?? 5));
    const perSource: SourceScanResult[] = [];
    let created = 0;
    let duplicates = 0;
    for (const source of sources) {
      const result = await this.scanSource(repos, source, { maxCandidates });
      repos.discovery.recordScan(source.id, result.status, result.summary);
      perSource.push(result);
      created += result.summary.created;
      duplicates += result.summary.duplicates;
    }
    if (created > 0) {
      repos.notifications.notify({
        kind: "DISCOVERY_COMPLETED",
        title: "Discovery added new campaigns",
        body: `Automated discovery created ${created} new campaign(s) from ${sources.length} source(s). Scoring and requirement analysis have started automatically.`,
        severity: "info",
        correlationId: `discovery-${Date.now()}`,
      });
    }
    return { scanned: sources.length, created, duplicates, perSource };
  }
}
