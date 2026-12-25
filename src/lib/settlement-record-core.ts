/**
 * Pure policy for turning captured, signature-verified payments into eligible
 * settlement records and `order_eligible` Available ledger credits.
 *
 * Kept free of `server-only`, Drizzle and Next imports so the eligibility,
 * window-bounding and idempotency decisions can be unit-tested without a DB.
 * The database wiring lives in `settlement-record-generator.ts`.
 */

export const DEFAULT_SETTLEMENT_RECORD_LIMIT = 100;
export const MAX_SETTLEMENT_RECORD_LIMIT = 500;
export const DEFAULT_SETTLEMENT_LOOKBACK_DAYS = 7;
export const MAX_SETTLEMENT_LOOKBACK_DAYS = 31;
export const MAX_SETTLEMENT_WINDOW_MS = 31 * 86_400_000;

const DAY_MS = 86_400_000;

export type SettlementRecordWindow = {
  from: Date;
  to: Date;
  limit: number;
};

export type SignedAgreementEvidence = {
  termsHash: string | null;
  signedAt: Date | null;
  signedPdfUrl: string | null;
  esignReference: string | null;
  esignProvider: string | null;
};

export type SettlementEligibilityInput = {
  orderId: number;
  capturedAt: Date | null;
  orderDiscountPaise: number;
  refundedPaise: number;
  signedTerms: SignedAgreementEvidence | null;
};

export type ExpectedSettlementRecord = {
  externalId: string;
  sourceType: string;
  calculationVersion: number;
  currency: string;
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
  netPayablePaise: number;
  commissionRateBps: number | null;
  commissionGstRateBps: number | null;
  agreementTermsId: string | null;
};

export type ExistingSettlementRecord = ExpectedSettlementRecord & {
  eligible: boolean;
};

export type SettlementAction =
  | "create_record_and_credit"
  | "preview_create"
  | "credit_existing_record"
  | "preview_credit"
  | "skip_already_credited"
  | "blocked_existing_mismatch";

export class SettlementBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettlementBlockedError";
  }
}

/**
 * Stable per-record credit key. A timestamp here would mint a fresh credit on
 * every retry of a pre-existing record; `settlement_records.id` is immutable.
 */
export function orderEligibleLedgerKey(recordId: number): string {
  return `ledger:order_eligible:${recordId}`;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function resolveSettlementRecordLimit(limit?: number): number {
  if (limit === undefined) return DEFAULT_SETTLEMENT_RECORD_LIMIT;
  if (!isPositiveInteger(limit) || limit > MAX_SETTLEMENT_RECORD_LIMIT) {
    throw new SettlementBlockedError(
      `Settlement record limit must be an integer between 1 and ${MAX_SETTLEMENT_RECORD_LIMIT}.`,
    );
  }
  return limit;
}

/** Bound both the capture lookback and per-run row count for scheduled drains. */
export function resolveSettlementRecordWindow(input: {
  now?: Date;
  lookbackDays?: number;
  limit?: number;
  from?: Date;
  to?: Date;
} = {}): SettlementRecordWindow {
  const limit = resolveSettlementRecordLimit(input.limit);
  if (input.from !== undefined || input.to !== undefined) {
    if (!(input.from instanceof Date) || !(input.to instanceof Date)) {
      throw new SettlementBlockedError("Settlement record window requires valid from and to dates.");
    }
    const fromMs = input.from.getTime();
    const toMs = input.to.getTime();
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      throw new SettlementBlockedError("Settlement record window must have from < to.");
    }
    if (toMs - fromMs > MAX_SETTLEMENT_WINDOW_MS) {
      throw new SettlementBlockedError(
        `Settlement record window cannot exceed ${MAX_SETTLEMENT_LOOKBACK_DAYS} days.`,
      );
    }
    return { from: input.from, to: input.to, limit };
  }

  const lookbackDays = input.lookbackDays ?? DEFAULT_SETTLEMENT_LOOKBACK_DAYS;
  if (!isPositiveInteger(lookbackDays) || lookbackDays > MAX_SETTLEMENT_LOOKBACK_DAYS) {
    throw new SettlementBlockedError(
      `Settlement lookback must be an integer between 1 and ${MAX_SETTLEMENT_LOOKBACK_DAYS} days.`,
    );
  }
  const now = input.now ?? new Date();
  const toMs = now.getTime();
  if (!Number.isFinite(toMs)) {
    throw new SettlementBlockedError("Settlement record window requires a valid clock.");
  }
  return {
    from: new Date(toMs - lookbackDays * DAY_MS),
    to: now,
    limit,
  };
}

