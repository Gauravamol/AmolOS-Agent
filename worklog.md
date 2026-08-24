# Worklog — AmolOS-Agent

---
Task ID: 1
Agent: main (Super Z)
Task: Continue the AmolOS-Agent project (uploaded AmolOS-Agent.zip) — bootstrap Phase 1 verification, then implement Phase 2 campaign intelligence, on the sandbox platform.

Work Log:
- Explored uploaded monorepo (Explore subagent): Phase 1 code fully written but never provisioned (no install, no migrations, no .env, no commits); latent bugs everywhere.
- Loaded fullstack-dev skill; ran init-fullstack.sh; merged the AmolOS monorepo into /home/z/my-project root, keeping platform plumbing (.zscripts/, Caddyfile, mini-services mechanism).
- Root package.json adapted: dev = `cd apps/dashboard && next dev -p 3000 | tee ../../dev.log`; db:push = migrate+seed (dev.sh compatibility); added drizzle-kit + typescript-eslint devDeps; bunfig.toml sets linker=hoisted (bun 1.3 defaults to isolated, breaking npm-workspaces-style resolution).
- Generated drizzle migrations (packages/db/drizzle/0000_*.sql), created .env (admin/AmolAdmin!2026), migrated + seeded.
- Phase 1 fixes (all genuine latent bugs): extensionless barrel imports (NodeNext); claimNextDueTask raw RETURNING snake_case → drizzle .returning(); better-sqlite3 sync-only transactions → state-machine store/service made synchronous for true atomicity; CryptoKey/Uint8Array<ArrayBuffer> typing; login page useSearchParams Suspense; webpack extensionAlias for .js→.ts workspace imports; ESLint 9 flat config; providers info(): ProviderInfo.
- Added Phase 1 tests (36 total) and committed `phase-1-foundation`.
- Phase 2 implementation: new @amolos/intelligence (RuleExtractionEngine, ScoringService trust/economic/effort/risk/audience-fit, DecisionEngine JOIN/SKIP/REVIEW with tunable thresholds); IntelligenceRepo + SettingsRepo; campaign_scoring job chained from intake (JOIN→CANDIDATE, SKIP→PAUSED, REVIEW→stays ANALYZING); scheduler keepAlive; agent as mini-service worker (mini-services/agent).
- Whop API verified via web search against docs.whop.com (base api.whop.com/api/v1, Bearer): real /user health check implemented; discovery honestly UNSUPPORTED (no public campaign endpoint). GmailReader: documented Google OAuth/Gmail v1 client, honest REQUIRES_CREDENTIALS.
- Dashboard Phase 2 UI: campaign detail (decision/scores/rules panels with evidence badges), campaigns list + overview stats, functional Settings page (PUT /api/settings, audit-logged).
- E2E browser verification (agent-browser): login → create campaign ($4.50 CPM) → agent processes intake+scoring within seconds → REVIEW at default thresholds → lowered join threshold to 50 via Settings UI → re-score → JOIN → CANDIDATE → restored 65. Found + fixed: dashboard cwd database-path bug (relative DATABASE_PATH created a second empty DB → 500 on login; now resolved against repo root via .env root detection), CPM integer-cents semantics (form rejected its own "$1.50" example).
- Final gates: 62/62 tests, typecheck, lint, build all green. Committed `phase-2-campaign-intelligence`.

Stage Summary:
- Deliverable: fully working AmolOS-Agent on the platform preview (port 3000) — dashboard + persistent agent worker sharing one SQLite (WAL) database at data/amolos.db.
- Admin credentials: admin / AmolAdmin!2026 (in .env; changeable).
- Milestone commits: phase-1-foundation, phase-2-campaign-intelligence.
- Screenshots: download/dashboard-overview.png, campaigns-list.png, campaign-detail.png, logs-page.png, dashboard-mobile.png.
- Verified statuses: manual source READY; whop REQUIRES_CREDENTIALS (discovery honestly unsupported); gmail REQUIRES_CREDENTIALS; youtube/instagram/zai REQUIRES_CREDENTIALS; LLM Phase 3.
- Next phases per directive: Phase 3 (Z.AI/Ollama LLM adapter + content planning), Phase 4 (generation), Phase 5–6 (publishing/submissions + OAuth), Phase 7 (analytics), Phase 8+ (autonomy levels), Phase 10 (hardening).

---
Task ID: 2
Agent: main (Super Z)
Task: Phase 3 — Autonomous Content Intelligence, Campaign Requirement Compilation & Content Operations (per Phase 3 Master Execution Directive).

