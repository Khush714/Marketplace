/**
 * Settlement calculation engine (Module A).
 *
 * Pure calculation rules for determining how much a restaurant is owed.
 * All amounts are integer paise. No DB, network, or server-only state.
 *
 * Component treatment:
 *   Eligible food value        -> Credit (gross_paise)
 *   Restaurant-funded discounts -> Deduction (per funding responsibility)
 *   Marketplace-funded discounts -> Deduction (per funding responsibility)
 *   Marketplace commission     -> Deduction
 *   Applicable commission GST  -> Deduction where contractually applicable
 *   Refunds                    -> Deduction
 *   Chargebacks                -> Adjustment
 *   Other approved adjustments -> Debit or credit
 *   Net payable                -> Final settlement amount
 *
 * Safeguards:
 *   - Customer GST, restaurant GST, TCS, and marketplace fees are never
 *     double-counted. Customer GST is collected from the customer and is not
 *     the restaurant's money. Commission GST is GST on the commission only.
 *   - Integer paise throughout.
 *   - Immutable: this module only calculates, never mutates.
 */

export type SettlementComponents = {
  /** Gross eligible food value (credit). */
  grossPaise: number;
  /** Discounts funded by the restaurant (deduction). */
  restaurantFundedDiscountPaise: number;
  /** Discounts funded by the marketplace (deduction). */
  marketplaceFundedDiscountPaise: number;
  /** Marketplace commission (deduction). */
  commissionPaise: number;
  /** GST on commission, where contractually applicable (deduction). */
  commissionGstPaise: number;
  /** Refunds (deduction). */
  refundPaise: number;
  /** Chargebacks (adjustment, treated as deduction here). */
  chargebackPaise: number;
  /** Approved adjustments: positive = credit, negative = debit. */
  adjustmentPaise: number;
};

/**
 * Calculate the net payable settlement amount from components.
 *
 * Formula:
 *   net = gross - restaurantDiscount - marketplaceDiscount - commission
 *         - commissionGst - refund - chargeback + adjustment
 */
export function calculateNetPayable(c: SettlementComponents): number {
  return (
    c.grossPaise
    - c.restaurantFundedDiscountPaise
    - c.marketplaceFundedDiscountPaise
    - c.commissionPaise
    - c.commissionGstPaise
    - c.refundPaise
    - c.chargebackPaise
    + c.adjustmentPaise
  );
}

/**
 * Validate that all components are safe integers and non-negative (except
 * adjustment which can be negative). Throws on invalid input.
 */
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
      throw new Error(`Settlement component ${name} must be a non-negative safe integer, got ${value}.`);
    }
  }
  if (!Number.isSafeInteger(c.adjustmentPaise)) {
    throw new Error(`Settlement component adjustmentPaise must be a safe integer, got ${c.adjustmentPaise}.`);
  }
  const net = calculateNetPayable(c);
  if (net < 0) {
    throw new Error(`Net payable cannot be negative (calculated ${net}). Review components.`);
  }
}

/**
 * Build settlement components from a marketplace payment and order.
 * Customer GST is never included — it is not the restaurant's money.
 * Commission GST is calculated from the restaurant's GST rate (basis points).
 */
export function buildComponentsFromPaymentOrder({
  amountCents,
  platformFeeCents,
  refundedAmountCents,
  gstRateBps,
}: {
  amountCents: number;
  platformFeeCents: number;
  refundedAmountCents: number;
  gstRateBps: number;
}): SettlementComponents {
  const grossPaise = Math.max(0, Math.trunc(amountCents));
  const commissionPaise = Math.max(0, Math.trunc(platformFeeCents));
  const commissionGstPaise = gstRateBps > 0 && commissionPaise > 0
    ? Math.round((commissionPaise * gstRateBps) / 10_000)
    : 0;
  const refundPaise = Math.min(
    grossPaise,
    Math.max(0, Math.trunc(refundedAmountCents)),
  );

  return {
    grossPaise,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionPaise,
    commissionGstPaise,
    refundPaise,
    chargebackPaise: 0,
    adjustmentPaise: 0,
  };
}