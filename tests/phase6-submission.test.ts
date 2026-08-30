import { describe, it, expect } from "vitest";
import {
  SubmissionRequirementCompiler,
  DeadlineEngine,
  ProofEngine,
  buildSubmissionPackage,
  submissionHash,
  validateBeforeSubmission,
  SubmissionStateMachine,
  isLegalSubmissionTransition,
  InMemorySubmissionIdempotency,
  idempotencyDecision,
  normalizeExternalStatus,
  externalToSubmissionState,
  WhopSubmissionProvider,
  MockSubmissionProvider,
  classifyRejection,
  resubmissionDecision,
  MAX_RESUBMISSION_ATTEMPTS,
  REWARD_STATES,
  isLegalRewardTransition,
  mapExternalRewardSignal,
  reconcileReward,
  computeRewardEconomics,
  CampaignCompletionEngine,
  selectReplacementCampaign,
  buildCampaignPostmortem,
  extractCampaignLearning,
  computeSourceReliability,
  NotificationEngine,
  notificationDedupKey,
  type SubmissionRequirementInput,
  type ProofSourceData,
  type CompiledSubmissionRequirements,
} from "@amolos/submission";
import type { ExtractedRule } from "@amolos/intelligence";

/** §38 unit tests: every Phase 6 engine. */

const compiler = new SubmissionRequirementCompiler();
const proofEngine = new ProofEngine((s) => `h(${s.length})`);

function rules(keys: string[] = []): ExtractedRule[] {
  const all: Record<string, ExtractedRule> = {
    platforms_required: { ruleKey: "platforms_required", value: "youtube", evidence: "OBSERVED", sourceReference: "campaign.platforms" },
    required_hashtags: { ruleKey: "required_hashtags", value: "#ad #brand", evidence: "OBSERVED", sourceReference: "text" },
    required_mentions: { ruleKey: "required_mentions", value: "@brand", evidence: "OBSERVED", sourceReference: "text" },
    deadline: { ruleKey: "deadline", value: "2026-12-31", evidence: "OBSERVED", sourceReference: "campaign.deadline" },
    payment_terms: { ruleKey: "payment_terms", value: "$5.00 CPM", evidence: "OBSERVED", sourceReference: "rewardModel" },
    posting_frequency: { ruleKey: "posting_frequency", value: "3 posts", evidence: "OBSERVED", sourceReference: "text" },
  };
  return keys.map((k) => all[k]!).filter(Boolean);
}

function reqInput(overrides: Partial<SubmissionRequirementInput> = {}): SubmissionRequirementInput {
  return {
    campaignId: "camp-1",
    campaignText: "Post your video and submit the link with a screenshot of your analytics. #ad required.",
    rules: rules(["platforms_required", "required_hashtags", "deadline", "payment_terms"]),
    platforms: ["youtube"],
    deadline: "2026-12-31T00:00:00Z",
    rewardModel: "CPM $5.00",
    submissionApiAvailable: false,
    submissionCredentialsConfigured: false,
    ...overrides,
  };
}

// ---------- §3 SubmissionRequirementCompiler ----------

describe("SubmissionRequirementCompiler", () => {
  it("compiles submission requirements with evidence tags", () => {
    const compiled = compiler.compile(reqInput());
    expect(compiled.submissionRequired.value).toBe(true);
    expect(compiled.submissionRequired.evidence).toBe("OBSERVED");
    expect(compiled.submissionPlatform.value).toBeNull(); // no whop mention
    expect(compiled.submissionPlatform.evidence).toBe("UNKNOWN");
    expect(compiled.requiredHashtags.value).toEqual(["#ad", "#brand"]);
    expect(compiled.requiredAnalytics.value).toBe(true); // analytics mentioned
    expect(compiled.requiredPostCount.value).toBe(1); // inferred single post
    expect(compiled.unknownRequirements).toContain("submission_platform");
  });

  it("detects whop as submission platform", () => {
    const compiled = compiler.compile(reqInput({ campaignText: "Submit your post link through the Whop form. #ad" }));
    expect(compiled.submissionPlatform.value).toBe("whop");
    expect(compiled.submissionPlatform.evidence).toBe("OBSERVED");
  });

  it("multi-post count is observed from posting_frequency", () => {
    const compiled = compiler.compile(reqInput({ rules: rules(["platforms_required", "posting_frequency"]) }));
    expect(compiled.requiredPostCount.value).toBe(3);
    expect(compiled.requiredPostCount.evidence).toBe("OBSERVED");
  });

  it("multi-platform campaign infers one post per platform", () => {
    const compiled = compiler.compile(reqInput({ platforms: ["youtube", "instagram"], rules: rules(["platforms_required"]) }));
    expect(compiled.requiredPostCount.value).toBe(2);
    expect(compiled.requiredPostCount.evidence).toBe("INFERRED");
  });

  it("no submission language → DRAFT_ONLY mode", () => {
    const compiled = compiler.compile(reqInput({ campaignText: "Just post a nice video.", rewardModel: null, rules: [] }));
    expect(compiled.submissionRequired.value).toBe(false);
    expect(compiled.submissionMode).toBe("DRAFT_ONLY");
  });

  it("submission required but platform unknown → HUMAN_ACTION_REQUIRED mode", () => {
    const compiled = compiler.compile(reqInput({ campaignText: "Submit proof of your post for payment.", rewardModel: "CPM $4" }));
    expect(compiled.submissionMode).toBe("HUMAN_ACTION_REQUIRED");
    expect(compiled.submissionModeReason).toContain("platform cannot be determined");
  });

  it("screenshot requirement forces MANUAL_ASSISTED even with an API", () => {
    const compiled = compiler.compile(reqInput({
      campaignText: "Submit through Whop with a screenshot of the post. #ad",
      submissionApiAvailable: true,
      submissionCredentialsConfigured: true,
    }));
    expect(compiled.submissionMode).toBe("MANUAL_ASSISTED");
    expect(compiled.submissionModeReason).toContain("screenshot");
  });

  it("API available + credentials + no screenshots → AUTOMATIC", () => {
    const compiled = compiler.compile(reqInput({
      campaignText: "Submit the post URL via Whop. #ad",
      submissionApiAvailable: true,
      submissionCredentialsConfigured: true,
    }));
    expect(compiled.submissionMode).toBe("AUTOMATIC");
  });

  it("API available but no credentials → HUMAN_ACTION_REQUIRED (REQUIRES_CREDENTIALS)", () => {
    const compiled = compiler.compile(reqInput({
      campaignText: "Submit the post URL via Whop. #ad",
      submissionApiAvailable: true,
      submissionCredentialsConfigured: false,
    }));
    expect(compiled.submissionMode).toBe("HUMAN_ACTION_REQUIRED");
    expect(compiled.submissionModeReason).toContain("credentials");
  });
});

