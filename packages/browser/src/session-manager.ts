/**
 * BrowserSessionManager (Phase 10).
 *
 * Owns the operator's per-platform browser login lifecycle:
 *   vault username_password credential → real browser login → honest session
 *   row (browser_sessions) → human checkpoint when the platform serves a
 *   CAPTCHA/OTP/2FA challenge (NEVER bypassed) → notification on changes.
 */
import type { Repos } from "@amolos/db";
import type { BrowserDriver, FlowOutcome, LoginCredential, PageHandle, PlatformProfile } from "./types.js";
import { whopProfile } from "./flows/whop.js";
import { profileDir } from "./playwright-driver.js";
import { SETTING_KEYS } from "@amolos/db";
import type { BrowserSessionStatus } from "@amolos/db";

export interface SessionManagerDeps {
  repos: Repos;
  driver: BrowserDriver;
  /** Vault resolution (username_password kind), decrypted in-process only. */
  resolveCredential: (platform: string) => LoginCredential | null;
  /** Extra platform profiles (defaults to the Whop profile). */
  profiles?: Record<string, PlatformProfile>;
  headless?: boolean;
  /** Correlation id prefix for events/checkpoints. */
  actor?: string;
}

const FLOW_STATUS_TO_SESSION: Record<string, BrowserSessionStatus> = {
  OK: "LOGGED_IN",
  ALREADY_DONE: "LOGGED_IN",
  NEEDS_HUMAN: "NEEDS_HUMAN",
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  SELECTOR_DRIFT: "SELECTOR_DRIFT",
  NOT_LOGGED_IN: "NEVER_LOGGED_IN",
  BROWSER_UNAVAILABLE: "BROWSER_UNAVAILABLE",
};

function sessionStatusFor(outcome: FlowOutcome): BrowserSessionStatus {
  return FLOW_STATUS_TO_SESSION[outcome.status] ?? "NEVER_LOGGED_IN";
}

export class BrowserSessionManager {
  private readonly repos: Repos;
  private readonly driver: BrowserDriver;
  private readonly resolveCredential: (platform: string) => LoginCredential | null;
  private readonly profiles: Record<string, PlatformProfile>;
  private readonly headless: boolean;
  private readonly actor: string;

  constructor(deps: SessionManagerDeps) {
    this.repos = deps.repos;
    this.driver = deps.driver;
    this.resolveCredential = deps.resolveCredential;
    this.profiles = deps.profiles ?? { whop: whopProfile };
    this.headless = deps.headless ?? true;
    this.actor = deps.actor ?? "agent:browser";
  }

  /** Platform profiles registered for real browser flows. */
  supportedPlatforms(): string[] {
    return Object.keys(this.profiles);
  }