Work Log:
- INSPECT: reviewed Phase 2 state (62 tests green, 2 commits); loaded LLM skill (Z.AI SDK: ZAI.create() → chat.completions.create, backend-only).
- Built @amolos/content package (14 modules): ContentRequirements tri-state model (booleans never collapsed; null=UNKNOWN), deterministic signal extraction (campaign text = DATA), RequirementCompiler with per-field evidence, ContentModeClassifier (deterministic priority; LLM assist restricted: fill-only-UNKNOWN, candidate-modes-only, verbatim-quote validation), conflict/ambiguity detectors (RULE_CONFLICT/RULE_AMBIGUITY → HUMAN_ACTION_REQUIRED), ExecutionPlanBuilder (7 modes × canonical workflows; generation gating with defensive AI-prohibition check), ContentStrategyEngine/ComplianceEngine/ContentQualityScorer, Meme/Story/Organic engines, priority/capacity/daily-planner.
- LLM layer: ZAIProvider (SDK mode live: glm-4-plus zero-cost in sandbox; HTTP Bearer mode for production keys), OllamaProvider (text-only fallback, honest health), LlmRegistry, LlmExecutor (Zod-validate/retry/record) + engine recorders (prompt versions stored).
- DB migration 0001: 12 Phase 3 tables; 5 new repos wired into Repos container.
- Agent: requirement_compilation job chained from campaign_scoring (+ backfill scan), content_planning scan every 60s (plans only ACTIVE campaigns per plan requirements; PROVIDED/NO_CONTENT/REPOST never generate), daily_planning; 9 new event types.
- Dashboard: campaign detail (content mode panel, tri-state matrix, evidence table, conflicts, execution plan, strategy, compliance), human Approve/Join/Pause buttons (autonomy level 2), content-mode column, /content hub + 6 sub-pages, capacity+planner settings.
- Fixed during testing: 10+ signal pattern gaps (found by the test matrix), NO_CONTENT classifier strictness (actionOnly flag), LLM merge rule bug (LLM could override confident deterministic mode — now impossible), disclosure regex \b-before-# bug, ambiguity-blocking enforcement, §25 recording gap (strategy/classification calls now recorded).
- Gates: 160/160 tests, typecheck, lint, build — all green. Committed `phase-3-content-intelligence`.
- Browser E2E (live): PROVIDED_CONTENT (no generation, "do NOT generate" action), AI_GENERATED_CONTENT (generation required · REQUIRES_EXTERNAL_SERVICE), ORIGINAL_CONTENT (REVIEW 64/100 → human Approve → ACTIVE → real glm-4-plus strategy: DRAFT, compliance PASS, quality 82-87, self-repaired on attempt 2 once, prompt-versioned execution log), HYBRID (dual asset tracks + provenance note).

Stage Summary:
- The system now answers "what does this campaign require me to publish?" before any content work; generation is invoked only when required and never when prohibited.
- Live LLM: Z.AI SDK session (FREE_WITH_LIMITS, glm-4-plus) — real strategy generation verified end-to-end with human approval gate.
- Admin: admin / AmolAdmin!2026. Screenshots in download/ (campaigns-modes, ai-campaign-detail, original-strategy-llm, hybrid-campaign).
- Known honest gaps: strategy generation requires LLM (REQUIRES_EXTERNAL_SERVICE without one); asset import/generation is Phase 4 (plans reference it, never faked); audience insights INSUFFICIENT_DATA until analytics phase.
- Next: Phase 4 — content generation and asset pipeline (ImageProvider/VideoProvider, asset storage, technical validation, provenance, regeneration, cost control).

---
Task ID: 3
Agent: main (Super Z)
Task: Phase 4 — Campaign Research + Resource Intelligence + Creator Example Analysis + Asset Intelligence + Content Generation (per Phase 4 Master Execution Directive).

