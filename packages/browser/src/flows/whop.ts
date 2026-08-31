/**
 * Whop browser flows (Phase 10) — the operator's OWN Whop account, driven
 * through a real browser with a persistent profile.
 *
 * Honesty contract (verified against the live site's behavior class):
 *   - login uses the account's email + password ONLY through the real form;
 *     CAPTCHA / email code / 2FA / identity checks are NEVER bypassed — the
 *     flow stops and asks the operator to complete the challenge ONCE
 *     (locally `npm run login:whop` opens the same profile), after which the
 *     session persists.
 *   - join NEVER pays: a non-zero checkout raises PAID_ACTION_BLOCKED and a
 *     payment-approval checkpoint. Only free joins complete automatically.
 *   - when the page's shape changes (site redesign), the flow reports
 *     SELECTOR_DRIFT with a screenshot instead of guessing.
 */
import type { FlowOutcome, LoginCredential, PageHandle, PlatformProfile } from "../types.js";

// ---- marker vocabularies (resilient candidates, tried in order) ----

const CAPTCHA_PATTERNS: RegExp[] = [
  /verify (that )?you are human/i,
  /just a moment/i,
  /checking your browser/i,
  /attention required/i,
  /security check/i,
  /complete the (captcha|challenge)/i,
];

const OTP_PATTERNS: RegExp[] = [
  /enter (the )?(code|otp)/i,
  /verification code/i,
  /one[- ]time (code|password)/i,
  /check your email/i,
  /code we (sent|emailed)/i,
  /\b6[- ]digit\b/i,
];

const MFA_PATTERNS: RegExp[] = [
  /two[- ]factor/i,
  /authenticator (app|code)/i,
  /2fa\b/i,
  /confirm it'?s you/i,
];

const INVALID_CREDENTIAL_PATTERNS: RegExp[] = [
  /incorrect (password|email|credentials)/i,
  /wrong (password|email)/i,
  /invalid (password|email|credentials)/i,
  /password is incorrect/i,
  /no account (found|exists)/i,
];

const LOGGED_IN_MARKERS: RegExp[] = [
  /your dashboard/i,
  /log ?out/i,
  /account settings/i,
  /signed in as/i,
];

const SIGNED_OUT_MARKERS: RegExp[] = [
  /\blog ?in\b/i,
  /\bsign ?up\b/i,
  /continue with (google|apple|email)/i,
];

const EMAIL_INPUT_SELECTORS = [
  'input[type="email"]',
  'input[name="email"]',
  'input[name="username"]',
  'input[autocomplete="email"]',
  'input[placeholder*="mail" i]',
];

const PASSWORD_INPUT_SELECTORS = [
  'input[type="password"]',
  'input[name="password"]',
  'input[autocomplete="current-password"]',
];

const CONTINUE_BUTTON_PATTERNS: RegExp[] = [/continue with email/i, /continue/i, /^next$/i, /^log ?in$/i, /^sign ?in$/i];

const JOIN_BUTTON_PATTERNS: RegExp[] = [
  /get (access|started|your)/i,
  /^join\b/i,
  /^purchase\b/i,
  /^claim\b/i,
  /^checkout\b/i,
  /^get access$/i,
];

const ALREADY_MEMBER_PATTERNS: RegExp[] = [
  /already (a member|have access|joined)/i,
  /go to (your|the) (dashboard|community|project)/i,
  /you have (access|membership)/i,
];

const CHECKOUT_CONFIRM_PATTERNS: RegExp[] = [
  /complete (the )?(purchase|order|checkout)/i,
  /^(confirm|place order|pay)\b/i,
  /^checkout\b/i,
];

const JOINED_SUCCESS_PATTERNS: RegExp[] = [
  /you'?re in/i,
  /successfully (joined|purchased|claimed)/i,
  /access (granted|granted!)/i,
  /welcome (to|aboard)/i,
  /enjoy (your|the)/i,
];

const SUBMIT_LINK_PATTERNS: RegExp[] = [
  /submit (your )?(entry|submission|proof|link|content|video)?/i,
  /\bsubmission\b/i,
  /post (your|the|a) (link|video|content|submission|proof)/i,
  /upload (your )?(proof|video|content|submission)/i,
];

const PAID_PRICE_PATTERN = /\$\s*[1-9][\d.,]*/;
const FREE_PRICE_PATTERN = /(\$\s*0(\.00)?|\bfree\b)/i;

