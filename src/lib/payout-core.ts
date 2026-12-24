import { createHash } from "node:crypto";

/**
 * Pure policy for Marketplace-owned restaurant payouts. No DB, network, secrets
 * or server-only state. Money is integer paise and every rule here is replayable
 * from a settlement snapshot, so a preview can be revalidated before approval.
 */

// Canonical settlement cycles are the source of truth (DAILY/T1/T2/WEEKLY).
// Legacy values (weekly/fortnightly/monthly) are accepted for backward
// compatibility and normalized to canonical cycles.
export const PAYOUT_CYCLES = ["DAILY", "T1", "T2", "WEEKLY"] as const;
export type PayoutCycle = (typeof PAYOUT_CYCLES)[number];

const LEGACY_PAYOUT_CYCLE_MAP: Record<string, PayoutCycle> = {
  weekly: "WEEKLY",
  fortnightly: "WEEKLY",
  monthly: "WEEKLY",
  daily: "DAILY",
  t1: "T1",
  "t+1": "T1",
  t2: "T2",
  "t+2": "T2",
};

export const PAYOUT_BATCH_STATUSES = [
  "DRAFT",
  "VALIDATED",
  "FROZEN",
  "APPROVED",
  "PROCESSING",
  "PAID",
  "PARTIALLY_PAID",
  "FAILED",
  "CANCELLED",
  "RECONCILIATION_REQUIRED",
] as const;
export type PayoutBatchStatus = (typeof PAYOUT_BATCH_STATUSES)[number];

// Canonical alias: PREVIEW = DRAFT for backward compatibility with existing
// merchant_payout_batches rows that may still carry "PREVIEW".
export const BATCH_STATUS_ALIASES: Record<string, PayoutBatchStatus> = {
  PREVIEW: "DRAFT",
} as const;

const DAY_MS = 86_400_000;
const FORTNIGHT_ANCHOR_MS = Date.UTC(2026, 0, 5);

export class PayoutInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayoutInputError";
  }
}

/** The batch exists but its money snapshot changed, or its key is already used. */
export class PayoutConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PayoutConflictError";
  }
}

export class PayoutNotFoundError extends Error {
  constructor(message = "Payout batch not found.") {
    super(message);
    this.name = "PayoutNotFoundError";
  }
}

export function normalizePayoutCycle(value: unknown): PayoutCycle {
  if (typeof value !== "string") throw new PayoutInputError("Choose a payout cycle.");
  const raw = value.trim();
  if (!raw) throw new PayoutInputError("Choose a payout cycle.");
  const upper = raw.toUpperCase() as PayoutCycle;
  if (PAYOUT_CYCLES.includes(upper)) return upper;
  const legacy = LEGACY_PAYOUT_CYCLE_MAP[raw.toLowerCase()];
  if (legacy) return legacy;
  throw new PayoutInputError("Unsupported payout cycle.");
}

export function normalizePayoutEnabled(value: unknown, fallback = true): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new PayoutInputError("enabled must be true or false.");
  return value;
}

const PAYOUT_REFERENCE = /^pb_[a-f0-9]{24}$/;
const PAYOUT_CHECKSUM = /^[a-f0-9]{32}$/;

export function normalizePayoutReference(value: unknown): string {
  if (typeof value !== "string" || !PAYOUT_REFERENCE.test(value.trim().toLowerCase())) {
    throw new PayoutInputError("Invalid payout reference.");
  }
  return value.trim().toLowerCase();
}

export function normalizePayoutChecksum(value: unknown): string {
  if (typeof value !== "string" || !PAYOUT_CHECKSUM.test(value.trim().toLowerCase())) {
    throw new PayoutInputError("Invalid payout checksum.");
  }
  return value.trim().toLowerCase();
}

export type PayoutWindow = {
  cycle: PayoutCycle;
  periodStart: Date;
  periodEnd: Date;
  idempotencyKey: string;
};

function startOfUtcDay(value: Date): number {
  return Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
}

function currentMonday(value: Date): number {
  const start = startOfUtcDay(value);
  const day = new Date(start).getUTCDay();
  return start - ((day + 6) % 7) * DAY_MS;
}

/** The most recent fully closed billing window for this cycle. */
export function payoutCycleWindow(cycle: PayoutCycle, now = new Date()): PayoutWindow {
  let periodStart: number;
  let periodEnd: number;

  if (cycle === "WEEKLY") {
    periodEnd = currentMonday(now);
    periodStart = periodEnd - 7 * DAY_MS;
  } else {
    // DAILY/T1/T2 use the last fully closed UTC day as a deterministic window.
    // The authoritative settlement scheduling (cutoff/calendar/cycle offsets)
    // lives in settlement-schedule + settlement batch generation.
    periodEnd = startOfUtcDay(now);
    periodStart = periodEnd - DAY_MS;
  }

  const start = new Date(periodStart);
  return {
    cycle,
    periodStart: start,
    periodEnd: new Date(periodEnd),
    idempotencyKey: `${cycle}:${start.toISOString().slice(0, 10)}`,
  };
}

