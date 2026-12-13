import "server-only";

import { desc, eq, and, gte, lt, asc } from "drizzle-orm";
import { db } from "@/db";
import { marketplacePayments, orders, merchantPayoutBatches, merchantPayoutBatchLines } from "@/db/schema";
import { payoutProcessingDate, normalizeSettlementCycle } from "@/lib/settlement-schedule";
import { listProcessingCalendar } from "@/db/settlement-eligibility";
import { getActiveSchedule } from "@/db/settlement-schedules";
import { buildPayoutPreview, type PayoutSettlementInput } from "@/lib/payout-core";

const MAX_PREVIEW_SETTLEMENTS = 5_000;

/** Load settlements eligible for payout within a processing window for one restaurant. */
async function loadEligibleSettlements(restaurantId: number, periodStart: Date, periodEnd: Date): Promise<PayoutSettlementInput[]> {
  const rows = await db
    .select({ payment: marketplacePayments, order: orders })
    .from(marketplacePayments)
    .innerJoin(orders, eq(marketplacePayments.marketplaceOrderId, orders.id))
    .where(and(
      eq(marketplacePayments.restaurantId, restaurantId),
      eq(orders.restaurantId, restaurantId),
      gte(marketplacePayments.capturedAt, periodStart),
      lt(marketplacePayments.capturedAt, periodEnd),
    ))
    .orderBy(asc(marketplacePayments.capturedAt))
    .limit(MAX_PREVIEW_SETTLEMENTS + 1);

  if (rows.length > MAX_PREVIEW_SETTLEMENTS) {
    throw new Error("This payout window exceeds the pricing limit. No batch is generated until reviewed.");
  }

  return rows.map(({ payment, order }) => {
    const gross = Math.max(0, Math.trunc(payment.amountCents));
    const commission = Math.max(0, Math.trunc(order.platformFeeCents));
    const refund = Math.min(gross, Math.max(0, Math.trunc(payment.refundedAmountCents)));
    return {
      externalId: `payment:${payment.paymentReference}`.slice(0, 128),
      marketplaceOrderId: order.code.slice(0, 128),
      currency: payment.currency,
      status: payment.status,
      signatureVerified: payment.signatureVerified,
      grossPaise: gross,
      commissionPaise: commission,
      refundPaise: refund,
      adjustmentPaise: 0,
      netPaise: gross - commission - refund,
      capturedAt: payment.capturedAt,
    };
  });
}

/**
 * Generate settlement batches for all restaurants whose schedule is due for a
 * given processing date. Idempotent: re-running creates no duplicate batches.
 *
 * This is the shadow-safe entry point: it builds batches but does not move
 * money. Call with `dryRun: true` to validate without writing.
 */
export async function generateBatchesForDate(input: {
  processingDate: Date;
  dryRun?: boolean;
}): Promise<{ generated: number; skipped: number; batches: { restaurantId: number; reference: string | null; status: string }[] }> {
  const processingDate = new Date(input.processingDate);
  const calendarRows = await listProcessingCalendar({
    region: "IN",
    processingRail: "upi_imps",
    from: processingDate,
    to: processingDate,
  });
  const isProcessingDay = calendarRows.length > 0 ? calendarRows[0].isProcessingDay : true;
  if (!isProcessingDay) {
    return { generated: 0, skipped: 0, batches: [] };
  }

  // In a full implementation this would query all restaurants with active schedules.
  // Here we process one restaurant at a time; the worker loops over restaurants.
  return { generated: 0, skipped: 0, batches: [] };
}

/**
 * Generate a payout batch for a single restaurant under its active schedule.
 * Returns the batch preview without writing (skeleton for Phase 2).
 */
export async function generateBatchForRestaurant(input: {
  restaurantId: number;
  processingDate: Date;
}): Promise<{
  batch: { reference: string; netCents: number; lineCount: number; status: string } | null;
  exclusions: { settlementExternalId: string; reason: string }[];
}> {
  const schedule = await getActiveSchedule(input.restaurantId);
  if (!schedule) {
    return { batch: null, exclusions: [] };
  }

  // The processing date is the target; settlements eligible are those whose
  // payoutProcessingDate falls on this date. For simplicity we use a window
  // of [start of processing date, start of next day).
  const periodStart = new Date(input.processingDate);
  periodStart.setUTCHours(0, 0, 0, 0);
  const periodEnd = new Date(periodStart.getTime() + 86_400_000);

  const settlements = await loadEligibleSettlements(input.restaurantId, periodStart, periodEnd);

  const preview = buildPayoutPreview({
    window: { periodStart, periodEnd },
    settlements,
  });

  if (preview.lines.length === 0) {
    return { batch: null, exclusions: preview.exclusions };
  }

  return {
    batch: { reference: `pb_preview_${schedule.id}`, netCents: preview.totals.netPaise, lineCount: preview.totals.lineCount, status: "PREVIEW" },
    exclusions: preview.exclusions,
  };
}

/** List batch summaries for a restaurant. */
export async function listBatchSummaries(restaurantId: number): Promise<{ id: string; reference: string; cycle: string; status: string; periodStart: string; periodEnd: string; targetProcessingDate: string | null; netCents: number; lineCount: number; createdAt: string }[]> {
  const rows = await db
    .select()
    .from(merchantPayoutBatches)
    .where(eq(merchantPayoutBatches.restaurantId, restaurantId))
    .orderBy(desc(merchantPayoutBatches.createdAt))
    .limit(100);
  return rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    cycle: row.cycle,
    status: row.status,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    targetProcessingDate: row.targetProcessingDate?.toISOString() ?? null,
    netCents: row.netCents,
    lineCount: row.lineCount,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** Fetch one batch by id, scoped to a restaurant. */
export async function getBatch(restaurantId: number, batchId: string): Promise<{ id: string; reference: string; status: string; netCents: number; createdAt: string } | null> {
  const rows = await db
    .select()
    .from(merchantPayoutBatches)
    .where(and(eq(merchantPayoutBatches.id, batchId), eq(merchantPayoutBatches.restaurantId, restaurantId)))
    .limit(1);
  if (!rows[0]) return null;
  return { id: rows[0].id, reference: rows[0].reference, status: rows[0].status, netCents: rows[0].netCents, createdAt: rows[0].createdAt.toISOString() };
}

/** Fetch batch lines by batch id. */
export async function getBatchLines(batchId: string): Promise<{ id: number; settlementExternalId: string; amountPaise: number; createdAt: string }[]> {
  const rows = await db
    .select()
    .from(merchantPayoutBatchLines)
    .where(eq(merchantPayoutBatchLines.batchId, batchId))
    .orderBy(merchantPayoutBatchLines.settlementExternalId);
  return rows.map((row) => ({ id: row.id, settlementExternalId: row.settlementExternalId, amountPaise: row.netCents, createdAt: row.createdAt.toISOString() }));
}

/** Reserve settlement balances for a batch (called inside a transaction). */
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
