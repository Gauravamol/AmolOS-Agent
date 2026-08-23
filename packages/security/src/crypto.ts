/**
 * Authenticated encryption for sensitive tokens at rest (spec §20).
 *
 * AES-256-GCM. The key comes ONLY from environment configuration and is
 * never stored in the database. Ciphertext format:
 *   base64url( iv[12] || authTag[16] || ciphertext )
 * Tampered ciphertext or a wrong key fails authentication and throws.
 */

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export class CryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CryptoError";
  }
}

function deriveKeyFromEnv(keyHex: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new CryptoError(
      "DB_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes). Refusing to operate with an invalid key.",
    );
  }
  return Buffer.from(keyHex, "hex");
}

export interface TokenCipher {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

/** Create an AES-256-GCM cipher from a hex key (env-only). */
export function createTokenCipher(keyHex: string): TokenCipher {
  const key = deriveKeyFromEnv(keyHex);
  return {
    encrypt(plaintext: string): string {
      if (typeof plaintext !== "string" || plaintext.length === 0) {
        throw new CryptoError("encrypt requires a non-empty plaintext string");
      }
      const iv = randomBytes(IV_LENGTH);
      const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const authTag = cipher.getAuthTag();
      return Buffer.concat([iv, authTag, encrypted]).toString("base64url");
    },
    decrypt(ciphertext: string): string {
      let raw: Buffer;
      try {
        raw = Buffer.from(ciphertext, "base64url");
      } catch {
        throw new CryptoError("Ciphertext is not valid base64url");
      }
      if (raw.length <= IV_LENGTH + AUTH_TAG_LENGTH) {
        throw new CryptoError("Ciphertext too short — tampered or corrupt");
      }
      const iv = raw.subarray(0, IV_LENGTH);
      const authTag = raw.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
      const data = raw.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
      const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
      decipher.setAuthTag(authTag);
      try {
        return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      } catch {
        throw new CryptoError(
          "Ciphertext authentication failed (tampered ciphertext or wrong key)",
        );
      }
    },
  };
}

/** Constant-time comparison for secrets (e.g. session token hashes). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
