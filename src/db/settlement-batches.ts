import "server-only";

import { randomBytes } from "node:crypto";
import { desc, eq, and, gte, lt, asc, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  settlementRecords,
  merchantPayoutBatches,
  merchantPayoutBatchLines,
  merchantPayoutEvents,
  settlementLedgerEntries,
  financialAuditEvents,
  restaurants,
  settlementSchedules,
} from "@/db/schema";
import {
  payoutProcessingDate,
  nextEligibleBoundary,
  normalizeSettlementCycle,
  type SettlementCycle,
  IST_OFFSET_MS,
} from "@/lib/settlement-schedule";
import { getCompleteProcessingCalendar, getRequiredSettlementPolicy } from "@/db/settlement-eligibility";
import { getActiveSchedule } from "@/db/settlement-schedules";
import { buildPayoutPreview, type PayoutSettlementInput } from "@/lib/payout-core";

const MAX_PREVIEW_SETTLEMENTS = 5_000;
const BATCH_REFERENCE_PREFIX = "pb_";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type BatchGenerationResult = {
  batch: { reference: string; netCents: number; lineCount: number; status: string } | null;
  exclusions: { settlementExternalId: string; reason: string }[];
};

/**
 * Generate settlement batches for all restaurants whose schedule is due for a
 * given processing date. Idempotent: re-running creates no duplicate batches.
 *
 * This is the shadow-safe entry point: it builds batches but does not move
 * money. Batches are created in DRAFT status and require approval before
 * any transfer is initiated.
 */
