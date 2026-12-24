import assert from "node:assert/strict";
import test from "node:test";
import {
  canApprovePayout,
  canRejectPayout,
  canStartPayoutProcessing,
  canMarkPayoutPaid,
  canMarkPayoutFailed,
  canReconcilePayout,
  isTerminalPayoutStatus,
  canPerformPayoutAction,
  normalizePayoutStatus,
  canApproveRider,
  canRejectRider,
  canSuspendRider,
  canReactivateRider,
  canPerformRiderAction,
  canApproveDocument,
  canRejectDocument,
  canPerformDocumentAction,
  requireReason,
  type PayoutStatus,
  type RiderStatus,
  type DocumentStatus,
} from "../src/lib/rider-management-core";

const statuses: PayoutStatus[] = ["PENDING", "APPROVED", "PROCESSING", "PAID", "FAILED", "REJECTED"];

test("payout: REQUESTED normalizes to pending and unknown statuses stay unsupported", () => {
  assert.equal(normalizePayoutStatus("REQUESTED"), "PENDING");
  assert.equal(normalizePayoutStatus("requested"), "PENDING");
  assert.equal(normalizePayoutStatus("PENDING"), "PENDING");
  assert.equal(normalizePayoutStatus("APPROVED"), "APPROVED");
  assert.equal(normalizePayoutStatus("PROCESSING"), "PROCESSING");
  assert.equal(normalizePayoutStatus("PAID"), "PAID");
  assert.equal(normalizePayoutStatus("FAILED"), "FAILED");
  assert.equal(normalizePayoutStatus("REJECTED"), "REJECTED");
  assert.equal(normalizePayoutStatus("UNKNOWN"), null);
  assert.equal(normalizePayoutStatus(null), null);

  const pending = normalizePayoutStatus("REQUESTED");
  assert.equal(pending !== null && canPerformPayoutAction("approve", pending), true);
  assert.equal(pending !== null && canPerformPayoutAction("reject", pending), true);
});

test("payout: pending can be approved or rejected", () => {
  assert.equal(canApprovePayout("PENDING"), true);
  assert.equal(canRejectPayout("PENDING"), true);
  assert.equal(canMarkPayoutPaid("PENDING"), false);
  assert.equal(canMarkPayoutFailed("PENDING"), false);
  assert.equal(canReconcilePayout("PENDING"), false);
});

test("payout: approved must start processing before paid or failed", () => {
  assert.equal(canApprovePayout("APPROVED"), false);
  assert.equal(canRejectPayout("APPROVED"), false);
  assert.equal(canStartPayoutProcessing("APPROVED"), true);
  assert.equal(canMarkPayoutPaid("APPROVED"), false);
  assert.equal(canMarkPayoutFailed("APPROVED"), false);
  assert.equal(canReconcilePayout("APPROVED"), false);
});

test("payout: processing can be marked paid or failed", () => {
  assert.equal(canApprovePayout("PROCESSING"), false);
  assert.equal(canRejectPayout("PROCESSING"), false);
  assert.equal(canStartPayoutProcessing("PROCESSING"), false);
  assert.equal(canMarkPayoutPaid("PROCESSING"), true);
  assert.equal(canMarkPayoutFailed("PROCESSING"), true);
  assert.equal(canReconcilePayout("PROCESSING"), false);
});

test("payout: paid is terminal and cannot be approved, rejected, paid or failed again", () => {
  assert.equal(canApprovePayout("PAID"), false);
  assert.equal(canRejectPayout("PAID"), false);
  assert.equal(canMarkPayoutPaid("PAID"), false);
  assert.equal(canMarkPayoutFailed("PAID"), false);
  assert.equal(canReconcilePayout("PAID"), true);
  assert.equal(isTerminalPayoutStatus("PAID"), true);
});

test("payout: rejected and failed are terminal", () => {
  assert.equal(isTerminalPayoutStatus("REJECTED"), true);
  assert.equal(isTerminalPayoutStatus("FAILED"), true);
  assert.equal(canApprovePayout("REJECTED"), false);
  assert.equal(canRejectPayout("REJECTED"), false);
  assert.equal(canMarkPayoutPaid("REJECTED"), false);
  assert.equal(canApprovePayout("FAILED"), false);
  assert.equal(canMarkPayoutFailed("FAILED"), false);
});