// ---------- §17 DeadlineEngine ----------

describe("DeadlineEngine", () => {
  const engine = new DeadlineEngine(() => new Date("2026-06-01T00:00:00Z").getTime());

  it("classifies deadline risk and priority", () => {
    const safe = engine.assess("2026-12-01T00:00:00Z");
    expect(safe.risk).toBe("SAFE");
    const warning = engine.assess("2026-06-02T00:00:00Z"); // 24h away
    expect(warning.risk).toBe("WARNING");
    expect(warning.submissionPriority).toBe(75);
    const critical = engine.assess("2026-06-01T06:00:00Z"); // 6h away
    expect(critical.risk).toBe("CRITICAL");
    expect(critical.submissionPriority).toBe(100);
    const passed = engine.assess("2026-05-31T00:00:00Z");
    expect(passed.risk).toBe("PASSED");
    expect(passed.submissionPriority).toBe(0);
    expect(passed.submissionAllowed).toBe(false);
  });

  it("no deadline → UNKNOWN risk, submission allowed", () => {
    const result = engine.assess(null);
    expect(result.risk).toBe("UNKNOWN");
    expect(result.submissionAllowed).toBe(true);
  });

  it("review buffer blocks submissions too close to the deadline", () => {
    const engine2 = new DeadlineEngine(() => new Date("2026-06-01T00:00:00Z").getTime());
    // 1h before deadline: within the 2h review buffer → not allowed.
    const tooClose = engine2.assess("2026-06-01T01:00:00Z", { includeReviewBuffer: true });
    expect(tooClose.submissionAllowed).toBe(false);
    expect(tooClose.risk).toBe("CRITICAL");
  });
});

// ---------- §5–§8 ProofEngine ----------

function proofData(overrides: Partial<ProofSourceData> = {}): ProofSourceData {
  return {
    platformPosts: [
      {
        id: "pp-1",
        platformPostId: "vid-123",
        platform: "youtube",
        campaignId: "camp-1",
        contentId: "asset-1",
        url: "https://youtube.com/watch?v=vid-123",
        status: "PUBLISHED",
        verificationStatus: "VERIFIED",
        publishedAt: "2026-05-20T10:00:00Z",
      },
    ],
    strategies: [{ campaignId: "camp-1", caption: "Check out this lamp! #ad", hashtags: "#ad #lamp" }],
    analyticsSnapshots: [
      { platformPostId: "vid-123", platform: "youtube", metrics: JSON.stringify([{ platform: "youtube", metric: "views", value: 100, timestamp: "", source: "test", confidence: 0.9, correlationId: "" }]) },
    ],
    assets: [{ id: "asset-1", campaignId: "camp-1", checksum: "abc123" }],
    ...overrides,
  };
}

function compiledReq(): CompiledSubmissionRequirements {
  return compiler.compile(reqInput());
}

