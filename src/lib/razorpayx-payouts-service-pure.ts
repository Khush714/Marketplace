import { createHash, createHmac, createCipheriv, randomBytes } from "node:crypto";

/**
 * Pure helpers for RazorpayX payout beneficiary lifecycle.
 *
 * No server-only imports, no network, no DB. These functions are safe to unit
 * test with `node --test`.
 */

/**
 * Compute the SHA-256 hash of a request body for reservation persistence.
 * This allows verifying exactly what was sent to the provider.
 */
export function computeRequestBodyHash(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

/**
 * Resolve the dedicated payout encryption key.
 *
 * Only PAYOUT_ENVELOPE_KEY_V1 is accepted for payout destination encryption.
 * RAZORPAY_WEBHOOK_SECRET and INTEGRATION_ENVELOPE_KEY are never used.
 * Returns null if no dedicated key is configured.
 */
export function resolvePayoutEncryptionKey(): Buffer | null {
  const key = process.env.PAYOUT_ENVELOPE_KEY_V1;
  if (!key || key.trim() === "") return null;
  return Buffer.from(key, "utf8");
}

/**
 * Resolve the dedicated contact identity HMAC key.
 *
 * Separate from the encryption key. Only PAYOUT_CONTACT_IDENTITY_KEY_V1 is accepted.
 * Returns null if no dedicated key is configured.
 */
export function resolveContactIdentityKey(): Buffer | null {
  const key = process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1;
  if (!key || key.trim() === "") return null;
  return Buffer.from(key, "utf8");
}

/**
 * Seal plaintext using AES-256-GCM with the provided key.
 * Returns the IV (base64), auth tag (base64), and ciphertext (base64).
 */
export function sealWithKey(plaintext: string, key: Buffer): { iv: string; tag: string; ciphertext: string } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

/**
 * Compute HMAC-SHA256 of contact identity fields using the dedicated key.
 */
export function computeContactIdentityHash(
  contact: { name: string; email?: string | null; contact?: string | null; type: string },
  key: Buffer
): string {
  const hmac = createHmac("sha256", key);
  hmac.update(JSON.stringify({
    name: contact.name,
    email: contact.email,
    contact: contact.contact,
    type: contact.type,
  }));
  return hmac.digest("hex");
}