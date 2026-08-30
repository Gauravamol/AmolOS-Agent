/**
 * CredentialVault — the runtime credential management service.
 *
 * Design guarantees:
 *   • Secrets are encrypted (AES-256-GCM) before they touch the database and
 *     are only ever decrypted in-process for agent use. No API response,
 *     event row, or log line ever contains a secret.
 *   • Add / replace ANY credential at ANY time — the agent resolves from the
 *     vault on every job run, so an update takes effect immediately, without
 *     a restart and without editing .env.
 *   • Verification is REAL: a credential only becomes VERIFIED when the
 *     platform's official endpoint accepted it.
 *   • Status is honest: replaced/never-verified credentials stay UNVERIFIED,
 *     failed verifications and observed auth failures become INVALID, and
 *     "no automated check exists" is never reported as verified.
 */

import { AppError } from "@amolos/core";
import type { CredentialRepo, CredentialRow, Repos } from "@amolos/db";
import type { TokenCipher } from "@amolos/security";
import { getKindSpec, getPlatformSpec } from "./specs.js";
import { previewField } from "./mask.js";
import { googleTokenRefresh, verifyCredential } from "./verify.js";
import type {
  CredentialKind,
  CredentialPublic,
  CredentialStatus,
  ResolvedCredential,
  VerifyOutcome,
} from "./types.js";

export interface VaultDeps {
  repos: Pick<Repos, "credentials"> | Repos;
  cipher: TokenCipher;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
}

/** Result of resolving a credential for agent use, with the failure reason. */
export type ResolutionResult =
  | { ok: true; credential: ResolvedCredential }
  | { ok: false; code: "NO_CREDENTIAL" | "INVALID_ONLY"; reason: string };

interface TokenState {
  accessToken: string;
  expiresAt: string;
}

const STATUS_PRIORITY: Record<string, number> = {
  VERIFIED: 0,
  UNVERIFIED: 1,
  EXPIRED: 2,
  INVALID: 3,
  DISABLED: 4,
};

export class CredentialVault {
  private readonly repo: CredentialRepo;
  private readonly cipher: TokenCipher;
  private readonly fetchImpl: typeof fetch;
  private readonly clock: () => Date;

  constructor(deps: VaultDeps) {
    this.repo = deps.repos.credentials;
    this.cipher = deps.cipher;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.clock = deps.clock ?? (() => new Date());
  }

  /** The fetch implementation this vault (and providers built from it) use. */
  get fetch(): typeof fetch {
    return this.fetchImpl;
  }

  // ------------------------------------------------------------------ public

  list(): CredentialPublic[] {
    return this.repo.list().map((row) => this.toPublic(row));
  }

  get(id: string): CredentialPublic | null {
    const row = this.repo.getById(id);
    return row ? this.toPublic(row) : null;
  }

  history(id: string, limit = 100) {
    return this.repo.listEvents(id, limit);
  }

  /**
   * Store a new credential. `fields` must exactly satisfy the platform+kind
   * spec (required fields present, no unknown fields, values non-empty).
   */
  create(input: {
    platform: string;
    kind: CredentialKind;
    label: string;
    accountIdentifier?: string | null;
    fields: Record<string, string>;
    actor: string;
  }): CredentialPublic {
    const platform = input.platform.trim().toLowerCase();
    const label = input.label.trim();
    if (!label) {
      throw new AppError({ code: "VALIDATION_ERROR", message: "Label is required", source: "credentials.vault" });
    }
    const kindSpec = this.validateFields(platform, input.kind, input.fields);
    const fieldNames = kindSpec.fields.map((f) => f.name);
    const maskedPreview: Record<string, string> = {};
    for (const field of kindSpec.fields) {
      maskedPreview[field.name] = previewField(input.fields[field.name] ?? "", field.secret);
    }
    const encrypted = this.cipher.encrypt(this.canonicalize(input.fields, fieldNames));
    const row = this.repo.insert({
      platform,
      kind: input.kind,
      label,
      encryptedSecret: encrypted,
      fieldNames,
      maskedPreview,
      accountIdentifier: input.accountIdentifier?.trim() || null,
    });
    this.repo.appendEvent(row.id, "created", input.actor, {
      platform,
      kind: input.kind,
      label,
      version: 1,
      fields: fieldNames,
    });
    return this.toPublic(row);
  }

