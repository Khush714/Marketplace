/**
 * Pure settlement cycle and business-date engine. No DB, network, or server-only
 * state. Money is never touched here — only dates. Every function is deterministic
 * and replayable from the same inputs, so a batch preview can be revalidated
 * before approval and a calendar change cannot silently rewrite history.
 *
 * All dates use Asia/Kolkata (UTC+05:30) with no daylight saving, so a fixed
 * offset is exact.
 */

export type SettlementCycle = "DAILY" | "T1" | "T2" | "WEEKLY";

export const SETTLEMENT_CYCLES: readonly SettlementCycle[] = [
  "DAILY",
  "T1",
  "T2",
  "WEEKLY",
];

export type SchedulePolicy = {
  cycle: SettlementCycle;
  cutoffTime: string; // "HH:MM" in Asia/Kolkata
  weeklyDay?: string; // e.g. "FRIDAY"
};

export const DEFAULT_CUTOFF_TIME = "18:00";
export const DEFAULT_WEEKLY_DAY = "FRIDAY";
export const IST_OFFSET_MS = 5 * 3_600_000 + 30 * 60_000; // UTC+05:30

const DAY_MS = 86_400_000;

const DAY_MAP: Record<string, number> = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
  SUNDAY: 0,
};

function toIST(value: Date): Date {
  return new Date(value.getTime() + IST_OFFSET_MS);
}

function fromIST(value: Date): Date {
  return new Date(value.getTime() - IST_OFFSET_MS);
}

function startOfISTDay(value: Date): Date {
  const d = new Date(value.getFullYear(), value.getMonth(), value.getDate());
  return d;
}

/** Normalize a cycle value, rejecting unknown cycles. */
export function normalizeSettlementCycle(value: unknown): SettlementCycle {
  if (typeof value !== "string") {
    throw new Error("Settlement cycle is required.");
  }
  const cycle = value.trim().toUpperCase() as SettlementCycle;
  if (!SETTLEMENT_CYCLES.includes(cycle)) {
    throw new Error(`Unsupported settlement cycle: ${value}.`);
  }
  return cycle;
}

/**
 * Determine the payout processing date for an order completion timestamp.
 *
 * Steps:
 * 1. Convert to Asia/Kolkata.
 * 2. Compare against the configured daily cutoff. Orders at or after cutoff
 *    roll to the next business date.
 * 3. Skip non-processing days (weekends, bank holidays) per calendar.
 * 4. Apply the cycle offset: DAILY = same day, T1 = +1 business day,
 *    T2 = +2 business days, WEEKLY = next configured weekday.
 *
 * The result is a processing target, not a guaranteed bank-credit time.
 */
export function payoutProcessingDate(
  orderCompletedAt: Date,
  input: {
    cycle: SettlementCycle;
    cutoffTime?: string;
    weeklyDay?: string;
    processingCalendar?: ReadonlySet<string>; // ISO date strings "YYYY-MM-DD"
  },
): Date {
  const cycle = input.cycle;
  const cutoffTime = input.cutoffTime ?? DEFAULT_CUTOFF_TIME;
  const weeklyDay = input.weeklyDay ?? DEFAULT_WEEKLY_DAY;
  const calendar = input.processingCalendar ?? new Set<string>();

  const ist = toIST(orderCompletedAt);
  const [cutoffHour, cutoffMinute] = cutoffTime.split(":").map(Number);
  const cutoffIST = new Date(ist);
  cutoffIST.setHours(cutoffHour, cutoffMinute, 0, 0);

  // Step 2: business date assignment by cutoff.
  let businessDate: Date;
  if (ist.getTime() < cutoffIST.getTime()) {
    businessDate = startOfISTDay(ist);
  } else {
    businessDate = new Date(ist.getFullYear(), ist.getMonth(), ist.getDate() + 1);
  }

  // Step 3: skip non-processing days.
  businessDate = skipToProcessingDay(businessDate, calendar);

  // Step 4: apply cycle offset.
  let result: Date;
  switch (cycle) {
    case "DAILY":
      result = businessDate;
      break;
    case "T1":
      result = addBusinessDays(businessDate, 1, calendar);
      break;
    case "T2":
      result = addBusinessDays(businessDate, 2, calendar);
      break;
    case "WEEKLY":
      result = nextWeekday(businessDate, weeklyDay, calendar);
      break;
  }

  return fromIST(result);
}

/** Advance a date to the next processing day in the calendar. */
function skipToProcessingDay(date: Date, calendar: ReadonlySet<string>): Date {
  let result = new Date(date.getTime());
  while (calendar.size > 0) {
    const key = result.toISOString().slice(0, 10);
    if (calendar.has(key)) break;
    result = new Date(result.getTime() + DAY_MS);
  }
  return result;
}

/** Add N business days, skipping non-processing days. */
function addBusinessDays(date: Date, days: number, calendar: ReadonlySet<string>): Date {
  let result = new Date(date.getTime());
  let added = 0;
  while (added < days) {
    result = new Date(result.getTime() + DAY_MS);
    const key = result.toISOString().slice(0, 10);
    if (calendar.size === 0 || calendar.has(key)) {
      added += 1;
    }
  }
  return result;
}

/** Find the next occurrence of a weekday, skipping non-processing days. */
function nextWeekday(date: Date, targetDay: string, calendar: ReadonlySet<string>): Date {
  const target = DAY_MAP[targetDay.toUpperCase()] ?? DAY_MAP[DEFAULT_WEEKLY_DAY];
  let result = new Date(date.getTime());
  // Advance until we land on the target weekday.
  while (result.getUTCDay() !== target) {
    result = new Date(result.getTime() + DAY_MS);
  }
  // If the target day equals the input date but processing already happened,
  // the caller decides whether to roll forward; here we return the date itself.
  // Non-processing days are skipped afterward.
  while (calendar.size > 0) {
    const key = result.toISOString().slice(0, 10);
    if (calendar.has(key)) break;
    result = new Date(result.getTime() + DAY_MS);
  }
  return result;
}

/** Validate a cutoff time string "HH:MM" in 24h form. */
export function validateCutoffTime(value: unknown): string {
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value.trim())) {
    throw new Error("Cutoff time must be HH:MM in 24-hour format.");
  }
  const [h, m] = value.trim().split(":").map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) {
    throw new Error("Cutoff time must be a valid time of day.");
  }
  return value.trim();
}

/** Convert an IST date back to a UTC Date at start of day. */
export function istStartOfDayToUtc(istDate: Date): Date {
  return new Date(istDate.getFullYear(), istDate.getMonth(), istDate.getDate());
}
