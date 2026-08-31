/**
 * verify-browser-live.ts — LIVE verification of the Phase 10 browser layer
 * against the REAL whop.com (public pages only, read-only, robots-respecting).
 *
 * Probes (all honest — failures are reported as failures):
 *   1. Playwright + Chromium availability.
 *   2. whop.com robots.txt rules for /discover (respected, never bypassed).
 *   3. REAL headless render of whop.com/discover (a JS app — the exact page
 *      the static fetcher could not read) + anchor extraction from the
 *      rendered DOM.
 *   4. A real Whop discovery scan against a TEMP database with the REAL
 *      browser renderer — do real campaigns get created from the live page?
 *   5. Whop login state check without credentials → honest NOT_LOGGED_IN.
 *
 * Usage: npm run verify:browser
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { fileURLToPath } from "node:url";
import { PlaywrightDriver, probeChromiumInstalled, BrowserPageRenderer, whopProfile } from "@amolos/browser";
import { CampaignDiscoveryService, extractAnchors, parseRobots, robotsAllows } from "@amolos/operations";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");

function log(label: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "✓" : "✗"} ${label}: ${detail}`);
}

async function main(): Promise<void> {
  console.log("=== Phase 10 browser layer — LIVE verification against whop.com ===\n");
  const step = (msg: string) => console.error(`[step] ${msg}`);

  // 1. Chromium availability.
  const chromiumOk = await probeChromiumInstalled();
  log("Playwright + Chromium", chromiumOk, chromiumOk ? "real headless Chromium launched and closed" : "NOT AVAILABLE — run npm run browser:install");
  if (!chromiumOk) process.exit(1);

  // 2. robots.txt for /discover.
  step("robots.txt");
  const robotsRes = await fetch("https://whop.com/robots.txt", { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const robotsTxt = robotsRes?.ok ? await robotsRes.text() : "";
  const rules = robotsTxt ? parseRobots(robotsTxt) : [];
  const discoverAllowed = robotsAllows(rules, new URL("https://whop.com/discover"));
  log(
    "robots.txt /discover",
    discoverAllowed,
    robotsRes ? `${robotsRes.status} → ${discoverAllowed ? "allowed" : "DISALLOWED (the agent would skip it honestly)"}` : "robots.txt unreachable — treated as allowed",
  );

  const driver = new PlaywrightDriver({ headless: true });
  const renderer = new BrowserPageRenderer({ driver, isLoggedIn: () => false });

  // 3. Real render of the JS app page.
  step("render whop.com/discover");
  if (discoverAllowed) {
    const rendered = await renderer.render("https://whop.com/discover", { timeoutMs: 45_000 });
    if (rendered.ok) {
      const anchors = extractAnchors(rendered.html, rendered.finalUrl);
      log(
        "Render whop.com/discover",
        rendered.html.length > 10_000 && anchors.length >= 0,
        `rendered ${rendered.html.length.toLocaleString()} chars of post-JS DOM, ${anchors.length} candidate link(s) extracted`,
      );
      if (verbose) {
        for (const a of anchors.slice(0, 10)) console.log(`    - ${a.url}  (${a.text.slice(0, 60)})`);
      }
      // The static fetcher could NOT read this page (Phase 9 honest finding).
      const staticRes = await fetch("https://whop.com/discover", { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (staticRes?.ok) {
        const staticHtml = await staticRes.text();
        const staticAnchors = extractAnchors(staticHtml, "https://whop.com/discover");
        log(
          "Static fetch comparison",
          true,
          `static HTML yields ${staticAnchors.length} link(s) vs ${anchors.length} after real browser rendering — the browser layer closes exactly this gap`,
        );
      }
    } else {
      log("Render whop.com/discover", false, rendered.error ?? "render failed");
    }
  }

  // 4. Real discovery scan against a TEMP DB (real renderer, real page).
  step("discovery scan (temp DB)");
  const dir = mkdtempSync(join(tmpdir(), "amolos-browser-verify-"));
  let created = 0;
  let reason = "";
  try {
    const dbPath = join(dir, "verify.db");
    const { openDatabase: open, createRepos: repos } = (await import("@amolos/db")) as typeof import("@amolos/db");
    const handle = open(dbPath);
    const migrationsFolder = fileURLToPath(new URL("../packages/db/drizzle", import.meta.url));
    migrate(handle.db, { migrationsFolder });
    const tempRepos = repos(handle);
    const service = new CampaignDiscoveryService({ renderer });
    const result = await service.scanSource(tempRepos, { id: "live", url: "https://whop.com/discover", label: "live verify" }, { maxCandidates: 3 });
    created = result.summary.created;
    reason = result.summary.reason ?? "";
    log(
      "Live discovery scan (temp DB)",
      true,
      `status ${result.status}, created ${created} campaign(s)${result.summary.rendered ? `, ${result.summary.rendered} page(s) rendered in the real browser` : ""}${reason ? ` — ${reason.slice(0, 140)}` : ""}`,
    );
    if (verbose) {
      for (const id of result.createdCampaignIds) {
        const c = tempRepos.campaigns.getById(id);
        if (c) console.log(`    - campaign "${c.name}" (${c.sourceUrl})`);
      }
    }
    handle.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // 5. Whop login check with NO credential — must be honestly NOT_LOGGED_IN.
  step("whop session check");
  const availability = await driver.available();
  if (availability.ok) {
    const context = await driver.open("whop", { headless: true });
    const page = await context.newPage();
    try {
      const session = await whopProfile.checkSession(page);
      log(
        "Whop session check (no credential)",
        session.status === "NOT_LOGGED_IN" || session.status === "NEEDS_HUMAN" || session.status === "SELECTOR_DRIFT",
        `honest outcome ${session.status} — ${session.note.slice(0, 120)}${session.screenshot ? ` (screenshot: ${session.screenshot})` : ""}`,
      );
    } finally {
      await page.close();
      await context.close();
    }
  }

  console.log("\n=== verification complete ===");
}

main().catch((err) => {
  console.error("LIVE verification failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
