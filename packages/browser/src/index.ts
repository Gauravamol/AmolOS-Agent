/**
 * @amolos/browser — the REAL browser automation layer (Phase 10).
 *
 * Lets the agent act as the operator on platforms that have no usable public
 * API (Whop), using the operator's OWN account:
 *   - persistent per-platform browser profiles (one login keeps working),
 *   - honest outcomes only (LOGGED_IN / NEEDS_HUMAN / INVALID_CREDENTIALS /
 *     SELECTOR_DRIFT / BROWSER_UNAVAILABLE — never fabricated),
 *   - CAPTCHA/OTP/2FA are NEVER bypassed: one-time human checkpoints instead,
 *   - paid actions are NEVER automatic: payment-approval checkpoints.
 */
export type {
  FlowOutcome,
  FlowStatus,
  HumanReason,
  LoginCredential,
  NavOutcome,
  PageHandle,
  BrowserContextHandle,
  BrowserDriver,
  PlatformProfile,
  PageRenderer,
} from "./types.js";
export { PlaywrightDriver, profileDir, browserDataDir, probeChromiumInstalled, assertNavigable } from "./playwright-driver.js";
export { whopProfile, whopJoin, whopSubmitProof } from "./flows/whop.js";
export { BrowserSessionManager } from "./session-manager.js";
export { BrowserPageRenderer } from "./renderer.js";
export { BrowserWhopSubmissionProvider } from "./submission-provider.js";
