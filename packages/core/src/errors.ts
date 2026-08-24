/**
 * Canonical error taxonomy (spec §35). Every error raised by the platform
 * carries a code, retryability, severity, source and correlation id.
 * Errors are never silently swallowed; unhandled ones reach ErrorLog.
 */

export const ERROR_CODES = [
  "VALIDATION_ERROR",
  "AUTHENTICATION_ERROR",
  "AUTHORIZATION_ERROR",
  "RATE_LIMIT_ERROR",
  "NETWORK_ERROR",
  "EXTERNAL_SERVICE_ERROR",
  "UNSUPPORTED_OPERATION",
  "CONFIGURATION_ERROR",
  "DATABASE_ERROR",
  "COMPLIANCE_ERROR",
  "HUMAN_ACTION_REQUIRED",
  "CONFLICT_ERROR",
  "UNKNOWN_ERROR",
  // Phase 6 (§44): submission/proof/reward error taxonomy.
  "SUBMISSION_VALIDATION_ERROR",
  "PROOF_ERROR",
  "EXTERNAL_SUBMISSION_ERROR",
  "REJECTION_ERROR",
  "REWARD_ERROR",
  "DEADLINE_ERROR",
  "ACCOUNT_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorSeverity = "low" | "medium" | "high" | "critical";

const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set([
  "RATE_LIMIT_ERROR",
  "NETWORK_ERROR",
  "EXTERNAL_SERVICE_ERROR",
  "DATABASE_ERROR",
  "EXTERNAL_SUBMISSION_ERROR",
]);

const DEFAULT_SEVERITY: Record<ErrorCode, ErrorSeverity> = {
  VALIDATION_ERROR: "low",
  AUTHENTICATION_ERROR: "high",
  AUTHORIZATION_ERROR: "high",
  RATE_LIMIT_ERROR: "medium",
  NETWORK_ERROR: "medium",
  EXTERNAL_SERVICE_ERROR: "medium",
  UNSUPPORTED_OPERATION: "medium",
  CONFIGURATION_ERROR: "high",
  DATABASE_ERROR: "high",
  COMPLIANCE_ERROR: "high",
  HUMAN_ACTION_REQUIRED: "high",
  CONFLICT_ERROR: "medium",
  UNKNOWN_ERROR: "high",
  SUBMISSION_VALIDATION_ERROR: "medium",
  PROOF_ERROR: "high",
  EXTERNAL_SUBMISSION_ERROR: "medium",
  REJECTION_ERROR: "medium",
  REWARD_ERROR: "high",
  DEADLINE_ERROR: "high",
  ACCOUNT_ERROR: "high",
};

export interface StructuredErrorFields {
  code: ErrorCode;
  message: string;
  retryable?: boolean;
  severity?: ErrorSeverity;
  source?: string;
  correlationId?: string;
  cause?: unknown;
  details?: Record<string, unknown>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly severity: ErrorSeverity;
  readonly source: string;
  readonly correlationId: string | undefined;
  readonly timestamp: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(fields: StructuredErrorFields) {
    super(fields.message, { cause: fields.cause });
    this.name = "AppError";
    this.code = fields.code;
    this.retryable =
      fields.retryable ?? RETRYABLE_CODES.has(fields.code);
    this.severity = fields.severity ?? DEFAULT_SEVERITY[fields.code];
    this.source = fields.source ?? "unknown";
    this.correlationId = fields.correlationId;
    this.timestamp = new Date().toISOString();
    this.details = fields.details;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      severity: this.severity,
      source: this.source,
      timestamp: this.timestamp,
      correlation_id: this.correlationId,
      details: this.details,
    };
  }
}

/** Normalize any thrown value into a structured AppError. */
export function toAppError(err: unknown, source = "unknown", correlationId?: string): AppError {
  if (err instanceof AppError) {
    return err.correlationId || !correlationId ? err : new AppError({ ...err, correlationId });
  }
  const message = err instanceof Error ? err.message : String(err);
  return new AppError({
    code: "UNKNOWN_ERROR",
    message,
    source,
    correlationId,
    cause: err,
  });
}