export async function generateBatchesForDate(input: {
  processingDate: Date;
  dryRun?: boolean;
  restaurantIds?: number[];
}): Promise<{
  processed: number;
  generated: number;
  skipped: number;
  batches: { restaurantId: number; reference: string | null; status: string; error: string | null }[];
}> {
  const processingDate = new Date(input.processingDate);
  processingDate.setUTCHours(0, 0, 0, 0);
  const dryRun = input.dryRun ?? false;
  const restaurantIds = input.restaurantIds;

  // The date engine supports a maximum 365-day search from a captured date.
  // Validate a bounded window on both sides of the target; missing dates block
  // generation instead of being silently treated as bank-processing days.
  const calendarFrom = new Date(processingDate.getTime() - 365 * 86_400_000);
  const calendarTo = new Date(processingDate.getTime() + 365 * 86_400_000);
  const processingCalendar = await getCompleteProcessingCalendar({
    region: "IN",
    processingRail: "upi_imps",
    from: calendarFrom,
    to: calendarTo,
  });

  const targetDateKey = processingDate.toISOString().slice(0, 10);
  if (!processingCalendar.has(targetDateKey)) {
    return { processed: 0, generated: 0, skipped: 0, batches: [] };
  }

  // Get restaurants with active schedules.
  const schedules = await db
    .select({
      restaurantId: settlementSchedules.restaurantId,
      cycle: settlementSchedules.cycle,
      weeklyDay: settlementSchedules.weeklyDay,
      cutoffPolicyId: settlementSchedules.cutoffPolicyId,
    })
    .from(settlementSchedules)
    .where(eq(settlementSchedules.status, "active"));

  const targetRestaurants = restaurantIds
    ? schedules.filter((s) => restaurantIds.includes(s.restaurantId))
    : schedules;

  const results: { restaurantId: number; reference: string | null; status: string; error: string | null }[] = [];
  let generated = 0;
  let skipped = 0;

  for (const schedule of targetRestaurants) {
    try {
      const result = await generateBatchForRestaurant({
        restaurantId: schedule.restaurantId,
        processingDate,
        cycle: schedule.cycle as SettlementCycle,
        weeklyDay: schedule.weeklyDay,
        processingCalendar,
        dryRun,
      });

      if (result.batch === null) {
        skipped += 1;
        results.push({ restaurantId: schedule.restaurantId, reference: null, status: "no_eligible_settlements", error: null });
      } else {
        generated += 1;
        results.push({
          restaurantId: schedule.restaurantId,
          reference: result.batch.reference,
          status: result.batch.status,
          error: null,
        });
      }
    } catch (error) {
      results.push({
        restaurantId: schedule.restaurantId,
        reference: null,
        status: "error",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  return {
    processed: targetRestaurants.length,
    generated,
    skipped,
    batches: results,
  };
}

/**
 * Generate a payout batch for a single restaurant under its active schedule.
 * Creates the batch record, batch lines, and ledger entries (available -> reserved).
 * Idempotent: re-running with the same processing date returns the existing batch.
 */
export async function generateBatchForRestaurant(input: {
  restaurantId: number;
  processingDate: Date;
  cycle: SettlementCycle;
  weeklyDay?: string;
  processingCalendar?: ReadonlySet<string>;
  dryRun?: boolean;
}): Promise<BatchGenerationResult> {
  const schedule = await getActiveSchedule(input.restaurantId);
  if (!schedule) {
    return { batch: null, exclusions: [] };
  }

  const cycle = normalizeSettlementCycle(input.cycle);
  const weeklyDay = input.weeklyDay ?? schedule.weeklyDay ?? "FRIDAY";
  const calendar = input.processingCalendar;
  if (!calendar || calendar.size === 0) {
    throw new Error("A complete processing calendar is required before payout batch generation.");
  }
  const policy = await getRequiredSettlementPolicy(cycle);
  const cutoffTime = policy.cutoffTime;
  const dryRun = input.dryRun ?? false;
  const now = new Date();

  // Compute the idempotency key for this restaurant + cycle + processing date.
  const idempotencyKey = `batch:${input.restaurantId}:${cycle}:${input.processingDate.toISOString().slice(0, 10)}`;

  let conflictExclusions: BatchGenerationResult["exclusions"] = [];
  return db.transaction(async (tx): Promise<BatchGenerationResult> => {
    // Serialize scheduled generation with merchant payout requests for this restaurant.
    const [lockedRestaurant] = await tx
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(eq(restaurants.id, input.restaurantId))
      .limit(1)
      .for("update");
    if (!lockedRestaurant) {
      throw new Error(`Restaurant ${input.restaurantId} not found.`);
    }

    // Check for an existing batch with this idempotency key (idempotency).
    const [existingBatch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(and(
        eq(merchantPayoutBatches.restaurantId, input.restaurantId),
        eq(merchantPayoutBatches.idempotencyKey, idempotencyKey),
      ))
      .limit(1);

    if (existingBatch) {
      const existingLines = await getBatchLines(existingBatch.id);
      return {
        batch: {
          reference: existingBatch.reference,
          netCents: existingBatch.netCents,
          lineCount: existingBatch.lineCount,
          status: existingBatch.status,
        },
        exclusions: [],
      };
    }

    // Load eligible settlement records not yet allocated to any batch.
    const eligibleRecords = await loadUnallocatedSettlementRecords(tx, input.restaurantId);

    // Compute processing date for each record and filter to those due today.
    const dueRecords: { record: typeof settlementRecords.$inferSelect; processingDate: Date }[] = [];
    const exclusions: { settlementExternalId: string; reason: string }[] = [];

    for (const record of eligibleRecords) {
      if (!record.eligibleAt) {
        exclusions.push({ settlementExternalId: record.externalId, reason: "missing_eligibility_time" });
        continue;
      }

      const eligibleIstDate = new Date(record.eligibleAt.getTime() + IST_OFFSET_MS);
      eligibleIstDate.setUTCHours(0, 0, 0, 0);
      const earliestSupportedDate = new Date(input.processingDate.getTime() - 365 * 86_400_000);
      if (eligibleIstDate < earliestSupportedDate) {
        throw new Error(
          `Settlement ${record.externalId} is older than the supported 365-day processing calendar horizon. Review it before generating a batch.`,
        );
      }

      const processing = payoutProcessingDate(record.eligibleAt, {
        cycle,
        cutoffTime,
        weeklyDay,
        processingCalendar: calendar,
      });

      // payoutProcessingDate returns a UTC instant for IST midnight.
      // Shift it back to an IST date key before comparing with the cron target.
      const processingDateKey = new Date(processing.getTime() + IST_OFFSET_MS)
        .toISOString()
        .slice(0, 10);
      const targetDateKey = input.processingDate.toISOString().slice(0, 10);

      if (processingDateKey === targetDateKey) {
        dueRecords.push({ record, processingDate: processing });
      }
    }

    if (dueRecords.length === 0) {
      return { batch: null, exclusions };
    }

    if (dueRecords.length > MAX_PREVIEW_SETTLEMENTS) {
      throw new Error("This payout window exceeds the pricing limit. No batch is generated until reviewed.");
    }

    // Build preview lines from settlement records.
    const lines = dueRecords.map(({ record }) => ({
      settlementExternalId: record.externalId,
      marketplaceOrderId: record.marketplaceOrderId.toString(),
      sourceType: record.sourceType,
      eligibleAt: record.eligibleAt,
      grossPaise: record.grossPaise,
      restaurantFundedDiscountPaise: record.restaurantFundedDiscountPaise,
      marketplaceFundedDiscountPaise: record.marketplaceFundedDiscountPaise,
      commissionPaise: record.commissionPaise,
      commissionGstPaise: record.commissionGstPaise,
      refundPaise: record.refundPaise,
      chargebackPaise: record.chargebackPaise,
      adjustmentPaise: record.adjustmentPaise,
      netPaise: record.netPayablePaise,
      currency: record.currency,
      capturedAt: record.capturedAt,
    }));

    const previewSettlements: PayoutSettlementInput[] = lines.map((line) => ({
      externalId: line.settlementExternalId,
      marketplaceOrderId: line.marketplaceOrderId,
      sourceType: line.sourceType as PayoutSettlementInput["sourceType"],
      currency: line.currency,
      status: line.sourceType === "COD_CASH_HANDOVER" ? "COD_CASH_RECEIVED" : "PAID",
      signatureVerified: line.sourceType === "ONLINE_PAYMENT",
      grossPaise: line.grossPaise,
      restaurantFundedDiscountPaise: line.restaurantFundedDiscountPaise,
      marketplaceFundedDiscountPaise: line.marketplaceFundedDiscountPaise,
      commissionPaise: line.commissionPaise,
      commissionGstPaise: line.commissionGstPaise,
      refundPaise: line.refundPaise,
      chargebackPaise: line.chargebackPaise,
      adjustmentPaise: line.adjustmentPaise,
      netPaise: line.netPaise,
      eligibleAt: line.eligibleAt,
      capturedAt: line.capturedAt,
    }));

    const preview = buildPayoutPreview({
      window: {
        periodStart: input.processingDate,
        periodEnd: new Date(input.processingDate.getTime() + 86_400_000),
      },
      settlements: previewSettlements,
    });

    conflictExclusions = preview.exclusions;

    if (preview.lines.length === 0) {
      return { batch: null, exclusions: preview.exclusions };
    }

    if (dryRun) {
      return {
        batch: {
          reference: `pb_dryrun_${schedule.id}`,
          netCents: preview.totals.netPaise,
          lineCount: preview.totals.lineCount,
          status: "DRAFT",
        },
        exclusions: preview.exclusions,
      };
    }

    // Authoritative Available balance from the ledger, inside the same transaction.
    const [{ credits }] = await tx
      .select({ credits: sql<string>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::numeric` })
      .from(settlementLedgerEntries)
      .where(and(
        eq(settlementLedgerEntries.restaurantId, input.restaurantId),
        eq(settlementLedgerEntries.creditAccount, "available"),
      ));
    const [{ debits }] = await tx
      .select({ debits: sql<string>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::numeric` })
      .from(settlementLedgerEntries)
      .where(and(
        eq(settlementLedgerEntries.restaurantId, input.restaurantId),
        eq(settlementLedgerEntries.debitAccount, "available"),
      ));
    const availablePaiseBigInt = BigInt(credits ?? "0") - BigInt(debits ?? "0");
    if (
      availablePaiseBigInt < BigInt(0) ||
      availablePaiseBigInt > BigInt(Number.MAX_SAFE_INTEGER) ||
      !Number.isSafeInteger(preview.totals.netPaise) ||
      preview.totals.netPaise < 0
    ) {
      throw new Error(`Available balance or required amount is invalid for restaurant ${input.restaurantId}.`);
    }
    const availablePaise = Number(availablePaiseBigInt);
    if (availablePaiseBigInt < BigInt(preview.totals.netPaise)) {
      throw new Error(
        `Insufficient available balance for restaurant ${input.restaurantId}: ` +
        `available ${availablePaise} paise, required ${preview.totals.netPaise} paise.`,
      );
    }

    // Create the batch record.
    const reference = `${BATCH_REFERENCE_PREFIX}${randomBytes(12).toString("hex")}`;
    const periodStart = new Date(input.processingDate);
    periodStart.setUTCHours(0, 0, 0, 0);
    const periodEnd = new Date(periodStart.getTime() + 86_400_000);

    const [batch] = await tx
      .insert(merchantPayoutBatches)
      .values({
        restaurantId: input.restaurantId,
        reference,
        idempotencyKey,
        cycle,
        periodStart,
        periodEnd,
        status: "DRAFT",
        currency: "INR",
        grossCents: preview.totals.grossPaise,
        restaurantFundedDiscountCents: preview.totals.restaurantFundedDiscountPaise,
        marketplaceFundedDiscountCents: preview.totals.marketplaceFundedDiscountPaise,
        commissionCents: preview.totals.commissionPaise,
        commissionGstCents: preview.totals.commissionGstPaise,
        refundCents: preview.totals.refundPaise,
        chargebackCents: preview.totals.chargebackPaise,
        adjustmentCents: preview.totals.adjustmentPaise,
        netCents: preview.totals.netPaise,
        lineCount: preview.totals.lineCount,
        checksum: preview.checksum,
        scheduleId: schedule.id,
        scheduleVersion: schedule.version,
        targetProcessingDate: input.processingDate,
        batchType: "scheduled",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // Insert batch lines.
    const insertedLines = await tx
      .insert(merchantPayoutBatchLines)
      .values(preview.lines.map((line) => ({
        restaurantId: input.restaurantId,
        batchId: batch.id,
        settlementExternalId: line.settlementExternalId,
        sourceType: line.sourceType,
        eligibleAt: line.eligibleAt,
        marketplaceOrderId: line.marketplaceOrderId,
        grossCents: line.grossPaise,
        restaurantFundedDiscountCents: line.restaurantFundedDiscountPaise,
        marketplaceFundedDiscountCents: line.marketplaceFundedDiscountPaise,
        commissionCents: line.commissionPaise,
        commissionGstCents: line.commissionGstPaise,
        refundCents: line.refundPaise,
        chargebackCents: line.chargebackPaise,
        adjustmentCents: line.adjustmentPaise,
        netCents: line.netPaise,
        currency: line.currency,
        capturedAt: line.capturedAt,
        settlementVersion: 1,
        reservedPaise: 0,
        allocatedPaise: 0,
      })))
      .returning({ id: merchantPayoutBatchLines.id });

    if (insertedLines.length !== preview.lines.length) {
      throw new Error("A settlement in this window is already allocated to another payout.");
    }

    // Ledger entries: available -> reserved for each line.
    const totalReserved = preview.totals.netPaise;
    await tx.insert(settlementLedgerEntries).values({
      restaurantId: input.restaurantId,
      entryType: "batch_reserve",
      debitAccount: "available",
      creditAccount: "reserved",
      amountPaise: totalReserved,
      currency: "INR",
      referenceType: "batch",
      referenceId: batch.id,
      balanceAfterPaise: null,
      description: `Batch ${reference} reserved ${totalReservePaise(totalReserved)} paise for ${preview.totals.lineCount} settlements`,
      idempotencyKey: `ledger:batch_reserve:${batch.id}:${now.getTime()}`,
      createdBy: "system",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    // Audit event.
    await tx.insert(financialAuditEvents).values({
      restaurantId: input.restaurantId,
      eventType: "BATCH_CREATED",
      entityType: "payout_batch",
      entityId: batch.id,
      previousValues: {},
      newValues: {
        reference: batch.reference,
        checksum: batch.checksum,
        lineCount: batch.lineCount,
        netCents: batch.netCents,
        cycle: batch.cycle,
        targetProcessingDate: batch.targetProcessingDate,
      },
      actor: "system",
      reason: "Payout batch generated for processing date.",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    // Batch event.
    await tx.insert(merchantPayoutEvents).values({
      restaurantId: input.restaurantId,
      batchId: batch.id,
      eventType: "BATCH_CREATED",
      detail: { reference: batch.reference, checksum: batch.checksum, lineCount: batch.lineCount },
      createdAt: now,
    });

    return {
      batch: {
        reference: batch.reference,
        netCents: batch.netCents,
        lineCount: batch.lineCount,
        status: batch.status,
      },
      exclusions: preview.exclusions,
    };
  }).catch(async (error: unknown): Promise<BatchGenerationResult> => {
    if (!isBatchIdempotencyConflict(error)) throw error;

    const [existingBatch] = await db
      .select()
      .from(merchantPayoutBatches)
      .where(and(
        eq(merchantPayoutBatches.restaurantId, input.restaurantId),
        eq(merchantPayoutBatches.idempotencyKey, idempotencyKey),
      ))
      .limit(1);

    if (!existingBatch) throw error;
    return {
      batch: {
        reference: existingBatch.reference,
        netCents: existingBatch.netCents,
        lineCount: existingBatch.lineCount,
        status: existingBatch.status,
      },
      exclusions: conflictExclusions,
    };
  });
}

function isBatchIdempotencyConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; constraint?: unknown };
  return (
    row.code === "23505" &&
    typeof row.constraint === "string" &&
    row.constraint.includes("merchant_payout_batches_restaurant_idem_idx")
  );
}

/** Helper to format paise as rupee string for descriptions. */
function totalReservePaise(paise: number): string {
  return `${paise}`;
}

/**
 * Load settlement records eligible for payout that are not already allocated
 * to any batch (preview, approved, processing, paid, failed, or cancelled).
 */
async function loadUnallocatedSettlementRecords(tx: DbTx, restaurantId: number): Promise<typeof settlementRecords.$inferSelect[]> {
  // Subquery: external IDs already allocated to any non-terminal batch.
  const allocatedSubquery = tx
    .select({ settlementExternalId: merchantPayoutBatchLines.settlementExternalId })
    .from(merchantPayoutBatchLines)
    .where(eq(merchantPayoutBatchLines.restaurantId, restaurantId));

  const rows = await tx
    .select()
    .from(settlementRecords)
    .where(and(
      eq(settlementRecords.restaurantId, restaurantId),
      eq(settlementRecords.eligible, true),
      sql`${settlementRecords.externalId} NOT IN (${allocatedSubquery})`,
    ))
    .orderBy(asc(settlementRecords.capturedAt))
    .limit(MAX_PREVIEW_SETTLEMENTS + 1);

  if (rows.length > MAX_PREVIEW_SETTLEMENTS) {
    throw new Error("This payout window exceeds the pricing limit. No batch is generated until reviewed.");
  }

  return rows;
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

