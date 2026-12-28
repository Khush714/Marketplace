import { test } from "node:test";
import assert from "node:assert/strict";

import {
  resolvePayoutEncryptionKey,
  computeRequestBodyHash,
} from "../src/lib/razorpayx-payouts-service-pure";

test("resolvePayoutEncryptionKey returns null when no key is configured", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  try {
    assert.equal(resolvePayoutEncryptionKey(), null);
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});

test("resolvePayoutEncryptionKey returns key buffer when key is configured", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  process.env.PAYOUT_ENVELOPE_KEY_V1 = "dedicated_payout_envelope_key_12345";
  try {
    const key = resolvePayoutEncryptionKey();
    assert.ok(key instanceof Buffer);
    assert.equal(key.toString("utf8"), "dedicated_payout_envelope_key_12345");
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});

test("computeRequestBodyHash returns deterministic SHA-256 hash", () => {
  const body = JSON.stringify({ name: "Test", type: "vendor" });
  const hash1 = computeRequestBodyHash(body);
  const hash2 = computeRequestBodyHash(body);
  assert.equal(hash1, hash2);
  assert.equal(hash1.length, 64); // SHA-256 hex = 64 chars
  assert.match(hash1, /^[0-9a-f]{64}$/);
});

test("computeRequestBodyHash produces different hashes for different inputs", () => {
  const hash1 = computeRequestBodyHash(JSON.stringify({ name: "A" }));
  const hash2 = computeRequestBodyHash(JSON.stringify({ name: "B" }));
  assert.notEqual(hash1, hash2);
});

test("computeRequestBodyHash handles empty body", () => {
  const hash = computeRequestBodyHash("{}");
  assert.equal(hash.length, 64);
  assert.match(hash, /^[0-9a-f]{64}$/);
});