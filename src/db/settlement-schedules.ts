import "server-only";

import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  merchantPayoutBatches,
  merchantPayoutBatchLines,
  restaurants,
  settlementScheduleEvents,
  settlementSchedules,
  settlementScheduleRequests,
  type MerchantPayoutBatchRow,
} from "@/db/schema";
import { normalizeSettlementCycle } from "@/lib/settlement-schedule";

export type ScheduleDto = {
  id: number;
  restaurantId: number;
  cycle: string;
  weeklyDay: string;
  status: string;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ScheduleRequestDto = {
  id: number;
  restaurantId: number;
  currentScheduleId: number | null;
  requestedCycle: string;
  requestedWeeklyDay: string | null;
  requestedEffectiveAt: string | null;
  requestedBy: string;
  reason: string | null;
  idempotencyKey: string;
  decision: string | null;
  decisionReason: string | null;
  eligibilitySnapshot: Record<string, unknown>;
  policyVersion: string | null;
  reviewedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
};

/** Fetch the active schedule for a restaurant, if any. */
export async function getActiveSchedule(restaurantId: number): Promise<ScheduleDto | null> {
  const rows = await db
    .select()
    .from(settlementSchedules)
    .where(and(
      eq(settlementSchedules.restaurantId, restaurantId),
      eq(settlementSchedules.status, "active"),
    ))
    .limit(1);
  if (!rows[0]) return null;
  return scheduleDto(rows[0]);
}

/** List distinct restaurants that currently have an active settlement schedule. */
export async function listActiveSettlementRestaurantIds(): Promise<number[]> {
  const rows = await db
    .select({ restaurantId: settlementSchedules.restaurantId })
    .from(settlementSchedules)
    .where(eq(settlementSchedules.status, "active"));

  return [...new Set(rows.map((row) => row.restaurantId))];
}

/** Fetch any schedule (active or not) for a restaurant. */
export async function getScheduleByRestaurant(restaurantId: number): Promise<ScheduleDto | null> {
  const rows = await db
    .select()
    .from(settlementSchedules)
    .where(eq(settlementSchedules.restaurantId, restaurantId))
    .orderBy(desc(settlementSchedules.version))
    .limit(1);
  if (!rows[0]) return null;
  return scheduleDto(rows[0]);
}

/** Create the initial schedule for a restaurant. */
export async function createSchedule(input: {
  restaurantId: number;
  cycle: string;
  weeklyDay?: string;
  effectiveFrom?: Date;
  approvedBy?: string;
}): Promise<ScheduleDto> {
  const cycle = normalizeSettlementCycle(input.cycle);
  const now = new Date();
  const [row] = await db
    .insert(settlementSchedules)
    .values({
      restaurantId: input.restaurantId,
      cycle,
      weeklyDay: input.weeklyDay ?? "FRIDAY",
      status: "active",
      version: 1,
      effectiveFrom: input.effectiveFrom ?? now,
      approvedBy: input.approvedBy ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await recordScheduleEvent(input.restaurantId, row.id, "SCHEDULE_CREATED", null, {
    cycle, weeklyDay: input.weeklyDay ?? "FRIDAY", effectiveFrom: input.effectiveFrom ?? now,
  });
  return scheduleDto(row);
}

/** Supersede the current schedule and activate a new version. */
export async function activateScheduleVersion(input: {
  restaurantId: number;
  cycle: string;
  weeklyDay?: string;
  effectiveFrom: Date;
  previousScheduleId: number;
  approvedBy?: string;
  reason?: string;
}): Promise<ScheduleDto> {
  // Mark the previous schedule as superseded.
  await db
    .update(settlementSchedules)
    .set({ status: "superseded", effectiveTo: input.effectiveFrom, updatedAt: new Date() })
    .where(eq(settlementSchedules.id, input.previousScheduleId));

  // Fetch the latest version number.
  const rows = await db
    .select({ version: settlementSchedules.version })
    .from(settlementSchedules)
    .where(eq(settlementSchedules.restaurantId, input.restaurantId))
    .orderBy(desc(settlementSchedules.version))
    .limit(1);
  const nextVersion = (rows[0]?.version ?? 0) + 1;

  const now = new Date();
  const [row] = await db
    .insert(settlementSchedules)
    .values({
      restaurantId: input.restaurantId,
      cycle: normalizeSettlementCycle(input.cycle),
      weeklyDay: input.weeklyDay ?? "FRIDAY",
      status: "active",
      version: nextVersion,
      effectiveFrom: input.effectiveFrom,
      approvedBy: input.approvedBy ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await db.insert(settlementScheduleEvents).values({
    restaurantId: input.restaurantId,
    scheduleId: row.id,
    eventType: "SCHEDULE_ACTIVATED",
    previousValues: null,
    newValues: {
      cycle: input.cycle,
      weeklyDay: input.weeklyDay ?? "FRIDAY",
      version: nextVersion,
      effectiveFrom: input.effectiveFrom,
    },
    actor: input.approvedBy,
    reason: input.reason ?? null,
    createdAt: now,
  });

  return scheduleDto(row);
}

/** Suspend or reinstate a schedule. */
export async function setScheduleStatus(
  restaurantId: number,
  scheduleId: number,
  status: "suspended" | "active",
  actor: string,
  reason?: string,
): Promise<ScheduleDto | null> {
  const [row] = await db
    .update(settlementSchedules)
    .set({ status, updatedAt: new Date() })
    .where(and(
      eq(settlementSchedules.id, scheduleId),
      eq(settlementSchedules.restaurantId, restaurantId),
    ))
    .returning();
  if (!row) return null;
  await recordScheduleEvent(restaurantId, scheduleId, status === "suspended" ? "SCHEDULE_SUSPENDED" : "SCHEDULE_REINSTATED", null, { status }, actor, reason);
  return scheduleDto(row);
}

/** List schedule change requests for a restaurant. */
export async function listScheduleRequests(restaurantId: number): Promise<ScheduleRequestDto[]> {
  const rows = await db
    .select()
    .from(settlementScheduleRequests)
    .where(eq(settlementScheduleRequests.restaurantId, restaurantId))
    .orderBy(desc(settlementScheduleRequests.createdAt));
  return rows.map(scheduleRequestDto);
}

/** Create a schedule change request. */
export async function createScheduleRequest(input: {
  restaurantId: number;
  currentScheduleId: number | null;
  requestedCycle: string;
  requestedWeeklyDay?: string;
  requestedEffectiveAt?: Date;
  requestedBy: string;
  reason?: string;
  idempotencyKey: string;
  eligibilitySnapshot: Record<string, unknown>;
  policyVersion: string;
}): Promise<ScheduleRequestDto> {
  const now = new Date();
  const [row] = await db
    .insert(settlementScheduleRequests)
    .values({
      restaurantId: input.restaurantId,
      currentScheduleId: input.currentScheduleId ?? null,
      requestedCycle: normalizeSettlementCycle(input.requestedCycle),
      requestedWeeklyDay: input.requestedWeeklyDay ?? null,
      requestedEffectiveAt: input.requestedEffectiveAt ?? null,
      requestedBy: input.requestedBy,
      reason: input.reason ?? null,
      idempotencyKey: input.idempotencyKey,
      decision: "PENDING",
      eligibilitySnapshot: input.eligibilitySnapshot,
      policyVersion: input.policyVersion,
      createdAt: now,
    })
    .returning();
  return scheduleRequestDto(row);
}

/** Approve a schedule request (admin override). */
export async function approveScheduleRequest(
  requestId: number,
  reviewedBy: string,
  decisionReason?: string,
  effectiveAt?: Date,
): Promise<ScheduleRequestDto | null> {
  const [row] = await db
    .update(settlementScheduleRequests)
    .set({
      decision: "APPROVED",
      decisionReason: decisionReason ?? null,
      reviewedBy,
      decidedAt: new Date(),
    })
    .where(eq(settlementScheduleRequests.id, requestId))
    .returning();
  if (!row) return null;
  return scheduleRequestDto(row);
}

/** Reject a schedule request. */
export async function rejectScheduleRequest(
  requestId: number,
  reviewedBy: string,
  decisionReason: string,
): Promise<ScheduleRequestDto | null> {
  const [row] = await db
    .update(settlementScheduleRequests)
    .set({
      decision: "REJECTED",
      decisionReason,
      reviewedBy,
      decidedAt: new Date(),
    })
    .where(eq(settlementScheduleRequests.id, requestId))
    .returning();
  if (!row) return null;
  return scheduleRequestDto(row);
}

/** Record an append-only schedule event. */
async function recordScheduleEvent(
  restaurantId: number,
  scheduleId: number | null,
  eventType: string,
  previousValues: Record<string, unknown> | null,
  newValues: Record<string, unknown>,
  actor?: string | null,
  reason?: string | null,
): Promise<void> {
  await db.insert(settlementScheduleEvents).values({
    restaurantId,
    scheduleId: scheduleId ?? null,
    eventType,
    previousValues: previousValues ?? {},
    newValues,
    actor: actor ?? null,
    reason: reason ?? null,
    createdAt: new Date(),
  });
}

function scheduleDto(row: typeof settlementSchedules.$inferSelect): ScheduleDto {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    cycle: row.cycle,
    weeklyDay: row.weeklyDay,
    status: row.status,
    version: row.version,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    approvedBy: row.approvedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function scheduleRequestDto(row: typeof settlementScheduleRequests.$inferSelect): ScheduleRequestDto {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    currentScheduleId: row.currentScheduleId,
    requestedCycle: row.requestedCycle,
    requestedWeeklyDay: row.requestedWeeklyDay,
    requestedEffectiveAt: row.requestedEffectiveAt?.toISOString() ?? null,
    requestedBy: row.requestedBy,
    reason: row.reason,
    idempotencyKey: row.idempotencyKey,
    decision: row.decision,
    decisionReason: row.decisionReason,
    eligibilitySnapshot: (row.eligibilitySnapshot as Record<string, unknown> ?? {}),
    policyVersion: row.policyVersion,
    reviewedBy: row.reviewedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type BatchDto = {
  id: string;
  restaurantId: number;
  reference: string;
  idempotencyKey: string;
  cycle: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  targetProcessingDate: string | null;
  actualProcessingDate: string | null;
  batchType: string;
  grossCents: number;
  commissionCents: number;
  refundCents: number;
  adjustmentCents: number;
  netCents: number;
  lineCount: number;
  checksum: string;
  approvedAt: string | null;
  paidAt: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  scheduleId: number | null;
  scheduleVersion: number | null;
  createdAt: string;
  updatedAt: string;
};

export type BatchLineDto = {
  id: number;
  batchId: string;
  settlementExternalId: string;
  sourceType: string;
  eligibleAt: string | null;
  marketplaceOrderId: string;
  grossCents: number;
  restaurantFundedDiscountCents: number;
  marketplaceFundedDiscountCents: number;
  commissionCents: number;
  commissionGstCents: number;
  refundCents: number;
  chargebackCents: number;
  adjustmentCents: number;
  netCents: number;
  currency: string;
  capturedAt: string | null;
  settlementVersion: number | null;
  reservedPaise: number;
  allocatedPaise: number;
  createdAt: string;
};

/** List batches for a restaurant, newest first. */
export async function listBatches(restaurantId: number): Promise<BatchDto[]> {
  const rows = await db
    .select()
    .from(merchantPayoutBatches)
    .where(eq(merchantPayoutBatches.restaurantId, restaurantId))
    .orderBy(desc(merchantPayoutBatches.createdAt))
    .limit(100);
  return rows.map(batchDto);
}

/** Fetch one batch by id, scoped to a restaurant. */
export async function getBatch(restaurantId: number, batchId: string): Promise<BatchDto | null> {
  const rows = await db
    .select()
    .from(merchantPayoutBatches)
    .where(and(
      eq(merchantPayoutBatches.id, batchId),
      eq(merchantPayoutBatches.restaurantId, restaurantId),
    ))
    .limit(1);
  if (!rows[0]) return null;
  return batchDto(rows[0]);
}

/** Fetch batch lines by batch id. */
export async function getBatchLines(batchId: string): Promise<BatchLineDto[]> {
  const rows = await db
    .select()
    .from(merchantPayoutBatchLines)
    .where(eq(merchantPayoutBatchLines.batchId, batchId))
    .orderBy(merchantPayoutBatchLines.settlementExternalId);
  return rows.map(batchLineDto);
}

/**
 * Reserve settlement balances for a batch. Called inside a transaction by the
 * batch generator. Returns the reserved line ids.
 */
export async function reserveBalances(
  tx: { update: (table: any) => any },
  batchId: string,
  lines: { settlementExternalId: string; amountPaise: number }[],
): Promise<void> {
  for (const line of lines) {
    await tx
      .update(merchantPayoutBatchLines)
      .set({ reservedPaise: line.amountPaise, updatedAt: new Date() })
      .where(and(
        eq(merchantPayoutBatchLines.batchId, batchId),
        eq(merchantPayoutBatchLines.settlementExternalId, line.settlementExternalId),
      ));
  }
}

function batchDto(row: MerchantPayoutBatchRow): BatchDto {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    reference: row.reference,
    idempotencyKey: row.idempotencyKey,
    cycle: row.cycle,
    status: row.status,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    targetProcessingDate: row.targetProcessingDate?.toISOString() ?? null,
    actualProcessingDate: row.actualProcessingDate?.toISOString() ?? null,
    batchType: row.batchType,
    grossCents: row.grossCents,
    commissionCents: row.commissionCents,
    refundCents: row.refundCents,
    adjustmentCents: row.adjustmentCents,
    netCents: row.netCents,
    lineCount: row.lineCount,
    checksum: row.checksum,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
    failureCode: row.failureCode,
    failureMessage: row.failureMessage,
    scheduleId: row.scheduleId,
    scheduleVersion: row.scheduleVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function batchLineDto(row: typeof merchantPayoutBatchLines.$inferSelect): BatchLineDto {
  return {
    id: row.id,
    batchId: row.batchId,
    settlementExternalId: row.settlementExternalId,
    sourceType: row.sourceType,
    eligibleAt: row.eligibleAt?.toISOString() ?? null,
    marketplaceOrderId: row.marketplaceOrderId,
    grossCents: row.grossCents,
    restaurantFundedDiscountCents: row.restaurantFundedDiscountCents,
    marketplaceFundedDiscountCents: row.marketplaceFundedDiscountCents,
    commissionCents: row.commissionCents,
    commissionGstCents: row.commissionGstCents,
    refundCents: row.refundCents,
    chargebackCents: row.chargebackCents,
    adjustmentCents: row.adjustmentCents,
    netCents: row.netCents,
    currency: row.currency,
    capturedAt: row.capturedAt?.toISOString() ?? null,
    settlementVersion: row.settlementVersion,
    reservedPaise: row.reservedPaise,
    allocatedPaise: row.allocatedPaise,
    createdAt: row.createdAt.toISOString(),
  };
}