/** Classify the current page for challenges / credential failures. */
async function detectChallenge(page: PageHandle): Promise<FlowOutcome | null> {
  const captcha = await page.findText(CAPTCHA_PATTERNS, 1_500);
  if (captcha) {
    return {
      status: "NEEDS_HUMAN",
      note: `Security challenge detected (${captcha.source}) — never bypassed automatically.`,
      humanReason: "CAPTCHA_REQUIRED",
      screenshot: await page.screenshot("whop-captcha"),
    };
  }
  const otp = await page.findText(OTP_PATTERNS, 800);
  if (otp) {
    return {
      status: "NEEDS_HUMAN",
      note: `Email login code required (${otp.source}) — Whop's standard sign-in step.`,
      humanReason: "OTP_REQUIRED",
      screenshot: await page.screenshot("whop-otp"),
    };
  }
  const mfa = await page.findText(MFA_PATTERNS, 800);
  if (mfa) {
    return {
      status: "NEEDS_HUMAN",
      note: `Second-factor authentication required (${mfa.source}).`,
      humanReason: "TWO_FACTOR_REQUIRED",
      screenshot: await page.screenshot("whop-mfa"),
    };
  }
  const invalid = await page.findText(INVALID_CREDENTIAL_PATTERNS, 800);
  if (invalid) {
    return {
      status: "INVALID_CREDENTIALS",
      note: `Whop rejected the credentials (${invalid.source}) — check the email/password stored in the vault (replace them on the Credentials page).`,
      screenshot: await page.screenshot("whop-invalid-credentials"),
    };
  }
  return null;
}

async function isSignedIn(page: PageHandle): Promise<boolean> {
  const loggedIn = await page.findText(LOGGED_IN_MARKERS, 1_200);
  if (loggedIn) return true;
  const signedOut = await page.findText(SIGNED_OUT_MARKERS, 400);
  return !signedOut && !/\/(login|signin|signup|auth)/i.test(page.currentUrl());
}

/** True when the browser STAYED on the dashboard route — the deterministic
 * signed-in signal. Whop redirects signed-out visitors away from /dashboard
 * (to /login or to the home page with a ?next=… parameter), so ANY landing
 * off the dashboard route means "not signed in" (live-verified 2026-09-01). */
function stayedOnDashboard(page: PageHandle, loggedInUrl: string): boolean {
  try {
    const wanted = new URL(loggedInUrl).pathname.replace(/\/$/, "");
    const landed = new URL(page.currentUrl()).pathname.replace(/\/$/, "");
    return wanted === "" || landed === wanted || landed.startsWith(`${wanted}/`);
  } catch {
    return false;
  }
}

/** Whop platform profile — one object, all flows. */
export const whopProfile: PlatformProfile = {
  platform: "whop",
  loginUrl: "https://whop.com/login",
  loggedInUrl: "https://whop.com/dashboard",
  signedOutText: SIGNED_OUT_MARKERS,

  async checkSession(page: PageHandle): Promise<FlowOutcome> {
    const nav = await page.goto(this.loggedInUrl, { waitUntil: "domcontentloaded" });
    if (!nav.ok && !nav.finalUrl) {
      return { status: "ERROR", note: `Could not open ${this.loggedInUrl}: ${nav.error ?? `HTTP ${nav.status}`}` };
    }
    await page.settle(6_000);
    const challenge = await detectChallenge(page);
    if (challenge) return challenge;
    // Deterministic signed-out signal: Whop moves signed-out visitors OFF
    // the dashboard route (to /login, or to home with ?next=…). Only a
    // browser that STAYED on the dashboard can be signed in.
    if (!stayedOnDashboard(page, this.loggedInUrl)) {
      return {
        status: "NOT_LOGGED_IN",
        note: `Redirected away from ${this.loggedInUrl} to ${page.currentUrl()} — the persistent Whop session is signed out.`,
      };
    }
    if (await isSignedIn(page)) {
      return { status: "OK", note: `Signed in (${page.currentUrl()}).` };
    }
    return { status: "NOT_LOGGED_IN", note: "Landed on the dashboard route but no signed-in markers were found." };
  },

  async login(page: PageHandle, credential: LoginCredential): Promise<FlowOutcome> {
    // 0. Already signed in? (session from a previous login / manual window)
    const session = await this.checkSession(page);
    if (session.status === "OK") return { ...session, note: `Already signed in — ${session.note}` };

    // 1. Open the login page.
    const nav = await page.goto(this.loginUrl, { waitUntil: "domcontentloaded" });
    if (!nav.ok && !nav.finalUrl) {
      return { status: "ERROR", note: `Could not open ${this.loginUrl}: ${nav.error ?? `HTTP ${nav.status}`}` };
    }
    await page.settle(8_000);
    let challenge = await detectChallenge(page);
    if (challenge) return challenge;

    // 2. Some layouts show social buttons first — expand the email path.
    await page.clickText([/continue with email/i, /use email/i, /sign ?up with email/i], { timeoutMs: 1_500 });

    // 3. Email.
    const emailFilled = await page.fill(EMAIL_INPUT_SELECTORS, credential.username);
    if (!emailFilled) {
      // Whop may already be past email (password-first layout).
      const hasPassword = (await page.count(PASSWORD_INPUT_SELECTORS)) > 0;
      if (!hasPassword) {
        return {
          status: "SELECTOR_DRIFT",
          note: "No email input found on the Whop login page — the page layout likely changed (screenshot saved). Complete the login once via `npm run login:whop` and the session will persist.",
          screenshot: await page.screenshot("whop-login-no-email-field"),
        };
      }
    } else {
      await page.clickText(CONTINUE_BUTTON_PATTERNS, { timeoutMs: 3_000 });
      await page.settle(6_000);
      challenge = await detectChallenge(page);
      if (challenge) return challenge;
    }

    // 4. Password.
    const passwordFilled = await page.fill(PASSWORD_INPUT_SELECTORS, credential.password);
    if (!passwordFilled) {
      const otp = await detectChallenge(page);
      if (otp) return otp;
      return {
        status: "NEEDS_HUMAN",
        note: "Whop did not show a password field (code-based login or layout change). Whop accounts sometimes use an emailed code instead of a password.",
        humanReason: "OTP_REQUIRED",
        screenshot: await page.screenshot("whop-no-password-field"),
      };
    }
    await page.clickText([...CONTINUE_BUTTON_PATTERNS, /^submit$/i], { timeoutMs: 3_000 });
    await page.settle(8_000);
    challenge = await detectChallenge(page);
    if (challenge) return challenge;

    // 5. Verify the result on the dashboard route.
    const after = await this.checkSession(page);
    if (after.status === "OK") {
      return { status: "OK", note: `Logged into Whop with the operator's account (${after.note})`, detail: { finalUrl: page.currentUrl() } };
    }
    const invalid = await page.findText(INVALID_CREDENTIAL_PATTERNS, 1_500);
    if (invalid) {
      return {
        status: "INVALID_CREDENTIALS",
        note: `Whop rejected the email/password (${invalid.source}) — replace the credential in the vault.`,
        screenshot: await page.screenshot("whop-login-rejected"),
      };
    }
    return {
      status: "SELECTOR_DRIFT",
      note: `Login submitted but the signed-in state could not be confirmed (${after.note}); screenshot saved — verify once via \`npm run login:whop\`.`,
      screenshot: await page.screenshot("whop-login-unconfirmed"),
    };
  },
};

