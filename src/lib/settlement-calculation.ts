/**
 * Authoritative settlement calculation engine.
 * All monetary values are integer paise.
 * Commission and commission GST rates are explicit contractual inputs.
 */

export type SettlementComponents = {
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
};

export type SettlementCalculationInput = {
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionableBasePaise: number;
  commissionRateBps: number;
  commissionGstRateBps: number;
  refundPaise: number;
  chargebackPaise?: number;
  adjustmentPaise?: number;
};

export function calculateNetPayable(c: SettlementComponents): number {
  const net =
    BigInt(c.grossPaise)
    - BigInt(c.restaurantFundedDiscountPaise)
    - BigInt(c.marketplaceFundedDiscountPaise)
    - BigInt(c.commissionPaise)
    - BigInt(c.commissionGstPaise)
    - BigInt(c.refundPaise)
    - BigInt(c.chargebackPaise)
    + BigInt(c.adjustmentPaise);

  if (net > BigInt(Number.MAX_SAFE_INTEGER) || net < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Error("Settlement net payable exceeds the safe integer range.");
  }

  return Number(net);
}

export function validateComponents(c: SettlementComponents): void {
  const nonNegative: [string, number][] = [
    ["grossPaise", c.grossPaise],
    ["restaurantFundedDiscountPaise", c.restaurantFundedDiscountPaise],
    ["marketplaceFundedDiscountPaise", c.marketplaceFundedDiscountPaise],
    ["commissionPaise", c.commissionPaise],
    ["commissionGstPaise", c.commissionGstPaise],
    ["refundPaise", c.refundPaise],
    ["chargebackPaise", c.chargebackPaise],
  ];

  for (const [name, value] of nonNegative) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`Settlement component ${name} must be a non-negative safe integer.`);
    }
  }

  if (!Number.isSafeInteger(c.adjustmentPaise)) {
    throw new Error("Settlement adjustment must be a safe integer.");
  }

  const netPayablePaise = calculateNetPayable(c);
  if (!Number.isSafeInteger(netPayablePaise)) {
    throw new Error("Settlement net payable exceeds the safe integer range.");
  }
  if (netPayablePaise < 0) {
    throw new Error("Settlement net payable cannot be negative.");
  }
}

/**
 * Commission is calculated only from the explicitly supplied contractual
 * commissionable base. GST is calculated on commission using Savour's
 * applicable GST rate, never the restaurant's food GST rate.
 */
export function buildSettlementComponents(
  input: SettlementCalculationInput,
): SettlementComponents {
  const {
    grossPaise,
    restaurantFundedDiscountPaise,
    marketplaceFundedDiscountPaise,
    commissionableBasePaise,
    commissionRateBps,
    commissionGstRateBps,
    refundPaise,
    chargebackPaise = 0,
    adjustmentPaise = 0,
  } = input;

  const monetaryInputs: [string, number][] = [
    ["grossPaise", grossPaise],
    ["restaurantFundedDiscountPaise", restaurantFundedDiscountPaise],
    ["marketplaceFundedDiscountPaise", marketplaceFundedDiscountPaise],
    ["commissionableBasePaise", commissionableBasePaise],
    ["refundPaise", refundPaise],
    ["chargebackPaise", chargebackPaise],
  ];

  for (const [name, value] of monetaryInputs) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`${name} must be a non-negative safe integer.`);
    }
  }

  if (!Number.isSafeInteger(adjustmentPaise)) {
    throw new Error("adjustmentPaise must be a safe integer.");
  }

  for (const [name, rate] of [
    ["commissionRateBps", commissionRateBps],
    ["commissionGstRateBps", commissionGstRateBps],
  ] as const) {
    if (!Number.isSafeInteger(rate) || rate < 0 || rate > 100_000) {
      throw new Error(`${name} must be a valid non-negative basis-point rate.`);
    }
  }

  if (commissionableBasePaise > grossPaise) {
    throw new Error("Commissionable base cannot exceed gross eligible value.");
  }

  if (refundPaise > grossPaise) {
    throw new Error("Refund cannot exceed gross eligible value.");
  }

  const roundBasisPoints = (amountPaise: number, rateBps: number): number => {
    const numerator = BigInt(amountPaise) * BigInt(rateBps);
    const rounded = (numerator + BigInt(5000)) / BigInt(10000);

    if (rounded > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Calculated settlement amount exceeds the safe integer range.");
    }

    return Number(rounded);
  };

  const commissionPaise = roundBasisPoints(
    commissionableBasePaise,
    commissionRateBps,
  );
  const commissionGstPaise = roundBasisPoints(
    commissionPaise,
    commissionGstRateBps,
  );

  const components: SettlementComponents = {
    grossPaise,
    restaurantFundedDiscountPaise,
    marketplaceFundedDiscountPaise,
    commissionPaise,
    commissionGstPaise,
    refundPaise,
    chargebackPaise,
    adjustmentPaise,
  };

  validateComponents(components);
  return components;
}


/**
 * Temporary compatibility guard.
 * Legacy inputs do not contain signed commission terms or Savour's
 * commission GST rate. Refuse to calculate rather than create an
 * incorrect merchant payable amount.
 *
 * Replace callers with buildSettlementComponents once authoritative
 * commercial terms are available.
 */
export function buildComponentsFromPaymentOrder(_input: {
  amountCents: number;
  platformFeeCents: number;
  refundedAmountCents: number;
  gstRateBps: number;
}): SettlementComponents {
  throw new Error(
    "Settlement blocked: legacy calculation lacks signed commission terms and Savour commission GST rate.",
  );
}