  /**
   * Replace the secret (password changed on the platform, token rotated…).
   * The full field set is required (fields are write-only — the old values
   * are never shown to prefill), the version is bumped, and all derived
   * state (verification, cached tokens) honestly resets.
   */
  replaceSecret(id: string, input: { fields: Record<string, string>; actor: string }): CredentialPublic {
    const row = this.requireRow(id);
    const kindSpec = this.validateFields(row.platform, row.kind as CredentialKind, input.fields);
    const fieldNames = kindSpec.fields.map((f) => f.name);
    const maskedPreview: Record<string, string> = {};
    for (const field of kindSpec.fields) {
      maskedPreview[field.name] = previewField(input.fields[field.name] ?? "", field.secret);
    }
    const encrypted = this.cipher.encrypt(this.canonicalize(input.fields, fieldNames));
    const nextVersion = row.version + 1;
    this.repo.replaceSecret(id, { encryptedSecret: encrypted, fieldNames, maskedPreview, version: nextVersion });
    this.repo.appendEvent(id, "secret_replaced", input.actor, {
      version: nextVersion,
      fields: fieldNames,
      reason: "secret replaced — verification state reset",
    });
    const updated = this.repo.getById(id);
    if (!updated) throw new AppError({ code: "DATABASE_ERROR", message: "Credential vanished during replace", source: "credentials.vault" });
    return this.toPublic(updated);
  }

  updateMeta(id: string, input: { label?: string; accountIdentifier?: string | null; actor: string }): CredentialPublic {
    const row = this.requireRow(id);
    const patch: { label?: string; accountIdentifier?: string | null } = {};
    if (input.label !== undefined) {
      const label = input.label.trim();
      if (!label) throw new AppError({ code: "VALIDATION_ERROR", message: "Label cannot be empty", source: "credentials.vault" });
      patch.label = label;
    }
    if (input.accountIdentifier !== undefined) patch.accountIdentifier = input.accountIdentifier?.trim() || null;
    this.repo.updateMeta(id, patch);
    this.repo.appendEvent(id, "updated", input.actor, { changes: Object.keys(patch) });
    const updated = this.repo.getById(id);
    if (!updated) throw new AppError({ code: "DATABASE_ERROR", message: "Credential vanished during update", source: "credentials.vault" });
    return this.toPublic(updated);
  }

  setEnabled(id: string, enabled: boolean, actor: string): CredentialPublic {
    this.requireRow(id);
    this.repo.setEnabled(id, enabled);
    this.repo.appendEvent(id, enabled ? "enabled" : "disabled", actor, {
      note: enabled ? "credential re-enabled — status honestly reset to UNVERIFIED" : "credential disabled — agent will skip it",
    });
    const updated = this.repo.getById(id);
    if (!updated) throw new AppError({ code: "DATABASE_ERROR", message: "Credential vanished during enable/disable", source: "credentials.vault" });
    return this.toPublic(updated);
  }

  remove(id: string, actor: string): void {
    const row = this.requireRow(id);
    this.repo.remove(id);
    this.repo.appendEvent(id, "deleted", actor, {
      platform: row.platform,
      kind: row.kind,
      label: row.label,
      note: "secret deleted; this audit record survives without any secret values",
    });
  }

  /**
   * Verify against the platform's official API. Records the outcome and the
   * new status (VERIFIED / INVALID); unsupported modes leave status as-is.
   * For Google-style refresh tokens the fresh access token is cached (still
   * encrypted) so the agent never refreshes more than needed.
   */
  async verify(id: string, actor: string): Promise<VerifyOutcome> {
    const row = this.requireRow(id);
    const kindSpec = getKindSpec(row.platform, row.kind as CredentialKind);
    const mode = kindSpec?.verifyMode ?? "none";
    const fields = this.decryptFields(row);
    const outcome = await verifyCredential(
      { platform: row.platform, kind: row.kind, mode, fields },
      { fetchImpl: this.fetchImpl, clock: this.clock },
    );
    const checkedAt = this.clock().toISOString();
    const result = {
      ok: outcome.ok,
      detail: outcome.detail,
      mode: outcome.mode,
      checkedAt,
    };
    if (!outcome.supported) {
      this.repo.appendEvent(id, "verified", actor, { supported: false, mode, detail: outcome.detail });
      const unchanged = this.repo.getById(id);
      return unchanged ? { ...outcome, checkedAt } : outcome;
    }
    const nextStatus: CredentialStatus = outcome.ok ? "VERIFIED" : "INVALID";
    this.repo.updateVerification(id, {
      status: nextStatus,
      lastVerifiedAt: checkedAt,
      lastVerifiedResult: result,
      expiresAt: outcome.expiresAt ?? null,
    });
    // Cache the fresh Google access token for agent use (encrypted at rest).
    if (outcome.ok && mode === "google_oauth" && row.kind === "oauth_refresh" && outcome.expiresAt) {
      const refreshed = await googleTokenRefresh(this.fetchImpl, fields, 12_000).catch(() => null);
      if (refreshed?.ok && refreshed.accessToken) {
        const expiresAt = new Date(this.clock().getTime() + (refreshed.expiresIn ?? 3600) * 1000).toISOString();
        this.repo.updateTokenState(
          id,
          this.cipher.encrypt(JSON.stringify({ accessToken: refreshed.accessToken, expiresAt } satisfies TokenState)),
          expiresAt,
        );
      }
    }
    this.repo.appendEvent(id, "verified", actor, { supported: true, ok: outcome.ok, mode, detail: outcome.detail, expiresAt: outcome.expiresAt ?? null });
    return { ...outcome, checkedAt };
  }

