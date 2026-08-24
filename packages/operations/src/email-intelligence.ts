/**
 * Email Intelligence (Phase 5 addendum §15, §16).
 *
 * Classifies campaign-relevant emails and associates them with the correct
 * campaign/account. The agent only reads campaign-relevant emails — it
 * never exposes unnecessary email content, never sends spam, and never
 * blindly creates new email identities to evade platform restrictions.
 *
 * New email identity provisioning is gated behind explicit operator
 * authorization. The agent evaluates whether a new email is genuinely
 * required and refuses to provision identities that would be used for
 * ban/limit/monetization evasion.
 */

export type EmailClass =
  | "CAMPAIGN_INVITATION"
  | "VERIFICATION"
  | "DEADLINE_REMINDER"
  | "SUBMISSION_CONFIRMATION"
  | "PLATFORM_NOTIFICATION"
  | "ACCOUNT_NOTIFICATION"
  | "PAYMENT_CONFIRMATION"
  | "UNRELATED"
  | "UNKNOWN";

export interface ClassifiedEmail {
  messageId: string;
  subject: string;
  receivedAt: string;
  snippet: string;
  classification: EmailClass;
  /** Associated campaign id (if any). */
  campaignId: string | null;
  /** Associated platform account (if any). */
  accountProvider: string | null;
  /** Confidence 0..100. */
  confidence: number;
  /** Why this classification was chosen. */
  reasoning: string;
  /** Extracted action items (e.g. "click verification link"). */
  actionItems: string[];
  /** Whether the email contains a verification link/code. */
  containsVerificationCode: boolean;
}

export interface EmailIntelligenceInput {
  /** The fetched emails. */
  emails: Array<{ messageId: string; subject: string; receivedAt: string; snippet: string }>;
  /** The currently-tracked campaigns (id → name + keywords). */
  campaigns: Array<{ id: string; name: string; keywords: string[] }>;
  /** The currently-connected platform accounts. */
  accounts: Array<{ provider: string; accountName?: string }>;
}

const CAMPAIGN_KEYWORD_PATTERNS: Array<{ class: EmailClass; pattern: RegExp }> = [
  { class: "CAMPAIGN_INVITATION", pattern: /\b(invitation|invited|you['']?re invited|join our campaign|campaign invite|sponsored opportunity)\b/i },
  { class: "VERIFICATION", pattern: /\b(verification|verify your|confirm your|verify code|otp|one[- ]time password|verification link)\b/i },
  { class: "DEADLINE_REMINDER", pattern: /\b(deadline|due date|last (chance|day|call)|expires?|final reminder|24 hours|48 hours)\b/i },
  { class: "SUBMISSION_CONFIRMATION", pattern: /\b(submission received|submitted|proof received|received your submission|thank you for submitting)\b/i },
  { class: "PLATFORM_NOTIFICATION", pattern: /\b(youtube|instagram|meta|tiktok|whop)\b.{0,40}\b(notification|policy|update|community guidelines|strike|warning)\b/i },
  { class: "ACCOUNT_NOTIFICATION", pattern: /\b(account|login|sign[- ]in|security alert|password|2fa|two[- ]factor|new device|suspicious activity)\b/i },
  { class: "PAYMENT_CONFIRMATION", pattern: /\b(payment|paid|invoice|receipt|charged|payout|earnings|balance|withdrawal)\b/i },
];

/**
 * EmailIntelligenceEngine.
 *
 * Pure + deterministic. No external calls. The engine never exposes full
 * email bodies — only the subject + a small snippet is needed for
 * classification. The classifier surfaces action items rather than the
 * underlying content so the operator can act on what's important.
 */