// ---- join / submit flows (campaign actions on whop.com) ----

export interface JoinFlowInput {
  campaignUrl: string;
  campaignName: string;
}

/**
 * Join a Whop campaign/product page with the operator's logged-in session.
 * FREE joins complete automatically; PAID checkouts stop for approval.
 */
export async function whopJoin(page: PageHandle, input: JoinFlowInput): Promise<FlowOutcome> {
  const nav = await page.goto(input.campaignUrl, { waitUntil: "domcontentloaded" });
  if (!nav.ok && !nav.finalUrl) {
    return { status: "ERROR", note: `Could not open the campaign page: ${nav.error ?? `HTTP ${nav.status}`}` };
  }
  await page.settle(10_000);
  const challenge = await detectChallenge(page);
  if (challenge) return { ...challenge, note: `${challenge.note} (while opening the campaign page)` };

  const already = await page.findText(ALREADY_MEMBER_PATTERNS, 1_500);
  if (already) {
    return { status: "ALREADY_DONE", note: `Already a member of "${input.campaignName}" (${already.source}).` };
  }

  const joined = await page.clickText(JOIN_BUTTON_PATTERNS, { timeoutMs: 4_000 });
  if (!joined) {
    return {
      status: "SELECTOR_DRIFT",
      note: `No join/checkout button found on the campaign page for "${input.campaignName}" — the layout may have changed or access is granted outside Whop (screenshot saved).`,
      screenshot: await page.screenshot("whop-join-no-button"),
    };
  }
  await page.settle(8_000);
  const checkoutChallenge = await detectChallenge(page);
  if (checkoutChallenge) return checkoutChallenge;

  // Price safety: only FREE joins proceed automatically.
  const checkoutText = await page.text();
  if (PAID_PRICE_PATTERN.test(checkoutText)) {
    return {
      status: "PAID_ACTION_BLOCKED",
      note: `The checkout for "${input.campaignName}" shows a paid price — the agent NEVER pays automatically. Approve the payment yourself if this campaign is worth it (payment-approval checkpoint raised).`,
      humanReason: "PAYMENT_APPROVAL_REQUIRED",
      detail: { priceHint: (PAID_PRICE_PATTERN.exec(checkoutText) ?? [null])[0] },
      screenshot: await page.screenshot("whop-join-paid-checkout"),
    };
  }
  if (!FREE_PRICE_PATTERN.test(checkoutText)) {
    // Unknown price state — do not click confirm blindly.
    return {
      status: "NEEDS_HUMAN",
      note: `The checkout state for "${input.campaignName}" could not be classified as free or paid (screenshot saved) — a human should confirm it once.`,
      humanReason: "PAYMENT_APPROVAL_REQUIRED",
      screenshot: await page.screenshot("whop-join-unknown-checkout"),
    };
  }

  const confirmed = await page.clickText(CHECKOUT_CONFIRM_PATTERNS, { timeoutMs: 4_000 });
  if (confirmed) {
    await page.settle(8_000);
    const postChallenge = await detectChallenge(page);
    if (postChallenge) return postChallenge;
    const success = await page.findText(JOINED_SUCCESS_PATTERNS, 6_000);
    const memberNow = await page.findText(ALREADY_MEMBER_PATTERNS, 2_000);
    if (success || memberNow) {
      return {
        status: "OK",
        note: `Joined "${input.campaignName}" on Whop with the operator's account (${(success ?? memberNow)!.source}).`,
        screenshot: await page.screenshot("whop-joined"),
      };
    }
  }
  return {
    status: "SELECTOR_DRIFT",
    note: `Free checkout for "${input.campaignName}" was submitted but membership could not be confirmed (screenshot saved) — verify once in the login window.`,
    screenshot: await page.screenshot("whop-join-unconfirmed"),
  };
}

