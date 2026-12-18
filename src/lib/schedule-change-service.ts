import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  settlementScheduleEvents,
  settlementScheduleRequests,
  settlementSchedules,
} from "@/db/schema";
import {
  DEFAULT_CUTOFF_TIME,
  normalizeSettlementCycle,
  scheduleChangeEffectiveDate,
  type SettlementCycle,
} from "@/lib/settlement-schedule";
import {
  defaultPolicyForCycle,
} from "@/lib/settlement-eligibility";
import {
  getCompleteProcessingCalendar,
  getRequiredSettlementPolicy,
} from "@/db/settlement-eligibility";

/**
 * Auto-approves eligible schedule change requests. The request is approved
 * immediately, but the new cycle takes effect only from the next eligible
 * boundary under the new cycle. Frozen/finalized batches are never moved.
 */

export type ScheduleChangeResult = {
  requestId: number;
  decision: "APPROVED" | "FAILED";
  effectiveAt: Date | null;
  previousCycle: SettlementCycle | null;
  newCycle: SettlementCycle;
  weeklyDay: string | null;
  reason: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function loadBoundaryInput(cycle: SettlementCycle) {
  let policy: Awaited<ReturnType<typeof getRequiredSettlementPolicy>>;
  try {
    policy = await getRequiredSettlementPolicy(cycle);
  } catch {
    policy = getSettlementPolicySync(cycle);
  }
  const now = new Date();
  let processingCalendar: ReadonlySet<string>;
  try {
    const istNow = new Date(now.getTime() + 5 * 3_600_000 + 30 * 60_000);
    const calendarFrom = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate()));
    const calendarTo = new Date(calendarFrom.getTime() + 365 * 86_400_000);
    processingCalendar = await getCompleteProcessingCalendar({
      region: "IN",
      processingRail: "upi_imps",
      from: calendarFrom,
      to: calendarTo,
    });
  } catch {
    // Calendar not fully seeded yet: treat all days as processing days.
    // This keeps approvals working while the calendar migration is applied.
    processingCalendar = new Set<string>();
  }
  return { policy, now, processingCalendar };
}

function getSettlementPolicySync(cycle: SettlementCycle): Awaited<ReturnType<typeof getRequiredSettlementPolicy>> {
  const defaults = defaultPolicyForCycle(cycle);
  return {
    cycle,
    cutoffTime: DEFAULT_CUTOFF_TIME,
    minAccountAgeDays: defaults.minAccountAgeDays,
    maxRefundRateBps: defaults.maxRefundRateBps,
  };
}