export class EmailIntelligenceEngine {
  classify(input: EmailIntelligenceInput): ClassifiedEmail[] {
    const out: ClassifiedEmail[] = [];
    for (const email of input.emails) {
      const subjectLower = email.subject.toLowerCase();
      const snippetLower = email.snippet.toLowerCase();
      const combined = `${subjectLower} ${snippetLower}`;

      // Match the first applicable pattern (priority order).
      let classification: EmailClass = "UNKNOWN";
      let reasoning = "No pattern matched — classified as UNKNOWN.";
      for (const p of CAMPAIGN_KEYWORD_PATTERNS) {
        if (p.pattern.test(combined)) {
          classification = p.class;
          reasoning = `Matched pattern "${p.class}" with regex /${p.pattern.source}/.`;
          break;
        }
      }

      // An email that matches no pattern AND has no campaign/account
      // association is unrelated to agent operations.
      if (classification === "UNKNOWN") {
        const hasCampaignAssociation = input.campaigns.some(
          (c) => combined.includes(c.name.toLowerCase()) || c.keywords.some((k) => combined.includes(k.toLowerCase())),
        );
        const hasAccountAssociation = input.accounts.some(
          (a) => combined.includes(a.provider.toLowerCase()) || (a.accountName ? combined.includes(a.accountName.toLowerCase()) : false),
        );
        if (!hasCampaignAssociation && !hasAccountAssociation) {
          classification = "UNRELATED";
          reasoning = "No pattern matched and no campaign/account association — classified as UNRELATED (not agent-relevant).";
        }
      }

      // Associate with a campaign by name/keyword in the subject.
      let campaignId: string | null = null;
      let bestMatchScore = 0;
      for (const c of input.campaigns) {
        const text = `${c.name} ${c.keywords.join(" ")}`.toLowerCase();
        const overlap = c.keywords.filter((k) => combined.includes(k.toLowerCase())).length + (combined.includes(c.name.toLowerCase()) ? 1 : 0);
        if (overlap > bestMatchScore) {
          bestMatchScore = overlap;
          campaignId = c.id;
        }
      }
      if (campaignId) reasoning += ` Associated with campaign ${campaignId} (keyword overlap ${bestMatchScore}).`;

      // Associate with an account by provider name.
      let accountProvider: string | null = null;
      for (const a of input.accounts) {
        if (combined.includes(a.provider.toLowerCase())) {
          accountProvider = a.provider;
          break;
        }
        if (a.accountName && combined.includes(a.accountName.toLowerCase())) {
          accountProvider = a.provider;
          break;
        }
      }

      // Action items + verification code.
      const actionItems: string[] = [];
      const containsVerificationCode = /\b(code|otp|link|verify|confirmation)\b/i.test(combined);
      if (classification === "VERIFICATION" || containsVerificationCode) actionItems.push("Complete verification (do not bypass OTP/CAPTCHA).");
      if (classification === "DEADLINE_REMINDER") actionItems.push("Confirm campaign deadline; notify operator.");
      if (classification === "SUBMISSION_CONFIRMATION") actionItems.push("Record submission confirmation in the audit log.");
      if (classification === "PAYMENT_CONFIRMATION") actionItems.push("Confirm payment never auto-spent; surface to operator.");
      if (classification === "PLATFORM_NOTIFICATION" && /\b(strike|warning|policy)\b/i.test(combined)) {
        actionItems.push("Surface platform policy notification — do not ignore.");
      }

      const confidence = classification === "UNKNOWN" ? 20 : Math.min(100, 60 + bestMatchScore * 10);

      out.push({
        messageId: email.messageId,
        subject: email.subject,
        receivedAt: email.receivedAt,
        snippet: email.snippet.slice(0, 200),
        classification,
        campaignId,
        accountProvider,
        confidence,
        reasoning,
        actionItems,
        containsVerificationCode,
      });
    }
    return out;
  }
}

export interface NewEmailIdentityRequest {
  /** Why a new email identity is being requested. */
  reason: string;
  /** Platform policy constraint (if known). */
  platformPolicyConstraint?: string;
  /** Whether the request is to evade a ban / limit / monetization restriction. */
  evasionIntent: boolean;
  /** Whether the operator has explicitly authorized new identity provisioning. */
  operatorAuthorized: boolean;
  /** Whether an authorized email provisioning mechanism exists. */
  provisioningMechanismAvailable: boolean;
}

/**
 * EmailIdentityProvisioning.
 *
 * Refuses to blindly create unlimited email accounts. A new identity is
 * provisioned only when:
 *   - there's a legitimate campaign requirement
 *   - platform policy permits it
 *   - an authorized provisioning mechanism exists
 *   - the operator has explicitly authorized
 *   - the request is NOT aimed at evading platform enforcement
 */
export class EmailIdentityProvisioning {
  decide(req: NewEmailIdentityRequest): { allowed: boolean; reason: string } {
    if (req.evasionIntent) {
      return { allowed: false, reason: "Refused: new email identity would be used to evade platform enforcement." };
    }
    if (!req.operatorAuthorized) {
      return { allowed: false, reason: "Refused: operator has not authorized new email identity provisioning." };
    }
    if (!req.provisioningMechanismAvailable) {
      return { allowed: false, reason: "Refused: no authorized email provisioning mechanism configured — HUMAN_ACTION_REQUIRED." };
    }
    if (req.platformPolicyConstraint && /prohibited|not allowed|forbidden/i.test(req.platformPolicyConstraint)) {
      return { allowed: false, reason: `Refused: platform policy constraint: ${req.platformPolicyConstraint}.` };
    }
    return { allowed: true, reason: "New email identity provisioned via authorized mechanism." };
  }
}
