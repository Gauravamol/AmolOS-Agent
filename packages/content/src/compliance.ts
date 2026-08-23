import type { ContentRequirements } from "./modes.js";

/**
 * Compliance engine (§31–§33).
 *
 * Checks a content item (strategy draft or asset) against the compiled
 * campaign requirements. Every check explains itself: rule, observed,
 * expected, severity, recommended fix. UNKNOWN does NOT automatically pass.
 */

export type ComplianceStatus = "PASS" | "FAIL" | "UNKNOWN";

export interface ComplianceCheck {
  rule: string;
  observed: string;
  expected: string;
  status: ComplianceStatus;
  severity: "low" | "medium" | "high";
  fix: string | null;
}

export interface ComplianceResult {
  status: ComplianceStatus;
  checks: ComplianceCheck[];
  summary: string;
}

export interface ComplianceSubject {
  /** Human label of what is being checked. */
  label: string;
  /** Campaign content mode — scopes which checks apply. */
  contentMode?: string;
  caption: string | null;
  hashtags: string[];
  mentions: string[];
  script: string | null;
  durationSeconds: number | null;
  /** Source types of the assets backing this content item. */
  assetSources: string[];
  platform: string | null;
}

export class ComplianceEngine {
  check(subject: ComplianceSubject, req: ContentRequirements): ComplianceResult {
    const checks: ComplianceCheck[] = [];
    const text = [subject.caption, subject.script, subject.hashtags.join(" "), subject.mentions.join(" ")]
      .filter(Boolean)
      .join(" \n ");

    // Required hashtags.
    for (const tag of req.requiredHashtags) {
      const present =
        subject.hashtags.some((h) => h.toLowerCase() === tag.toLowerCase()) ||
        (subject.caption ? subject.caption.includes(tag) : false);
      checks.push({
        rule: `Campaign requires hashtag ${tag}`,
        observed: present ? `${tag} present` : `${tag} missing`,
        expected: `${tag} must appear in the caption or hashtag list`,
        status: present ? "PASS" : "FAIL",
        severity: "high",
        fix: present ? null : `Add ${tag} to the caption/hashtags.`,
      });
    }

    // Required mentions.
    for (const mention of req.requiredMentions) {
      const present =
        subject.mentions.some((m) => m.toLowerCase() === mention.toLowerCase()) ||
        (subject.caption ? subject.caption.includes(mention) : false);
      checks.push({
        rule: `Campaign requires mention ${mention}`,
        observed: present ? `${mention} present` : `${mention} missing`,
        expected: `${mention} must be tagged/mentioned`,
        status: present ? "PASS" : "FAIL",
        severity: "high",
        fix: present ? null : `Mention ${mention} in the caption or as a tag.`,
      });
    }

    // Disclosure (paid partnership).
    const disclosure = /(#ad\b|#sponsored\b|paid\s+partnership|advertorial)/i;
    const disclosureObserved = disclosure.test(text);
    checks.push({
      rule: "Paid-partnership disclosure",
      observed: disclosureObserved ? "disclosure language present" : "no disclosure language found",
      expected: "#ad / #sponsored / paid partnership must appear (paid campaign)",
      status: disclosureObserved ? "PASS" : "FAIL",
      severity: "high",
      fix: disclosureObserved ? null : "Add #ad (or platform-native paid partnership label) to the caption.",
    });

    // Forbidden content scan.
    for (const forbidden of req.forbiddenContent) {
      const bare = forbidden.replace(/^(no|not|never|must not|cannot|avoid|do not|don'?t)\s+/i, "").trim();
      const hit = bare.length > 3 && text.toLowerCase().includes(bare.toLowerCase());
      checks.push({
        rule: `Campaign forbids: ${forbidden}`,
        observed: hit ? `forbidden phrase "${bare}" appears in the content` : "not present",
        expected: `"${bare}" must not appear`,
        status: hit ? "FAIL" : "PASS",
        severity: "high",
        fix: hit ? `Remove the forbidden content (${bare}).` : null,
      });
    }

    // AI prohibition vs asset provenance.
    if (req.aiAllowed === false) {
      const aiAssets = subject.assetSources.filter((s) => s === "AI_GENERATED");
      checks.push({
        rule: "Campaign prohibits AI-generated content",
        observed: aiAssets.length > 0 ? "AI_GENERATED assets are used" : "no AI-generated assets",
        expected: "no AI-generated assets may be used",
        status: aiAssets.length > 0 ? "FAIL" : "PASS",
        severity: "high",
        fix: aiAssets.length > 0 ? "Replace AI-generated assets with creator-produced material." : null,
      });
    }

    // Provided assets must be used.
    if (req.providedAssetsRequired === true) {
      const hasProvided = subject.assetSources.includes("CAMPAIGN_PROVIDED");
      checks.push({
        rule: "Campaign requires campaign-supplied assets to be used",
        observed: hasProvided ? "supplied asset included" : "no supplied asset included",
        expected: "the campaign-supplied asset must be part of the content",
        status: hasProvided ? "PASS" : "FAIL",
        severity: "high",
        fix: hasProvided ? null : "Include the campaign-supplied asset; do not substitute generated content.",
      });
    } else if (
      req.providedAssetsRequired === null &&
      (subject.contentMode === "PROVIDED_CONTENT" || subject.contentMode === "HYBRID")
    ) {
      // The mode implies supplied assets but the requirement is undetermined.
      checks.push({
        rule: "Campaign-supplied asset requirement",
        observed: "not determined",
        expected: "unknown whether supplied assets are required",
        status: "UNKNOWN",
        severity: "low",
        fix: null,
      });
    }

    // Duration conformance.
    const failed = checks.filter((c) => c.status === "FAIL");
    const unknown = checks.filter((c) => c.status === "UNKNOWN");
    const status: ComplianceStatus = failed.length > 0 ? "FAIL" : unknown.length > 0 ? "UNKNOWN" : "PASS";
    const summary =
      status === "FAIL"
        ? `${failed.length} compliance check(s) failed: ${failed.map((f) => f.rule).join("; ")}`
        : status === "UNKNOWN"
          ? `${unknown.length} check(s) could not be determined (UNKNOWN never passes automatically)`
          : "All compliance checks passed.";
    return { status, checks, summary };
  }
}

/** Maximum regeneration attempts before escalating to a human (§33). */
export const MAX_REGENERATION_ATTEMPTS = 3;
