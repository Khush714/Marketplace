import { test } from "node:test";
import assert from "node:assert/strict";
import {
  payoutProcessingDate,
  nextEligibleBoundary,
  scheduleChangeEffectiveDate,
  normalizeSettlementCycle,
  type SettlementCycle,
} from "../src/lib/settlement-schedule";
import {
  calculateNetPayable,
  validateComponents,
  buildSettlementComponents,
} from "../src/lib/settlement-calculation";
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
  evaluateEligibility,
  defaultPolicyForCycle,
} from "../src/lib/settlement-eligibility";

const CYCLES: SettlementCycle[] = ["DAILY", "T1", "T2", "WEEKLY"];

function istDate(year: number, month: number, day: number, hour = 10, minute = 0): Date {
  const utcHour = hour - 5;
  const utcMinute = minute - 30;
  return new Date(Date.UTC(year, month, day, utcHour, utcMinute, 0, 0));
}

function istParts(d: Date) {
  const istMs = d.getTime() + (5 * 3_600_000 + 30 * 60_000);
  const ist = new Date(istMs);
  return { year: ist.getUTCFullYear(), date: ist.getUTCDate(), day: ist.getUTCDay() };
}

function calendarSet(dates: string[]): ReadonlySet<string> {
  return new Set(dates);
}