  // ------------------------------------------------------- agent resolution

  /**
   * Resolve the credential the agent should use for a platform. Disabled and
   * known-INVALID credentials are skipped; best-ranked status wins
   * (VERIFIED > UNVERIFIED > EXPIRED).
   */
  resolve(platform: string, opts: { kind?: CredentialKind } = {}): ResolvedCredential | null {
    const normalized = platform.trim().toLowerCase();
    const rows = this.repo.listEnabledByPlatform(normalized).filter((r) => r.status !== "INVALID");
    const matching = opts.kind ? rows.filter((r) => r.kind === opts.kind) : rows;
    if (matching.length === 0) return null;
    matching.sort((a, b) => (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9) || (a.updatedAt < b.updatedAt ? 1 : -1));
    const row = matching[0]!;
    try {
      const fields = this.decryptFields(row);
      return { id: row.id, platform: normalized, kind: row.kind as CredentialKind, label: row.label, version: row.version, fields };
    } catch {
      // Undecryptable (key change / corruption) — this credential cannot be used.
      return null;
    }
  }

  /** Resolution with an explicit reason for telemetry/UI. */
  resolveWithReason(platform: string, opts: { kind?: CredentialKind } = {}): ResolutionResult {
    const normalized = platform.trim().toLowerCase();
    const credential = this.resolve(normalized, opts);
    if (credential) return { ok: true, credential };
    const anyRows = this.repo.listEnabledByPlatform(normalized);
    if (anyRows.length > 0) {
      // Rows exist but none usable — they are INVALID (or filtered by kind).
      return {
        ok: false,
        code: "INVALID_ONLY",
        reason: `A ${normalized} credential exists but failed verification — replace or re-verify it on the Credentials page.`,
      };
    }
    return {
      ok: false,
      code: "NO_CREDENTIAL",
      reason: `No usable ${normalized} credential in the vault — add one on the Credentials page.`,
    };
  }

  /**
   * A valid (non-expiring) OAuth access token for refresh-token credentials.
   * Refreshes when missing/expiring and persists the rotation; an observed
   * invalid_grant marks the credential INVALID (the operator replaces it).
   */
  async getFreshAccessToken(credential: ResolvedCredential): Promise<string | null> {
    if (credential.kind !== "oauth_refresh") {
      return credential.fields.access_token ?? null;
    }
    const row = this.repo.getById(credential.id);
    if (!row) return null;
    const nowMs = this.clock().getTime();
    if (row.tokenState) {
      try {
        const state = JSON.parse(this.cipher.decrypt(row.tokenState)) as TokenState;
        const margin = 60_000; // refresh a minute before real expiry
        if (state.accessToken && new Date(state.expiresAt).getTime() - margin > nowMs) {
          return state.accessToken;
        }
      } catch {
        // Corrupt/undecryptable token state — fall through to a fresh refresh.
      }
    }
    const refreshed = await googleTokenRefresh(this.fetchImpl, credential.fields, 12_000).catch(() => null);
    if (!refreshed || !refreshed.ok || !refreshed.accessToken) {
      this.repo.updateStatus(credential.id, "INVALID");
      this.repo.appendEvent(credential.id, "usage_result", "agent:oauth-refresh", {
        ok: false,
        detail: "Access-token refresh failed — credential marked INVALID; replace it in the Credentials page.",
      });
      return null;
    }
    const expiresAt = new Date(nowMs + (refreshed.expiresIn ?? 3600) * 1000).toISOString();
    this.repo.updateTokenState(
      credential.id,
      this.cipher.encrypt(JSON.stringify({ accessToken: refreshed.accessToken, expiresAt } satisfies TokenState)),
      expiresAt,
    );
    this.repo.appendEvent(credential.id, "token_refreshed", "agent:oauth-refresh", {
      expiresAt,
      note: "new OAuth access token cached (encrypted); secret untouched",
    });
    return refreshed.accessToken;
  }

