/**
 * Human Escalation Engine + Pause/Resume (Phase 5 addendum §20, §21).
 *
 * The agent asks the user only when necessary, with a PRECISE question.
 * Human intervention must NOT reset the workflow — the agent persists
 * workflow_state / checkpoint / question / required_input / campaign_id
 * / task_id / correlation_id so it can resume from the exact checkpoint
 * after the user responds.
 *
 * The question must be precise. Example:
 *   "Campaign requires Platform X phone verification. Complete the verification
 *    to resume the workflow at ACCOUNT_VERIFICATION."
 *
 * Not:
 *   "Something went wrong."
 */

export type EscalationReason =
  | "CAMPAIGN_AMBIGUITY"
  | "MISSING_SOURCE"
  | "MISSING_CREDENTIAL"
  | "OTP_REQUIRED"
  | "CAPTCHA_REQUIRED"
  | "TWO_FACTOR_REQUIRED"
  | "PAYMENT_APPROVAL_REQUIRED"
  | "IDENTITY_VERIFICATION_REQUIRED"
  | "COPYRIGHT_UNCERTAINTY"
  | "UNSUPPORTED_TOOL"
  | "UNSUPPORTED_PLATFORM_CAPABILITY"
  | "REPEATED_GENERATION_FAILURE"
  | "LOW_CONFIDENCE"
  | "PROVIDER_FALLBACK_EXHAUSTED"
  | "NEW_ACCOUNT_AUTHORIZATION_REQUIRED"
  | "NEW_EMAIL_IDENTITY_AUTHORIZATION_REQUIRED"
  | "TASK_TYPE_AMBIGUITY"
  | "RULE_AMBIGUITY"
  | "RULE_CONFLICT"
  | "OTHER";

export interface HumanCheckpoint {
  /** Stable checkpoint id (UUID or similar). */
  id: string;
  campaignId: string | null;
  taskId: string | null;
  correlationId: string;
  /** The workflow step the agent paused at. */
  checkpoint: string;
  /** Why the agent paused. */
  reason: EscalationReason;
  /** The precise question for the user. */
  question: string;
  /** Required input from the user (e.g. "OTP code", "yes/no", "credential"). */
  requiredInput: string;
  /** The workflow state to resume from. */
  workflowState: Record<string, unknown>;
  /** When the checkpoint was created. */
  createdAt: string;
  /** When the user responded (null until then). */
  resolvedAt: string | null;
  /** The user's response (null until resolved). */
  response: string | null;
  /** Whether the user's response allowed the workflow to resume. */
  resumeOutcome: "RESUMED" | "CANCELLED" | "ESCALATED_FURTHER" | null;
}

export interface EscalationRequest {
  campaignId?: string | null;
  taskId?: string | null;
  correlationId: string;
  checkpoint: string;
  reason: EscalationReason;
  question: string;
  requiredInput: string;
  /** State to persist for resume. */
  workflowState?: Record<string, unknown>;
}

/**
 * HumanEscalationEngine.
 *
 * In-memory checkpoint store (production uses a DB-backed repo). The
 * engine composes a precise question template per escalation reason so
 * the user always knows what action to take and where the workflow
 * will resume.
 */
export class HumanEscalationEngine {
  private readonly checkpoints = new Map<string, HumanCheckpoint>();

