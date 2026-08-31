/**
 * Agent-side credential wiring — vault-first provider construction.
 *
 * The agent NEVER reads platform secrets from environment variables when a
 * vault credential exists: publishers, analytics adapters and readers are
 * rebuilt from the vault on EVERY job run, so a credential updated in the
 * dashboard takes effect on the very next job — no restart, no redeploy.
 */

import { createTokenCipher, type TokenCipher } from "@amolos/security";
import {
  InstagramProvider,
  YouTubeProvider,
  YouTubeAnalyticsAdapter,
  InstagramAnalyticsAdapter,
  TikTokProvider,
  XProvider,
  type AnalyticsAdapter,
  type PublishingProvider,
} from "@amolos/integrations";
import type { Repos } from "@amolos/db";
import { CredentialVault } from "./vault.js";

/** Build a vault from the environment, or null when honestly unavailable. */
export function vaultFromEnv(
  env: { DB_ENCRYPTION_KEY?: string },
  repos: Pick<Repos, "credentials"> | Repos,
  fetchImpl?: typeof fetch,
): CredentialVault | null {
  const key = env.DB_ENCRYPTION_KEY;
  if (!key) return null;
  let cipher: TokenCipher;
  try {
    cipher = createTokenCipher(key);
  } catch {
    return null; // invalid key format — env credentials remain the fallback
  }
  return new CredentialVault({ repos: repos as Repos, cipher, fetchImpl });
}

export interface PublisherResolution {
  publisher: PublishingProvider;
  credentialId: string;
}

export interface AnalyticsResolution {
  adapter: AnalyticsAdapter;
  credentialId: string;
}

/** Resolve a publishing provider from the vault (null = no credential; unavailable = credential can't publish). */
export async function resolvePublisher(
  vault: CredentialVault,
  platform: string,
): Promise<PublisherResolution | { unavailable: string } | null> {
  const fetchImpl = vault.fetch;
  const resolution = vault.resolveWithReason(platform);
  if (!resolution.ok) {
    // INVALID credentials take over the platform (no silent env fallback);
    // when nothing is stored at all the caller falls back to env providers.
    return resolution.code === "INVALID_ONLY" ? { unavailable: resolution.reason } : null;
  }
  const credential = resolution.credential;
  switch (platform) {
    case "youtube": {
      if (credential.kind === "oauth_refresh") {
        const accessToken = await vault.getFreshAccessToken(credential);
        if (!accessToken) {
          return { unavailable: "The stored YouTube refresh token was rejected — replace it on the Credentials page." };
        }
        return {
          publisher: new YouTubeProvider({
            accessToken,
            clientId: credential.fields.client_id,
            clientSecret: credential.fields.client_secret,
            refreshToken: credential.fields.refresh_token,
            fetchImpl,
          }),
          credentialId: credential.id,
        };
      }
      if (credential.kind === "access_token") {
        return {
          publisher: new YouTubeProvider({ accessToken: credential.fields.access_token, fetchImpl }),
          credentialId: credential.id,
        };
      }
      return { unavailable: "A YouTube API key only reads public data — publishing needs an OAuth refresh token (see the Credentials page)." };
    }
    case "instagram": {
      if (credential.kind === "access_token") {
        return {
          publisher: new InstagramProvider({
            accessToken: credential.fields.access_token,
            igUserId: credential.fields.ig_user_id,
            fetchImpl,
          }),
          credentialId: credential.id,
        };
      }
      return { unavailable: `Instagram publishing needs a Graph API access token (credential kind is ${credential.kind}).` };
    }
    case "tiktok": {
      // Content Posting API needs a USER access token — app-level keys cannot post.
      if (credential.kind === "access_token") {
        return {
          publisher: new TikTokProvider({ accessToken: credential.fields.access_token, fetchImpl }),
          credentialId: credential.id,
        };
      }
      return { unavailable: `TikTok publishing needs a user access token with the Content Posting API scope (credential kind is ${credential.kind}).` };
    }
    case "x": {
      // POST /2/tweets + /2/media/upload need a USER-context token with
      // tweet.write + media.write; the app-only Bearer kind is read-only.
      if (credential.kind === "access_token") {
        return {
          publisher: new XProvider({ accessToken: credential.fields.access_token, fetchImpl }),
          credentialId: credential.id,
        };
      }
      return { unavailable: `X posting needs a user access token with tweet.write + media.write (credential kind is ${credential.kind}; app-only Bearer tokens are read-only).` };
    }
    default:
      return null;
  }
}

/** Resolve an analytics adapter from the vault. */
export async function resolveAnalyticsAdapter(
  vault: CredentialVault,
  platform: string,
): Promise<AnalyticsResolution | null> {
  switch (platform) {
    case "youtube": {
      const credential = vault.resolve(platform);
      if (!credential) return null;
      if (credential.kind === "oauth_refresh") {
        const accessToken = await vault.getFreshAccessToken(credential);
        if (!accessToken) return null;
        return {
          adapter: new YouTubeAnalyticsAdapter({ accessToken }),
          credentialId: credential.id,
        };
      }
      if (credential.kind === "access_token") {
        return {
          adapter: new YouTubeAnalyticsAdapter({ accessToken: credential.fields.access_token }),
          credentialId: credential.id,
        };
      }
      return null;
    }
    case "instagram": {
      const credential = vault.resolve(platform);
      if (!credential) return null;
      if (credential.kind === "access_token") {
        return {
          adapter: new InstagramAnalyticsAdapter({
            accessToken: credential.fields.access_token,
            igUserId: credential.fields.ig_user_id,
          }),
          credentialId: credential.id,
        };
      }
      return null;
    }
    default:
      return null;
  }
}

/** Real auth-failure detection: the provider reported HTTP 401/403. */
export function isAuthFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /HTTP\s*40[13]/.test(message) || /\b(invalid_grant|invalid_client|unauthorized)\b/i.test(message);
}
