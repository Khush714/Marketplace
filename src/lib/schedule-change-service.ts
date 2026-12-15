import "server-only";

import { db } from "@/db";
import {
  settlementScheduleRequests,
  settlementSchedules,
  settlementScheduleEvents,
} from "@/db/schema";
import { eq, and, desc } from "drizzle-orm";
import {
  normalizeSettlementCycle,
  scheduleChangeEffectiveDate,
  type SettlementCycle,
} from "@/lib/settlement-schedule";
import { listProcessingCalendar } from "@/db/settlement-eligibility";

/**
 * Schedule change service: auto-approves restaurant cycle-change requests
 * and applies them from the next eligible schedule boundary.
 *
 * Policy: Automatic schedule change approval. The request is approved
 * immediately, but the new cycle takes effect only from the next eligible
 * boundary under the new cycle. Already-frozen or finalized batches are
 * never moved into another schedule.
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

/**
 * Auto-approve a pending schedule change request.
 *
 * Steps:
 * 1. Load the request and the current active schedule.
 * 2. Compute the effective date = next eligible boundary under the new cycle.
 * 3. Mark the request APPROVED.
 * 4. Activate a new schedule version effective at that date.
 * 5. Record the schedule event.
 * 6. Return the result.
 *
 * Idempotent: calling twice for the same request returns the same result
 * without creating a duplicate schedule version.
 */
export async function autoApproveScheduleChange(
  requestId: number,
): Promise<ScheduleChangeResult> {
  return db.transaction(async (tx) => {
    // Load the request.
    const [request] = await tx
      .select()
      .from(settlementScheduleRequests)
      .where(eq(settlementScheduleRequests.id, requestId))
      .limit(1);
    if (!request) {
      throw new Error(`Schedule change request ${requestId} not found.`);
    }
    if (request.decision !== "PENDING") {
      if (request.decision !== "APPROVED") {
        throw new Error(`Schedule change request is already ${request.decision}.`);
      }
      return {
        requestId: request.id,
        decision: "APPROVED",
        effectiveAt: request.requestedEffectiveAt ?? new Date(),
        previousCycle: null,
        newCycle: request.requestedCycle as SettlementCycle,
        weeklyDay: request.requestedWeeklyDay ?? null,
        reason: "Already approved.",
      };
    }

    // Load the current active schedule.
    const [currentSchedule] = await tx
      .select()
      .from(settlementSchedules)
      .where(and(
        eq(settlementSchedules.restaurantId, request.restaurantId),
        eq(settlementSchedules.status, "active"),
      ))
      .limit(1);

    const previousCycle = currentSchedule
      ? (currentSchedule.cycle as SettlementCycle)
      : null;
    const requestedCycle = normalizeSettlementCycle(request.requestedCycle);
    const weeklyDay = request.requestedWeeklyDay ?? "FRIDAY";

    // Load the processing calendar for boundary computation.
    const calendarRows = await listProcessingCalendar({
      region: "IN",
      processingRail: "upi_imps",
    });
    const processingCalendar = new Set(
      calendarRows
        .filter((row) => row.isProcessingDay)
        .map((row) => row.date),
    );

    // Compute effective date: next eligible boundary under the new cycle.
    const now = new Date();
    const effectiveAt = scheduleChangeEffectiveDate(
      now,
      previousCycle ?? requestedCycle,
      requestedCycle,
      {
        cutoffTime: currentSchedule?.cutoffPolicyId
          ? undefined // cutoff comes from schedule; use default for now
          : undefined,
        weeklyDay,
        processingCalendar,
      },
    );

    // Approve the request.
    const [approved] = await tx
      .update(settlementScheduleRequests)
      .set({
        decision: "APPROVED",
        decisionReason: "Automatically approved per hybrid payout policy.",
        reviewedBy: "system",
        decidedAt: now,
        requestedEffectiveAt: effectiveAt,
      })
      .where(eq(settlementScheduleRequests.id, requestId))
      .returning();

    // Activate the new schedule version if there's a current schedule.
    let newSchedule: typeof currentSchedule | null = null;
    if (currentSchedule) {
      newSchedule = await activateScheduleVersionInTx(tx, {
        restaurantId: request.restaurantId,
        cycle: requestedCycle,
        weeklyDay,
        effectiveFrom: effectiveAt,
        previousScheduleId: currentSchedule.id,
        approvedBy: "system",
        reason: `Schedule change request ${requestId}: ${previousCycle} → ${requestedCycle}`,
      });
    }

    // Record the schedule change event.
    await tx.insert(settlementScheduleEvents).values({
      restaurantId: request.restaurantId,
      scheduleId: newSchedule?.id ?? currentSchedule?.id ?? null,
      eventType: "SCHEDULE_CHANGE_AUTO_APPROVED",
      previousValues: {
        cycle: previousCycle,
        weeklyDay: currentSchedule?.weeklyDay ?? null,
        effectiveFrom: currentSchedule?.effectiveFrom ?? null,
      },
      newValues: {
        cycle: requestedCycle,
        weeklyDay,
        effectiveFrom: effectiveAt,
        requestId: request.id,
      },
      actor: "system",
      reason: "Automatic schedule change approval applied at next eligible boundary.",
      createdAt: now,
    });

    return {
      requestId: approved.id,
      decision: "APPROVED",
      effectiveAt,
      previousCycle,
      newCycle: requestedCycle,
      weeklyDay,
      reason: "Automatically approved; applies from next eligible boundary.",
    };
  });
}