export interface SubmitFlowInput {
  campaignUrl: string;
  campaignName: string;
  /** Proof lines (published post URLs) to attach. */
  proofLines: string[];
}

/**
 * Attempt proof submission on the campaign page. Whop campaign pages do not
 * expose a public submission API; when the page itself offers a submission
 * affordance the flow uses it, otherwise the outcome is honestly UNSUPPORTED
 * (the manual-assisted package from the submission pipeline remains).
 */
export async function whopSubmitProof(page: PageHandle, input: SubmitFlowInput): Promise<FlowOutcome> {
  const nav = await page.goto(input.campaignUrl, { waitUntil: "domcontentloaded" });
  if (!nav.ok && !nav.finalUrl) {
    return { status: "ERROR", note: `Could not open the campaign page: ${nav.error ?? `HTTP ${nav.status}`}` };
  }
  await page.settle(10_000);
  const challenge = await detectChallenge(page);
  if (challenge) return { ...challenge, note: `${challenge.note} (while opening the campaign page)` };

  const affordance = await page.findText(SUBMIT_LINK_PATTERNS, 2_500);
  if (!affordance) {
    return {
      status: "UNSUPPORTED",
      note: `No submission form/link found on the campaign page for "${input.campaignName}" — the campaign's proof process happens outside the page (Discord/email/etc.). The prepared submission package with all proof URLs is ready for the manual step.`,
      screenshot: await page.screenshot("whop-submit-no-affordance"),
    };
  }

  const opened = await page.clickText(SUBMIT_LINK_PATTERNS, { timeoutMs: 3_000 });
  if (opened) {
    await page.settle(6_000);
    const submitChallenge = await detectChallenge(page);
    if (submitChallenge) return submitChallenge;
    const proofText = input.proofLines.join("\n");
    const filled =
      (await page.fill(
        ['textarea', 'input[type="url"]', 'input[placeholder*="link" i]', 'input[placeholder*="url" i]', 'div[contenteditable="true"]'],
        proofText,
      )) ||
      (await page.fill(['textarea', 'input[type="text"]', 'input[type="url"]'], input.proofLines[0] ?? ""));
    if (!filled) {
      return {
        status: "SELECTOR_DRIFT",
        note: `A submission affordance exists for "${input.campaignName}" but no input field matched (screenshot saved) — submit the prepared proof once via the login window.`,
        screenshot: await page.screenshot("whop-submit-no-field"),
      };
    }
    const submitted = await page.clickText([/^submit\b/i, /send (submission|entry|proof)/i, /^post\b/i, /^share\b/i], { timeoutMs: 3_000 });
    if (submitted) {
      await page.settle(6_000);
      const postChallenge = await detectChallenge(page);
      if (postChallenge) return postChallenge;
      return {
        status: "OK",
        note: `Proof submitted on the campaign page for "${input.campaignName}" (${input.proofLines.length} link(s) attached).`,
        screenshot: await page.screenshot("whop-submitted"),
      };
    }
    return {
      status: "SELECTOR_DRIFT",
      note: `Proof fields were filled for "${input.campaignName}" but no submit button matched (screenshot saved) — finish the submission once via the login window.`,
      screenshot: await page.screenshot("whop-submit-no-button"),
    };
  }
  return {
    status: "SELECTOR_DRIFT",
    note: `A submission link text was present for "${input.campaignName}" but could not be clicked (screenshot saved).`,
    screenshot: await page.screenshot("whop-submit-unclickable"),
  };
}
