import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Cryptography for the webhook, the worker and WhatsApp buttons.
 */

/**
 * Meta signs each webhook POST: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256
 * of the RAW body with the app secret. Compared in constant time.
 */
export function verifyMetaSignature(rawBody: string | Buffer, header: string | null, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const given = Buffer.from(match[1], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Signs a body the way Meta does (tests and the local stand-in). */
export function metaSignature(rawBody: string | Buffer, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}

/** Constant-time comparison of two secrets (via their hashes, so lengths don't leak). */
export function secretsMatch(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** A new single-use button token (sent to the customer) and its hash (stored). */
export function newButtonToken(): { token: string; hash: Buffer } {
  const token = randomBytes(18).toString("base64url");
  return { token, hash: tokenHash(token) };
}

export const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest();

/**
 * The checkout key for a WhatsApp-assisted order, derived from what was
 * accepted (the same acceptance always gives the same key, so placing it
 * again finds the same order). 43 characters, like a browser's checkout key.
 */
export function draftCheckoutKey(workerSecret: string, acceptance: string): { key: string; hash: Buffer } {
  const key = createHmac("sha256", workerSecret).update(`whatsapp-draft:${acceptance}`).digest("base64url");
  return { key, hash: createHash("sha256").update(key, "utf8").digest() };
}

/** bytea for PostgREST: "\x" + hex. */
export const byteaHex = (value: Buffer) => `\\x${value.toString("hex")}`;