/**
 * Approve all pending schedule change requests for a restaurant.
 * Used by the scheduler worker on each processing day.
 */
export async function autoApprovePendingRequests(
  restaurantId?: number,
): Promise<ScheduleChangeResult[]> {
  const conditions = [eq(settlementScheduleRequests.decision, "PENDING")];
  if (restaurantId !== undefined) {
    conditions.push(eq(settlementScheduleRequests.restaurantId, restaurantId));
  }

  const requests = await db
    .select()
    .from(settlementScheduleRequests)
    .where(and(...conditions))
    .orderBy(settlementScheduleRequests.createdAt);

  const results: ScheduleChangeResult[] = [];
  for (const request of requests) {
    try {
      const result = await autoApproveScheduleChange(request.id);
      results.push(result);
    } catch (error) {
      // One failed request must not block others.
      results.push({
        requestId: request.id,
        decision: "FAILED",
        effectiveAt: null,
        previousCycle: null,
        newCycle: request.requestedCycle as SettlementCycle,
        weeklyDay: request.requestedWeeklyDay ?? null,
        reason: `Auto-approval failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      });
    }
  }
  return results;
}

async function activateScheduleVersionInTx(
  tx: { update: typeof db.update; select: typeof db.select; insert: typeof db.insert },
  input: {
    restaurantId: number;
    cycle: SettlementCycle;
    weeklyDay: string;
    effectiveFrom: Date;
    previousScheduleId: number;
    approvedBy?: string;
    reason?: string;
  },
): Promise<typeof settlementSchedules.$inferSelect> {
  // Mark the previous schedule as superseded.
  await tx
    .update(settlementSchedules)
    .set({ status: "superseded", effectiveTo: input.effectiveFrom, updatedAt: new Date() })
    .where(eq(settlementSchedules.id, input.previousScheduleId));

  // Fetch the latest version number.
  const rows = await tx
    .select({ version: settlementSchedules.version })
    .from(settlementSchedules)
    .where(eq(settlementSchedules.restaurantId, input.restaurantId))
    .orderBy(desc(settlementSchedules.version))
    .limit(1);
  const nextVersion = (rows[0]?.version ?? 0) + 1;

  const now = new Date();
  const [row] = await tx
    .insert(settlementSchedules)
    .values({
      restaurantId: input.restaurantId,
      cycle: input.cycle,
      weeklyDay: input.weeklyDay,
      status: "active",
      version: nextVersion,
      effectiveFrom: input.effectiveFrom,
      approvedBy: input.approvedBy ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await tx.insert(settlementScheduleEvents).values({
    restaurantId: input.restaurantId,
    scheduleId: row.id,
    eventType: "SCHEDULE_ACTIVATED",
    previousValues: null,
    newValues: {
      cycle: input.cycle,
      weeklyDay: input.weeklyDay,
      version: nextVersion,
      effectiveFrom: input.effectiveFrom,
    },
    actor: input.approvedBy,
    reason: input.reason ?? null,
    createdAt: now,
  });

  return row;
}