/**
 * Pure signing policy for the signed Marketplace -> Rider admin bridge.
 *
 * The secret never enters the browser. Every call is bound to the method,
 * path, admin id, timestamp, nonce and exact body hash.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const RIDER_ADMIN_SKEW_SEC = 300;
export const RIDER_ADMIN_INTEGRATION_SECRET = "MARKETPLACE_ADMIN_INTEGRATION_SECRET";

export function riderAdminBodyHash(rawBody: string): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

export function riderAdminSignature(input: {
  secret: string;
  ts: string;
  method: string;
  path: string;
  adminId: string;
  nonce: string;
  bodyHash: string;
}): string {
  return createHmac(
    "sha256",
    input.secret,
  )
    .update(`${input.ts}.${input.method.toUpperCase()}.${input.path}.${input.adminId}.${input.nonce}.${input.bodyHash}`)
    .digest("hex");
}

export function makeRiderAdminNonce(): string {
  return randomBytes(18).toString("base64url");
}

export function riderAdminSignatureMatches(expected: string, supplied: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}