describe("ProofEngine", () => {
  it("determines the minimum legitimate proof set", () => {
    const items = proofEngine.determineRequiredProofs(compiledReq());
    const types = items.map((i) => i.proofType);
    expect(types).toContain("POST_URL");
    expect(types).toContain("SCREENSHOT"); // campaign text mentions screenshot
    expect(types).toContain("PLATFORM_ANALYTICS");
    expect(types).toContain("HASHTAG_PROOF");
  });

  it("collects real proof from platform records with provenance", () => {
    const result = proofEngine.collect({
      campaignId: "camp-1",
      submissionId: null,
      correlationId: "corr-1",
      requirements: compiledReq(),
      data: proofData(),
    });
    const types = result.proofs.map((p) => p.proofType);
    expect(types).toContain("POST_URL");
    expect(types).toContain("CONTENT_HASH");
    expect(types).toContain("TIMESTAMP");
    // POST_URL proof references the real URL.
    const urlProof = result.proofs.find((p) => p.proofType === "POST_URL")!;
    expect(urlProof.value).toBe("https://youtube.com/watch?v=vid-123");
    expect(urlProof.source).toBe("PLATFORM_RECORD");
    expect(urlProof.checksum).toBeTruthy();
    // Screenshot is missing (never fabricated).
    expect(result.missing.some((m) => m.proofType === "SCREENSHOT")).toBe(true);
    expect(result.status).toBe("INCOMPLETE");
  });

  it("never fabricates screenshots — they stay missing", () => {
    const result = proofEngine.collect({
      campaignId: "camp-1",
      submissionId: null,
      correlationId: "corr-1",
      requirements: compiledReq(),
      data: proofData(),
    });
    const screenshotProofs = result.proofs.filter((p) => p.proofType === "SCREENSHOT");
    expect(screenshotProofs).toHaveLength(0);
    const missing = result.missing.find((m) => m.proofType === "SCREENSHOT")!;
    expect(missing.reason).toContain("never fabricates");
  });

  it("missing hashtag → proof missing with the exact tag", () => {
    const data = proofData({ strategies: [{ campaignId: "camp-1", caption: "No tags here", hashtags: "" }] });
    const result = proofEngine.collect({
      campaignId: "camp-1",
      submissionId: null,
      correlationId: "corr-1",
      requirements: compiledReq(),
      data,
    });
    const missing = result.missing.find((m) => m.proofType === "HASHTAG_PROOF")!;
    expect(missing.reason).toContain("#ad");
  });

  it("multi-platform campaign requires proof per platform", () => {
    const req = compiler.compile(reqInput({ platforms: ["youtube", "instagram"], rules: rules(["platforms_required", "required_hashtags"]) }));
    const result = proofEngine.collect({
      campaignId: "camp-1",
      submissionId: null,
      correlationId: "corr-1",
      requirements: req,
      data: proofData(), // only youtube published
    });
    const missing = result.missing.find((m) => m.proofType === "MULTI_PLATFORM_PROOF")!;
    expect(missing.reason).toContain("instagram");
  });

  it("unverified post visibility → VERIFICATION_UNAVAILABLE, not a silent pass", () => {
    const req = compiler.compile(reqInput({ campaignText: "Submit the link to your public post with analytics. #ad" }));
    const data = proofData({
      platformPosts: [{
        id: "pp-1", platformPostId: "vid-123", platform: "youtube", campaignId: "camp-1",
        contentId: "asset-1", url: "https://youtube.com/watch?v=vid-123", status: "PUBLISHED",
        verificationStatus: null, publishedAt: "2026-05-20T10:00:00Z",
      }],
    });
    const result = proofEngine.collect({
      campaignId: "camp-1",
      submissionId: null,
      correlationId: "corr-1",
      requirements: req,
      data,
    });
    // Analytics is present, so collection completes but visibility proof is UNAVAILABLE.
    const visibility = result.proofs.find((p) => p.proofType === "PUBLIC_VISIBILITY");
    expect(visibility).toBeDefined();
    expect(visibility!.verificationStatus).toBe("VERIFICATION_UNAVAILABLE");
  });

  it("verifies proofs: timestamp after the deadline FAILs", () => {
    const proofs = proofEngine.collect({
      campaignId: "camp-1", submissionId: null, correlationId: "c", requirements: compiledReq(), data: proofData(),
    }).proofs;
    const results = proofEngine.verifyProofs({
      requirements: compiledReq(),
      proofs,
      data: proofData(),
      campaignDeadline: "2026-05-01T00:00:00Z", // published 2026-05-20 → after deadline
    });
    const ts = results.find((r) => r.proof.proofType === "TIMESTAMP")!;
    expect(ts.status).toBe("FAIL");
    expect(ts.detail).toContain("AFTER");
  });

  it("verifies POST_URL against real platform records", () => {
    const proofs = proofEngine.collect({
      campaignId: "camp-1", submissionId: null, correlationId: "c", requirements: compiledReq(), data: proofData(),
    }).proofs;
    const results = proofEngine.verifyProofs({ requirements: compiledReq(), proofs, data: proofData(), campaignDeadline: "2026-12-31" });
    const url = results.find((r) => r.proof.proofType === "POST_URL")!;
    expect(url.status).toBe("PASS");
  });
});

// ---------- §9, §10 Package + validation ----------

