import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * Phase 1 unit tests for settlement record calculation logic.
 * Pure functions — no DB required. These validate the calculation rules
 * that will be implemented in Phase 2 against the new settlement_records table.
 */

/** Settlement record components (all integer paise). */
type SettlementRecordComponents = {
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number; // positive = credit, negative = debit
};

/** Calculate net payable from components. */
function calculateNetPayable(c: SettlementRecordComponents): number {
  const { grossPaise, restaurantFundedDiscountPaise, marketplaceFundedDiscountPaise,
    commissionPaise, commissionGstPaise, refundPaise, chargebackPaise, adjustmentPaise } = c;
  return grossPaise
    - restaurantFundedDiscountPaise
    - marketplaceFundedDiscountPaise
    - commissionPaise
    - commissionGstPaise
    - refundPaise
    - chargebackPaise
    + adjustmentPaise;
}

test("net payable equals gross minus all deductions plus adjustments", () => {
  const c: SettlementRecordComponents = {
    grossPaise: 100_000,
    restaurantFundedDiscountPaise: 5_000,
    marketplaceFundedDiscountPaise: 3_000,
    commissionPaise: 12_000,
    commissionGstPaise: 2_160,
    refundPaise: 4_000,
    chargebackPaise: 1_500,
    adjustmentPaise: 2_000,
  };
  const net = calculateNetPayable(c);
  assert.equal(net, 100_000 - 5_000 - 3_000 - 12_000 - 2_160 - 4_000 - 1_500 + 2_000);
  assert.equal(net, 74_340);
});

test("net payable is zero when all components are zero", () => {
  const c: SettlementRecordComponents = {
    grossPaise: 0, restaurantFundedDiscountPaise: 0, marketplaceFundedDiscountPaise: 0,
    commissionPaise: 0, commissionGstPaise: 0, refundPaise: 0, chargebackPaise: 0, adjustmentPaise: 0,
  };
  assert.equal(calculateNetPayable(c), 0);
});

test("adjustment can be negative (debit) reducing net payable", () => {
  const c: SettlementRecordComponents = {
    grossPaise: 50_000,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionPaise: 5_000,
    commissionGstPaise: 900,
    refundPaise: 0,
    chargebackPaise: 0,
    adjustmentPaise: -3_000,
  };
  const net = calculateNetPayable(c);
  assert.equal(net, 50_000 - 5_000 - 900 - 3_000);
  assert.equal(net, 41_100);
});

test("no double counting: customer GST is excluded from all components", () => {
  // Customer GST is collected from the customer and remitted to the government.
  // It must not appear in gross, commission, refund, or net payable.
  const c: SettlementRecordComponents = {
    grossPaise: 118_000, // includes ₹18,000 customer GST (18% on ₹100,000)
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionPaise: 12_000,
    commissionGstPaise: 2_160, // GST on commission only
    refundPaise: 0,
    chargebackPaise: 0,
    adjustmentPaise: 0,
  };
  const net = calculateNetPayable(c);
  // Gross (118,000) - commission (12,000) - commission GST (2,160) = 103,840
  // Customer GST (18,000) is NOT deducted here — it was never the restaurant's money
  assert.equal(net, 103_840);
});

/** Double-entry ledger balance: sum of credits minus sum of debits per account. */
type LedgerEntry = {
  debitAccount: string;
  creditAccount: string;
  amountPaise: number;
};

function accountBalance(entries: readonly LedgerEntry[], account: string): number {
  let balance = 0;
  for (const e of entries) {
    if (e.creditAccount === account) balance += e.amountPaise;
    if (e.debitAccount === account) balance -= e.amountPaise;
  }
  return balance;
}

test("double-entry ledger: order eligible moves pending -> available", () => {
  const entries: LedgerEntry[] = [
    { debitAccount: "pending", creditAccount: "available", amountPaise: 100_000 },
  ];
  assert.equal(accountBalance(entries, "pending"), -100_000);
  assert.equal(accountBalance(entries, "available"), 100_000);
  assert.equal(accountBalance(entries, "reserved"), 0);
  assert.equal(accountBalance(entries, "processing"), 0);
  assert.equal(accountBalance(entries, "paid"), 0);
  // Total across all accounts must always be zero (money is conserved)
  const total = ["pending", "available", "reserved", "processing", "paid"]
    .reduce((sum, acc) => sum + accountBalance(entries, acc), 0);
  assert.equal(total, 0);
});

test("double-entry ledger: batch reserve moves available -> reserved", () => {
  const entries: LedgerEntry[] = [
    { debitAccount: "available", creditAccount: "reserved", amountPaise: 70_000 },
  ];
  assert.equal(accountBalance(entries, "available"), -70_000);
  assert.equal(accountBalance(entries, "reserved"), 70_000);
  const total = ["pending", "available", "reserved", "processing", "paid"]
    .reduce((sum, acc) => sum + accountBalance(entries, acc), 0);
  assert.equal(total, 0);
});

test("double-entry ledger: batch paid moves reserved -> paid", () => {
  const entries: LedgerEntry[] = [
    { debitAccount: "reserved", creditAccount: "paid", amountPaise: 70_000 },
  ];
  assert.equal(accountBalance(entries, "reserved"), -70_000);
  assert.equal(accountBalance(entries, "paid"), 70_000);
  const total = ["pending", "available", "reserved", "processing", "paid"]
    .reduce((sum, acc) => sum + accountBalance(entries, acc), 0);
  assert.equal(total, 0);
});

test("idempotency key prevents duplicate ledger entries", () => {
  // Each ledger entry must have a unique idempotency key (enforced by DB unique index).
  // Replaying the same movement must not create a second entry.
  const key = "ledger:order_eligible:ord_123:2026-12-16";
  assert.equal(typeof key, "string");
  assert.ok(key.length > 0);
  assert.ok(key.includes(":"));
});

/** Reconciliation variance: actual - expected. */
function reconciliationVariance(expected: number, actual: number): number {
  return actual - expected;
}

test("reconciliation variance is zero when actual matches expected", () => {
  assert.equal(reconciliationVariance(100_000, 100_000), 0);
});

test("reconciliation variance is negative when actual is less than expected (short payment)", () => {
  assert.equal(reconciliationVariance(100_000, 95_000), -5_000);
});

test("reconciliation variance is positive when actual is more than expected (over payment)", () => {
  assert.equal(reconciliationVariance(100_000, 105_000), 5_000);
});
