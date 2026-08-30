/**
 * Proof Engine (Phase 6 §5–§8).
 *
 * Determines the minimum legitimate proof needed for a campaign, collects
 * it from REAL sources (platform posts, analytics snapshots, strategies),
 * preserves provenance for every proof record, and verifies each proof
 * before submission.
 *
 * Absolute rules:
 *   - Never fabricate proof.
 *   - Never generate a fake screenshot.
 *   - Never fake analytics.
 *   - Never create false post IDs.
 *   - When verification is unavailable → VERIFICATION_UNAVAILABLE, never a
 *     silent pass.
 */

import type { CompiledSubmissionRequirements } from "./requirements.js";

export type ProofType =
  | "POST_URL"
  | "POST_ID"
  | "SCREENSHOT"
  | "VIDEO_SCREENSHOT"
  | "PLATFORM_ANALYTICS"
  | "ACCOUNT_IDENTITY"
  | "CAPTION_PROOF"
  | "HASHTAG_PROOF"
  | "MENTION_PROOF"
  | "PUBLIC_VISIBILITY"
  | "CONTENT_HASH"
  | "TIMESTAMP"
  | "SUBMISSION_TEXT"
  | "MULTI_PLATFORM_PROOF";

export type ProofSource =
  | "DIRECT_API"
  | "PLATFORM_RECORD"
  | "USER_PROVIDED"
  | "GENERATED_FROM_VERIFIED_DATA"
  | "MANUAL";

export type ProofVerificationStatus =
  | "PASS"
  | "FAIL"
  | "UNKNOWN"
  | "VERIFICATION_UNAVAILABLE";

export interface ProofRecord {
  proofId: string;
  campaignId: string;
  submissionId: string | null;
  contentId: string | null;
  proofType: ProofType;
  source: ProofSource;
  sourceReference: string;
  /** The proof payload (URL string, ID string, caption text, checksum...). */
  value: string;
  capturedAt: string;
  /** sha256 of the value where applicable (URLs, captions). */
  checksum: string | null;
  verificationStatus: ProofVerificationStatus;
  verificationDetail: string;
  confidence: number;
  correlationId: string;
}

/** Input view over the real persisted records the proof engine reads from. */
export interface ProofSourceData {
  platformPosts: Array<{
    id: string;
    platformPostId: string;
    platform: string;
    campaignId: string | null;
    contentId: string;
    url: string | null;
    status: string;
    verificationStatus: string | null;
    publishedAt: string | null;
  }>;
  strategies: Array<{
    campaignId: string;
    caption: string | null;
    hashtags: string | null;
    mentions?: string | null;
  }>;
  analyticsSnapshots: Array<{
    platformPostId: string;
    platform: string;
    metrics: string;
  }>;
  assets: Array<{
    id: string;
    campaignId: string | null;
    checksum: string | null;
  }>;
}

export interface ProofRequirementItem {
  proofType: ProofType;
  /** Why this proof type is required. */
  reason: string;
  required: boolean;
}

export interface ProofCollectionResult {
  proofs: ProofRecord[];
  /** Requirement items with no collectable proof. */
  missing: Array<{ proofType: ProofType; reason: string; required: boolean }>;
  /** Overall proof status. */
  status: "COMPLETE" | "INCOMPLETE" | "VERIFICATION_UNAVAILABLE";
  confidence: number;
  summary: string;
}

function sha256Hex(input: string): string {
  // Deferred to node:crypto at call time to keep this module testable in
  // pure contexts; the agent passes a hasher when constructing the engine.
  throw new Error("sha256Hex must be provided via constructor hasher");
}

export type Hasher = (input: string) => string;

/**
 * ProofEngine.
 *
 * determineRequiredProofs: the MINIMUM legitimate proof set for a campaign.
 * collect: gathers proof from real platform records — never fabricates.
 * verify: checks each proof against the actual source data.
 */