describe("SubmissionPackage + pre-submission validation", () => {
  it("is deterministic and reproducible (same input → same hash)", () => {
    const req = compiledReq();
    const proofs = proofEngine.collect({ campaignId: "camp-1", submissionId: null, correlationId: "c", requirements: req, data: proofData() }).proofs;
    const base = {
      campaignId: "camp-1",
      submissionId: "s-1",
      correlationId: "c",
      requirements: req,
      contentIds: ["asset-1"],
      platformPosts: [{ platform: "youtube", platformPostId: "vid-123", url: "https://x", publishedAt: null, verificationStatus: "VERIFIED" }],
      proofs,
      complianceStatus: "UNKNOWN" as const,
      proofStatus: "COMPLETE" as const,
    };
    const h1 = submissionHash(base);
    const h2 = submissionHash({ ...base, contentIds: ["asset-1"], correlationId: "different" }); // correlation must NOT affect the hash
    expect(h1).toBe(h2);
    const h3 = submissionHash({ ...base, platformPosts: [...base.platformPosts, { platform: "instagram", platformPostId: "ig-1", url: null, publishedAt: null, verificationStatus: null }] });
    expect(h3).not.toBe(h1);
  });

  it("validation blocks incomplete proof (never submits knowingly incomplete)", () => {
    const pkg = buildSubmissionPackage({
      campaignId: "camp-1", submissionId: "s-1", correlationId: "c",
      requirements: compiledReq(),
      contentIds: ["asset-1"],
      platformPosts: [{ platform: "youtube", platformPostId: "vid-1", url: "https://x", publishedAt: null, verificationStatus: "VERIFIED" }],
      proofs: [],
      complianceStatus: "UNKNOWN",
      proofStatus: "INCOMPLETE",
    });
    const validation = validateBeforeSubmission({
      pkg,
      proofCollection: { status: "INCOMPLETE", missing: [{ proofType: "POST_URL", reason: "no published posts", required: true }] },
      deadlineAssessment: { risk: "SAFE", submissionAllowed: true, note: "ok" },
      campaignStatus: "PUBLISHED",
    });
    expect(validation.verdict).toBe("FAIL");
    expect(validation.blockingIssues.length).toBeGreaterThan(0);
  });

  it("screenshot requirement → HUMAN_ACTION_REQUIRED verdict", () => {
    const pkg = buildSubmissionPackage({
      campaignId: "camp-1", submissionId: "s-1", correlationId: "c",
      requirements: compiledReq(),
      contentIds: ["a"],
      platformPosts: [{ platform: "youtube", platformPostId: "v", url: "https://x", publishedAt: null, verificationStatus: "VERIFIED" }],
      proofs: [],
      complianceStatus: "UNKNOWN",
      proofStatus: "INCOMPLETE",
    });
    const validation = validateBeforeSubmission({
      pkg,
      proofCollection: { status: "INCOMPLETE", missing: [{ proofType: "SCREENSHOT", reason: "screenshot proof must be provided by the operator — never fabricated", required: true }] },
      deadlineAssessment: { risk: "SAFE", submissionAllowed: true, note: "ok" },
      campaignStatus: "PUBLISHED",
    });
    expect(validation.verdict).toBe("HUMAN_ACTION_REQUIRED");
  });

  it("passed deadline blocks submission", () => {
    const pkg = buildSubmissionPackage({
      campaignId: "camp-1", submissionId: "s-1", correlationId: "c",
      requirements: compiledReq(),
      contentIds: ["a"],
      platformPosts: [{ platform: "youtube", platformPostId: "v", url: "https://x", publishedAt: null, verificationStatus: "VERIFIED" }],
      proofs: [],
      complianceStatus: "UNKNOWN",
      proofStatus: "COMPLETE",
    });
    const validation = validateBeforeSubmission({
      pkg,
      proofCollection: { status: "COMPLETE", missing: [] },
      deadlineAssessment: { risk: "PASSED", submissionAllowed: false, note: "Deadline passed — do NOT submit blindly." },
      campaignStatus: "PUBLISHED",
    });
    expect(validation.verdict).toBe("FAIL");
    expect(validation.blockingIssues.some((i) => i.includes("Deadline"))).toBe(true);
  });
});

// ---------- §12 Submission state machine ----------

describe("Submission state machine", () => {
  it("legal transitions pass; illegal ones are rejected", () => {
    expect(isLegalSubmissionTransition("DRAFT", "VALIDATING")).toBe(true);
    expect(isLegalSubmissionTransition("VALIDATING", "READY")).toBe(true);
    expect(isLegalSubmissionTransition("SUBMITTED", "UNDER_REVIEW")).toBe(true);
    expect(isLegalSubmissionTransition("UNDER_REVIEW", "ACCEPTED")).toBe(true);
    expect(isLegalSubmissionTransition("REJECTED", "RESUBMISSION_REQUIRED")).toBe(true);
    expect(isLegalSubmissionTransition("DRAFT", "ACCEPTED")).toBe(false);
    expect(isLegalSubmissionTransition("ACCEPTED", "SUBMITTED")).toBe(false);
    expect(isLegalSubmissionTransition("PAID" as never, "SUBMITTED")).toBe(false);
  });

  it("state machine records history for every transition", () => {
    const sm = new SubmissionStateMachine();
    sm.transition("s-1", "VALIDATING", "validated", "agent", "c");
    sm.transition("s-1", "READY", "ready", "agent", "c");
    expect(sm.state("s-1")).toBe("READY");
    const history = sm.historyFor("s-1");
    expect(history).toHaveLength(2);
    expect(history[0]!.fromState).toBe("DRAFT");
    expect(history[1]!.toState).toBe("READY");
  });
});

// ---------- §11 Idempotency ----------

describe("Submission idempotency", () => {
  it("returns prior on already-submitted packages (duplicate prevention)", () => {
    const decision = idempotencyDecision({ idempotencyKey: "k", submissionHash: "h", status: "SUBMITTED", externalRef: "ext-1", submittedAt: "now" });
    expect(decision.action).toBe("RETURN_PRIOR");
  });

  it("requires external-status check after a timeout-style failure", () => {
    const decision = idempotencyDecision({ idempotencyKey: "k", submissionHash: "h", status: "SUBMITTING", externalRef: null, submittedAt: null });
    expect(decision.action).toBe("CHECK_EXTERNAL_FIRST");
    expect(decision.reason).toContain("never blindly resubmit");
  });

  it("permits retry after a clean failure", () => {
    const decision = idempotencyDecision({ idempotencyKey: "k", submissionHash: "h", status: "RETRY_WAIT", externalRef: null, submittedAt: null });
    expect(decision.action).toBe("SUBMIT");
  });

  it("in-memory store persists idempotency records", async () => {
    const store = new InMemorySubmissionIdempotency();
    expect(await store.get("missing")).toBeNull();
    await store.markStarted("k1", "h1");
    await store.save("k1", { submissionHash: "h1", status: "SUBMITTED", externalRef: "e1", submittedAt: "t" });
    const prior = await store.get("k1");
    expect(prior!.status).toBe("SUBMITTED");
    expect(prior!.externalRef).toBe("e1");
  });
});