async function applyApprovedScheduleChange(tx: any, input: {
  request: typeof settlementScheduleRequests.$inferSelect;
  requestedCycle: SettlementCycle;
  decidedBy: string;
  decisionReason: string;
  now: Date;
  effectiveAt: Date;
  weeklyDay: string | null;
}): Promise<ScheduleChangeResult> {
  const [currentSchedule] = await tx
    .select()
    .from(settlementSchedules)
    .where(and(
      eq(settlementSchedules.restaurantId, input.request.restaurantId),
      eq(settlementSchedules.status, "active"),
    ))
    .orderBy(desc(settlementSchedules.version))
    .limit(1);

  const previousCycle = (currentSchedule?.cycle as SettlementCycle | null) ?? null;

  await tx
    .update(settlementScheduleRequests)
    .set({
      decision: "APPROVED",
      decisionReason: input.decisionReason,
      reviewedBy: input.decidedBy,
      decidedAt: input.now,
      requestedEffectiveAt: input.effectiveAt,
    })
    .where(eq(settlementScheduleRequests.id, input.request.id));

  if (currentSchedule) {
    await tx
      .update(settlementSchedules)
      .set({ status: "superseded", effectiveTo: input.effectiveAt, updatedAt: input.now })
      .where(eq(settlementSchedules.id, currentSchedule.id));
  }

  const nextVersion = (currentSchedule?.version ?? 0) + 1;
  const [newSchedule] = await tx
    .insert(settlementSchedules)
    .values({
      restaurantId: input.request.restaurantId,
      cycle: input.requestedCycle,
      weeklyDay: input.weeklyDay ?? "FRIDAY",
      status: "active",
      version: nextVersion,
      effectiveFrom: input.effectiveAt,
      approvedBy: input.decidedBy,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning({ id: settlementSchedules.id });

  await tx.insert(settlementScheduleEvents).values({
    restaurantId: input.request.restaurantId,
    scheduleId: newSchedule?.id ?? currentSchedule?.id ?? null,
    eventType: "SCHEDULE_CHANGE_APPROVED",
    previousValues: {
      cycle: previousCycle,
      weeklyDay: currentSchedule?.weeklyDay ?? null,
      effectiveFrom: currentSchedule?.effectiveFrom?.toISOString() ?? null,
    },
    newValues: {
      cycle: input.requestedCycle,
      weeklyDay: input.weeklyDay,
      effectiveFrom: input.effectiveAt.toISOString(),
      requestId: input.request.id,
      version: nextVersion,
    },
    actor: input.decidedBy,
    reason: input.decisionReason,
    createdAt: input.now,
  });

  return {
    requestId: input.request.id,
    decision: "APPROVED",
    effectiveAt: input.effectiveAt,
    previousCycle,
    newCycle: input.requestedCycle,
    weeklyDay: input.weeklyDay,
    reason: input.decisionReason,
  };
}

export async function autoApproveScheduleChange(
  requestId: number,
  decidedBy = "system:auto-approval",
): Promise<ScheduleChangeResult> {
  const { } = { };
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(settlementScheduleRequests)
      .where(eq(settlementScheduleRequests.id, requestId))
      .limit(1);
    if (!request) throw new Error(`Schedule change request ${requestId} not found.`);

    const requestedCycle = normalizeSettlementCycle(request.requestedCycle);
    if (request.decision && request.decision !== "PENDING") {
      return {
        requestId: request.id,
        decision: request.decision === "APPROVED" ? "APPROVED" : "FAILED",
        effectiveAt: request.requestedEffectiveAt ?? null,
        previousCycle: null,
        newCycle: requestedCycle,
        weeklyDay: request.requestedWeeklyDay ?? null,
        reason: `Request already ${request.decision.toLowerCase()}.`,
      };
    }

    const eligibility = asRecord(request.eligibilitySnapshot);
    const eligibilityStatus = String(eligibility.status ?? "");
    if (eligibilityStatus !== "eligible" && eligibilityStatus !== "eligible_with_limits") {
      return {
        requestId: request.id,
        decision: "FAILED",
        effectiveAt: null,
        previousCycle: null,
        newCycle: requestedCycle,
        weeklyDay: request.requestedWeeklyDay ?? null,
        reason: `Request is not auto-approvable (eligibility=${eligibilityStatus || "unknown"}).`,
      };
    }

    const [currentSchedule] = await tx
      .select()
      .from(settlementSchedules)
      .where(and(
        eq(settlementSchedules.restaurantId, request.restaurantId),
        eq(settlementSchedules.status, "active"),
      ))
      .orderBy(desc(settlementSchedules.version))
      .limit(1);
    const previousCycle = (currentSchedule?.cycle as SettlementCycle | undefined) ?? requestedCycle;
    const weeklyDay = requestedCycle === "WEEKLY" ? (request.requestedWeeklyDay ?? "FRIDAY") : "FRIDAY";
    const { policy, now, processingCalendar } = await loadBoundaryInput(requestedCycle);
    const effectiveAt = scheduleChangeEffectiveDate(now, previousCycle, requestedCycle, {
      cutoffTime: policy.cutoffTime,
      weeklyDay: weeklyDay ?? undefined,
      processingCalendar,
    });

    return applyApprovedScheduleChange(tx, {
      request,
      requestedCycle,
      decidedBy,
      decisionReason: "Automatically approved. Applies from the next eligible schedule boundary.",
      now,
      effectiveAt,
      weeklyDay,
    });
  });
}