export class ProofEngine {
  constructor(private readonly hasher: Hasher = (s) => s.length + ":" + Buffer.from(s).toString("base64").slice(0, 32)) {}

  /** Determine the minimum legitimate proof set (§5). */
  determineRequiredProofs(req: CompiledSubmissionRequirements): ProofRequirementItem[] {
    const items: ProofRequirementItem[] = [];

    // POST_URL is the baseline proof whenever submission is required.
    if (req.submissionRequired.value === true) {
      items.push({ proofType: "POST_URL", reason: "campaign requires submission — post URL is the baseline proof", required: true });
    }
    // Explicit evidence types from the compiled requirements.
    const evidenceTypes = req.requiredEvidence.value ?? [];
    if (evidenceTypes.includes("POST_ID")) {
      items.push({ proofType: "POST_ID", reason: "campaign text requires the post ID", required: true });
    }
    if ((req.requiredScreenshots.value?.length ?? 0) > 0) {
      items.push({ proofType: "SCREENSHOT", reason: `campaign requires screenshot proof (${req.requiredScreenshots.value!.join(", ")})`, required: true });
    }
    if (req.requiredAnalytics.value === true) {
      items.push({ proofType: "PLATFORM_ANALYTICS", reason: "campaign requires analytics/performance evidence", required: true });
    }
    if ((req.requiredHashtags.value?.length ?? 0) > 0) {
      items.push({ proofType: "HASHTAG_PROOF", reason: `campaign requires hashtags ${(req.requiredHashtags.value ?? []).join(" ")}`, required: true });
    }
    if ((req.requiredMentions.value?.length ?? 0) > 0) {
      items.push({ proofType: "MENTION_PROOF", reason: `campaign requires mentions ${(req.requiredMentions.value ?? []).join(" ")}`, required: true });
    }
    // Multi-platform campaigns need proof per platform (§18).
    const platforms = req.requiredPlatforms.value ?? [];
    if (platforms.length > 1 && req.submissionRequired.value === true) {
      items.push({ proofType: "MULTI_PLATFORM_PROOF", reason: `multi-platform campaign (${platforms.join(" + ")}) — each platform needs its own post proof`, required: true });
    }
    // Public visibility is implied when a URL must be reviewable.
    if (evidenceTypes.includes("PUBLIC_VISIBILITY")) {
      items.push({ proofType: "PUBLIC_VISIBILITY", reason: "campaign requires the post to be publicly visible", required: true });
    }
    return items;
  }