// ---------- §13 External status ----------

describe("External status normalization", () => {
  it("normalizes provider-specific raw statuses without assuming semantics", () => {
    expect(normalizeExternalStatus("pending_review")).toBe("PENDING");
    expect(normalizeExternalStatus("approved_by_admin")).toBe("APPROVED");
    expect(normalizeExternalStatus("we declined it")).toBe("REJECTED");
    expect(normalizeExternalStatus("payment sent")).toBe("PAID");
    expect(normalizeExternalStatus("weird status")).toBe("UNKNOWN");
  });

  it("maps external to internal submission states conservatively", () => {
    expect(externalToSubmissionState("PENDING")).toBe("UNDER_REVIEW");
    expect(externalToSubmissionState("APPROVED")).toBe("ACCEPTED");
    expect(externalToSubmissionState("REJECTED")).toBe("REJECTED");
    expect(externalToSubmissionState("UNKNOWN")).toBe("VERIFICATION_UNAVAILABLE");
  });

  it("Whop provider is honestly UNSUPPORTED for submission (no public endpoint)", async () => {
    const whop = new WhopSubmissionProvider();
    expect(whop.info().status).toBe("UNSUPPORTED");
    expect(whop.supportsStatusLookup()).toBe(false);
    await expect(whop.submit({} as never)).rejects.toThrow(/UNSUPPORTED/);
  });

  it("Whop with API key reports REQUIRES_CREDENTIALS status honestly", () => {
    const whop = new WhopSubmissionProvider({ apiKey: "test" });
    expect(whop.info().status).toBe("REQUIRES_CREDENTIALS");
  });

  it("Mock provider is clearly labeled MOCKED, never live", () => {
    const mock = new MockSubmissionProvider("accept");
    expect(mock.info().statusReason).toContain("MOCKED");
  });
});

// ---------- §14–§16 Rejection analysis ----------

describe("Rejection analysis + remediation", () => {
  it("classifies a retryable missing-hashtag rejection with a remediation plan", () => {
    const analysis = classifyRejection({ rawReason: "The required hashtag #ad is missing from your caption", source: "EXTERNAL_PROVIDER" });
    expect(analysis.retryable).toBe(true);
    expect(analysis.category).toBe("CONTENT_ERROR");
    expect(analysis.remediation?.action).toBe("ADD_MISSING_HASHTAG");
    expect(analysis.remediation?.automatic).toBe(true);
  });

  it("non-retryable: campaign closed never blindly retries", () => {
    const analysis = classifyRejection({ rawReason: "Campaign is closed, no longer accepting submissions", source: "EXTERNAL_PROVIDER" });
    expect(analysis.retryable).toBe(false);
    expect(analysis.category).toBe("CAMPAIGN_RULE_ERROR");
  });

  it("non-retryable: account restriction", () => {
    const analysis = classifyRejection({ rawReason: "Account suspended for community guidelines violation", source: "EXTERNAL_PROVIDER" });
    expect(analysis.retryable).toBe(false);
    expect(analysis.category).toBe("ACCOUNT_ERROR");
  });

  it("non-retryable: copyright dispute", () => {
    const analysis = classifyRejection({ rawReason: "Content flagged for copyright infringement", source: "EXTERNAL_PROVIDER" });
    expect(analysis.retryable).toBe(false);
  });

  it("missing proof → retryable but requires a human (screenshots)", () => {
    const analysis = classifyRejection({ rawReason: "Missing proof: screenshot required", source: "EXTERNAL_PROVIDER" });
    expect(analysis.retryable).toBe(true);
    expect(analysis.remediation?.automatic).toBe(false);
    expect(analysis.remediation?.action).toBe("ADD_PROOF");
  });

  it("unknown rejection → human escalation, never a blind retry", () => {
    const analysis = classifyRejection({ rawReason: "Error code 42", source: "EXTERNAL_PROVIDER" });
    expect(analysis.category).toBe("UNKNOWN_ERROR");
    expect(analysis.retryable).toBe(false);
  });

  it("resubmission limits: max 3 attempts, then HUMAN_ACTION_REQUIRED", () => {
    const retryable = classifyRejection({ rawReason: "missing hashtag #ad", source: "EXTERNAL_PROVIDER" });
    expect(resubmissionDecision({ attemptCount: 1, analysis: retryable }).decision).toBe("REMEDIATE_AND_RESUBMIT");
    expect(resubmissionDecision({ attemptCount: 2, analysis: retryable }).decision).toBe("REMEDIATE_AND_RESUBMIT");
    const exhausted = resubmissionDecision({ attemptCount: 3, analysis: retryable });
    expect(exhausted.decision).toBe("HUMAN_ACTION_REQUIRED");
    expect(exhausted.reason).toContain("exhausted");
    expect(MAX_RESUBMISSION_ATTEMPTS).toBe(3);
  });

  it("non-retryable rejection immediately escalates to a human", () => {
    const nonRetryable = classifyRejection({ rawReason: "campaign closed", source: "EXTERNAL_PROVIDER" });
    const decision = resubmissionDecision({ attemptCount: 0, analysis: nonRetryable });
    expect(decision.decision).toBe("HUMAN_ACTION_REQUIRED");
  });
});

