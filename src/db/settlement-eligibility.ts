import "server-only";

import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  marketplacePayoutInstructions,
  marketplacePayments,
  merchantPayoutAccounts,
  payoutReconciliation,
  restaurants,
  settlementCalendars,
  settlementEligibilityEvaluations,
  settlementPolicies,
} from "@/db/schema";
import { evaluateEligibility, defaultPolicyForCycle, DEFAULT_POLICY_VERSION } from "@/lib/settlement-eligibility";

export type EligibilityPolicy = {
  cycle: string;
  cutoffTime: string;
  minAccountAgeDays: number;
  maxRefundRateBps: number;
};

export type EligibilityEvaluationDto = {
  id: number;
  restaurantId: number;
  requestedCycle: string;
  eligibilityStatus: string;
  reasonCodes: string[];
  policyVersion: string;
  evaluatedAt: string;
  nextReviewAt: string | null;
};

/** Fetch the active policy for a cycle, falling back to defaults. */
export async function getSettlementPolicy(cycle: string): Promise<EligibilityPolicy> {
  const rows = await db
    .select()
    .from(settlementPolicies)
    .where(and(eq(settlementPolicies.cycle, cycle), eq(settlementPolicies.active, true)))
    .orderBy(desc(settlementPolicies.version))
    .limit(1);
  const row = rows[0];
  if (!row) {
    const defaults = defaultPolicyForCycle(cycle);
    return {
      cycle,
      cutoffTime: "18:00",
      minAccountAgeDays: defaults.minAccountAgeDays,
      maxRefundRateBps: defaults.maxRefundRateBps,
    };
  }
  const rules = (row.eligibilityRules ?? {}) as Record<string, unknown>;
  return {
    cycle: row.cycle,
    cutoffTime: row.cutoffTime,
    minAccountAgeDays: typeof rules.minAccountAgeDays === "number" ? rules.minAccountAgeDays : defaultPolicyForCycle(cycle).minAccountAgeDays,
    maxRefundRateBps: typeof rules.maxRefundRateBps === "number" ? rules.maxRefundRateBps : defaultPolicyForCycle(cycle).maxRefundRateBps,
  };
}

/**
 * Fetch a configured active payout policy. Unlike the eligibility helper,
 * this never falls back to a default: payout execution must use an explicit
 * active policy row with a valid IST cutoff.
 */
export async function getRequiredSettlementPolicy(cycle: string): Promise<EligibilityPolicy> {
  const rows = await db
    .select()
    .from(settlementPolicies)
    .where(and(eq(settlementPolicies.cycle, cycle), eq(settlementPolicies.active, true)))
    .orderBy(desc(settlementPolicies.version))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new Error(`No active settlement policy is configured for cycle ${cycle}. Payout processing is blocked.`);
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.cutoffTime)) {
    throw new Error(`The active ${cycle} settlement policy has an invalid cutoff time.`);
  }

  const rules = (row.eligibilityRules ?? {}) as Record<string, unknown>;
  const defaults = defaultPolicyForCycle(cycle);
  return {
    cycle: row.cycle,
    cutoffTime: row.cutoffTime,
    minAccountAgeDays: typeof rules.minAccountAgeDays === "number" ? rules.minAccountAgeDays : defaults.minAccountAgeDays,
    maxRefundRateBps: typeof rules.maxRefundRateBps === "number" ? rules.maxRefundRateBps : defaults.maxRefundRateBps,
  };
}

/** Record an eligibility evaluation. Returns the stored row. */
export async function recordEligibilityEvaluation(input: {
  restaurantId: number;
  requestedCycle: string;
  eligibilityStatus: string;
  reasonCodes: string[];
  policyVersion: string;
  nextReviewAt: Date | null;
  sourceReferences: Record<string, unknown>;
}) {
  const [row] = await db
    .insert(settlementEligibilityEvaluations)
    .values({
      restaurantId: input.restaurantId,
      requestedCycle: input.requestedCycle,
      eligibilityStatus: input.eligibilityStatus,
      reasonCodes: input.reasonCodes,
      policyVersion: input.policyVersion,
      nextReviewAt: input.nextReviewAt,
      sourceReferences: input.sourceReferences,
      evaluatedAt: new Date(),
    })
    .returning();
  return row;
}