/**
 * Agreement evidence rule, unchanged from the settlement record generator: a
 * signed, activated agreement with a terms hash, signed timestamps, and signed
 * PDF or non-stub e-sign evidence on both the agreement and its terms.
 */
export function hasSignedAgreementEvidence(evidence: SignedAgreementEvidence | null): boolean {
  if (!evidence || !evidence.termsHash || !evidence.signedAt) return false;
  const eSignEvidence = Boolean(evidence.esignReference && evidence.esignProvider !== "stub");
  const hasAgreementEvidence = Boolean(evidence.signedPdfUrl) || eSignEvidence;
  const hasTermsEvidence = Boolean(evidence.signedPdfUrl) || eSignEvidence;
  return hasAgreementEvidence && hasTermsEvidence;
}

/** Fail-closed eligibility checks that must hold before any credit is created. */
export function assertSettlementEligible(input: SettlementEligibilityInput): void {
  if (!input.capturedAt) {
    throw new SettlementBlockedError(`Settlement blocked for order ${input.orderId}: capture timestamp is missing.`);
  }
  if (!hasSignedAgreementEvidence(input.signedTerms)) {
    throw new SettlementBlockedError(
      `Settlement blocked for order ${input.orderId}: no activated, signed agreement terms with evidence.`,
    );
  }
  if (input.orderDiscountPaise !== 0 || input.refundedPaise !== 0) {
    throw new SettlementBlockedError(
      `Settlement blocked for order ${input.orderId}: discount funding or refund allocation is not recorded.`,
    );
  }
}

/** The ledger requires strictly positive integer paise. */
export function isCreditableNetPayablePaise(amountPaise: number): boolean {
  return Number.isSafeInteger(amountPaise) && amountPaise > 0;
}

/**
 * A pre-existing eligible record may only receive a backfilled `order_eligible`
 * credit if its immutable amounts match the authoritative calculation. This
 * prevents crediting quarantined/100x-inflated or foreign historical rows.
 */
export function existingRecordMatchesCalculation(
  record: ExistingSettlementRecord,
  expected: ExpectedSettlementRecord,
): boolean {
  return (
    record.eligible === true &&
    record.externalId === expected.externalId &&
    record.sourceType === expected.sourceType &&
    record.calculationVersion === expected.calculationVersion &&
    record.currency === expected.currency &&
    record.grossPaise === expected.grossPaise &&
    record.restaurantFundedDiscountPaise === expected.restaurantFundedDiscountPaise &&
    record.marketplaceFundedDiscountPaise === expected.marketplaceFundedDiscountPaise &&
    record.commissionPaise === expected.commissionPaise &&
    record.commissionGstPaise === expected.commissionGstPaise &&
    record.refundPaise === expected.refundPaise &&
    record.chargebackPaise === expected.chargebackPaise &&
    record.adjustmentPaise === expected.adjustmentPaise &&
    record.netPayablePaise === expected.netPayablePaise &&
    record.commissionRateBps === expected.commissionRateBps &&
    record.commissionGstRateBps === expected.commissionGstRateBps &&
    record.agreementTermsId === expected.agreementTermsId
  );
}

export function decideSettlementAction(input: {
  hasExistingRecord: boolean;
  existingRecordMatches: boolean;
  hasExistingCredit: boolean;
  dryRun: boolean;
}): SettlementAction {
  if (input.hasExistingRecord) {
    if (input.hasExistingCredit) return "skip_already_credited";
    if (!input.existingRecordMatches) return "blocked_existing_mismatch";
    return input.dryRun ? "preview_credit" : "credit_existing_record";
  }
  return input.dryRun ? "preview_create" : "create_record_and_credit";
}