test("payout: all statuses covered by transition matrix", () => {
  for (const s of statuses) {
    assert.equal(typeof canPerformPayoutAction("approve", s), "boolean");
    assert.equal(typeof canPerformPayoutAction("reject", s), "boolean");
    assert.equal(typeof canPerformPayoutAction("startProcessing", s), "boolean");
    assert.equal(typeof canPerformPayoutAction("markPaid", s), "boolean");
    assert.equal(typeof canPerformPayoutAction("markFailed", s), "boolean");
    assert.equal(typeof canPerformPayoutAction("reconcile", s), "boolean");
  }
});

test("rider: approve and reject require pending verification", () => {
  const pending: RiderStatus[] = ["PENDING_VERIFICATION", "REGISTRATION_INCOMPLETE", "APPROVED", "REJECTED", "SUSPENDED", "DEACTIVATED"];
  for (const s of pending) {
    assert.equal(canApproveRider(s), s === "PENDING_VERIFICATION");
    assert.equal(canRejectRider(s), s === "PENDING_VERIFICATION");
  }
  assert.equal(canSuspendRider("APPROVED"), true);
  assert.equal(canSuspendRider("PENDING_VERIFICATION"), false);
  assert.equal(canReactivateRider("SUSPENDED"), true);
  assert.equal(canReactivateRider("DEACTIVATED"), true);
  assert.equal(canReactivateRider("APPROVED"), false);
});

test("document: approve and reject require pending", () => {
  const docs: DocumentStatus[] = ["PENDING", "VERIFIED", "REJECTED"];
  for (const s of docs) {
    assert.equal(canApproveDocument(s), s === "PENDING");
    assert.equal(canRejectDocument(s), s === "PENDING");
  }
});

test("requireReason: mandatory actions fail without a reason", () => {
  assert.equal(requireReason("reject", "").ok, false);
  assert.equal(requireReason("reject", undefined).ok, false);
  assert.equal(requireReason("reject", null).ok, false);
  assert.equal(requireReason("reject", "   ").ok, false);
  assert.equal(requireReason("reject", "fraudulent documents").ok, true);
  assert.equal(requireReason("approve", "").ok, true);
  assert.equal(requireReason("startProcessing", "").ok, true);
  assert.equal(requireReason("markPaid", "").ok, true);
  assert.equal(requireReason("reconcile", "").ok, true);
  assert.equal(requireReason("markFailed", "").ok, false);
  assert.equal(requireReason("markFailed", "insufficient funds").ok, true);
  assert.equal(requireReason("decline", "").ok, false);
  assert.equal(requireReason("reverse", "   ").ok, false);
});

test("payout: lifecycle gates reject double pay and double fail", () => {
  let status: PayoutStatus = "PENDING";
  assert.equal(canPerformPayoutAction("markPaid", status), false);
  assert.equal(canPerformPayoutAction("markFailed", status), false);
  status = "APPROVED";
  assert.equal(canPerformPayoutAction("approve", status), false);
  assert.equal(canPerformPayoutAction("reject", status), false);
  assert.equal(canPerformPayoutAction("startProcessing", status), true);
  assert.equal(canPerformPayoutAction("markPaid", status), false);
  assert.equal(canPerformPayoutAction("markFailed", status), false);
  status = "PROCESSING";
  assert.equal(canPerformPayoutAction("startProcessing", status), false);
  assert.equal(canPerformPayoutAction("markPaid", status), true);
  assert.equal(canPerformPayoutAction("markFailed", status), true);
  status = "PAID";
  assert.equal(canPerformPayoutAction("markPaid", status), false);
  assert.equal(canPerformPayoutAction("markFailed", status), false);
  assert.equal(canPerformPayoutAction("reconcile", status), true);
  assert.equal(isTerminalPayoutStatus(status), true);
  status = "FAILED";
  assert.equal(canPerformPayoutAction("markPaid", status), false);
  assert.equal(canPerformPayoutAction("markFailed", status), false);
  assert.equal(canPerformPayoutAction("reconcile", status), false);
});
