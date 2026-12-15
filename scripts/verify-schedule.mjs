import {
  nextEligibleBoundary,
  scheduleChangeEffectiveDate,
} from "../src/lib/settlement-schedule.ts";
import {
  calculateNetPayable,
  buildComponentsFromPaymentOrder,
} from "../src/lib/settlement-calculation.ts";

// Convert a Date to IST components for assertions.
function istParts(d) {
  const istMs = d.getTime() + (5 * 3_600_000 + 30 * 60_000);
  const ist = new Date(istMs);
  return { year: ist.getUTCFullYear(), month: ist.getUTCMonth(), date: ist.getUTCDate(), hour: ist.getUTCHours(), minute: ist.getUTCMinutes(), day: ist.getUTCDay() };
}

function istDate(year, month, day, hour = 10, minute = 0) {
  const utcHour = hour - 5;
  const utcMinute = minute - 30;
  return new Date(Date.UTC(year, month, day, utcHour, utcMinute, 0, 0));
}

function calendarSet(dates) {
  return new Set(dates);
}

let failures = 0;

function check(name, actual, expected) {
  if (actual !== expected) {
    console.log(`FAIL: ${name} — expected ${expected}, got ${actual}`);
    failures += 1;
  } else {
    console.log(`PASS: ${name}`);
  }
}

// Nov 16 2026 is a Monday.
const now1 = istDate(2026, 10, 16, 10, 0); // Monday 10:00 IST (before cutoff)

// DAILY: before cutoff = same IST day
const b1 = nextEligibleBoundary(now1, { cycle: "DAILY", processingCalendar: calendarSet([]) });
check("DAILY before cutoff same day", istParts(b1).date, 16);

// DAILY: after cutoff = next IST day
const now2 = istDate(2026, 10, 16, 20, 0); // Monday 20:00 IST
const b2 = nextEligibleBoundary(now2, { cycle: "DAILY", processingCalendar: calendarSet([]) });
check("DAILY after cutoff next day", istParts(b2).date, 17);

// T1: next business day (Mon -> Tue)
const b3 = nextEligibleBoundary(now1, { cycle: "T1", processingCalendar: calendarSet([]) });
check("T1 next business day", istParts(b3).date, 17);

// T2: two business days (Mon -> Wed)
const b4 = nextEligibleBoundary(now1, { cycle: "T2", processingCalendar: calendarSet([]) });
check("T2 two business days", istParts(b4).date, 18);

// WEEKLY: next Friday (Mon Nov 16 -> Fri Nov 20)
const b5 = nextEligibleBoundary(now1, { cycle: "WEEKLY", weeklyDay: "FRIDAY", processingCalendar: calendarSet([]) });
check("WEEKLY next Friday", istParts(b5).date, 20);

// Bank holiday skip: T1 from Mon Nov 16, Tue Nov 17 is not processing -> Wed Nov 18
const b6 = nextEligibleBoundary(now1, { cycle: "T1", processingCalendar: calendarSet(["2026-11-17"]) });
check("T1 skips bank holiday", istParts(b6).date, 18);

// Same cycle = now
const eff1 = scheduleChangeEffectiveDate(now1, "DAILY", "DAILY", { processingCalendar: calendarSet([]) });
check("same cycle returns now", eff1.getTime(), now1.getTime());

// DAILY -> WEEKLY from Mon = next Friday
const eff2 = scheduleChangeEffectiveDate(now1, "DAILY", "WEEKLY", { processingCalendar: calendarSet([]) });
check("DAILY to WEEKLY next Friday", istParts(eff2).date, 20);

// Net payable
const net = calculateNetPayable({
  grossPaise: 100_000, restaurantFundedDiscountPaise: 5_000,
  marketplaceFundedDiscountPaise: 3_000, commissionPaise: 12_000,
  commissionGstPaise: 2_160, refundPaise: 4_000,
  chargebackPaise: 1_500, adjustmentPaise: 2_000,
});
check("net payable", net, 74_340);

// Customer GST exclusion
const c = buildComponentsFromPaymentOrder({
  amountCents: 118_000, platformFeeCents: 12_000,
  refundedAmountCents: 0, gstRateBps: 1800,
});
check("commission GST", c.commissionGstPaise, 2_160);
check("net excludes customer GST", calculateNetPayable(c), 103_840);

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
