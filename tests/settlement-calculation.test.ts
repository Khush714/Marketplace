import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSettlementComponents,
  buildComponentsFromPaymentOrder,
  calculateNetPayable,
  validateComponents,
} from "../src/lib/settlement-calculation";

test("settlement calculation uses explicit commission terms", () => {
  const components = buildSettlementComponents({
    grossPaise: 10_000,
    restaurantFundedDiscountPaise: 1_000,
    marketplaceFundedDiscountPaise: 500,
    commissionableBasePaise: 8_500,
    commissionRateBps: 1_000,
    commissionGstRateBps: 1_800,
    refundPaise: 500,
  });

  assert.equal(components.commissionPaise, 850);
  assert.equal(components.commissionGstPaise, 153);
  assert.equal(calculateNetPayable(components), 6_997);
});

test("customer-facing platform fee is not accepted as merchant commission", () => {
  assert.throws(
    () => buildComponentsFromPaymentOrder({
      amountCents: 10_000,
      platformFeeCents: 500,
      refundedAmountCents: 0,
      gstRateBps: 1_800,
    }),
    /lacks signed commission terms/,
  );
});

test("negative settlement net payable is rejected", () => {
  assert.throws(
    () => validateComponents({
      grossPaise: 100,
      restaurantFundedDiscountPaise: 0,
      marketplaceFundedDiscountPaise: 0,
      commissionPaise: 80,
      commissionGstPaise: 20,
      refundPaise: 1,
      chargebackPaise: 0,
      adjustmentPaise: 0,
    }),
    /cannot be negative/,
  );
});

test("invalid commission rates are rejected", () => {
  assert.throws(
    () => buildSettlementComponents({
      grossPaise: 10_000,
      restaurantFundedDiscountPaise: 0,
      marketplaceFundedDiscountPaise: 0,
      commissionableBasePaise: 10_000,
      commissionRateBps: -1,
      commissionGstRateBps: 1_800,
      refundPaise: 0,
    }),
    /commissionRateBps/,
  );
});

test("large commission calculations retain integer precision", () => {
  const components = buildSettlementComponents({
    grossPaise: 8_000_000_000_000,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionableBasePaise: 8_000_000_000_000,
    commissionRateBps: 1_000,
    commissionGstRateBps: 1_800,
    refundPaise: 0,
  });

  assert.equal(components.commissionPaise, 800_000_000_000);
  assert.equal(components.commissionGstPaise, 144_000_000_000);
  assert.equal(calculateNetPayable(components), 7_056_000_000_000);
});

test("net calculation rejects unsafe integer results", () => {
  assert.throws(
    () => calculateNetPayable({
      grossPaise: Number.MAX_SAFE_INTEGER,
      restaurantFundedDiscountPaise: 0,
      marketplaceFundedDiscountPaise: 0,
      commissionPaise: 0,
      commissionGstPaise: 0,
      refundPaise: 0,
      chargebackPaise: 0,
      adjustmentPaise: 1,
    }),
    /safe integer range/,
  );
});

test("zero-commission onboarding produces no commission or commission GST", () => {
  const components = buildSettlementComponents({
    grossPaise: 50_000,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionableBasePaise: 50_000,
    commissionRateBps: 0,
    commissionGstRateBps: 1_800,
    refundPaise: 0,
  });

  assert.equal(components.commissionPaise, 0);
  assert.equal(components.commissionGstPaise, 0);
  assert.equal(calculateNetPayable(components), 50_000);
});
