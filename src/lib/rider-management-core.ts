/**
 * Pure policy for Savour Rider Management.
 *
 * No DB, network, secrets or server-only state. Every rule here is replayable
 * from the Rider backend's reported status, so the UI can enable/disable and
 * validate actions before a single proxy call is made.
 *
 * Rider payout lifecycle (rider earnings, distinct from marketplace restaurant
 * settlement batches in payout-core.ts):
 *
 *   PENDING (REQUESTED) -> APPROVED  (approve; does not transfer money)
 *   PENDING (REQUESTED) -> REJECTED  (reject, reason mandatory)
 *   APPROVED -> PROCESSING           (start manual transfer)
 *   PROCESSING -> PAID               (mark paid, UTR/reference mandatory)
 *   PROCESSING -> FAILED             (mark failed, reason + no-transfer confirmation mandatory)
 *   PAID (reconcile only) / REJECTED / FAILED -> terminal
 *
 * Rider account lifecycle:
 *
 *   PENDING_VERIFICATION -> APPROVED (approve)
 *   PENDING_VERIFICATION -> REJECTED (reject, reason mandatory)
 *   APPROVED -> SUSPENDED (suspend)
 *   SUSPENDED / DEACTIVATED -> APPROVED (reactivate)
 *
 * Document lifecycle:
 *
 *   PENDING -> VERIFIED (approve)
 *   PENDING -> REJECTED (reject, reason mandatory)
 */

export type PayoutStatus = "PENDING" | "APPROVED" | "PROCESSING" | "PAID" | "FAILED" | "REJECTED";

/** Normalize Rider backend payout states for Marketplace policy and display. */
export function normalizePayoutStatus(status: unknown): PayoutStatus | null {
  const value = typeof status === "string" ? status.toUpperCase() : "";
  if (value === "REQUESTED") return "PENDING";
  if (["PENDING", "APPROVED", "PROCESSING", "PAID", "FAILED", "REJECTED"].includes(value)) {
    return value as PayoutStatus;
  }
  return null;
}
export type RiderStatus =
  | "REGISTRATION_INCOMPLETE"
  | "PENDING_VERIFICATION"
  | "APPROVED"
  | "REJECTED"
  | "SUSPENDED"
  | "DEACTIVATED";
export type DocumentStatus = "PENDING" | "VERIFIED" | "REJECTED";

export type RiderAction = "approve" | "reject" | "suspend" | "reactivate" | "deactivate";
export type DocumentAction = "approve" | "reject";
export type PayoutAction = "approve" | "reject" | "startProcessing" | "markPaid" | "markFailed" | "reconcile";

export class RiderManagementError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = "RiderManagementError";
  }
}

/** A payout may be approved only while it is pending. */
export function canApprovePayout(status: PayoutStatus): boolean {
  return status === "PENDING";
}

/** A payout may be rejected only while it is pending. Rejection requires a reason. */
export function canRejectPayout(status: PayoutStatus): boolean {
  return status === "PENDING";
}

/** Manual transfer may start only after approval. */
export function canStartPayoutProcessing(status: PayoutStatus): boolean {
  return status === "APPROVED";
}
/** A payout may be marked paid only while processing. */
export function canMarkPayoutPaid(status: PayoutStatus): boolean {
  return status === "PROCESSING";
}

/** A payout may be marked failed only while processing. */
export function canMarkPayoutFailed(status: PayoutStatus): boolean {
  return status === "PROCESSING";
}

/** A payout may be reconciled only once it has been paid. */
export function canReconcilePayout(status: PayoutStatus): boolean {
  return status === "PAID";
}

/** Paid, rejected and failed payouts are terminal: no further mutation. */
export function isTerminalPayoutStatus(status: PayoutStatus): boolean {
  return status === "PAID" || status === "REJECTED" || status === "FAILED";
}

/** Whether a payout action is permitted for the given current status. */
export function canPerformPayoutAction(action: PayoutAction, status: PayoutStatus): boolean {
  switch (action) {
    case "approve":
      return canApprovePayout(status);
    case "reject":
      return canRejectPayout(status);
    case "startProcessing":
      return canStartPayoutProcessing(status);
    case "markPaid":
      return canMarkPayoutPaid(status);
    case "markFailed":
      return canMarkPayoutFailed(status);
    case "reconcile":
      return canReconcilePayout(status);
  }
}

/** A rider may be approved only while pending verification. */
export function canApproveRider(status: RiderStatus): boolean {
  return status === "PENDING_VERIFICATION";
}

/** A rider may be rejected only while pending verification. Rejection requires a reason. */
export function canRejectRider(status: RiderStatus): boolean {
  return status === "PENDING_VERIFICATION";
}

/** An approved rider may be suspended. */
export function canSuspendRider(status: RiderStatus): boolean {
  return status === "APPROVED";
}

/** A suspended or deactivated rider may be reactivated. */
export function canReactivateRider(status: RiderStatus): boolean {
  return status === "SUSPENDED" || status === "DEACTIVATED";
}

/** Whether a rider action is permitted for the given current status. */
export function canPerformRiderAction(action: RiderAction, status: RiderStatus): boolean {
  switch (action) {
    case "approve":
      return canApproveRider(status);
    case "reject":
      return canRejectRider(status);
    case "suspend":
      return canSuspendRider(status);
    case "reactivate":
      return canReactivateRider(status);
    case "deactivate":
      return status === "APPROVED";
  }
}

/** A document may be approved only while pending. */
export function canApproveDocument(status: DocumentStatus): boolean {
  return status === "PENDING";
}

/** A document may be rejected only while pending. Rejection requires a reason. */
export function canRejectDocument(status: DocumentStatus): boolean {
  return status === "PENDING";
}

/** Whether a document action is permitted for the given current status. */
export function canPerformDocumentAction(action: DocumentAction, status: DocumentStatus): boolean {
  switch (action) {
    case "approve":
      return canApproveDocument(status);
    case "reject":
      return canRejectDocument(status);
  }
}

/**
 * Validate that a mutation carries a non-empty reason when one is mandatory.
 * Rejection and failure actions always require a reason; other actions do not.
 */
export function requireReason(action: string, reason: unknown): { ok: true } | { ok: false; code: string; message: string } {
  const value = typeof reason === "string" ? reason.trim() : "";
  if (!value && reasonIsRequiredFor(action)) {
    return {
      ok: false,
      code: "REASON_REQUIRED",
      message: `A reason is required for ${action}.`,
    };
  }
  return { ok: true };
}

/** Required reason set for each action family. */
export const REASON_REQUIRED_ACTIONS = new Set([
  "reject",
  "markFailed",
  "decline",
  "reverse",
]);

export function reasonIsRequiredFor(action: string): boolean {
  return REASON_REQUIRED_ACTIONS.has(action);
}
