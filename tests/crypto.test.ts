import { describe, it, expect } from "vitest";
import { createTokenCipher, CryptoError } from "@amolos/security";
import { redact, redactString } from "@amolos/security";

const KEY_A = "ab".repeat(32);
const KEY_B = "cd".repeat(32);

describe("AES-256-GCM token cipher", () => {
  it("round-trips plaintext exactly", () => {
    const cipher = createTokenCipher(KEY_A);
    const token = "ya29.a0AfH6SMBx1234567890-example-access-token";
    const enc = cipher.encrypt(token);
    expect(enc).not.toContain(token);
    expect(cipher.decrypt(enc)).toBe(token);
  });

  it("produces unique ciphertexts for the same plaintext (random IV)", () => {
    const cipher = createTokenCipher(KEY_A);
    expect(cipher.encrypt("same")).not.toBe(cipher.encrypt("same"));
  });

  it("fails safely on tampered ciphertext", () => {
    const cipher = createTokenCipher(KEY_A);
    const enc = cipher.encrypt("secret-token");
    const tampered = enc.slice(0, -2) + (enc.endsWith("aa") ? "bb" : "aa");
    expect(() => cipher.decrypt(tampered)).toThrow(CryptoError);
  });

  it("fails safely with the wrong key", () => {
    const enc = createTokenCipher(KEY_A).encrypt("secret-token");
    expect(() => createTokenCipher(KEY_B).decrypt(enc)).toThrow(CryptoError);
  });

  it("rejects an invalid key (missing/malformed)", () => {
    expect(() => createTokenCipher("")).toThrow(CryptoError);
    expect(() => createTokenCipher("too-short")).toThrow(CryptoError);
    expect(() => createTokenCipher("zz".repeat(32))).toThrow(CryptoError); // non-hex
  });

  it("rejects truncated ciphertext", () => {
    const cipher = createTokenCipher(KEY_A);
    expect(() => cipher.decrypt("AAAA")).toThrow(CryptoError);
  });
});

describe("secret redaction", () => {
  it("redacts sensitive keys at any depth", () => {
    const input = {
      username: "admin",
      password: "hunter2",
      nested: { access_token: "abc", note: "fine" },
      arr: [{ api_key: "k" }],
    };
    const out = redact(input);
    expect(out.password).toBe("[REDACTED]");
    expect(out.nested.access_token).toBe("[REDACTED]");
    expect(out.arr[0]!.api_key).toBe("[REDACTED]");
    expect(out.nested.note).toBe("fine");
    expect(JSON.stringify(out)).not.toContain("hunter2");
  });

  it("redacts token-like strings in free text", () => {
    const text = "failed with bearer ya29.abc123456789012345 and sk-1234567890abcdef";
    const out = redactString(text);
    expect(out).not.toContain("ya29.abc");
    expect(out).not.toContain("sk-123456");
  });
});