export type PayoutSourceType = "ONLINE_PAYMENT" | "COD_CASH_HANDOVER";

export type PayoutSettlementInput = {
  externalId: string;
  marketplaceOrderId: string;
  sourceType: PayoutSourceType;
  currency: string;
  status: string;
  signatureVerified: boolean;
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
  netPaise: number;
  eligibleAt: Date | null;
  capturedAt: Date | null;
};

export type PayoutPreviewLine = {
  settlementExternalId: string;
  marketplaceOrderId: string;
  sourceType: PayoutSourceType;
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
  netPaise: number;
  currency: string;
  eligibleAt: Date;
  capturedAt: Date | null;
};

export type PayoutExclusion = { settlementExternalId: string; reason: string };

export type PayoutTotals = {
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
  netPaise: number;
  lineCount: number;
};

export type PayoutPreview = {
  lines: PayoutPreviewLine[];
  totals: PayoutTotals;
  exclusions: PayoutExclusion[];
  checksum: string;
};

const PAID_STATUSES = new Set(["paid", "PAID", "CAPTURED", "PARTIALLY_REFUNDED", "REFUND_PENDING"]);

function isSafePaise(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647;
}

/** Deterministic fingerprint of the complete source and financial snapshot. */
export function payoutChecksum(lines: readonly PayoutPreviewLine[]): string {
  const fingerprint = lines
    .map((line) => [
      line.settlementExternalId,
      line.marketplaceOrderId,
      line.sourceType,
      line.eligibleAt.toISOString(),
      line.capturedAt?.toISOString() ?? "",
      line.currency,
      line.grossPaise,
      line.restaurantFundedDiscountPaise,
      line.marketplaceFundedDiscountPaise,
      line.commissionPaise,
      line.commissionGstPaise,
      line.refundPaise,
      line.chargebackPaise,
      line.adjustmentPaise,
      line.netPaise,
    ].join(":"))
    .sort()
    .join("|");
  return createHash("sha256").update(fingerprint).digest("hex").slice(0, 32);
}

export function buildPayoutPreview(input: {
  window: Pick<PayoutWindow, "periodStart" | "periodEnd">;
  settlements: readonly PayoutSettlementInput[];
  alreadyAllocated?: ReadonlySet<string>;
}): PayoutPreview {
  const { periodStart, periodEnd } = input.window;
  if (!(periodStart.getTime() < periodEnd.getTime())) {
    throw new PayoutInputError("Payout period is invalid.");
  }

  const allocated = input.alreadyAllocated ?? new Set<string>();
  const lines: PayoutPreviewLine[] = [];
  const exclusions: PayoutExclusion[] = [];
  const totals: PayoutTotals = {
    grossPaise: 0,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionPaise: 0,
    commissionGstPaise: 0,
    refundPaise: 0,
    chargebackPaise: 0,
    adjustmentPaise: 0,
    netPaise: 0,
    lineCount: 0,
  };

  for (const settlement of input.settlements) {
    const id = typeof settlement.externalId === "string"
      ? settlement.externalId.slice(0, 128)
      : "";
    const exclude = (reason: string) => exclusions.push({ settlementExternalId: id, reason });

    if (!id || !settlement.marketplaceOrderId) { exclude("invalid_reference"); continue; }
    if (allocated.has(id)) { exclude("already_allocated"); continue; }
    if (settlement.currency.trim().toUpperCase() !== "INR") { exclude("wrong_currency"); continue; }
    if (!(settlement.eligibleAt instanceof Date) || !Number.isFinite(settlement.eligibleAt.getTime())) {
      exclude("missing_eligibility_time"); continue;
    }
    if (settlement.eligibleAt < periodStart || settlement.eligibleAt >= periodEnd) {
      exclude("outside_period"); continue;
    }

    if (settlement.sourceType === "ONLINE_PAYMENT") {
      if (!PAID_STATUSES.has(settlement.status)) { exclude("not_paid"); continue; }
      if (!settlement.signatureVerified) { exclude("unverified"); continue; }
      if (!(settlement.capturedAt instanceof Date) || !Number.isFinite(settlement.capturedAt.getTime())) {
        exclude("missing_capture_time"); continue;
      }
    } else if (settlement.sourceType === "COD_CASH_HANDOVER") {
      if (settlement.status !== "COD_CASH_RECEIVED") { exclude("cod_handover_not_confirmed"); continue; }
      if (settlement.signatureVerified || settlement.capturedAt !== null) {
        exclude("invalid_cod_payment_state"); continue;
      }
    } else {
      exclude("unsupported_source"); continue;
    }

    const amounts = [
      settlement.grossPaise,
      settlement.restaurantFundedDiscountPaise,
      settlement.marketplaceFundedDiscountPaise,
      settlement.commissionPaise,
      settlement.commissionGstPaise,
      settlement.refundPaise,
      settlement.chargebackPaise,
      settlement.adjustmentPaise,
      settlement.netPaise,
    ];
    if (!amounts.every(isSafePaise)) { exclude("invalid_amount"); continue; }

    const expectedNet =
      settlement.grossPaise -
      settlement.restaurantFundedDiscountPaise -
      settlement.marketplaceFundedDiscountPaise -
      settlement.commissionPaise -
      settlement.commissionGstPaise -
      settlement.refundPaise -
      settlement.chargebackPaise +
      settlement.adjustmentPaise;

    if (!Number.isSafeInteger(expectedNet) || expectedNet !== settlement.netPaise) {
      exclude("amount_mismatch"); continue;
    }
    if (settlement.netPaise <= 0) { exclude("non_positive_net"); continue; }

    const line: PayoutPreviewLine = {
      settlementExternalId: id,
      marketplaceOrderId: settlement.marketplaceOrderId.slice(0, 128),
      sourceType: settlement.sourceType,
      grossPaise: settlement.grossPaise,
      restaurantFundedDiscountPaise: settlement.restaurantFundedDiscountPaise,
      marketplaceFundedDiscountPaise: settlement.marketplaceFundedDiscountPaise,
      commissionPaise: settlement.commissionPaise,
      commissionGstPaise: settlement.commissionGstPaise,
      refundPaise: settlement.refundPaise,
      chargebackPaise: settlement.chargebackPaise,
      adjustmentPaise: settlement.adjustmentPaise,
      netPaise: settlement.netPaise,
      currency: "INR",
      eligibleAt: settlement.eligibleAt,
      capturedAt: settlement.capturedAt,
    };
    lines.push(line);

    for (const key of [
      "grossPaise",
      "restaurantFundedDiscountPaise",
      "marketplaceFundedDiscountPaise",
      "commissionPaise",
      "commissionGstPaise",
      "refundPaise",
      "chargebackPaise",
      "adjustmentPaise",
      "netPaise",
    ] as const) {
      totals[key] += line[key];
    }
    totals.lineCount += 1;
  }

  lines.sort((a, b) => a.settlementExternalId.localeCompare(b.settlementExternalId));
  exclusions.sort((a, b) => a.settlementExternalId.localeCompare(b.settlementExternalId));
  return { lines, totals, exclusions, checksum: payoutChecksum(lines) };
}