// ---------- §20–§23 Reward engine ----------

describe("Reward engine", () => {
  it("conservative reward state machine", () => {
    expect(REWARD_STATES).toContain("PARTIALLY_PAID");
    expect(isLegalRewardTransition("PENDING", "APPROVED")).toBe(true);
    expect(isLegalRewardTransition("PENDING", "PAID")).toBe(true); // direct approval+payment
    expect(isLegalRewardTransition("PAID", "PENDING")).toBe(false);
    expect(isLegalRewardTransition("ESTIMATED", "PAID")).toBe(false); // must pass PENDING
    expect(isLegalRewardTransition("REJECTED", "APPROVED")).toBe(false);
  });

  it("maps external signals conservatively — paid < target stays PARTIALLY_PAID", () => {
    const partial = mapExternalRewardSignal({ externalStatus: "paid", paidCents: 400, approvedCents: 500 });
    expect(partial.state).toBe("PARTIALLY_PAID");
    expect(partial.reason).toContain("never inflated");
    const full = mapExternalRewardSignal({ externalStatus: "payment sent", paidCents: 500, approvedCents: 500 });
    expect(full.state).toBe("PAID");
    const unknown = mapExternalRewardSignal({ externalStatus: "whatever" });
    expect(unknown.state).toBe("UNKNOWN");
  });

  it("reconciliation records variance with honest reasons only", () => {
    const rec = reconcileReward({
      advertisedCents: 5000,
      approvedCents: 4000,
      paidCents: 4000,
      externalReason: "Performance threshold not met",
      performanceThreshold: { metric: "views", value: 800, required: 1000 },
    });
    expect(rec.approvalVarianceCents).toBe(-1000);
    expect(rec.paymentVarianceCents).toBe(0);
    const kinds = rec.reasons.map((r) => r.kind);
    expect(kinds).toContain("EXTERNAL_DISCLOSURE");
    expect(kinds).toContain("PERFORMANCE_THRESHOLD");
    expect(kinds).toContain("APPROVAL_SHORTFALL");
  });

  it("unexplained variance is labeled UNKNOWN, never invented", () => {
    const rec = reconcileReward({ advertisedCents: 5000, approvedCents: 3000, paidCents: null, externalReason: null });
    expect(rec.reasons.some((r) => r.kind === "UNEXPLAINED" && r.evidence === "UNKNOWN")).toBe(true);
  });

  it("economics: PENDING reward → actual value/hour stays null (never estimated as earned)", () => {
    const econ = computeRewardEconomics({
      expectedValuePerHourCents: 2000,
      expectedApprovalProbability: 0.6,
      actualEffortHours: 4,
      paidRewardCents: null,
      approvedRewardCents: null,
      toolCostCents: 0,
      approvalState: "PENDING",
    });
    expect(econ.actualValuePerHourCents).toBeNull();
    expect(econ.note).toContain("never estimated as earned");
  });

  it("economics: PAID reward → actual value/hour computed with tool cost", () => {
    const econ = computeRewardEconomics({
      expectedValuePerHourCents: 2000,
      expectedApprovalProbability: 0.6,
      actualEffortHours: 4,
      paidRewardCents: 12000,
      approvedRewardCents: 12000,
      toolCostCents: 2000,
      approvalState: "PAID",
    });
    // (12000 - 2000) / 4 = 2500 c/h
    expect(econ.actualValuePerHourCents).toBe(2500);
    expect(econ.performanceDelta).toBe(25); // +25% vs expected 2000
    expect(econ.actualApproval).toBe("APPROVED");
  });

  it("economics: REJECTED → actual reward 0", () => {
    const econ = computeRewardEconomics({
      expectedValuePerHourCents: 2000,
      expectedApprovalProbability: null,
      actualEffortHours: 4,
      paidRewardCents: null,
      approvedRewardCents: null,
      toolCostCents: 0,
      approvalState: "REJECTED",
    });
    expect(econ.actualRewardCents).toBe(0);
    expect(econ.actualValuePerHourCents).toBe(0);
    expect(econ.actualApproval).toBe("REJECTED");
  });
});

// ---------- §24–§27 Completion ----------