/** List recent evaluations for a restaurant. */
export async function listEligibilityEvaluations(restaurantId: number, limit = 10): Promise<EligibilityEvaluationDto[]> {
  const rows = await db
    .select()
    .from(settlementEligibilityEvaluations)
    .where(eq(settlementEligibilityEvaluations.restaurantId, restaurantId))
    .orderBy(desc(settlementEligibilityEvaluations.evaluatedAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    restaurantId: row.restaurantId,
    requestedCycle: row.requestedCycle,
    eligibilityStatus: row.eligibilityStatus,
    reasonCodes: Array.isArray(row.reasonCodes) ? row.reasonCodes : [],
    policyVersion: row.policyVersion,
    evaluatedAt: row.evaluatedAt.toISOString(),
    nextReviewAt: row.nextReviewAt?.toISOString() ?? null,
  }));
}

/**
 * Derive eligibility inputs from Marketplace-owned records. Cycle requests
 * never accept verification, refund, risk or exception facts from the Merchant
 * client: the client can assert a preference, not its own financial state.
 */
export async function loadEligibilityInputFromRecords(input: {
  restaurantId: number;
  requestedCycle: string;
  sourceReferences: Record<string, unknown>;
}) {
  const now = new Date();
  const [restaurant] = await db
    .select({ isActive: restaurants.isActive, createdAt: restaurants.createdAt })
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurantId))
    .limit(1);
  if (!restaurant) throw new Error("Restaurant not found for eligibility evaluation.");

  const [account] = await db
    .select({ status: merchantPayoutAccounts.status })
    .from(merchantPayoutAccounts)
    .where(eq(merchantPayoutAccounts.restaurantId, input.restaurantId))
    .limit(1);

  const paymentStats = await db
    .select({
      total: sql<number>`count(*)::int`,
      refunded: sql<number>`count(*) filter (where ${marketplacePayments.refundedAmountCents} > 0)::int`,
    })
    .from(marketplacePayments)
    .where(eq(marketplacePayments.restaurantId, input.restaurantId));

  const baseline = paymentStats[0] ?? { total: 0, refunded: 0 };
  const refundRateBps = baseline.total > 0
    ? Math.round((baseline.refunded / baseline.total) * 10_000)
    : 0;

  const failedPayouts = await db
    .select({ id: marketplacePayoutInstructions.id })
    .from(marketplacePayoutInstructions)
    .where(and(
      eq(marketplacePayoutInstructions.restaurantId, input.restaurantId),
      eq(marketplacePayoutInstructions.status, "failed"),
    ))
    .limit(2);

  const exceptions = await db
    .select({ id: payoutReconciliation.id })
    .from(payoutReconciliation)
    .where(and(
      eq(payoutReconciliation.restaurantId, input.restaurantId),
      eq(payoutReconciliation.status, "exception"),
    ))
    .limit(10);

  const accountAgeDays = Math.max(
    0,
    Math.floor((now.getTime() - restaurant.createdAt.getTime()) / 86_400_000),
  );

  return {
    restaurantId: input.restaurantId,
    requestedCycle: input.requestedCycle,
    accountVerified: account?.status === "verified",
    accountActive: restaurant.isActive,
    accountAgeDays,
    refundRateBps,
    unresolvedRefunds: baseline.refunded > 0,
    criticalExceptions: exceptions.length,
    repeatedPayoutFailures: failedPayouts.length > 1,
    activeRiskHold: false,
    adminRestricted: false,
    sourceReferences: {
      ...input.sourceReferences,
      accountStatus: account?.status ?? "not_configured",
      paymentCount: baseline.total,
      refundedPaymentCount: baseline.refunded,
      failedPayoutCount: failedPayouts.length,
      criticalExceptionCount: exceptions.length,
    },
  };
}

/**
 * Evaluate and record eligibility for a restaurant's cycle change request.
 * This is the authoritative eligibility check used by the approval flow.
 */
export async function evaluateAndRecordEligibility(input: {
  restaurantId: number;
  requestedCycle: string;
  accountVerified: boolean;
  accountActive: boolean;
  accountAgeDays: number;
  refundRateBps: number;
  unresolvedRefunds: boolean;
  criticalExceptions: number;
  repeatedPayoutFailures: boolean;
  activeRiskHold: boolean;
  adminRestricted: boolean;
  sourceReferences: Record<string, unknown>;
}) {
  const policy = await getSettlementPolicy(input.requestedCycle);
  const result = evaluateEligibility({
    requestedCycle: input.requestedCycle,
    accountVerified: input.accountVerified,
    accountActive: input.accountActive,
    accountAgeDays: input.accountAgeDays,
    refundRateBps: input.refundRateBps,
    unresolvedRefunds: input.unresolvedRefunds,
    criticalExceptions: input.criticalExceptions,
    repeatedPayoutFailures: input.repeatedPayoutFailures,
    activeRiskHold: input.activeRiskHold,
    adminRestricted: input.adminRestricted,
    minAccountAgeDays: policy.minAccountAgeDays,
    maxRefundRateBps: policy.maxRefundRateBps,
  });

  await recordEligibilityEvaluation({
    restaurantId: input.restaurantId,
    requestedCycle: input.requestedCycle,
    eligibilityStatus: result.status,
    reasonCodes: result.reasonCodes,
    policyVersion: result.policyVersion,
    nextReviewAt: result.nextReviewAt,
    sourceReferences: input.sourceReferences,
  });

  return { ...result, policy: { cutoffTime: policy.cutoffTime } };
}