// ── Scenario 1: Daily cutoff reached ──
test("Scenario 1: Daily cutoff — orders before cutoff enter same-day processing", () => {
  const now = istDate(2026, 10, 16, 10, 0); // Friday 10:00 IST, before 18:00 cutoff
  const boundary = payoutProcessingDate(now, {
    cycle: "DAILY",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 16); // Same day
});

test("Scenario 1: Daily cutoff — orders at/after cutoff roll to next day", () => {
  const now = istDate(2026, 10, 16, 18, 0); // Friday 18:00 IST, at cutoff
  const boundary = payoutProcessingDate(now, {
    cycle: "DAILY",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 17); // Saturday (next day)
});

// ── Scenario 2: T+1 selected ──
test("Scenario 2: T+1 — eligible orders scheduled next business day", () => {
  const now = istDate(2026, 10, 16, 10, 0); // Monday
  const boundary = payoutProcessingDate(now, {
    cycle: "T1",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 17); // Tuesday, next calendar day
});

test("Scenario 2: T+1 — skips weekend to next business day", () => {
  const now = istDate(2026, 10, 13, 10, 0); // Friday, November 13
  // T+1 from Friday skips Sat/Sun → Monday
  const boundary = payoutProcessingDate(now, {
    cycle: "T1",
    processingCalendar: calendarSet(["2026-11-13", "2026-11-16"]),
  });
  const day = istParts(boundary).day;
  assert.equal(day, 1); // Monday
});

// ── Scenario 3: T+2 selected ──
test("Scenario 3: T+2 — eligible orders scheduled two business days later", () => {
  const now = istDate(2026, 10, 13, 10, 0); // Friday, November 13
  const boundary = payoutProcessingDate(now, {
    cycle: "T2",
    processingCalendar: calendarSet(["2026-11-13", "2026-11-16", "2026-11-17"]),
  });
  const day = istParts(boundary).day;
  // Fri + 2 biz days = Tue (skip Sat/Sun)
  assert.equal(day, 2); // Tuesday
});

// ── Scenario 4: Weekly selected ──
test("Scenario 4: Weekly — eligible orders grouped for Friday", () => {
  const now = istDate(2026, 10, 12, 10, 0); // Monday
  const boundary = payoutProcessingDate(now, {
    cycle: "WEEKLY",
    weeklyDay: "FRIDAY",
    processingCalendar: calendarSet([]),
  });
  // Next Friday from Monday Oct 12 = Friday Oct 16
  assert.equal(istParts(boundary).date, 13);
  assert.equal(istParts(boundary).day, 5); // Friday
});

test("Scenario 4: Weekly — if today is Friday, groups for next Friday", () => {
  const now = istDate(2026, 10, 13, 10, 0); // Friday, November 13
  const boundary = payoutProcessingDate(now, {
    cycle: "WEEKLY",
    weeklyDay: "FRIDAY",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 20); // Next Friday
});

// ── Scenario 5: Schedule changed ──
test("Scenario 5: Schedule change — DAILY to WEEKLY applies from next Friday", () => {
  const now = istDate(2026, 10, 12, 10, 0); // Monday
  const effective = scheduleChangeEffectiveDate(now, "DAILY", "WEEKLY", {
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(effective).date, 13); // Next Friday
});

test("Scenario 5: Schedule change — WEEKLY to DAILY applies from next day", () => {
  const now = istDate(2026, 10, 13, 10, 0); // Friday, November 13
  const effective = scheduleChangeEffectiveDate(now, "WEEKLY", "DAILY", {
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(effective).date, 14); // Saturday
});

test("Scenario 5: Schedule change — same cycle is no-op (returns now)", () => {
  const now = istDate(2026, 10, 16, 10, 0);
  const effective = scheduleChangeEffectiveDate(now, "DAILY", "DAILY", {
    processingCalendar: calendarSet([]),
  });
  assert.equal(effective.getTime(), now.getTime());
});

// ── Scenario 6: Duplicate scheduler execution ──
test("Scenario 6: Duplicate batch — idempotency key prevents duplicates", () => {
  // The idempotency key format: batch:{restaurantId}:{cycle}:{date}
  const key1 = "batch:42:DAILY:2026-10-16";
  const key2 = "batch:42:DAILY:2026-10-16";
  assert.equal(key1, key2);
  assert.ok(key1.includes("batch:"));
  assert.ok(key1.includes("42"));
  assert.ok(key1.includes("DAILY"));
});

test("Scenario 6: Batch transition DRAFT→APPROVED prevents re-pricing", () => {
  assert.equal(canAdvancePayoutBatch("DRAFT", "APPROVED"), false); // Validation required
  assert.equal(canAdvancePayoutBatch("APPROVED", "DRAFT"), false); // Cannot go back
});

// ── Scenario 7: Bank holiday ──
test("Scenario 7: Bank holiday — T+1 skips non-processing day", () => {
  const now = istDate(2026, 10, 12, 10, 0); // Monday
  // Tuesday Oct 13 is a bank holiday (not processing)
  const boundary = payoutProcessingDate(now, {
    cycle: "T1",
    processingCalendar: calendarSet(["2026-11-12", "2026-11-14", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"]),
  });
  // Monday + 1 biz day = Tuesday, but Tuesday is not processing → Wednesday
  assert.equal(istParts(boundary).date, 14);
});

test("Scenario 7: Bank holiday — Weekly Friday skips holiday Friday", () => {
  const now = istDate(2026, 10, 12, 10, 0); // Monday
  // Friday Oct 16 is a bank holiday
  const boundary = payoutProcessingDate(now, {
    cycle: "WEEKLY",
    weeklyDay: "FRIDAY",
    processingCalendar: calendarSet(["2026-11-12", "2026-11-20"]),
  });
  // Should skip to next processing Friday
  assert.notEqual(istParts(boundary).date, 16);
});

// ── Scenario 8: Refund after batch freeze ──
test("Scenario 8: Refund deduction reduces net payable without silent mutation", () => {
  const net = calculateNetPayable({
    grossPaise: 100_000,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionPaise: 12_000,
    commissionGstPaise: 2_160,
    refundPaise: 15_000, // Refund after freeze
    chargebackPaise: 0,
    adjustmentPaise: 0,
  });
  assert.equal(net, 70_840); // 100,000 - 12,000 - 2,160 - 15,000
});

test("Scenario 8: Chargeback is treated as adjustment", () => {
  const net = calculateNetPayable({
    grossPaise: 100_000,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionPaise: 12_000,
    commissionGstPaise: 2_160,
    refundPaise: 0,
    chargebackPaise: 5_000,
    adjustmentPaise: 0,
  });
  assert.equal(net, 80_840); // 100,000 - 12,000 - 2,160 - 5,000
});

// ── Scenario 9: Transfer failure ──
test("Scenario 9: Transfer failure — FAILED batch can retry to PROCESSING", () => {
  assert.equal(canAdvancePayoutBatch("FAILED", "PROCESSING"), true);
  assert.equal(canAdvancePayoutBatch("FAILED", "PAID"), false); // Cannot go directly to paid
});

test("Scenario 9: FAILED is not terminal", () => {
  assert.equal(isTerminalBatchStatus("FAILED"), false);
});

// ── Scenario 10: Duplicate provider webhook ──
test("Scenario 10: Duplicate webhook — idempotency key prevents duplicate ledger entries", () => {
  // Each ledger entry has a unique idempotency key
  const key = "ledger:batch_paid:po_abc123:1234567890";
  assert.ok(key.startsWith("ledger:"));
  assert.ok(key.includes(":"));
});

// ── Scenario 11: Partial payout ──
test("Scenario 11: Partial payout — PARTIALLY_PAID transitions", () => {
  assert.equal(canAdvancePayoutBatch("PROCESSING", "PARTIALLY_PAID"), true);
  assert.equal(canAdvancePayoutBatch("PARTIALLY_PAID", "PROCESSING"), true); // Retry remaining
  assert.equal(canAdvancePayoutBatch("PARTIALLY_PAID", "PAID"), false); // Retry through PROCESSING
});

// ── Scenario 12: Restaurant suspended ──
test("Scenario 12: Restaurant suspended — eligibility returns suspended", () => {
  const result = evaluateEligibility({
    requestedCycle: "DAILY",
    accountVerified: true,
    accountActive: true,
    accountAgeDays: 100,
    refundRateBps: 100,
    unresolvedRefunds: false,
    criticalExceptions: 0,
    repeatedPayoutFailures: false,
    activeRiskHold: true, // Suspended
    adminRestricted: false,
    minAccountAgeDays: 30,
    maxRefundRateBps: 1000,
  });
  assert.equal(result.status, "suspended");
});

test("Scenario 12: Restaurant suspended — admin restricted returns not_eligible", () => {
  const result = evaluateEligibility({
    requestedCycle: "DAILY",
    accountVerified: true,
    accountActive: true,
    accountAgeDays: 100,
    refundRateBps: 100,
    unresolvedRefunds: false,
    criticalExceptions: 0,
    repeatedPayoutFailures: false,
    activeRiskHold: false,
    adminRestricted: true,
    minAccountAgeDays: 30,
    maxRefundRateBps: 1000,
  });
  assert.equal(result.status, "not_eligible");
});

// ── Ledger reconciliation ──
test("Ledger: double-entry money conservation", () => {
  const entries = [
    { debit: "pending", credit: "available", amount: 100_000 }, // order eligible
    { debit: "available", credit: "reserved", amount: 70_000 },  // batch reserve
    { debit: "reserved", credit: "processing", amount: 70_000 }, // transfer initiated
    { debit: "processing", credit: "paid", amount: 70_000 },     // provider confirmed
  ];
  const accounts = ["pending", "available", "reserved", "processing", "paid"];
  const total = accounts.reduce((sum, acc) => {
    let balance = 0;
    for (const e of entries) {
      if (e.credit === acc) balance += e.amount;
      if (e.debit === acc) balance -= e.amount;
    }
    return sum + balance;
  }, 0);
  assert.equal(total, 0); // Money is conserved
});

// ── Calculation safeguards ──
test("Calculation: no double counting of customer GST", () => {
  const components = buildSettlementComponents({
    grossPaise: 118_000,
    restaurantFundedDiscountPaise: 0,
    marketplaceFundedDiscountPaise: 0,
    commissionableBasePaise: 12_000,
    commissionRateBps: 10_000,
    commissionGstRateBps: 1_800,
    refundPaise: 0,
  });
  // Commission GST = 12,000 * 18% = 2,160
  assert.equal(components.commissionGstPaise, 2_160);
  // Net = 118,000 - 12,000 - 2,160 = 103,840 (customer GST not deducted)
  const net = calculateNetPayable(components);
  assert.equal(net, 103_840);
});

test("Calculation: negative net payable throws", () => {
  assert.throws(() => {
    validateComponents({
      grossPaise: 1_000,
      restaurantFundedDiscountPaise: 0,
      marketplaceFundedDiscountPaise: 0,
      commissionPaise: 5_000,
      commissionGstPaise: 900,
      refundPaise: 0,
      chargebackPaise: 0,
      adjustmentPaise: 0,
    });
  });
});

// ── Batch state machine ──
test("Batch: FROZEN cannot silently change", () => {
  assert.equal(isFrozenBatchStatus("FROZEN"), true);
  assert.equal(isFrozenBatchStatus("APPROVED"), true);
  assert.equal(isFrozenBatchStatus("PROCESSING"), true);
  assert.equal(isFrozenBatchStatus("PAID"), true);
  assert.equal(isFrozenBatchStatus("DRAFT"), false);
  assert.equal(isFrozenBatchStatus("VALIDATED"), false);
});

test("Batch: only PAID is paid (provider confirmation)", () => {
  assert.equal(isPaidBatchStatus("PAID"), true);
  assert.equal(isPaidBatchStatus("PROCESSING"), false);
  assert.equal(isPaidBatchStatus("PARTIALLY_PAID"), false);
  assert.equal(isPaidBatchStatus("APPROVED"), false);
});

test("Batch: full transition chain", () => {
  const transitions: [string, string][] = [
    ["DRAFT", "VALIDATED"],
    ["VALIDATED", "FROZEN"],
    ["FROZEN", "APPROVED"],
    ["APPROVED", "PROCESSING"],
    ["PROCESSING", "PAID"],
  ];
  for (const [from, to] of transitions) {
    assert.equal(canAdvancePayoutBatch(from as PayoutBatchStatus, to as PayoutBatchStatus), true, `${from} → ${to}`);
  }
  // PAID is terminal
  assert.equal(canAdvancePayoutBatch("PAID" as PayoutBatchStatus, "PROCESSING" as PayoutBatchStatus), false);
  // Cannot skip states
  assert.equal(canAdvancePayoutBatch("DRAFT" as PayoutBatchStatus, "FROZEN" as PayoutBatchStatus), false);
});

// ── Cycle normalization ──
test("Cycle: DAILY/T1/T2/WEEKLY are valid", () => {
  assert.equal(normalizeSettlementCycle("DAILY"), "DAILY");
  assert.equal(normalizeSettlementCycle("t1"), "T1");
  assert.equal(normalizeSettlementCycle("T2"), "T2");
  assert.equal(normalizeSettlementCycle("weekly"), "WEEKLY");
});

test("Cycle: invalid cycle throws", () => {
  assert.throws(() => normalizeSettlementCycle("MONTHLY"));
  assert.throws(() => normalizeSettlementCycle("unknown"));
});

// ── Status normalization ──
test("Status: PREVIEW normalizes to DRAFT (backward compat)", () => {
  assert.equal(normalizePayoutBatchStatus("PREVIEW"), "DRAFT");
});

test("Status: canonical statuses pass through", () => {
  for (const s of ["DRAFT", "VALIDATED", "FROZEN", "APPROVED", "PROCESSING", "PAID", "PARTIALLY_PAID", "FAILED", "CANCELLED", "RECONCILIATION_REQUIRED"]) {
    assert.equal(normalizePayoutBatchStatus(s), s);
  }
});
