/**
 * BrowserWhopSubmissionProvider (Phase 10) — real proof submission on Whop
 * through the operator's OWN logged-in browser session.
 *
 * Whop has no public submission API (verified). This provider submits the
 * validated package on the campaign's own page when the page offers a
 * submission affordance — with the operator's real session, through the real
 * UI. When it does not, the outcome is honestly UNSUPPORTED and the pipeline
 * falls back to the manual-assisted package (unchanged behavior).
 *
 * Honesty:
 *  - info()/health() report READY ONLY when the Whop session is LOGGED_IN
 *    (a real observation from browser_sessions) AND the browser layer works.
 *  - CAPTCHA/OTP/2FA during submission → "needs human" error → the pipeline
 *    classifies it non-retryable and raises a human checkpoint (never bypassed).
 *  - The submission record keeps method: "browser-session" + screenshot
 *    evidence in `raw` for audit.
 */
import { createHash } from "node:crypto";
import { AppError } from "@amolos/core";
import type { Repos } from "@amolos/db";
import type {
  SubmissionPackage,
  SubmissionProvider,
  SubmissionStatusCheck,
  SubmissionSubmitResult,
} from "@amolos/submission";
import type { ProviderHealth, ProviderInfo } from "@amolos/submission";
import type { BrowserDriver, LoginCredential } from "./types.js";
import { whopSubmitProof } from "./flows/whop.js";
import { profileDir } from "./playwright-driver.js";

export interface BrowserWhopSubmissionDeps {
  repos: Repos;
  driver: BrowserDriver;
  /** Vault resolution for login refresh when the session expired. */
  resolveCredential: (platform: string) => LoginCredential | null;
  /** Attempt a re-login before giving up (uses the session manager). */
  ensureLogin?: (platform: string, opts?: { correlationId?: string }) => Promise<{ status: string; note: string }>;
}

export class BrowserWhopSubmissionProvider implements SubmissionProvider {
  readonly platform = "whop";
  private readonly repos: Repos;
  private readonly driver: BrowserDriver;
  private readonly resolveCredential: (platform: string) => LoginCredential | null;
  private readonly ensureLogin?: (platform: string, opts?: { correlationId?: string }) => Promise<{ status: string; note: string }>;

  constructor(deps: BrowserWhopSubmissionDeps) {
    this.repos = deps.repos;
    this.driver = deps.driver;
    this.resolveCredential = deps.resolveCredential;
    this.ensureLogin = deps.ensureLogin;
  }

  info(): ProviderInfo {
    const session = this.repos.browserSessions.get("whop");
    if (session?.status === "LOGGED_IN") {
      return {
        name: "whop-browser",
        status: "READY",
        costClass: "FREE_WITH_LIMITS",
        capabilities: ["submit"],
        statusReason:
          "The operator's Whop account is signed in (real browser session) — proof submission happens on the campaign page through the real UI. No public Whop submission API exists; this is the honest, session-based equivalent.",
        configurationRequirements: ["Whop account email+password in the vault", "A completed login (session LOGGED_IN)"],
      };
    }
    return {
      name: "whop-browser",
      status: session?.status === "NEEDS_HUMAN" ? "REQUIRES_CREDENTIALS" : "NOT_CONNECTED",
      costClass: "FREE_WITH_LIMITS",
      capabilities: [],
      statusReason:
        session?.status === "NEEDS_HUMAN"
          ? `Whop login needs a one-time human step: ${session.evidence ?? "challenge"} — run \`npm run login:whop\` once; the session persists.`
          : session?.status === "BROWSER_UNAVAILABLE"
            ? `Browser layer unavailable: ${session.evidence ?? "Playwright not installed"} — run \`npm run browser:install\`.`
            : "No logged-in Whop session yet — add the Whop account email+password on the Credentials page and run Test Login on the Accounts page. Until then submission falls back to the manual-assisted package.",
      configurationRequirements: ["Whop account email+password in the vault", "Accounts page → Test Login"],
    };
  }