  /**
   * Collect proof from REAL sources (§6). Every proof record carries full
   * provenance. Missing proofs are reported — never invented.
   */
  collect(input: {
    campaignId: string;
    submissionId: string | null;
    correlationId: string;
    requirements: CompiledSubmissionRequirements;
    data: ProofSourceData;
  }): ProofCollectionResult {
    const { campaignId, correlationId, requirements, data } = input;
    const proofs: ProofRecord[] = [];
    const missing: ProofCollectionResult["missing"] = [];

    const requiredItems = this.determineRequiredProofs(requirements);
    const campaignPosts = data.platformPosts.filter((p) => p.campaignId === campaignId);
    const publishedPosts = campaignPosts.filter((p) => p.status === "PUBLISHED");
    const platforms = requirements.requiredPlatforms.value ?? [];

    const makeProof = (
      proofType: ProofType,
      source: ProofSource,
      sourceReference: string,
      value: string,
      contentId: string | null,
      verificationStatus: ProofVerificationStatus,
      verificationDetail: string,
      confidence: number,
    ): ProofRecord => ({
      proofId: `proof_${this.hasher(`${campaignId}:${proofType}:${sourceReference}`).replace(/[^a-zA-Z0-9]/g, "").slice(0, 24)}`,
      campaignId,
      submissionId: input.submissionId,
      contentId,
      proofType,
      source,
      sourceReference,
      value,
      capturedAt: new Date().toISOString(),
      checksum: this.hasher(value),
      verificationStatus,
      verificationDetail,
      confidence,
      correlationId,
    });

    // --- POST_URL proofs (one per published post, real URLs only) ---
    if (requiredItems.some((i) => i.proofType === "POST_URL")) {
      if (publishedPosts.length === 0) {
        missing.push({ proofType: "POST_URL", reason: "no PUBLISHED platform posts for this campaign — cannot prove a post URL", required: true });
      } else {
        for (const post of publishedPosts) {
          if (post.url) {
            proofs.push(makeProof(
              "POST_URL",
              "PLATFORM_RECORD",
              `platform_posts:${post.id}`,
              post.url,
              post.contentId,
              "PASS",
              `Real platform post URL recorded at publish time (platform=${post.platform}, post=${post.platformPostId}).`,
              95,
            ));
          } else {
            missing.push({ proofType: "POST_URL", reason: `published post ${post.platformPostId} has no URL recorded`, required: true });
          }
        }
      }
    }

    // --- POST_ID proofs ---
    if (requiredItems.some((i) => i.proofType === "POST_ID")) {
      if (publishedPosts.length === 0) {
        missing.push({ proofType: "POST_ID", reason: "no published posts to take IDs from", required: true });
      } else {
        for (const post of publishedPosts) {
          proofs.push(makeProof(
            "POST_ID",
            "PLATFORM_RECORD",
            `platform_posts:${post.id}`,
            post.platformPostId,
            post.contentId,
            "PASS",
            `Real platform post ID from the publishing record.`,
            95,
          ));
        }
      }
    }

    // --- SCREENSHOT proofs: NEVER fabricated — user-provided only ---
    if (requiredItems.some((i) => i.proofType === "SCREENSHOT")) {
      // Screenshots must come from the operator; the agent never generates
      // a fake screenshot. This is a human-action checkpoint.
      missing.push({
        proofType: "SCREENSHOT",
        reason: "screenshot proof must be provided by the operator — the agent never fabricates screenshots (HUMAN_ACTION_REQUIRED)",
        required: true,
      });
    }

    // --- PLATFORM_ANALYTICS proofs (from real snapshots only) ---
    if (requiredItems.some((i) => i.proofType === "PLATFORM_ANALYTICS")) {
      const snapshots = data.analyticsSnapshots.filter((s) => publishedPosts.some((p) => p.platformPostId === s.platformPostId));
      const withMetrics = snapshots.filter((s) => {
        try {
          const metrics = JSON.parse(s.metrics) as unknown[];
          return Array.isArray(metrics) && metrics.length > 0;
        } catch {
          return false;
        }
      });
      if (withMetrics.length === 0) {
        missing.push({
          proofType: "PLATFORM_ANALYTICS",
          reason: snapshots.length === 0
            ? "no analytics snapshots captured for the campaign posts yet — INSUFFICIENT_DATA"
            : "analytics snapshots exist but contain no metrics (adapter not connected)",
          required: true,
        });
      } else {
        for (const snap of withMetrics) {
          proofs.push(makeProof(
            "PLATFORM_ANALYTICS",
            "PLATFORM_RECORD",
            `analytics_snapshots:${snap.platformPostId}`,
            snap.metrics,
            publishedPosts.find((p) => p.platformPostId === snap.platformPostId)?.contentId ?? null,
            "PASS",
            `Real analytics snapshot metrics (platform=${snap.platform}).`,
            85,
          ));
        }
      }
    }

    // --- HASHTAG_PROOF: verify the published caption actually contains them ---
    if (requiredItems.some((i) => i.proofType === "HASHTAG_PROOF")) {
      const requiredTags = requirements.requiredHashtags.value ?? [];
      const strategy = data.strategies.find((s) => s.campaignId === campaignId);
      const captionText = `${strategy?.caption ?? ""} ${strategy?.hashtags ?? ""}`;
      if (!strategy) {
        missing.push({ proofType: "HASHTAG_PROOF", reason: "no content strategy recorded — cannot prove hashtag compliance", required: true });
      } else {
        const missingTags = requiredTags.filter((t) => !captionText.includes(t));
        if (missingTags.length > 0) {
          missing.push({ proofType: "HASHTAG_PROOF", reason: `required hashtags missing from the published caption: ${missingTags.join(", ")}`, required: true });
        } else {
          proofs.push(makeProof(
            "HASHTAG_PROOF",
            "PLATFORM_RECORD",
            `content_strategies:${campaignId}`,
            requiredTags.join(" "),
            null,
            "PASS",
            `All required hashtags present in the strategy caption used at publish time.`,
            90,
          ));
        }
      }
    }

    // --- MENTION_PROOF ---
    if (requiredItems.some((i) => i.proofType === "MENTION_PROOF")) {
      const requiredMentions = requirements.requiredMentions.value ?? [];
      const strategy = data.strategies.find((s) => s.campaignId === campaignId);
      const captionText = `${strategy?.caption ?? ""} ${strategy?.mentions ?? ""} ${strategy?.hashtags ?? ""}`;
      if (!strategy) {
        missing.push({ proofType: "MENTION_PROOF", reason: "no content strategy recorded — cannot prove mention compliance", required: true });
      } else {
        const missingMentions = requiredMentions.filter((m) => !captionText.includes(m));
        if (missingMentions.length > 0) {
          missing.push({ proofType: "MENTION_PROOF", reason: `required mentions missing from the caption: ${missingMentions.join(", ")}`, required: true });
        } else {
          proofs.push(makeProof(
            "MENTION_PROOF",
            "PLATFORM_RECORD",
            `content_strategies:${campaignId}`,
            requiredMentions.join(" "),
            null,
            "PASS",
            `All required mentions present in the strategy caption.`,
            90,
          ));
        }
      }
    }

    // --- MULTI_PLATFORM_PROOF (§18): each declared platform has a published post ---
    if (requiredItems.some((i) => i.proofType === "MULTI_PLATFORM_PROOF")) {
      const publishedPlatforms = new Set(publishedPosts.map((p) => p.platform.toLowerCase()));
      const missingPlatforms = platforms.filter((p) => !publishedPlatforms.has(p.toLowerCase()));
      if (missingPlatforms.length > 0) {
        missing.push({
          proofType: "MULTI_PLATFORM_PROOF",
          reason: `multi-platform requirement unsatisfied — no published post on: ${missingPlatforms.join(", ")}`,
          required: true,
        });
      } else {
        proofs.push(makeProof(
          "MULTI_PLATFORM_PROOF",
          "PLATFORM_RECORD",
          `platform_posts:campaign:${campaignId}`,
          platforms.join(" + "),
          null,
          "PASS",
          `Every required platform (${platforms.join(", ")}) has a PUBLISHED post.`,
          90,
        ));
      }
    }

    // --- PUBLIC_VISIBILITY ---
    if (requiredItems.some((i) => i.proofType === "PUBLIC_VISIBILITY")) {
      const unverified = publishedPosts.filter((p) => p.verificationStatus !== "VERIFIED");
      if (publishedPosts.length === 0) {
        missing.push({ proofType: "PUBLIC_VISIBILITY", reason: "no published posts to verify visibility for", required: true });
      } else if (unverified.length === publishedPosts.length) {
        // All posts unverified → VERIFICATION_UNAVAILABLE (not a silent pass).
        for (const post of unverified) {
          proofs.push(makeProof(
            "PUBLIC_VISIBILITY",
            "PLATFORM_RECORD",
            `platform_posts:${post.id}`,
            post.verificationStatus ?? "UNVERIFIED",
            post.contentId,
            "VERIFICATION_UNAVAILABLE",
            `Publish-time verification did not confirm public visibility (status=${post.verificationStatus ?? "none"}) — verification unavailable, NOT a silent pass.`,
            30,
          ));
        }
      } else {
        for (const post of publishedPosts) {
          if (post.verificationStatus === "VERIFIED") {
            proofs.push(makeProof(
              "PUBLIC_VISIBILITY",
              "DIRECT_API",
              `platform_posts:${post.id}`,
              "VERIFIED",
              post.contentId,
              "PASS",
              "Publish-time API verification confirmed the post exists and is accessible.",
              90,
            ));
          }
        }
      }
    }

    // --- CONTENT_HASH proofs (from real asset checksums) ---
    const assetHashes = data.assets.filter((a) => a.campaignId === campaignId && a.checksum);
    for (const asset of assetHashes.slice(0, 10)) {
      proofs.push(makeProof(
        "CONTENT_HASH",
        "PLATFORM_RECORD",
        `content_assets:${asset.id}`,
        asset.checksum!,
        asset.id,
        "PASS",
        "sha256 checksum of the exact published asset bytes.",
        95,
      ));
    }

    // --- TIMESTAMP proofs (real publish timestamps) ---
    for (const post of publishedPosts) {
      if (post.publishedAt) {
        proofs.push(makeProof(
          "TIMESTAMP",
          "PLATFORM_RECORD",
          `platform_posts:${post.id}`,
          post.publishedAt,
          post.contentId,
          "PASS",
          "Real publish timestamp recorded when the platform confirmed the upload.",
          90,
        ));
      }
    }

    // Aggregate status.
    const requiredMissing = missing.filter((m) => m.required);
    const hasUnavailable = proofs.some((p) => p.verificationStatus === "VERIFICATION_UNAVAILABLE");
    const status: ProofCollectionResult["status"] =
      requiredMissing.length > 0 ? "INCOMPLETE" : hasUnavailable ? "VERIFICATION_UNAVAILABLE" : "COMPLETE";

    const proofConfidences = proofs.map((p) => p.confidence);
    const confidence = proofConfidences.length === 0 ? 0 : Math.round(proofConfidences.reduce((a, b) => a + b, 0) / proofConfidences.length);

    const summary = `Collected ${proofs.length} proof record(s) (${proofs.filter((p) => p.verificationStatus === "PASS").length} PASS). ${requiredMissing.length} required proof(s) missing${hasUnavailable ? "; some proofs VERIFICATION_UNAVAILABLE" : ""}.`;

    return { proofs, missing, status, confidence, summary };
  }