  /**
   * Ensure the platform session: check the persistent profile first (a prior
   * login — including a manual one-time solve — may already be signed in),
   * then attempt the credential login. The result is ALWAYS a real observed
   * outcome persisted to browser_sessions.
   */
  async ensureLogin(platform: string, opts: { correlationId?: string } = {}): Promise<FlowOutcome> {
    const key = platform.trim().toLowerCase();
    const profile = this.profiles[key];
    const dir = profileDir(key);
    if (!profile) {
      return {
        status: "UNSUPPORTED",
        note: `No browser login flow exists for "${platform}" yet (registered: ${this.supportedPlatforms().join(", ")}). For YouTube/Instagram, publishing uses the official APIs — connect the account once on the Credentials page.`,
      };
    }
    const enabled = this.repos.settings.get(SETTING_KEYS.browserEnabled) !== "false";
    if (!enabled) {
      return { status: "UNSUPPORTED", note: "Browser automation is disabled (browser.enabled=false)." };
    }
    const correlationId = opts.correlationId ?? `browser-login-${Date.now()}`;

    const availability = await this.driver.available();
    if (!availability.ok) {
      this.repos.browserSessions.record({
        platform: key,
        profileDir: dir,
        status: "BROWSER_UNAVAILABLE",
        evidence: availability.reason,
      });
      return { status: "BROWSER_UNAVAILABLE", note: availability.reason };
    }

    // Fast path: the persistent profile may already be signed in.
    const outcome: FlowOutcome = await this.withPage(key, async (page) => {
      const session = await profile.checkSession(page);
      if (session.status === "OK") return session;
      const credential = this.resolveCredential(key);
      if (!credential) {
        return {
          status: "NOT_LOGGED_IN" as const,
          note: `No ${key} username_password credential in the vault — add the account email+password on the Credentials page (kind: "Account credentials"), then run Test Login here.`,
        };
      }
      const login = await profile.login(page, credential);
      return login.status === "OK"
        ? { ...login, detail: { ...login.detail, credentialId: credential.credentialId } }
        : { ...login, detail: { ...login.detail, credentialId: credential.credentialId } };
    });

    const status = sessionStatusFor(outcome);
    const credential = this.resolveCredential(key);
    const previous = this.repos.browserSessions.get(key)?.status ?? "NEVER_LOGGED_IN";
    this.repos.browserSessions.record({
      platform: key,
      profileDir: dir,
      status,
      evidence: outcome.note.slice(0, 800),
      screenshot: outcome.screenshot ?? null,
      credentialId: credential?.credentialId ?? null,
    });

    // Honest vault feedback: a real login rejection marks the credential.
    if (outcome.status === "INVALID_CREDENTIALS" && credential) {
      this.repos.events.emitEvent({
        eventType: "BROWSER_LOGIN_REJECTED",
        actor: this.actor,
        correlationId,
        payload: { platform: key, credentialId: credential.credentialId },
      });
    }

    // Human checkpoints for challenges (once per unresolved occurrence).
    if (outcome.status === "NEEDS_HUMAN" && outcome.humanReason) {
      this.raiseCheckpoint(key, outcome, correlationId);
    }

    if (status !== previous) {
      this.repos.notifications.notify({
        kind: "BROWSER_SESSION_STATUS",
        title: `${key} login: ${status.replace(/_/g, " ").toLowerCase()}`,
        body: outcome.note.slice(0, 400),
        severity: status === "LOGGED_IN" ? "info" : status === "NEEDS_HUMAN" || status === "INVALID_CREDENTIALS" ? "warning" : "info",
        correlationId,
      });
    }
    this.repos.events.emitEvent({
      eventType: "BROWSER_LOGIN_CHECKED",
      actor: this.actor,
      correlationId,
      payload: { platform: key, status, note: outcome.note.slice(0, 300) },
    });
    return outcome;
  }

  /** Run a flow on the platform's persistent profile with the session guard. */
  async withPlatformPage<T>(platform: string, fn: (page: PageHandle, profile: PlatformProfile) => Promise<T>): Promise<T> {
    const key = platform.trim().toLowerCase();
    const profile = this.profiles[key];
    if (!profile) throw new Error(`No browser profile for ${key}`);
    return this.withPage(key, (page) => fn(page, profile));
  }

  /** Open the persistent context, run fn, always close the page. */
  private async withPage<T>(profile: string, fn: (page: PageHandle) => Promise<T>): Promise<T> {
    const context = await this.driver.open(profile, { headless: this.headless });
    const page = await context.newPage();
    try {
      return await fn(page);
    } finally {
      await page.close();
    }
  }

  private raiseCheckpoint(platform: string, outcome: FlowOutcome, correlationId: string): void {
    const open = this.repos.humanCheckpoints.open();
    const duplicate = open.find(
      (c) => c.checkpoint === "BROWSER_LOGIN" && /platform[":= ]+/i.test(c.question) && c.question.toLowerCase().includes(platform),
    );
    if (duplicate) return; // one live checkpoint per platform login
    this.repos.humanCheckpoints.pause({
      campaignId: null,
      taskId: null,
      correlationId,
      checkpoint: "BROWSER_LOGIN",
      reason: outcome.humanReason ?? "CAPTCHA_REQUIRED",
      question: `Platform "${platform}" needs a one-time human verification: ${outcome.note} Run \`npm run login:${platform}\` on this machine and complete it in the window that opens — the session persists and the agent continues automatically.`,
      requiredInput: `one-time manual completion of the ${platform} login (${outcome.humanReason ?? "challenge"})`,
      workflowState: { platform, status: outcome.status },
    });
  }
}