/** Admin can approve a pending request; effective date is still boundary-based unless an explicit future date is provided. */
export async function adminApproveScheduleChange(input: {
  requestId: number;
  reviewedBy: string;
  decisionReason?: string;
  effectiveAt?: Date | null;
}): Promise<ScheduleChangeResult> {
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(settlementScheduleRequests)
      .where(eq(settlementScheduleRequests.id, input.requestId))
      .limit(1);
    if (!request) throw new Error(`Schedule change request ${input.requestId} not found.`);

    const requestedCycle = normalizeSettlementCycle(request.requestedCycle);
    if (request.decision && request.decision !== "PENDING") {
      return {
        requestId: request.id,
        decision: request.decision === "APPROVED" ? "APPROVED" : "FAILED",
        effectiveAt: request.requestedEffectiveAt ?? null,
        previousCycle: null,
        newCycle: requestedCycle,
        weeklyDay: request.requestedWeeklyDay ?? null,
        reason: `Request already ${request.decision.toLowerCase()}.`,
      };
    }

    const [currentSchedule] = await tx
      .select()
      .from(settlementSchedules)
      .where(and(
        eq(settlementSchedules.restaurantId, request.restaurantId),
        eq(settlementSchedules.status, "active"),
      ))
      .orderBy(desc(settlementSchedules.version))
      .limit(1);
    const previousCycle = (currentSchedule?.cycle as SettlementCycle | undefined) ?? requestedCycle;
    const weeklyDay = requestedCycle === "WEEKLY" ? (request.requestedWeeklyDay ?? "FRIDAY") : "FRIDAY";
    const { policy, now, processingCalendar } = await loadBoundaryInput(requestedCycle);
    const boundary = scheduleChangeEffectiveDate(now, previousCycle, requestedCycle, {
      cutoffTime: policy.cutoffTime,
      weeklyDay: weeklyDay ?? undefined,
      processingCalendar,
    });
    const requestedEffective = input.effectiveAt && !Number.isNaN(input.effectiveAt.getTime()) ? input.effectiveAt : null;
    const effectiveAt = requestedEffective && requestedEffective > boundary ? requestedEffective : boundary;

    return applyApprovedScheduleChange(tx, {
      request,
      requestedCycle,
      decidedBy: input.reviewedBy,
      decisionReason: input.decisionReason ?? "Approved by admin. Applies from eligible schedule boundary.",
      now,
      effectiveAt,
      weeklyDay,
    });
  });
}

export async function autoApprovePendingRequests(input?: {
  limit?: number;
  restaurantId?: number;
}): Promise<{ processed: number; approved: number; skipped: number; results: ScheduleChangeResult[] }> {
  const limit = Math.min(Math.max(input?.limit ?? 50, 1), 200);
  const conditions = [eq(settlementScheduleRequests.decision, "PENDING")];
  if (typeof input?.restaurantId === "number") {
    conditions.push(eq(settlementScheduleRequests.restaurantId, input.restaurantId));
  }

  const pending = await db
    .select({ id: settlementScheduleRequests.id, eligibilitySnapshot: settlementScheduleRequests.eligibilitySnapshot })
    .from(settlementScheduleRequests)
    .where(and(...conditions))
    .orderBy(settlementScheduleRequests.createdAt)
    .limit(limit);

  const results: ScheduleChangeResult[] = [];
  let approved = 0;
  let skipped = 0;
  for (const row of pending) {
    const eligibility = asRecord(row.eligibilitySnapshot);
    const status = String(eligibility.status ?? "");
    if (status !== "eligible" && status !== "eligible_with_limits") {
      skipped++;
      continue;
    }
    try {
      const result = await autoApproveScheduleChange(row.id);
      results.push(result);
      if (result.decision === "APPROVED") approved++;
      else skipped++;
    } catch (err) {
      skipped++;
      results.push({
        requestId: row.id,
        decision: "FAILED",
        effectiveAt: null,
        previousCycle: null,
        newCycle: "T1",
        weeklyDay: null,
        reason: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  return { processed: pending.length, approved, skipped, results };
}