  /** Compose a precise question for the given escalation reason. */
  composeQuestion(req: EscalationRequest): string {
    const templates: Record<EscalationReason, (r: EscalationRequest) => string> = {
      CAMPAIGN_AMBIGUITY: (r) => `Campaign material is materially ambiguous at ${r.checkpoint}. Confirm the intended workflow to resume.`,
      MISSING_SOURCE: (r) => `A required source asset is missing at ${r.checkpoint}. Provide the source URL/file to resume.`,
      MISSING_CREDENTIAL: (r) => `A required credential is missing at ${r.checkpoint} for ${r.requiredInput}. Configure it in Integrations to resume.`,
      OTP_REQUIRED: (r) => `Platform requires OTP verification at ${r.checkpoint}. Complete the verification to resume the workflow at ${r.checkpoint}.`,
      CAPTCHA_REQUIRED: (r) => `Platform requires CAPTCHA at ${r.checkpoint}. Solve the CAPTCHA to resume the workflow at ${r.checkpoint}.`,
      TWO_FACTOR_REQUIRED: (r) => `Platform requires 2FA at ${r.checkpoint}. Complete the second factor to resume the workflow at ${r.checkpoint}.`,
      PAYMENT_APPROVAL_REQUIRED: (r) => `Payment approval required at ${r.checkpoint}: ${r.requiredInput}. Approve the payment to resume the workflow at ${r.checkpoint}.`,
      IDENTITY_VERIFICATION_REQUIRED: (r) => `Identity verification required at ${r.checkpoint}. Complete verification to resume the workflow at ${r.checkpoint}.`,
      COPYRIGHT_UNCERTAINTY: (r) => `Copyright/licensing status unclear for the source material at ${r.checkpoint}. Confirm authorization to resume.`,
      UNSUPPORTED_TOOL: (r) => `No supported tool available for ${r.requiredInput} at ${r.checkpoint}. Configure a compatible provider to resume.`,
      UNSUPPORTED_PLATFORM_CAPABILITY: (r) => `Platform does not officially support ${r.requiredInput} at ${r.checkpoint}. Confirm an alternative or accept the workflow cannot proceed.`,
      REPEATED_GENERATION_FAILURE: (r) => `Generation failed repeatedly at ${r.checkpoint} after the configured maximum attempts. Provide guidance or approve a different approach to resume.`,
      LOW_CONFIDENCE: (r) => `Task confidence is low at ${r.checkpoint} (${r.requiredInput}). Confirm the inferred workflow to resume.`,
      PROVIDER_FALLBACK_EXHAUSTED: (r) => `All compatible providers failed at ${r.checkpoint} for ${r.requiredInput}. Configure a new provider or accept the workflow cannot proceed.`,
      NEW_ACCOUNT_AUTHORIZATION_REQUIRED: (r) => `A new platform account is required at ${r.checkpoint}. Authorize account creation to resume (do NOT use to evade platform restrictions).`,
      NEW_EMAIL_IDENTITY_AUTHORIZATION_REQUIRED: (r) => `A new email identity is required at ${r.checkpoint}. Authorize identity provisioning via an approved mechanism to resume.`,
      TASK_TYPE_AMBIGUITY: (r) => `Task type cannot be confidently inferred at ${r.checkpoint}. Confirm the intended workflow (e.g. podcast clipping vs video editing) to resume.`,
      RULE_AMBIGUITY: (r) => `Campaign rules are materially ambiguous at ${r.checkpoint}. Confirm the intended interpretation to resume.`,
      RULE_CONFLICT: (r) => `Campaign rules conflict at ${r.checkpoint}: ${r.requiredInput}. Confirm the resolution to resume.`,
      OTHER: (r) => `Workflow paused at ${r.checkpoint}: ${r.question}`,
    };
    const fn = templates[req.reason];
    return fn ? fn(req) : req.question;
  }

  /** Create a checkpoint and persist the workflow state for resume. */
  pause(req: EscalationRequest): HumanCheckpoint {
    const id = `ckpt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const checkpoint: HumanCheckpoint = {
      id,
      campaignId: req.campaignId ?? null,
      taskId: req.taskId ?? null,
      correlationId: req.correlationId,
      checkpoint: req.checkpoint,
      reason: req.reason,
      question: this.composeQuestion(req),
      requiredInput: req.requiredInput,
      workflowState: req.workflowState ?? {},
      createdAt: new Date().toISOString(),
      resolvedAt: null,
      response: null,
      resumeOutcome: null,
    };
    this.checkpoints.set(id, checkpoint);
    return checkpoint;
  }

  /** Resolve a checkpoint with the user's response; resume the workflow. */
  resolve(id: string, response: string, outcome: HumanCheckpoint["resumeOutcome"]): HumanCheckpoint | null {
    const cp = this.checkpoints.get(id);
    if (!cp) return null;
    const updated: HumanCheckpoint = {
      ...cp,
      resolvedAt: new Date().toISOString(),
      response,
      resumeOutcome: outcome,
    };
    this.checkpoints.set(id, updated);
    return updated;
  }

  /** Get a checkpoint by id (for the resume path). */
  get(id: string): HumanCheckpoint | null {
    return this.checkpoints.get(id) ?? null;
  }

  /** List open (unresolved) checkpoints — for the dashboard queue. */
  openCheckpoints(): HumanCheckpoint[] {
    return [...this.checkpoints.values()].filter((c) => c.resolvedAt === null);
  }

  /** List all checkpoints (audit view). */
  all(): HumanCheckpoint[] {
    return [...this.checkpoints.values()];
  }
}

/**
 * ResumeGuard — wraps the workflow resume path so that the agent never
 * silently drops a checkpoint. The resume function must be explicitly
 * called with the resolved checkpoint; otherwise the workflow stays
 * paused.
 */
export class ResumeGuard {
  constructor(private readonly engine: HumanEscalationEngine) {}

  /**
   * Resume the workflow at the given checkpoint id.
   * The required input must be provided — an empty response cannot resume
   * the workflow (the operator must actually act on the question).
   */
  resume(id: string, response: string): { ok: true; checkpoint: HumanCheckpoint } | { ok: false; reason: string } {
    const cp = this.engine.get(id);
    if (!cp) return { ok: false, reason: "Checkpoint not found." };
    if (cp.resolvedAt) return { ok: false, reason: `Checkpoint already resolved at ${cp.resolvedAt}.` };
    if (!response || response.trim().length === 0) {
      return { ok: false, reason: `Response required (${cp.requiredInput}) — the workflow stays paused until the operator acts.` };
    }
    const resolved = this.engine.resolve(id, response, "RESUMED");
    if (!resolved) return { ok: false, reason: "Failed to resolve checkpoint." };
    return { ok: true, checkpoint: resolved };
  }
}