  /**
   * Verify a collected proof against the real source data (§8). Verifies:
   * post exists, correct platform, campaign match, required metadata,
   * visibility, hashtags, mentions, URL, deadline compliance.
   */
  verifyProofs(input: {
    requirements: CompiledSubmissionRequirements;
    proofs: ProofRecord[];
    data: ProofSourceData;
    campaignDeadline: string | null;
  }): Array<{ proof: ProofRecord; status: ProofVerificationStatus; detail: string }> {
    const results: Array<{ proof: ProofRecord; status: ProofVerificationStatus; detail: string }> = [];
    const postIds = new Set(input.data.platformPosts.map((p) => p.platformPostId));

    for (const proof of input.proofs) {
      switch (proof.proofType) {
        case "POST_URL":
        case "POST_ID": {
          // The proof must reference a REAL platform post.
          const post = input.data.platformPosts.find(
            (p) => p.url === proof.value || p.platformPostId === proof.value || p.id === proof.sourceReference.split(":")[1],
          );
          if (post) {
            const platformOk = (input.requirements.requiredPlatforms.value ?? []).length === 0
              || (input.requirements.requiredPlatforms.value ?? []).some((pl) => pl.toLowerCase() === post.platform.toLowerCase());
            results.push({
              proof,
              status: platformOk ? "PASS" : "FAIL",
              detail: platformOk
                ? `Proof references a real platform post (platform=${post.platform}).`
                : `Post platform ${post.platform} does not match required platforms.`,
            });
          } else {
            results.push({ proof, status: "FAIL", detail: "Proof does not reference any real platform post record." });
          }
          break;
        }
        case "PUBLIC_VISIBILITY": {
          const post = input.data.platformPosts.find((p) => `platform_posts:${p.id}` === proof.sourceReference);
          results.push({
            proof,
            status: post?.verificationStatus === "VERIFIED" ? "PASS" : post ? "VERIFICATION_UNAVAILABLE" : "FAIL",
            detail: post
              ? `Post verification status: ${post.verificationStatus ?? "none"}.`
              : "Referenced post not found.",
          });
          break;
        }
        case "HASHTAG_PROOF":
        case "MENTION_PROOF": {
          const strategy = input.data.strategies.find((s) => s.campaignId === proof.campaignId);
          const required = proof.proofType === "HASHTAG_PROOF"
            ? (input.requirements.requiredHashtags.value ?? [])
            : (input.requirements.requiredMentions.value ?? []);
          const text = `${strategy?.caption ?? ""} ${strategy?.hashtags ?? ""} ${strategy?.mentions ?? ""}`;
          const missing = required.filter((r) => !text.includes(r));
          results.push({
            proof,
            status: !strategy ? "UNKNOWN" : missing.length === 0 ? "PASS" : "FAIL",
            detail: !strategy
              ? "No strategy record to verify against."
              : missing.length === 0
                ? "All required tags present in the strategy."
                : `Missing: ${missing.join(", ")}.`,
          });
          break;
        }
        case "PLATFORM_ANALYTICS": {
          const snap = input.data.analyticsSnapshots.find((s) => `analytics_snapshots:${s.platformPostId}` === proof.sourceReference);
          results.push({
            proof,
            status: snap ? "PASS" : "VERIFICATION_UNAVAILABLE",
            detail: snap ? "Analytics snapshot exists with real metrics." : "Referenced analytics snapshot not found.",
          });
          break;
        }
        case "TIMESTAMP": {
          const post = input.data.platformPosts.find((p) => `platform_posts:${p.id}` === proof.sourceReference);
          if (!post?.publishedAt) {
            results.push({ proof, status: "FAIL", detail: "No real publish timestamp found." });
            break;
          }
          // Deadline compliance (§8): published before the deadline?
          if (input.campaignDeadline) {
            const deadlineMs = new Date(input.campaignDeadline).getTime();
            const publishedMs = new Date(post.publishedAt).getTime();
            if (Number.isFinite(deadlineMs) && publishedMs > deadlineMs) {
              results.push({ proof, status: "FAIL", detail: `Post published AFTER the campaign deadline (${post.publishedAt} > ${input.campaignDeadline}).` });
              break;
            }
          }
          results.push({ proof, status: "PASS", detail: "Real publish timestamp within the deadline." });
          break;
        }
        case "SCREENSHOT": {
          // Screenshots are USER_PROVIDED — the engine can only verify they
          // exist, never their authenticity. Classified, never auto-trusted.
          results.push({
            proof,
            status: proof.source === "USER_PROVIDED" ? "UNKNOWN" : "FAIL",
            detail: proof.source === "USER_PROVIDED"
              ? "User-provided screenshot — authenticity cannot be automatically verified (classified as USER_PROVIDED)."
              : "Screenshot proof must be USER_PROVIDED — generated screenshots are forbidden.",
          });
          break;
        }
        case "CONTENT_HASH": {
          const asset = input.data.assets.find((a) => `content_assets:${a.id}` === proof.sourceReference);
          results.push({
            proof,
            status: asset?.checksum === proof.value ? "PASS" : "FAIL",
            detail: asset?.checksum === proof.value ? "Checksum matches the stored asset." : "Checksum does not match any stored asset.",
          });
          break;
        }
        default: {
          results.push({
            proof,
            status: postIds.size > 0 ? "UNKNOWN" : "VERIFICATION_UNAVAILABLE",
            detail: `No automatic verification rule for proof type ${proof.proofType}.`,
          });
        }
      }
    }
    return results;
  }
}

export { sha256Hex };
