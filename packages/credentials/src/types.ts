/**
 * Credential Vault type contracts.
 *
 * The vault stores operator-supplied platform credentials (OAuth refresh
 * tokens, API keys, access tokens, username/password pairs, custom JSON)
 * encrypted at rest. Credentials can be added at ANY time and replaced at
 * ANY time — the agent resolves them per job run, so an update takes effect
 * immediately without a restart.
 */

export type CredentialKind =
  | "oauth_refresh"
  | "access_token"
  | "api_key"
  | "username_password"
  | "custom_json";

export type CredentialStatus =
  | "UNVERIFIED"
  | "VERIFIED"
  | "INVALID"
  | "EXPIRED"
  | "DISABLED";

/**
 * How a credential can be genuinely verified against the platform's
 * OFFICIAL API. "none" means no automated check exists — the credential is
 * stored securely but its status honestly stays UNVERIFIED.
 */
export type VerifyMode =
  | "google_oauth" // refresh-token grant against oauth2.googleapis.com (+ an API identity call)
  | "youtube_api_key" // public-data API-key check (videoCategories.list)
  | "graph_instagram" // Graph API GET on the IG business user
  | "graph_facebook" // Graph API GET /me
  | "whop" // GET /user with Bearer key
  | "twitter_me" // GET /2/users/me
  | "linkedin_me" // GET /v2/userinfo
  | "tiktok_me" // GET /v2/user/info
  | "discord_me" // GET /users/@me with a bot token
  | "telegram_me" // GET /bot<token>/getMe
  | "smtp" // real SMTP AUTH LOGIN handshake over TLS
  | "browser_session" // verified by a REAL browser login (Accounts page → Test Login)
  | "none";

export interface FieldSpec {
  name: string;
  label: string;
  required: boolean;
  /** Secret fields are masked everywhere; non-secret fields (client_id, host…) are shown to identify the credential. */
  secret: boolean;
  placeholder?: string;
}

export interface KindSpec {
  kind: CredentialKind;
  title: string;
  description: string;
  fields: FieldSpec[];
  verifyMode: VerifyMode;
  /** Real, honest steps to obtain these credentials from the platform. */
  guidance: string[];
}

export interface PlatformSpec {
  key: string;
  label: string;
  /** Honest note about what the agent can actually do with this platform. */
  note?: string;
  kinds: KindSpec[];
}

/** Public (masked) view of a stored credential — what APIs and pages return. */
export interface CredentialPublic {
  id: string;
  platform: string;
  platformLabel: string;
  kind: CredentialKind;
  label: string;
  status: CredentialStatus;
  enabled: boolean;
  version: number;
  fieldNames: string[];
  maskedPreview: Record<string, string>;
  accountIdentifier: string | null;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  lastVerifiedResult: { ok: boolean; detail: string; mode: string; checkedAt: string } | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A decrypted credential resolved for agent use. Never leaves the backend. */
export interface ResolvedCredential {
  id: string;
  platform: string;
  kind: CredentialKind;
  label: string;
  version: number;
  fields: Record<string, string>;
}

export interface CredentialEvent {
  id: string;
  credentialId: string;
  action: string;
  actor: string;
  detail: string | null;
  createdAt: string;
}

/** Outcome of a verification run. */
export interface VerifyOutcome {
  /** false when no automated verification exists for this credential type. */
  supported: boolean;
  ok: boolean;
  detail: string;
  mode: VerifyMode;
  checkedAt: string;
  /** Token expiry derived from the verification (e.g. OAuth expires_in). */
  expiresAt?: string | null;
}