const BATCH_TRANSITIONS: Record<PayoutBatchStatus, readonly PayoutBatchStatus[]> = {
  DRAFT: ["VALIDATED", "CANCELLED"],
  VALIDATED: ["FROZEN", "CANCELLED"],
  FROZEN: ["APPROVED", "CANCELLED"],
  APPROVED: ["PROCESSING", "CANCELLED", "RECONCILIATION_REQUIRED"],
  PROCESSING: ["PAID", "PARTIALLY_PAID", "FAILED", "CANCELLED"],
  PAID: ["RECONCILIATION_REQUIRED"],
  PARTIALLY_PAID: ["PROCESSING", "FAILED", "CANCELLED", "RECONCILIATION_REQUIRED"],
  FAILED: ["PROCESSING", "CANCELLED"],
  CANCELLED: [],
  RECONCILIATION_REQUIRED: ["PROCESSING", "PAID", "CANCELLED"],
};

export function canAdvancePayoutBatch(from: PayoutBatchStatus, to: PayoutBatchStatus): boolean {
  return BATCH_TRANSITIONS[from].includes(to);
}

export function assertPayoutBatchTransition(from: PayoutBatchStatus, to: PayoutBatchStatus): void {
  if (!canAdvancePayoutBatch(from, to)) throw new PayoutInputError(`Cannot move payout batch ${from} → ${to}.`);
}

/** Normalize a stored status string to the canonical status type. */
export function normalizePayoutBatchStatus(value: unknown): PayoutBatchStatus {
  if (typeof value !== "string") throw new PayoutInputError("Batch status is required.");
  const status = value.trim().toUpperCase() as PayoutBatchStatus;
  const aliased = BATCH_STATUS_ALIASES[status];
  if (aliased) return aliased;
  if (!PAYOUT_BATCH_STATUSES.includes(status)) {
    throw new PayoutInputError(`Unsupported batch status: ${value}.`);
  }
  return status;
}

/**
 * Check whether a batch is in a terminal state (no further transitions possible).
 */
export function isTerminalBatchStatus(status: PayoutBatchStatus): boolean {
  return status === "PAID" || status === "CANCELLED";
}

/**
 * Check whether a batch is frozen (money locked, no silent mutation allowed).
 */
export function isFrozenBatchStatus(status: PayoutBatchStatus): boolean {
  return status === "FROZEN" || status === "APPROVED" || status === "PROCESSING" || status === "PAID";
}

/**
 * Check whether a batch has been paid (provider confirmation, not just request acceptance).
 */
export function isPaidBatchStatus(status: PayoutBatchStatus): boolean {
  return status === "PAID";
}

/** Provider payout ids (`pout_...`) are not bank UTRs; only a bank reference is settlement evidence. */
export function isBankUtr(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false;
  const utr = value.trim();
  return utr.length > 0 && utr.length <= 64 && !utr.toLowerCase().startsWith("pout_");
}
