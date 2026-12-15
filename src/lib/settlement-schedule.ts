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

/**
 * Start of the IST day for an "IST timestamp" (a Date whose UTC components
 * represent the Asia/Kolkata time). Uses UTC extraction so the result is
 * correct regardless of the system's local timezone.
 */
function startOfISTDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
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
  // cutoffIST is an "IST timestamp" with UTC components = IST wall-clock time,
  // matching the convention used by `ist` (produced by toIST).
  const cutoffIST = new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), cutoffHour, cutoffMinute, 0, 0),
  );

  // Step 2: business date assignment by cutoff.
  // `ist` is an "IST timestamp" — its UTC components represent Asia/Kolkata time.
  let businessDate: Date;
  if (ist.getTime() < cutoffIST.getTime()) {
    businessDate = startOfISTDay(ist);
  } else {
    businessDate = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1));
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

const MAX_CALENDAR_SEARCH_DAYS = 365;

/** Advance a date to the next processing day in the calendar. */
function skipToProcessingDay(date: Date, calendar: ReadonlySet<string>): Date {
  let result = new Date(date.getTime());
  for (let searched = 0; calendar.size > 0 && searched < MAX_CALENDAR_SEARCH_DAYS; searched += 1) {
    const key = result.toISOString().slice(0, 10);
    if (calendar.has(key)) return result;
    result = new Date(result.getTime() + DAY_MS);
  }
  if (calendar.size > 0) {
    throw new Error("No processing day found within the 365-day calendar horizon.");
  }
  return result;
}

/** Add N business days, skipping non-processing days. */
function addBusinessDays(date: Date, days: number, calendar: ReadonlySet<string>): Date {
  let result = new Date(date.getTime());
  let added = 0;
  let searched = 0;
  while (added < days) {
    if (searched >= MAX_CALENDAR_SEARCH_DAYS) {
      throw new Error("Insufficient processing calendar coverage within 365 days.");
    }
    result = new Date(result.getTime() + DAY_MS);
    searched += 1;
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
  // Weekly settlement always targets a future occurrence.
  // If the input is already the configured weekday, use next week's occurrence.
  if (result.getUTCDay() === target) {
    result = new Date(result.getTime() + 7 * DAY_MS);
  } else {
    while (result.getUTCDay() !== target) {
      result = new Date(result.getTime() + DAY_MS);
    }
  }
  // Non-processing target dates are skipped afterward.
  for (let searched = 0; calendar.size > 0 && searched < MAX_CALENDAR_SEARCH_DAYS; searched += 1) {
    const key = result.toISOString().slice(0, 10);
    if (calendar.has(key)) return result;
    result = new Date(result.getTime() + DAY_MS);
  }
  if (calendar.size > 0) {
    throw new Error("No weekly processing day found within the 365-day calendar horizon.");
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

/**
 * Compute the next eligible schedule boundary for a cycle change.
 *
 * A schedule change never rewrites historical settlements. The new cycle
 * applies only from the first processing date under the NEW cycle that occurs
 * at or after `now` (in Asia/Kolkata), respecting the cutoff and calendar.
 *
 * For DAILY: the next processing day at/after now (respecting cutoff).
 * For T1:    the next processing day at/after now, plus 1 business day.
 * For T2:    the next processing day at/after now, plus 2 business days.
 * For WEEKLY: the next configured weekday at/after now.
 *
 * Returns a UTC Date representing the start of the boundary processing day.
 */
export function nextEligibleBoundary(
  now: Date,
  input: {
    cycle: SettlementCycle;
    cutoffTime?: string;
    weeklyDay?: string;
    processingCalendar?: ReadonlySet<string>;
  },
): Date {
  const cycle = input.cycle;
  const cutoffTime = input.cutoffTime ?? DEFAULT_CUTOFF_TIME;
  const weeklyDay = input.weeklyDay ?? DEFAULT_WEEKLY_DAY;
  const calendar = input.processingCalendar ?? new Set<string>();

  const ist = toIST(now);
  const [cutoffHour, cutoffMinute] = cutoffTime.split(":").map(Number);
  // cutoffIST is an "IST timestamp" with UTC components = IST wall-clock time,
  // matching the convention used by `ist` (produced by toIST).
  const cutoffIST = new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), cutoffHour, cutoffMinute, 0, 0),
  );

  // Business date at/after now, respecting cutoff.
  // `ist` is an "IST timestamp" — its UTC components represent Asia/Kolkata time.
  let businessDate: Date;
  if (ist.getTime() < cutoffIST.getTime()) {
    businessDate = startOfISTDay(ist);
  } else {
    businessDate = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1));
  }
  businessDate = skipToProcessingDay(businessDate, calendar);

  // Apply the new cycle offset to find the first boundary date.
  let boundary: Date;
  switch (cycle) {
    case "DAILY":
      boundary = businessDate;
      break;
    case "T1":
      boundary = addBusinessDays(businessDate, 1, calendar);
      break;
    case "T2":
      boundary = addBusinessDays(businessDate, 2, calendar);
      break;
    case "WEEKLY":
      boundary = nextWeekday(businessDate, weeklyDay, calendar);
      break;
  }

  return fromIST(boundary);
}

/**
 * Compute the effective date for a schedule change request. The new cycle
 * applies from the next eligible boundary, never retroactively.
 *
 * If the requested cycle equals the current cycle, the change is a no-op
 * and the current effectiveFrom is returned.
 */
export function scheduleChangeEffectiveDate(
  now: Date,
  currentCycle: SettlementCycle,
  requestedCycle: SettlementCycle,
  input: {
    cutoffTime?: string;
    weeklyDay?: string;
    processingCalendar?: ReadonlySet<string>;
  },
): Date {
  if (currentCycle === requestedCycle) {
    return new Date(now.getTime());
  }

  // WEEKLY -> DAILY always starts on the next calendar day,
  // regardless of the daily cutoff; non-processing dates are skipped.
  if (currentCycle === "WEEKLY" && requestedCycle === "DAILY") {
    const ist = toIST(now);
    const nextDay = new Date(
      Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1),
    );
    return fromIST(skipToProcessingDay(
      nextDay,
      input.processingCalendar ?? new Set<string>(),
    ));
  }

  return nextEligibleBoundary(now, {
    cycle: requestedCycle,
    cutoffTime: input.cutoffTime,
    weeklyDay: input.weeklyDay,
    processingCalendar: input.processingCalendar,
  });
}
