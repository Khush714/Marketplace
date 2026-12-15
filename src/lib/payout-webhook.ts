/**
 * Razorpay payout webhook signature verification.
 * Pure function — no DB, network, or server-only state. Safe to import in
 * tests and client-adjacent modules.
 *
 * Razorpay signs webhooks with `X-Razorpay-Signature: HMAC_SHA256(body, webhook_secret)`.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verify a Razorpay webhook signature.
 * Returns true when the HMAC-SHA256 of the raw body with the webhook secret
 * matches the provided signature (case-insensitive, constant-time compare).
 */
export function verifyRazorpayWebhookSignature(input: {
  body: string;
  signature: string;
  webhookSecret: string;
}): boolean {
  const { body, signature, webhookSecret } = input;
  if (!body || !signature || !webhookSecret) return false;
  const expected = createHmac("sha256", webhookSecret).update(body).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature.trim().toLowerCase());
  return a.length === b.length && timingSafeEqual(a, b);
}
