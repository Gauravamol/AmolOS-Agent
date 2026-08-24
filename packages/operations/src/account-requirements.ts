/**
 * Account Requirement Intelligence (Phase 5 addendum §13, §14, §18).
 *
 * Determines whether a task requires an existing platform account, a new
 * signup, OAuth handshake, email/phone verification, payment verification,
 * or identity verification. Account creation is gated behind explicit
 * operator authorization — the agent never creates accounts to evade
 * platform restrictions, anti-abuse controls, or monetization rules.
 *
 * When a checkpoint (CAPTCHA / OTP / 2FA / identity verification) is hit,
 * the engine raises HUMAN_ACTION_REQUIRED at the exact checkpoint and
 * persists the workflow state so the agent can resume later.
 */

import type { TaskCapability } from "./task-intelligence.js";

export type AccountRequirementEvidence = "OBSERVED" | "INFERRED" | "UNKNOWN";

export interface AccountRequirementResult {
  accountNeeded: boolean;
  accountExists: boolean | null;
  loginRequired: boolean;
  signupRequired: boolean;
  emailRequired: boolean;
  phoneRequired: boolean;
  verificationRequired: boolean;
  paymentRequired: boolean;
  identityVerificationRequired: boolean;
  humanActionRequired: boolean;
  humanActionReason: string | null;
  /** The platform the account is required on (e.g. "youtube"). */
  platform: string | null;
  /** Why each determination was made. */
  evidence: Array<{ field: string; tag: AccountRequirementEvidence; reason: string }>;
  /** Checkpoints the agent must NOT bypass (CAPTCHA, OTP, 2FA, payment, identity). */
  nonBypassableCheckpoints: AccountCheckpoint[];
}

export type AccountCheckpoint =
  | "CAPTCHA"
  | "OTP"
  | "TWO_FACTOR_AUTH"
  | "IDENTITY_VERIFICATION"
  | "PAYMENT_VERIFICATION"
  | "ANTI_ABUSE_CONTROL"
  | "PLATFORM_SECURITY_CHECK";

export interface AccountRequirementInput {
  /** The platform list from the campaign. */
  platforms: string[];
  /** Required capabilities from TaskRequirementCompiler. */
  requiredCapabilities: TaskCapability[];
  /** OAuth connections the operator has already authorized (provider → status). */
  connectedAccounts?: Array<{ provider: string; status: string }>;
  /** Raw campaign text — used for evidence extraction. */
  campaignText?: string;
}

/**
 * AccountRequirementAnalyzer.
 *
 * Deterministic — never invents a requirement that the campaign text or
 * capability list doesn't actually support.
 */
