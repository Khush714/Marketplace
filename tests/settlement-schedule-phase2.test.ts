import { test } from "node:test";
import assert from "node:assert/strict";
import {
  nextEligibleBoundary,
  scheduleChangeEffectiveDate,
  type SettlementCycle,
} from "../src/lib/settlement-schedule";
import {
  calculateNetPayable,
  buildComponentsFromPaymentOrder,
} from "../src/lib/settlement-calculation";

function istDate(year: number, month: number, day: number, hour = 10, minute = 0): Date {
  const utcHour = hour - 5;
  const utcMinute = minute - 30;
  return new Date(Date.UTC(year, month, day, utcHour, utcMinute, 0, 0));
}

function istParts(d: Date) {
  const istMs = d.getTime() + (5 * 3_600_000 + 30 * 60_000);
  const ist = new Date(istMs);
  return { year: ist.getUTCFullYear(), date: ist.getUTCDate() };
}

function calendarSet(dates: string[]): ReadonlySet<string> {
  return new Set(dates);
}

test("nextEligibleBoundary DAILY: same business day when before cutoff", () => {
  const now = istDate(2026, 10, 16, 10, 0); // Mon Nov 16, 10:00 IST
  const boundary = nextEligibleBoundary(now, {
    cycle: "DAILY",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 16);
});

test("nextEligibleBoundary DAILY: after cutoff rolls to next day", () => {
  const now = istDate(2026, 10, 16, 20, 0); // Mon Nov 16, 20:00 IST
  const boundary = nextEligibleBoundary(now, {
    cycle: "DAILY",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 17);
});

test("nextEligibleBoundary T1: next business day", () => {
  const now = istDate(2026, 10, 16, 10, 0);
  const boundary = nextEligibleBoundary(now, {
    cycle: "T1",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 17);
});

test("nextEligibleBoundary T2: two business days later", () => {
  const now = istDate(2026, 10, 16, 10, 0);
  const boundary = nextEligibleBoundary(now, {
    cycle: "T2",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 18);
});

test("nextEligibleBoundary WEEKLY: next Friday", () => {
  const now = istDate(2026, 10, 16, 10, 0); // Mon Nov 16
  const boundary = nextEligibleBoundary(now, {
    cycle: "WEEKLY",
    weeklyDay: "FRIDAY",
    processingCalendar: calendarSet([]),
  });
  assert.equal(istParts(boundary).date, 20);
});

test("nextEligibleBoundary skips non-processing days (bank holidays)", () => {
  const now = istDate(2026, 10, 16, 10, 0); // Mon Nov 16
  const boundary = nextEligibleBoundary(now, {
    cycle: "T1",
    processingCalendar: calendarSet(["2026-11-17", "2026-11-18"]),
  });
  assert.equal(istParts(boundary).date, 18);
});

test("scheduleChangeEffectiveDate: same cycle returns now", () => {
  const now = istDate(2026, 10, 16, 10, 0);
  const effective = scheduleChangeEffectiveDate(
    now,
    "DAILY",
    "DAILY",
    { processingCalendar: calendarSet([]) },
  );
  assert.equal(effective.getTime(), now.getTime());
});

test("scheduleChangeEffectiveDate: DAILY to WEEKLY applies from next Friday", () => {
  const now = istDate(2026, 10, 16, 10, 0);
  const effective = scheduleChangeEffectiveDate(
    now,
    "DAILY",
    "WEEKLY",
    { processingCalendar: calendarSet([]) },
  );
  assert.equal(istParts(effective).date, 20);
});

test("scheduleChangeEffectiveDate: WEEKLY to DAILY applies from next day", () => {
  const now = istDate(2026, 10, 20, 10, 0); // Fri Nov 20
  const effective = scheduleChangeEffectiveDate(
    now,
    "WEEKLY",
    "DAILY",
    { processingCalendar: calendarSet([]) },
  );
  assert.equal(istParts(effective).date, 21);
});

test("calculateNetPayable: net payable calculation", () => {
  const net = calculateNetPayable({
    grossPaise: 100_000,
    restaurantFundedDiscountPaise: 5_000,
    marketplaceFundedDiscountPaise: 3_000,
    commissionPaise: 12_000,
    commissionGstPaise: 2_160,
    refundPaise: 4_000,
    chargebackPaise: 1_500,
    adjustmentPaise: 2_000,
  });
  assert.equal(net, 74_340);
});

test("buildComponentsFromPaymentOrder: excludes customer GST", () => {
  const c = buildComponentsFromPaymentOrder({
    amountCents: 118_000,
    platformFeeCents: 12_000,
    refundedAmountCents: 0,
    gstRateBps: 1800,
  });
  assert.equal(c.commissionGstPaise, 2_160);
  assert.equal(c.grossPaise, 118_000);
  assert.equal(calculateNetPayable(c), 103_840);
});