  /** Record a real usage outcome. Auth failures mark the credential INVALID. */
  recordUsage(id: string, input: { ok: boolean; detail: string; actor: string }): void {
    const row = this.repo.getById(id);
    if (!row) return;
    this.repo.touchUsed(id);
    if (!input.ok) {
      this.repo.updateStatus(id, "INVALID");
    }
    this.repo.appendEvent(id, "usage_result", input.actor, {
      ok: input.ok,
      detail: input.detail.slice(0, 500),
    });
  }

  // ---------------------------------------------------------------- internal

  private requireRow(id: string): CredentialRow {
    const row = this.repo.getById(id);
    if (!row) {
      throw new AppError({ code: "VALIDATION_ERROR", message: `Credential ${id} not found`, source: "credentials.vault" });
    }
    return row;
  }

  private decryptFields(row: CredentialRow): Record<string, string> {
    const parsed = JSON.parse(this.cipher.decrypt(row.encryptedSecret)) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  }

  /** Stable serialization: only known fields, in spec order. */
  private canonicalize(fields: Record<string, string>, fieldNames: string[]): string {
    const ordered: Record<string, string> = {};
    for (const name of fieldNames) {
      ordered[name] = (fields[name] ?? "").trim();
    }
    return JSON.stringify(ordered);
  }

  private validateFields(platform: string, kind: CredentialKind, fields: Record<string, string>) {
    const kindSpec = getKindSpec(platform, kind);
    if (!kindSpec) {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: `Credential kind '${kind}' is not supported for platform '${platform}'`,
        source: "credentials.vault",
      });
    }
    const provided = new Set(Object.keys(fields));
    for (const field of kindSpec.fields) {
      const value = fields[field.name];
      if (field.required && (value === undefined || !value.trim())) {
        throw new AppError({
          code: "VALIDATION_ERROR",
          message: `Field '${field.name}' is required for ${platform}/${kind}`,
          source: "credentials.vault",
        });
      }
      if (value !== undefined && !field.secret && field.name === "port" && !/^\d+$/.test(value.trim())) {
        throw new AppError({
          code: "VALIDATION_ERROR",
          message: "Port must be numeric",
          source: "credentials.vault",
        });
      }
    }
    const unknown = [...provided].filter((name) => !kindSpec.fields.some((f) => f.name === name));
    if (unknown.length > 0) {
      throw new AppError({
        code: "VALIDATION_ERROR",
        message: `Unknown field(s) for ${platform}/${kind}: ${unknown.join(", ")}`,
        source: "credentials.vault",
      });
    }
    if (kind === "custom_json") {
      try {
        const parsed = JSON.parse(fields.json ?? "");
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("not an object");
        }
      } catch {
        throw new AppError({
          code: "VALIDATION_ERROR",
          message: "custom_json requires a valid JSON object",
          source: "credentials.vault",
        });
      }
    }
    return kindSpec;
  }

  private toPublic(row: CredentialRow): CredentialPublic {
    const spec = getPlatformSpec(row.platform);
    let lastVerifiedResult: CredentialPublic["lastVerifiedResult"] = null;
    if (row.lastVerifiedResult) {
      try {
        lastVerifiedResult = JSON.parse(row.lastVerifiedResult);
      } catch {
        lastVerifiedResult = null;
      }
    }
    let maskedPreview: Record<string, string> = {};
    try {
      maskedPreview = JSON.parse(row.maskedPreview);
    } catch {
      maskedPreview = {};
    }
    return {
      id: row.id,
      platform: row.platform,
      platformLabel: spec.label,
      kind: row.kind as CredentialKind,
      label: row.label,
      status: this.effectiveStatus(row),
      enabled: row.enabled === true,
      version: row.version,
      fieldNames: JSON.parse(row.fieldNames) as string[],
      maskedPreview,
      accountIdentifier: row.accountIdentifier,
      expiresAt: row.expiresAt,
      lastVerifiedAt: row.lastVerifiedAt,
      lastVerifiedResult,
      lastUsedAt: row.lastUsedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** VERIFIED tokens whose expiry has passed are reported as EXPIRED. */
  private effectiveStatus(row: CredentialRow): CredentialStatus {
    const status = row.status as CredentialStatus;
    if (status === "VERIFIED" && row.expiresAt && new Date(row.expiresAt).getTime() <= this.clock().getTime()) {
      return "EXPIRED";
    }
    return status;
  }
}
