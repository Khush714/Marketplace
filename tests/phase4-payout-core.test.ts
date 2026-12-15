import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizePayoutBatchStatus,
  canAdvancePayoutBatch,
  assertPayoutBatchTransition,
  isTerminalBatchStatus,
  isFrozenBatchStatus,
  isPaidBatchStatus,
  type PayoutBatchStatus,
} from "../src/lib/payout-core";
import {
  verifyRazorpayWebhookSignature,
} from "../src/lib/payout-webhook";

test("normalizePayoutBatchStatus maps PREVIEW to DRAFT", () => {
  assert.equal(normalizePayoutBatchStatus("PREVIEW"), "DRAFT");
});

test("normalizePayoutBatchStatus accepts canonical statuses", () => {
  const statuses: PayoutBatchStatus[] = [
    "DRAFT", "VALIDATED", "FROZEN", "APPROVED", "PROCESSING",
    "PAID", "PARTIALLY_PAID", "FAILED", "CANCELLED", "RECONCILIATION_REQUIRED",
  ];
  for (const s of statuses) {
    assert.equal(normalizePayoutBatchStatus(s), s);
  }
});

test("normalizePayoutBatchStatus rejects unknown statuses", () => {
  assert.throws(() => normalizePayoutBatchStatus("UNKNOWN"));
  assert.throws(() => normalizePayoutBatchStatus(null));
  assert.throws(() => normalizePayoutBatchStatus(123));
});

test("batch transitions: DRAFT → VALIDATED → FROZEN → APPROVED → PROCESSING → PAID", () => {
  assert.equal(canAdvancePayoutBatch("DRAFT", "VALIDATED"), true);
  assert.equal(canAdvancePayoutBatch("VALIDATED", "FROZEN"), true);
  assert.equal(canAdvancePayoutBatch("FROZEN", "APPROVED"), true);
  assert.equal(canAdvancePayoutBatch("APPROVED", "PROCESSING"), true);
  assert.equal(canAdvancePayoutBatch("PROCESSING", "PAID"), true);
  // DRAFT cannot go directly to APPROVED
  assert.equal(canAdvancePayoutBatch("DRAFT", "APPROVED"), false);
});

test("batch transitions: PAID is terminal", () => {
  assert.equal(canAdvancePayoutBatch("PAID", "PROCESSING"), false);
  assert.equal(canAdvancePayoutBatch("PAID", "APPROVED"), false);
  assert.equal(isTerminalBatchStatus("PAID"), true);
  assert.equal(isTerminalBatchStatus("CANCELLED"), true);
  assert.equal(isTerminalBatchStatus("DRAFT"), false);
});

test("batch transitions: CANCELLED is terminal", () => {
  assert.equal(canAdvancePayoutBatch("CANCELLED", "APPROVED"), false);
  assert.equal(isTerminalBatchStatus("CANCELLED"), true);
});

test("batch transitions: FAILED can retry to PROCESSING", () => {
  assert.equal(canAdvancePayoutBatch("FAILED", "PROCESSING"), true);
});

test("isFrozenBatchStatus: FROZEN and above are frozen", () => {
  assert.equal(isFrozenBatchStatus("FROZEN"), true);
  assert.equal(isFrozenBatchStatus("APPROVED"), true);
  assert.equal(isFrozenBatchStatus("PROCESSING"), true);
  assert.equal(isFrozenBatchStatus("PAID"), true);
  assert.equal(isFrozenBatchStatus("DRAFT"), false);
  assert.equal(isFrozenBatchStatus("VALIDATED"), false);
  assert.equal(isFrozenBatchStatus("CANCELLED"), false);
});

test("isPaidBatchStatus: only PAID is paid", () => {
  assert.equal(isPaidBatchStatus("PAID"), true);
  assert.equal(isPaidBatchStatus("PROCESSING"), false);
  assert.equal(isPaidBatchStatus("PARTIALLY_PAID"), false);
  assert.equal(isPaidBatchStatus("DRAFT"), false);
});

test("assertPayoutBatchTransition throws on invalid transition", () => {
  assert.throws(() => assertPayoutBatchTransition("DRAFT", "PAID"));
  assert.throws(() => assertPayoutBatchTransition("CANCELLED", "APPROVED"));
  assert.doesNotThrow(() => assertPayoutBatchTransition("DRAFT", "VALIDATED"));
});

test("verifyRazorpayWebhookSignature: valid signature passes", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({ event: "payout.paid", payload: { payout: { entity: { id: "payout_123", status: "paid" } } } });
  const expected = require("node:crypto").createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(verifyRazorpayWebhookSignature({ body, signature: expected, webhookSecret: secret }), true);
});

test("verifyRazorpayWebhookSignature: invalid signature fails", () => {
  const secret = "whsec_test_secret";
  const body = JSON.stringify({ event: "payout.paid" });
  assert.equal(verifyRazorpayWebhookSignature({ body, signature: "bad_signature", webhookSecret: secret }), false);
});

test("verifyRazorpayWebhookSignature: missing inputs fail", () => {
  assert.equal(verifyRazorpayWebhookSignature({ body: "", signature: "", webhookSecret: "" }), false);
  assert.equal(verifyRazorpayWebhookSignature({ body: "{}", signature: "abc", webhookSecret: "" }), false);
});