describe("CampaignCompletionEngine", () => {
  const engine = new CampaignCompletionEngine();

  it("completes only when every condition is satisfied", () => {
    const complete = engine.evaluate({
      campaignId: "c1",
      campaignStatus: "EARNING",
      submissions: [{ submissionId: "s1", state: "ACCEPTED", required: true }],
      publishedPostCount: 1,
      requiredPostCount: 1,
      rewardState: "PAID",
      deadlinePassed: false,
      performanceThresholdMet: null,
      manualApprovalRequired: false,
      manualApprovalGiven: null,
    });
    expect(complete.eligible).toBe(true);
    expect(complete.recommendation).toBe("COMPLETE");
  });

  it("submission under review blocks completion", () => {
    const result = engine.evaluate({
      campaignId: "c1",
      campaignStatus: "SUBMITTED",
      submissions: [{ submissionId: "s1", state: "UNDER_REVIEW", required: true }],
      publishedPostCount: 1,
      requiredPostCount: 1,
      rewardState: "PENDING",
      deadlinePassed: false,
      performanceThresholdMet: null,
      manualApprovalRequired: false,
      manualApprovalGiven: null,
    });
    expect(result.eligible).toBe(false);
    expect(result.unsatisfied).toContain("submissions_accepted");
    expect(result.recommendation).toBe("WAIT");
  });

  it("multi-post campaign: 1/2 posts published is unsatisfied", () => {
    const result = engine.evaluate({
      campaignId: "c1",
      campaignStatus: "PUBLISHED",
      submissions: [],
      publishedPostCount: 1,
      requiredPostCount: 2,
      rewardState: null,
      deadlinePassed: false,
      performanceThresholdMet: null,
      manualApprovalRequired: false,
      manualApprovalGiven: null,
    });
    expect(result.eligible).toBe(false);
    expect(result.unsatisfied).toContain("content_published");
  });

  it("manual approval (autonomy ≥2) is a required condition", () => {
    const result = engine.evaluate({
      campaignId: "c1",
      campaignStatus: "EARNING",
      submissions: [{ submissionId: "s1", state: "ACCEPTED", required: true }],
      publishedPostCount: 1,
      requiredPostCount: 1,
      rewardState: "PAID",
      deadlinePassed: false,
      performanceThresholdMet: null,
      manualApprovalRequired: true,
      manualApprovalGiven: null,
    });
    expect(result.eligible).toBe(false);
    expect(result.unknowns).toContain("manual_approval");
  });

  it("expiry keeps the campaign open while a submission is under review", () => {
    const expiry = engine.evaluateExpiry({
      campaignId: "c1",
      deadline: "2026-01-01T00:00:00Z",
      now: "2026-06-01T00:00:00Z",
      submissions: [{ submissionId: "s1", state: "UNDER_REVIEW" }],
      rewardState: "PENDING",
      resubmissionWindowDays: null,
    });
    expect(expiry.action).toBe("KEEP_OPEN_UNDER_REVIEW");
  });

  it("expiry keeps the campaign open while a reward is pending", () => {
    const expiry = engine.evaluateExpiry({
      campaignId: "c1",
      deadline: "2026-01-01T00:00:00Z",
      now: "2026-06-01T00:00:00Z",
      submissions: [{ submissionId: "s1", state: "ACCEPTED" }],
      rewardState: "APPROVED",
      resubmissionWindowDays: null,
    });
    expect(expiry.action).toBe("KEEP_OPEN_REWARD_PENDING");
  });

  it("expiry respects an open resubmission window", () => {
    const expiry = engine.evaluateExpiry({
      campaignId: "c1",
      deadline: "2026-05-30T00:00:00Z",
      now: "2026-06-01T00:00:00Z", // 2 days after deadline
      submissions: [{ submissionId: "s1", state: "RESUBMISSION_REQUIRED" }],
      rewardState: null,
      resubmissionWindowDays: 7,
    });
    expect(expiry.action).toBe("KEEP_OPEN_RESUBMISSION_WINDOW");
  });

  it("expiry final when nothing is in flight", () => {
    const expiry = engine.evaluateExpiry({
      campaignId: "c1",
      deadline: "2026-01-01T00:00:00Z",
      now: "2026-06-01T00:00:00Z",
      submissions: [],
      rewardState: null,
      resubmissionWindowDays: null,
    });
    expect(expiry.action).toBe("EXPIRE_NOW");
  });

  it("capacity releases only at terminal states", () => {
    expect(engine.capacityReleaseDecision({ campaignStatus: "COMPLETED" }).release).toBe(true);
    expect(engine.capacityReleaseDecision({ campaignStatus: "EXPIRED" }).release).toBe(true);
    expect(engine.capacityReleaseDecision({ campaignStatus: "UNDER_REVIEW" }).release).toBe(false);
    expect(engine.capacityReleaseDecision({ campaignStatus: "SUBMITTED" }).release).toBe(false);
    expect(engine.capacityReleaseDecision({ campaignStatus: "EARNING" }).release).toBe(false);
    // Explicit configuration can allow early release.
    expect(engine.capacityReleaseDecision({ campaignStatus: "UNDER_REVIEW", explicitConfigAllowsEarlyRelease: true }).release).toBe(true);
  });

  it("replacement selection respects trust/economic/capacity constraints and never auto-joins", () => {
    const decision = selectReplacementCampaign({
      candidates: [
        { campaignId: "low-trust", name: "Low Trust", trustScore: 20, economicScore: 80, actualValuePerHourCents: null, sourceReliability: null, totalScore: 50 },
        { campaignId: "good", name: "Good", trustScore: 70, economicScore: 65, actualValuePerHourCents: 3000, sourceReliability: 75, totalScore: 68 },
      ],
      capacityAvailable: true,
    });
    expect(decision.selected?.campaignId).toBe("good");
    expect(decision.reason).toContain("human approval");
    const lowRank = decision.ranked.find((r) => r.candidate.campaignId === "low-trust")!;
    expect(lowRank.excludedReason).toContain("trust");
    // No capacity → nothing selected.
    expect(selectReplacementCampaign({ candidates: decision.ranked.map((r) => r.candidate), capacityAvailable: false }).selected).toBeNull();
  });
});

// ---------- §28–§30 Postmortem + learning + reliability ----------

