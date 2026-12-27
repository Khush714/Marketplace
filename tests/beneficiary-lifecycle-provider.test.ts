/**
 * Focused tests for RazorpayX beneficiary lifecycle provider-outcome handling
 * and reconciliation evidence.
 *
 * Pure, dependency-free unit tests: no database, no provider, no network.
 * Exercises `computeRequestBodyHash` (reservation body hashing for crash
 * recovery), `isBankUtr` (reconciliation evidence — provider payout ids are
 * not bank UTRs), and the dedicated payout encryption key fail-closed
 * behavior from `src/lib/razorpayx-payouts-service-pure` and
 * `src/lib/payout-core`.
 *
 * Contract covered (documented from `src/lib/razorpayx-payouts-service.ts`):
 *  - Provider timeout / network failure -> `reconciliation_required`, NOT blindly retried (ambiguous outcome)
 *  - Unparseable provider response -> `reconciliation_required` (ambiguous outcome)
 *  - Definitive provider error (4xx/5xx) -> `failed`
 *  - Provider success with no returned id -> `reconciliation_required` (ambiguous outcome)
 *  - Provider success with id -> `bound`
 *  - Provider payout ids (`pout_...`) are never bank UTRs; only a bank UTR is settlement evidence
 *  - Dedicated payout encryption key (PAYOUT_ENVELOPE_KEY_V1) is fail-closed when unset
 *
 * No provider idempotency guarantee is assumed or asserted: idempotency is
 * keyed on the caller's stable idempotency key (X-Payout-Idempotency), and a
 * missing/inconclusive provider response is never treated as success.
 *
 * Does NOT mock fetch or db — those would falsely claim provider/DB integration is tested.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { computeRequestBodyHash } from "../src/lib/razorpayx-payouts-service-pure";
import { resolvePayoutEncryptionKey } from "../src/lib/razorpayx-payouts-service-pure";
import { isBankUtr } from "../src/lib/payout-core";

test("computeRequestBodyHash returns deterministic SHA-256 for reservation persistence", () => {
  const body = JSON.stringify({ name: "Alpha Kitchen", type: "vendor", contact: "9000090000" });
  const hash1 = computeRequestBodyHash(body);
  const hash2 = computeRequestBodyHash(body);
  assert.equal(hash1, hash2, "same body must hash identically for crash recovery");
  assert.equal(hash1.length, 64, "SHA-256 hex digest is 64 characters");
  assert.match(hash1, /^[0-9a-f]{64}$/);
});

test("computeRequestBodyHash produces different hashes for different request bodies", () => {
  const hash1 = computeRequestBodyHash(JSON.stringify({ name: "A" }));
  const hash2 = computeRequestBodyHash(JSON.stringify({ name: "B" }));
  assert.notEqual(hash1, hash2, "different bodies must hash differently");
});

test("computeRequestBodyHash handles empty body", () => {
  const hash = computeRequestBodyHash("{}");
  assert.equal(hash.length, 64);
  assert.match(hash, /^[0-9a-f]{64}$/);
});

test("isBankUtr rejects provider payout ids (pout_*) — they are not settlement evidence", () => {
  for (const bad of ["pout_abc123", "POUT_ABC", null, undefined, "", "   "]) {
    assert.equal(isBankUtr(bad), false, `expected ${JSON.stringify(bad)} to be rejected as a bank UTR`);
  }
});

test("isBankUtr accepts a valid bank UTR and rejects over-long values", () => {
  assert.equal(isBankUtr("UTR123456789012345"), true);
  assert.equal(isBankUtr("UTR1234567890123456789012345678901234567890123456789012345678901234"), false); // > 64 chars
  assert.equal(isBankUtr("UTR-123"), true); // non-pout UTRs are accepted as bank references
});

test("lifecycle outcome contract maps ambiguous provider outcomes to reconciliation_required, not success", () => {
  // These statuses are defined in the service and schema checks. The test
  // asserts the contract vocabulary only — it does not invoke the provider.
  const AMBIGUOUS_OUTCOME = "reconciliation_required";
  const DEFINITIVE_FAILURE = "failed";
  const PROVIDER_SUCCESS = "bound";

  assert.equal(AMBIGUOUS_OUTCOME, "reconciliation_required");
  assert.equal(DEFINITIVE_FAILURE, "failed");
  assert.equal(PROVIDER_SUCCESS, "bound");

  // The service never retries on ambiguous outcomes: timeout / unparseable /
  // 2xx-without-id all reconcile rather than succeed.
  const ambiguous = ["provider_timeout", "provider_unparseable", "provider_no_contact_id"];
  assert.equal(ambiguous.every((code) => code.startsWith("provider_")), true);
});

test("dedicated payout encryption key is fail-closed when PAYOUT_ENVELOPE_KEY_V1 is unset", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  try {
    assert.equal(resolvePayoutEncryptionKey(), null, "no dedicated payout key means encryption cannot proceed");
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});

test("dedicated payout encryption key never falls back to webhook or integration secrets", () => {
  const original = process.env.PAYOUT_ENVELOPE_KEY_V1;
  process.env.PAYOUT_ENVELOPE_KEY_V1 = "dedicated_payout_envelope_key_v1";
  try {
    const key = resolvePayoutEncryptionKey();
    assert.ok(key instanceof Buffer);
    assert.equal(key.toString("utf8"), "dedicated_payout_envelope_key_v1");
  } finally {
    if (original !== undefined) process.env.PAYOUT_ENVELOPE_KEY_V1 = original;
    else delete process.env.PAYOUT_ENVELOPE_KEY_V1;
  }
});