Work Log:
- INSPECT: verified environment capabilities — ffmpeg/ffprobe present; Z.AI SDK exposes REAL images.generations, video.generations+async.result, chat.completions.createVision (vision/OCR), audio.asr. Phase 3 gap analysis done.
- Built @amolos/research: CampaignResearchAgent (evidence-classified report), ResourceDiscovery (URL extraction + 14 resource types + provenance), creator-example analysis + CampaignPatternEngine (OBSERVED/INFERRED/UNKNOWN separation), benchmark, effort analysis, WhopCampaignResearchProvider (honest: 6/7 capabilities UNSUPPORTED — no public endpoints).
- Asset intelligence: sha256, pure-JS image dimension parsing, dHash perceptual hash + duplicate detection (EXACT/NEAR), ffprobe video inspection (real — tested against a generated video).
- Media providers: ZAIImageProvider (REAL generation; magic-byte format sniffing — SDK returns JPEG), ZAIVideoProvider (async job+poll), ZaiVisionAnalyzer (REAL OCR/visual inspection), MediaProviderRegistry (zero-cost-first).
- Self-evaluation engine: technical+vision+compliance → PASS/REVISE/REGENERATE/HUMAN_ACTION_REQUIRED. Generation workflow with bounded retries (3).
- Postmortem + learning hypothesis models (conservative: single post never proves).
- DB migration 0002 (4 new tables + asset columns); 3 new agent jobs (campaign_research, content_generation, content_self_evaluation) chained: compilation → research → (strategy) → generation → self-eval.
- Dashboard: /campaigns/[id]/research report page (capability audit, resources, examples, patterns, inferences, unknowns, recommendations with WHY+EVIDENCE), research strip, /content/self-evaluation + postmortems + learning.
- Live pipeline bugs found & fixed: LLM JSON defect (unquoted hashtag tokens) → repairJson in core; durationSeconds=0 normalization; strategy→generation chaining; vision module wrapper bug (returned chat.completions instead of {completions}).
- Gates: 183/183 tests, typecheck, lint, build — all green. Committed phase-4-campaign-research-and-content-generation.
- LIVE E2E: AI-image campaign → research recommends AI_GENERATED_CONTENT → human approve → real glm-4-plus strategy (PASS) → REAL Z.AI image generated (92KB JPEG, checksum, provenance) → REAL vision self-evaluation (PASS, technical 100/visual 90/brand 90/overall 85) → postmortem + hypothesis registered.

Stage Summary:
- Whop capabilities actually supported: NONE for research (6 UNSUPPORTED + metadata REQUIRES_CREDENTIALS) — verified against docs.whop.com; never fabricated.
- Real verified providers: Z.AI LLM (glm-4-plus strategy generation), Z.AI image generation (live, 92KB asset in storage/content/), Z.AI vision (live self-evaluation), ffprobe (local).
- Generated asset: download/generated-lumen-lamp.jpg; screenshots: research-report.png, ai-campaign-full-pipeline.png.
- Honest gaps: video generation provider verified as code+tests but not exercised live (long-running); JPEG perceptual hash unsupported (checksum-only near-dup for JPEG); postmortems INSUFFICIENT_DATA until analytics phase.
- Next: Phase 5 — publishing & submissions (YouTube/Instagram OAuth, platform adapters, submission workflow).

---
Task ID: 4
Agent: main (Super Z)
Task: Phase 5 — Autonomous Content Operations + Publishing + Video Self-Inspection + Analytics + Learning.

Work Log:
- INSPECT: confirmed Phase 4 state (research, asset intelligence, real Z.AI image gen + vision self-eval); checked SDK audio.asr + video APIs.
- Built SSRF-safe ResourceFetcher: DNS resolve + private-IP block (IPv4/IPv6/metadata) + redirect revalidation + size/MIME limits + magic-byte validation; injectable DNS for testing.
- Video self-inspection: ffmpeg frame extraction (9 timestamps) + vision-on-frames (OCR + visual) + ASR audio transcript + black/frozen detection + hook analysis. Real ffmpeg tested.
- Publishing providers: YouTubeProvider (official Data API v3 resumable upload + verify), InstagramProvider (Graph API two-phase container). Idempotency-keyed; honest REQUIRES_CREDENTIALS; no fake engagement.
- Analytics: YouTubeAnalyticsAdapter + InstagramAnalyticsAdapter; append-only snapshots; performance normalization (YouTube views ≠ Instagram reach; likes comparable); engagement rate with INSUFFICIENT_DATA fallback.
- Agent jobs: resource_download (SSRF), video_self_inspection (ffmpeg), publishing (official API + idempotency + verification + analytics chain), analytics_collection, campaign_expiry_check, campaign_replacement (trust/economic/capacity constraints).
- Dashboard: /publishing (platform posts), /analytics (capabilities + normalized snapshots), /experiments.
- DB migration 0003: platform_posts, analytics_snapshots.
- Gates: 208/208 tests, typecheck, lint, build — all green. Committed phase-5-autonomous-content-operations.

Stage Summary:
- Real verified capabilities: SSRF protection (tested with mocked + real DNS), ffmpeg video inspection (real, black-frame detected on a generated video), YouTube publishing (mocked API), Instagram publishing (mocked API), analytics normalization (tested).
- Honest gaps: no live YouTube/Instagram credentials → REQUIRES_CREDENTIALS; Instagram requires public media URL (Graph API limitation); analytics empty without tokens (INSUFFICIENT_DATA, never fabricated); campaign replacement recommends but does not auto-join at autonomy level 2.
- Next: Phase 6 — submissions & proof management.