describe("Campaign postmortem + learning + source reliability", () => {
  it("builds the postmortem comparing planned vs actual", () => {
    const pm = buildCampaignPostmortem({
      campaignId: "c1",
      planned: { effortHours: 4, rewardCents: 5000, approvalProbability: 0.7 },
      actual: { effortHours: 9, rewardCents: 3000, approval: "APPROVED", submissionAttempts: 2, rejectionReasons: ["missing hashtag #ad"], toolCostCents: 500, timeCostHours: 12 },
      contentPerformance: { "youtube.views": 1500 },
    });
    expect(pm.plannedEffortHours).toBe(4);
    expect(pm.actualEffortHours).toBe(9);
    expect(pm.lessons.some((l) => l.includes("under") && l.includes("125%"))).toBe(true);
    expect(pm.lessons.some((l) => l.includes("-40%"))).toBe(true);
    expect(pm.confidence).toBeGreaterThan(0);
  });

  it("learning entries never generalize from one campaign (confidence capped)", () => {
    const pm = buildCampaignPostmortem({
      campaignId: "c1",
      planned: { effortHours: 2, rewardCents: 1000, approvalProbability: 0.5 },
      actual: { effortHours: 2, rewardCents: 1000, approval: "APPROVED", submissionAttempts: 1, rejectionReasons: [], toolCostCents: 0, timeCostHours: 4 },
      contentPerformance: null,
    });
    const learning = extractCampaignLearning(pm, { campaignType: "AI_GENERATED_CONTENT", contentMode: "AI_GENERATED_CONTENT", toolsUsed: ["zai.image"], platform: "youtube", source: "manual" });
    expect(learning.length).toBeGreaterThan(0);
    for (const entry of learning) {
      expect(entry.evidenceCount).toBe(1);
      expect(entry.confidence).toBeLessThanOrEqual(25);
    }
  });

  it("source reliability withholds a score below 3 campaigns", () => {
    const stats = computeSourceReliability({
      source: "whop",
      campaigns: [
        { approval: "APPROVED", actualRewardCents: 5000, advertisedRewardCents: 5000, actualValuePerHourCents: 2000, reviewTimeHours: 24, completed: true },
        { approval: "REJECTED", actualRewardCents: 0, advertisedRewardCents: 4000, actualValuePerHourCents: 0, reviewTimeHours: 48, completed: true },
      ],
    });
    expect(stats.reliabilityScore).toBeNull();
    expect(stats.notes.some((n) => n.includes("minimum 3"))).toBe(true);
  });

  it("source reliability computes approval rate + variance with enough data", () => {
    const stats = computeSourceReliability({
      source: "whop",
      campaigns: [
        { approval: "APPROVED", actualRewardCents: 5000, advertisedRewardCents: 5000, actualValuePerHourCents: 2000, reviewTimeHours: 24, completed: true },
        { approval: "REJECTED", actualRewardCents: 0, advertisedRewardCents: 4000, actualValuePerHourCents: 0, reviewTimeHours: 48, completed: true },
        { approval: "APPROVED", actualRewardCents: 3000, advertisedRewardCents: 4000, actualValuePerHourCents: 1500, reviewTimeHours: 24, completed: true },
        { approval: "APPROVED", actualRewardCents: 4000, advertisedRewardCents: 4000, actualValuePerHourCents: 1800, reviewTimeHours: 12, completed: false },
      ],
    });
    expect(stats.reliabilityScore).not.toBeNull();
    expect(stats.approvalRate).toBe(75);
    expect(stats.rejectionRate).toBe(25);
    expect(stats.averageValuePerHourCents).toBeGreaterThan(0);
  });
});

// ---------- §35 Notifications ----------

describe("NotificationEngine (never spams)", () => {
  it("deduplicates identical notifications within the window", () => {
    const engine = new NotificationEngine();
    const first = engine.notify({ kind: "SUBMISSION_REJECTED", campaignId: "c1", submissionId: "s1", title: "Rejected", body: "Missing hashtag", correlationId: "corr" });
    expect(first).not.toBeNull();
    const duplicate = engine.notify({ kind: "SUBMISSION_REJECTED", campaignId: "c1", submissionId: "s1", title: "Rejected", body: "Missing hashtag", correlationId: "corr2" });
    expect(duplicate).toBeNull(); // suppressed
    // Different submission → not a duplicate.
    const other = engine.notify({ kind: "SUBMISSION_REJECTED", campaignId: "c1", submissionId: "s2", title: "Rejected", body: "Other", correlationId: "corr3" });
    expect(other).not.toBeNull();
    expect(engine.list()).toHaveLength(2);
  });

  it("dedup key is deterministic per event identity", () => {
    expect(notificationDedupKey({ kind: "REWARD_PAID", campaignId: "c1", submissionId: "s1" }))
      .toBe(notificationDedupKey({ kind: "REWARD_PAID", campaignId: "c1", submissionId: "s1" }));
    expect(notificationDedupKey({ kind: "REWARD_PAID", campaignId: "c1", submissionId: "s1" }))
      .not.toBe(notificationDedupKey({ kind: "REWARD_APPROVED", campaignId: "c1", submissionId: "s1" }));
  });

  it("severity defaults by kind; markRead flips unread", () => {
    const engine = new NotificationEngine();
    const n = engine.notify({ kind: "HUMAN_ACTION_REQUIRED", campaignId: "c1", title: "t", body: "b", correlationId: "c" })!;
    expect(n.severity).toBe("critical");
    expect(engine.unread()).toHaveLength(1);
    engine.markRead(n.id);
    expect(engine.unread()).toHaveLength(0);
  });
});
