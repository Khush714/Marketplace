import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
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

/** List processing calendar days for a region/rail. */
export async function listProcessingCalendar(options: {
  region?: string;
  processingRail?: string;
  from?: Date;
  to?: Date;
  isProcessingDay?: boolean;
}): Promise<{ date: string; isProcessingDay: boolean; holidayName: string | null }[]> {
  const conditions = [eq(settlementCalendars.region, options.region ?? "IN"), eq(settlementCalendars.processingRail, options.processingRail ?? "upi_imps")];
  if (options.from) conditions.push(eq(settlementCalendars.calendarDate, options.from.toISOString().slice(0, 10)));
  if (options.to) conditions.push(eq(settlementCalendars.calendarDate, options.to.toISOString().slice(0, 10)));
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
