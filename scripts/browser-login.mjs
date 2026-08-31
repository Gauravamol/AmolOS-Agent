#!/usr/bin/env node
/**
 * browser-login.mjs — ONE-TIME interactive login window (Phase 10).
 *
 * Opens the SAME persistent browser profile the agent uses, HEADFUL, on your
 * own machine. You sign into the platform once (solve any CAPTCHA / enter
 * the email code / 2FA — the agent NEVER bypasses these). The session
 * (cookies + storage) persists in data/browser-profiles/<platform>, so the
 * agent's headless runs reuse it from then on.
 *
 * Usage:  npm run login:whop        (or: node scripts/browser-login.mjs whop)
 *
 * Plain Node (no build step, cross-platform: Windows/macOS/Linux).
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const scriptDir = dirname(fileURLToPath(import.meta.url));

/** Locate the repo root (workspaces marker), same as the agent. */
function findRepoRoot() {
  let dir = scriptDir;
  for (let i = 0; i < 10; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      if (Array.isArray(pkg.workspaces) || (pkg.workspaces && typeof pkg.workspaces === "object")) return dir;
    } catch {
      // keep walking
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return scriptDir;
}

const PLATFORM_URLS = {
  whop: "https://whop.com/login",
};

const platform = String(process.argv[2] ?? "whop").toLowerCase().trim();
const url = PLATFORM_URLS[platform];
if (!url) {
  console.error(`Unknown platform "${platform}". Available: ${Object.keys(PLATFORM_URLS).join(", ")}`);
  process.exit(1);
}

let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error(
    "Playwright is not installed. Run:\n" +
      "  npm install\n" +
      "  npm run browser:install   (downloads the Chromium browser)\n" +
      "Then retry: npm run login:" + platform,
  );
  process.exit(1);
}

const profileDir = join(findRepoRoot(), "data", "browser-profiles", platform);
mkdirSync(profileDir, { recursive: true });

console.log(`Opening a browser window for ${platform} (${url})`);
console.log(`Profile: ${profileDir}  (shared with the agent — the session persists)`);
console.log("Sign in yourself ONCE — solve any CAPTCHA / email code / 2FA in this window.");
console.log("When you see your account signed in, just CLOSE the window.\n");

const context = await chromium.launchPersistentContext(profileDir, {
  headless: false,
  viewport: { width: 1280, height: 800 },
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

const page = context.pages()[0] ?? (await context.newPage());
await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => undefined);

context.on("close", () => {
  console.log(`\nWindow closed — the ${platform} session is saved. The agent will use it from its next run.`);
  process.exit(0);
});

// Keep the process alive until the window is closed.
setInterval(() => {}, 60_000);
