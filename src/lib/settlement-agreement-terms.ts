export const INITIAL_COMMISSION_RATE_BPS = 0;
export const DEFAULT_COMMISSION_GST_RATE_BPS = 1_800;

export type SettlementAgreementTerms = {
  agreementVersion: number;
  commissionRateBps: number;
  commissionGstRateBps: number;
  effectiveFrom: Date;
  signedAt: Date;
};

export function createInitialSettlementAgreementTerms(input: {
  agreementVersion: number;
  effectiveFrom: Date;
  signedAt: Date;
}): SettlementAgreementTerms {
  if (!Number.isSafeInteger(input.agreementVersion) || input.agreementVersion < 1) {
    throw new Error("A valid agreement version is required.");
  }
  if (!(input.effectiveFrom instanceof Date) || !Number.isFinite(input.effectiveFrom.getTime())) {
    throw new Error("A valid agreement effective date is required.");
  }
  if (!(input.signedAt instanceof Date) || !Number.isFinite(input.signedAt.getTime())) {
    throw new Error("A valid agreement signing date is required.");
  }
  if (input.signedAt.getTime() < input.effectiveFrom.getTime()) {
    throw new Error("Agreement cannot be signed before its effective date.");
  }

  return {
    agreementVersion: input.agreementVersion,
    commissionRateBps: INITIAL_COMMISSION_RATE_BPS,
    commissionGstRateBps: DEFAULT_COMMISSION_GST_RATE_BPS,
    effectiveFrom: input.effectiveFrom,
    signedAt: input.signedAt,
  };
}

export function validateSettlementAgreementTerms(
  terms: SettlementAgreementTerms | null | undefined,
): asserts terms is SettlementAgreementTerms {
  if (!terms) {
    throw new Error("Settlement blocked: signed commercial agreement terms are missing.");
  }
  if (!Number.isSafeInteger(terms.agreementVersion) || terms.agreementVersion < 1) {
    throw new Error("Settlement blocked: agreement version is invalid.");
  }
  for (const [name, rate] of [
    ["commissionRateBps", terms.commissionRateBps],
    ["commissionGstRateBps", terms.commissionGstRateBps],
  ] as const) {
    if (!Number.isSafeInteger(rate) || rate < 0 || rate > 100_000) {
      throw new Error(`Settlement blocked: ${name} is invalid.`);
    }
  }
  if (
    !(terms.effectiveFrom instanceof Date) ||
    !Number.isFinite(terms.effectiveFrom.getTime()) ||
    !(terms.signedAt instanceof Date) ||
    !Number.isFinite(terms.signedAt.getTime()) ||
    terms.signedAt.getTime() < terms.effectiveFrom.getTime()
  ) {
    throw new Error("Settlement blocked: agreement dates are invalid.");
  }
}