  async health(): Promise<ProviderHealth> {
    const available = await this.driver.available();
    if (!available.ok) return { healthy: false, checkedAt: new Date().toISOString(), detail: available.reason };
    const loggedIn = this.repos.browserSessions.isLoggedIn("whop");
    return {
      healthy: loggedIn,
      checkedAt: new Date().toISOString(),
      detail: loggedIn ? "Whop browser session is signed in." : "Whop browser session is not signed in.",
    };
  }

  supportsStatusLookup(): boolean {
    // The campaign page is the source of truth; there is no status endpoint.
    return false;
  }

  async checkStatus(externalRef: string): Promise<SubmissionStatusCheck> {
    return {
      externalRef,
      externalStatus: "UNKNOWN",
      rawStatus: null,
      rawExternalReason: "Browser-session submissions have no external status endpoint — status stays VERIFICATION_UNAVAILABLE (never guessed).",
      checkedAt: new Date().toISOString(),
    };
  }

  async submit(pkg: SubmissionPackage): Promise<SubmissionSubmitResult> {
    const available = await this.driver.available();
    if (!available.ok) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: `Browser submission needs human setup: ${available.reason}`,
        source: "submission.whop-browser",
      });
    }
    const campaign = this.repos.campaigns.getById(pkg.campaignId);
    if (!campaign?.sourceUrl) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "Browser submission needs human action: the campaign has no sourceUrl to open on Whop.",
        source: "submission.whop-browser",
      });
    }
    if (!this.repos.browserSessions.isLoggedIn("whop") && this.ensureLogin) {
      const refreshed = await this.ensureLogin("whop", { correlationId: pkg.correlationId });
      if (refreshed.status !== "OK") {
        throw new AppError({
          code: "HUMAN_ACTION_REQUIRED",
          message: `Browser submission needs human action first — Whop login: ${refreshed.note}`,
          source: "submission.whop-browser",
        });
      }
    }
    if (!this.repos.browserSessions.isLoggedIn("whop")) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "Browser submission needs human action: no logged-in Whop session (Accounts page → Test Login).",
        source: "submission.whop-browser",
      });
    }

    const proofLines = [
      ...pkg.platformPosts.map((p) => p.url).filter((u): u is string => Boolean(u)),
      ...pkg.proofItems.map((p) => p.value).filter((v) => /^https?:\/\//i.test(v)),
    ];
    if (proofLines.length === 0) {
      throw new AppError({
        code: "HUMAN_ACTION_REQUIRED",
        message: "Browser submission needs human action: the package contains no published post URLs to attach as proof.",
        source: "submission.whop-browser",
      });
    }

    const context = await this.driver.open("whop", { headless: true });
    const page = await context.newPage();
    let outcome;
    try {
      outcome = await whopSubmitProof(page, {
        campaignUrl: campaign.sourceUrl,
        campaignName: campaign.name,
        proofLines,
      });
    } finally {
      await page.close();
    }

    if (outcome.status === "OK") {
      const externalRef = `whop-browser:${createHash("sha256").update(pkg.submissionHash).digest("hex").slice(0, 16)}`;
      return {
        externalRef,
        externalStatus: "PENDING",
        raw: {
          method: "browser-session",
          note: outcome.note,
          screenshot: outcome.screenshot ?? null,
          submittedAt: new Date().toISOString(),
        },
        submittedAt: new Date().toISOString(),
      };
    }

    // Honest failure — every phrasing classifies non-retryable (needs human)
    // or unsupported so the pipeline never blindly retries.
    const humanNote =
      outcome.status === "NEEDS_HUMAN"
        ? `Whop submission needs human verification (${outcome.humanReason ?? "challenge"}) — ${outcome.note}`
        : outcome.status === "UNSUPPORTED"
          ? `Submission unsupported on the campaign page: ${outcome.note}`
          : outcome.status === "PAID_ACTION_BLOCKED"
            ? `Whop submission needs human payment approval: ${outcome.note}`
            : `Whop submission needs human action (page changed?): ${outcome.note}`;
    throw new AppError({
      code: outcome.status === "UNSUPPORTED" ? "UNSUPPORTED_OPERATION" : "HUMAN_ACTION_REQUIRED",
      message: humanNote,
      source: "submission.whop-browser",
    });
  }
}

/** The provider's profile dir (useful for diagnostics). */
export const whopProfileDir = () => profileDir("whop");
