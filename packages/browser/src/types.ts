/**
 * @amolos/browser — REAL browser automation types (Phase 10).
 *
 * The agent drives a real browser (Playwright, persistent profile per
 * platform) logged into the operator's OWN accounts. This module defines
 * the driver + page abstraction every flow is written against, so:
 *   - production uses the real Playwright driver,
 *   - environments without Playwright report BROWSER_UNAVAILABLE honestly,
 *   - tests inject a scripted page (no real browser needed).
 */

/** Where a flow ended — every value is a REAL observation, never a guess. */
export type FlowStatus =
  | "OK"
  | "ALREADY_DONE"
  | "NOT_LOGGED_IN"
  | "NEEDS_HUMAN"
  | "INVALID_CREDENTIALS"
  | "SELECTOR_DRIFT"
  | "PAID_ACTION_BLOCKED"
  | "UNSUPPORTED"
  | "BROWSER_UNAVAILABLE"
  | "ERROR";

/**
 * Why human help is needed — maps onto the escalation engine's reasons.
 * The agent NEVER bypasses CAPTCHA / OTP / 2FA / identity checks.
 */
export type HumanReason = "CAPTCHA_REQUIRED" | "OTP_REQUIRED" | "TWO_FACTOR_REQUIRED" | "IDENTITY_VERIFICATION_REQUIRED" | "PAYMENT_APPROVAL_REQUIRED";

export interface FlowOutcome {
  status: FlowStatus;
  /** Human-readable evidence (never secrets). */
  note: string;
  /** Set for NEEDS_HUMAN — the precise thing for the operator to do. */
  humanReason?: HumanReason;
  /** Evidence screenshot path (relative to the data dir), when captured. */
  screenshot?: string | null;
  /** Extra structured detail for callers (JSON-safe). */
  detail?: Record<string, unknown>;
}

export interface NavOutcome {
  ok: boolean;
  finalUrl: string;
  status: number | null;
  error?: string;
}

/**
 * A single tab. All methods are resilient: selector candidates are tried in
 * order and failures return false/null (flows then classify honestly with
 * screenshots instead of crashing).
 */
export interface PageHandle {
  goto(url: string, opts?: { timeoutMs?: number; waitUntil?: "load" | "domcontentloaded" | "networkidle" }): Promise<NavOutcome>;
  /** Full HTML of the current DOM (post-JavaScript). */
  content(): Promise<string>;
  /** Visible text of the page (tags stripped). */
  text(): Promise<string>;
  currentUrl(): string;
  title(): Promise<string>;
  /** Fill the first input matching any selector candidate. */
  fill(selectors: string[], value: string): Promise<boolean>;
  /** Click the first element whose visible text matches any pattern. */
  clickText(patterns: RegExp[], opts?: { timeoutMs?: number }): Promise<boolean>;
  /** Click the first element matching any CSS selector candidate. */
  click(selectors: string[]): Promise<boolean>;
  /** First visible-text pattern present on the page (null when none). */
  findText(patterns: RegExp[], timeoutMs?: number): Promise<RegExp | null>;
  /** Count elements matching any selector candidate (max across candidates). */
  count(selectors: string[]): Promise<number>;
  /** Capture an evidence screenshot; returns its path or null. */
  screenshot(label: string): Promise<string | null>;
  /** Wait for the page to settle (network idle + a short settle delay). */
  settle(timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

export interface BrowserContextHandle {
  newPage(): Promise<PageHandle>;
  close(): Promise<void>;
}

export interface BrowserDriver {
  /** "playwright" or a diagnostic name. */
  readonly name: string;
  /** Honest availability — Playwright missing/broken is reported, never faked. */
  available(): Promise<{ ok: boolean; reason: string }>;
  /**
   * Open a PERSISTENT context for a platform profile (cookies/localStorage
   * survive restarts — one successful human login keeps working).
   */
  open(profile: string, opts?: { headless?: boolean }): Promise<BrowserContextHandle>;
}

/** Credential pair resolved from the vault (decrypted in-process only). */
export interface LoginCredential {
  credentialId: string;
  username: string;
  password: string;
}

/** How a platform's login/join/submit flows are driven. */
export interface PlatformProfile {
  platform: string;
  /** Home URL used to detect the signed-out state. */
  loginUrl: string;
  /** URL that only loads when signed in (redirects to login otherwise). */
  loggedInUrl: string;
  /** Signed-out markers (any match ⇒ not logged in). */
  signedOutText: RegExp[];
  /** Run the full sign-in flow with the operator's own credentials. */
  login(page: PageHandle, credential: LoginCredential): Promise<FlowOutcome>;
  /** Check whether the persistent session is currently signed in. */
  checkSession(page: PageHandle): Promise<FlowOutcome>;
}

/** Renderer consulted by discovery for JavaScript-rendered sources. */
export interface PageRenderer {
  readonly name: string;
  available(): Promise<{ ok: boolean; reason: string }>;
  /** Render a URL and return its HTML after JavaScript executed. */
  render(url: string, opts?: { timeoutMs?: number; settleMs?: number }): Promise<{ ok: boolean; html: string; finalUrl: string; status: number | null; error?: string }>;
  /** Which profile a host renders under (null ⇒ no authenticated render). */
  profileForHost(host: string): string | null;
}