export class AccountRequirementAnalyzer {
  analyze(input: AccountRequirementInput): AccountRequirementResult {
    const evidence: AccountRequirementResult["evidence"] = [];
    const checkpoints: AccountCheckpoint[] = [];

    // accountNeeded: any publishing/signup/login capability → true.
    const publishingCaps = ["YOUTUBE_UPLOAD", "INSTAGRAM_PUBLISH", "WHOP_SUBMIT", "ACCOUNT_LOGIN", "ACCOUNT_SIGNUP", "OAUTH_HANDSHAKE"];
    const accountNeeded = input.requiredCapabilities.some((c) => publishingCaps.includes(c));
    evidence.push({
      field: "accountNeeded",
      tag: accountNeeded ? "OBSERVED" : "UNKNOWN",
      reason: accountNeeded ? "publishing/account capability required" : "no publishing/account capability required",
    });

    // Determine platform.
    const platform = input.platforms.length === 1 ? input.platforms[0]! : input.platforms[0] ?? null;
    evidence.push({
      field: "platform",
      tag: platform ? "OBSERVED" : "UNKNOWN",
      reason: platform ? `single platform declared: ${platform}` : "no platform declared",
    });

    // accountExists: check connectedAccounts for a matching provider.
    const matching = input.connectedAccounts?.find((a) => a.provider === platform);
    const accountExists = matching ? matching.status === "CONNECTED" : null;
    evidence.push({
      field: "accountExists",
      tag: matching ? "OBSERVED" : "UNKNOWN",
      reason: matching ? `oauth_connections row found with status=${matching.status}` : "no oauth_connections row for this platform",
    });

    // loginRequired vs signupRequired.
    const signupRequired = input.requiredCapabilities.includes("ACCOUNT_SIGNUP") || /\b(sign up|signup|register|new account|create.*account)\b/i.test(input.campaignText ?? "");
    const loginRequired = !signupRequired && (input.requiredCapabilities.includes("ACCOUNT_LOGIN") || accountNeeded);
    evidence.push({
      field: "signupRequired",
      tag: signupRequired ? "OBSERVED" : "INFERRED",
      reason: signupRequired ? "explicit signup capability or 'sign up' language in campaign" : "no explicit signup signal",
    });
    evidence.push({
      field: "loginRequired",
      tag: loginRequired ? "INFERRED" : "UNKNOWN",
      reason: loginRequired ? "publishing requires an authenticated account" : "no login requirement",
    });

    // emailRequired: signup almost always requires email; login usually does.
    const emailRequired = signupRequired || (loginRequired && !matching);
    evidence.push({
      field: "emailRequired",
      tag: emailRequired ? "INFERRED" : "UNKNOWN",
      reason: emailRequired ? "login/signup typically requires email verification" : "no email requirement",
    });

    // phoneRequired: detect explicit "phone" / "SMS" language.
    const phoneRequired = /\b(phone|sms|text verification|mobile verification)\b/i.test(input.campaignText ?? "");
    if (phoneRequired) checkpoints.push("OTP");

    // verificationRequired: any explicit verification language.
    const verificationRequired = /\b(verif(y|ication)|otp|2fa|two[- ]factor|captcha|identity)\b/i.test(input.campaignText ?? "");
    if (verificationRequired) {
      if (/\b(captcha)\b/i.test(input.campaignText ?? "")) checkpoints.push("CAPTCHA");
      if (/\b(otp|sms)\b/i.test(input.campaignText ?? "")) checkpoints.push("OTP");
      if (/\b(2fa|two[- ]factor)\b/i.test(input.campaignText ?? "")) checkpoints.push("TWO_FACTOR_AUTH");
      if (/\b(identity)\b/i.test(input.campaignText ?? "")) checkpoints.push("IDENTITY_VERIFICATION");
    }

    // paymentRequired: explicit "payment"/"billing"/"credit card".
    const paymentRequired = /\b(payment|billing|credit card|debit card|paid account|subscription)\b/i.test(input.campaignText ?? "");
    if (paymentRequired) checkpoints.push("PAYMENT_VERIFICATION");

    // identityVerificationRequired.
    const identityVerificationRequired = /\b(identity verification|kyc|id verification|government id|passport)\b/i.test(input.campaignText ?? "");
    if (identityVerificationRequired) checkpoints.push("IDENTITY_VERIFICATION");

    // humanActionRequired: any checkpoint hit OR signup requires human verification.
    const humanActionRequired = checkpoints.length > 0 || (signupRequired && !matching);
    const humanActionReason = checkpoints.length > 0
      ? `Account workflow pauses at checkpoint(s): ${checkpoints.join(", ")} — operator must complete verification to resume at ACCOUNT_VERIFICATION.`
      : signupRequired && !matching
        ? `New ${platform ?? "platform"} account signup required — operator must authorize account creation and complete any platform-imposed verification.`
        : null;

    return {
      accountNeeded,
      accountExists,
      loginRequired,
      signupRequired,
      emailRequired,
      phoneRequired,
      verificationRequired,
      paymentRequired,
      identityVerificationRequired,
      humanActionRequired,
      humanActionReason,
      platform,
      evidence,
      nonBypassableCheckpoints: [...new Set(checkpoints)],
    };
  }
}

/**
 * AccountCreationSafety: never bypass CAPTCHA, OTP, 2FA, identity verification,
 * payment verification, anti-abuse controls, or platform security.
 *
 * The agent NEVER uses account creation to evade bans, limits, monetization
 * restrictions, platform enforcement, or campaign eligibility restrictions.
 */
export class AccountCreationSafety {
  /**
   * Returns true if the requested account creation is permitted under
   * safety rules: there's a legitimate campaign requirement, no prior
   * account exists, and the operator has explicitly authorized.
   */
  canCreateAccount(input: {
    legitimateRequirement: boolean;
    accountAlreadyExists: boolean;
    operatorAuthorized: boolean;
    evasionDetected: boolean;
  }): { allowed: boolean; reason: string } {
    if (input.evasionDetected) {
      return { allowed: false, reason: "Refused: account creation would be used to evade a ban/limit/monetization restriction." };
    }
    if (!input.legitimateRequirement) {
      return { allowed: false, reason: "No legitimate campaign requirement for a new account." };
    }
    if (input.accountAlreadyExists) {
      return { allowed: false, reason: "An authorized account already exists — reuse it." };
    }
    if (!input.operatorAuthorized) {
      return { allowed: false, reason: "Operator has not authorized new-account creation for this platform." };
    }
    return { allowed: true, reason: "Account creation permitted — operator authorized, no evasion detected." };
  }
}