/** Get the latest eligibility evaluation for a restaurant and cycle. */
export async function getLatestEligibility(restaurantId: number, requestedCycle: string): Promise<EligibilityEvaluationDto | null> {
  const rows = await db
    .select()
    .from(settlementEligibilityEvaluations)
    .where(and(
      eq(settlementEligibilityEvaluations.restaurantId, restaurantId),
      eq(settlementEligibilityEvaluations.requestedCycle, requestedCycle),
    ))
    .orderBy(desc(settlementEligibilityEvaluations.evaluatedAt))
    .limit(1);
  if (!rows[0]) return null;
  return {
    id: rows[0].id,
    restaurantId: rows[0].restaurantId,
    requestedCycle: rows[0].requestedCycle,
    eligibilityStatus: rows[0].eligibilityStatus,
    reasonCodes: Array.isArray(rows[0].reasonCodes) ? rows[0].reasonCodes : [],
    policyVersion: rows[0].policyVersion,
    evaluatedAt: rows[0].evaluatedAt.toISOString(),
    nextReviewAt: rows[0].nextReviewAt?.toISOString() ?? null,
  };
}


/**
 * Load a fully classified processing calendar range.
 * Every date must have an explicit row, including weekends and holidays.
 * Missing dates fail closed; they are never assumed to be processing days.
 */
export async function getCompleteProcessingCalendar(options: {
  region?: string;
  processingRail?: string;
  from: Date;
  to: Date;
}): Promise<ReadonlySet<string>> {
  const from = new Date(options.from);
  const to = new Date(options.to);
  from.setUTCHours(0, 0, 0, 0);
  to.setUTCHours(0, 0, 0, 0);

  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from > to) {
    throw new Error("Invalid processing calendar coverage range.");
  }

  const expectedDates: string[] = [];
  for (const cursor = new Date(from); cursor <= to; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    expectedDates.push(cursor.toISOString().slice(0, 10));
  }

  const rows = await listProcessingCalendar({
    region: options.region ?? "IN",
    processingRail: options.processingRail ?? "upi_imps",
    from,
    to,
  });

  if (rows.length !== expectedDates.length) {
    throw new Error(
      `Incomplete processing calendar: expected ${expectedDates.length} classified dates from ${expectedDates[0]} to ${expectedDates[expectedDates.length - 1]}, found ${rows.length}. Payout processing is blocked until the calendar is complete.`,
    );
  }

  for (let i = 0; i < expectedDates.length; i += 1) {
    if (rows[i]?.date !== expectedDates[i]) {
      throw new Error(
        `Incomplete processing calendar: missing classification for ${expectedDates[i]}. Payout processing is blocked until the calendar is complete.`,
      );
    }
  }

  return new Set(rows.filter((row) => row.isProcessingDay).map((row) => row.date));
}

/** List processing calendar days for a region/rail. */
export async function listProcessingCalendar(options: {
  region?: string;
  processingRail?: string;
  from?: Date;
  to?: Date;
  isProcessingDay?: boolean;
}): Promise<{ date: string; isProcessingDay: boolean; holidayName: string | null }[]> {
  const conditions = [eq(settlementCalendars.region, options.region ?? "IN"), eq(settlementCalendars.processingRail, options.processingRail ?? "upi_imps")];
  if (options.from) conditions.push(gte(settlementCalendars.calendarDate, options.from.toISOString().slice(0, 10)));
  if (options.to) conditions.push(lte(settlementCalendars.calendarDate, options.to.toISOString().slice(0, 10)));
  if (options.isProcessingDay !== undefined) conditions.push(eq(settlementCalendars.isProcessingDay, options.isProcessingDay));

  const rows = await db
    .select()
    .from(settlementCalendars)
    .where(and(...conditions))
    .orderBy(settlementCalendars.calendarDate);
  return rows.map((row) => ({
    date: typeof row.calendarDate === "string" ? row.calendarDate : new Date(row.calendarDate).toISOString().slice(0, 10),
    isProcessingDay: row.isProcessingDay,
    holidayName: row.holidayName ?? null,
  }));
}
