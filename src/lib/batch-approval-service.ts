import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  merchantPayoutBatches,
  merchantPayoutBatchLines,
  settlementRecords,
  marketplacePayoutInstructions,
  merchantPayoutOutbox,
  merchantPayoutEvents,
  settlementLedgerEntries,
  financialAuditEvents,
  restaurants,
} from "@/db/schema";
import {
  assertPayoutBatchTransition,
  buildPayoutPreview,
  isPaidBatchStatus,
  normalizePayoutBatchStatus,
  type PayoutBatchStatus,
  type PayoutSourceType,
} from "@/lib/payout-core";
import { dispatchPayout, initiatePayoutTransfer } from "@/lib/payout-dispatcher";

/**
 * Batch approval and execution service.
 *
 * Separation of duties:
 *   - Approve: an admin revalidates the checksum and moves DRAFT -> APPROVED.
 *   - Execute: a different admin (or system) initiates the transfer APPROVED -> PROCESSING.
 *
 * Approval never moves money. Execution is the first point where money is
 * committed to the provider, and only provider confirmation (not API
 * acceptance) marks a batch PAID.
 */

export type BatchApprovalResult = {
  batchId: string;
  reference: string;
  status: PayoutBatchStatus;
  checksum: string;
  netPaise: number;
  lineCount: number;
};

export type BatchExecutionResult = {
  payoutReference: string;
  idempotencyKey: string;
  status: string;
  amountPaise: number;
};

/**
 * Approve a DRAFT batch. Reprices the batch inside a locked transaction and
 * only advances DRAFT -> APPROVED when the checksum, totals and line count
 * all match exactly. Creates an outbox intent for the executor.
 *
 * Idempotent: re-approving an already-APPROVED batch returns the same result.
 */
export async function approveBatch(input: {
  batchId: string;
  restaurantId: number;
  expectedChecksum: string;
  actor: string;
}): Promise<BatchApprovalResult> {
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(and(
        eq(merchantPayoutBatches.id, input.batchId),
        eq(merchantPayoutBatches.restaurantId, input.restaurantId),
      ))
      .limit(1);
    if (!batch) throw new Error(`Batch ${input.batchId} not found.`);

    const currentStatus = normalizePayoutBatchStatus(batch.status);

    // Idempotent: already approved.
    if (currentStatus === "APPROVED") {
      return {
        batchId: batch.id,
        reference: batch.reference,
        status: "APPROVED",
        checksum: batch.checksum,
        netPaise: batch.netCents,
        lineCount: batch.lineCount,
      };
    }

    assertPayoutBatchTransition(currentStatus, "APPROVED");

    // Revalidate every batch line against its current authoritative source record.
    const lines = await tx
      .select()
      .from(merchantPayoutBatchLines)
      .where(eq(merchantPayoutBatchLines.batchId, input.batchId));

    if (lines.length === 0 || lines.length !== batch.lineCount) {
      throw new Error("Batch line count does not match its stored snapshot.");
    }

    const externalIds = lines.map((line) => line.settlementExternalId);
    if (new Set(externalIds).size !== externalIds.length) {
      throw new Error("Batch contains duplicate settlement references.");
    }

    const sourceRecords = await tx
      .select()
      .from(settlementRecords)
      .where(and(
        eq(settlementRecords.restaurantId, input.restaurantId),
        eq(settlementRecords.eligible, true),
        inArray(settlementRecords.externalId, externalIds),
      ));

    if (sourceRecords.length !== lines.length) {
      throw new Error("One or more authoritative settlement records are missing or ineligible.");
    }

    const recordsByExternalId = new Map(
      sourceRecords.map((record) => [record.externalId, record]),
    );

    const sameDate = (left: Date | null, right: Date | null) =>
      left?.getTime() === right?.getTime();

    const previewSettlements = lines.map((line) => {
      const record = recordsByExternalId.get(line.settlementExternalId);
      if (!record || record.restaurantId !== input.restaurantId) {
        throw new Error("Batch line does not match an eligible restaurant settlement.");
      }

      if (
        line.sourceType !== record.sourceType ||
        line.marketplaceOrderId !== record.marketplaceOrderId.toString() ||
        line.grossCents !== record.grossPaise ||
        line.restaurantFundedDiscountCents !== record.restaurantFundedDiscountPaise ||
        line.marketplaceFundedDiscountCents !== record.marketplaceFundedDiscountPaise ||
        line.commissionCents !== record.commissionPaise ||
        line.commissionGstCents !== record.commissionGstPaise ||
        line.refundCents !== record.refundPaise ||
        line.chargebackCents !== record.chargebackPaise ||
        line.adjustmentCents !== record.adjustmentPaise ||
        line.netCents !== record.netPayablePaise ||
        line.currency !== record.currency ||
        !sameDate(line.eligibleAt, record.eligibleAt) ||
        !sameDate(line.capturedAt, record.capturedAt)
      ) {
        throw new Error("Authoritative settlement data changed after this batch was created.");
      }

      if (record.sourceType !== "ONLINE_PAYMENT" && record.sourceType !== "COD_CASH_HANDOVER") {
        throw new Error("Unsupported settlement source type.");
      }
      if (!record.eligibleAt) {
        throw new Error("Settlement record has no eligibility timestamp.");
      }
      if (
        record.sourceType === "ONLINE_PAYMENT" &&
        !record.capturedAt
      ) {
        throw new Error("Online settlement is missing its provider capture timestamp.");
      }
      if (
        record.sourceType === "COD_CASH_HANDOVER" &&
        record.capturedAt !== null
      ) {
        throw new Error("COD handover settlement must not have a provider capture timestamp.");
      }

      return {
        externalId: record.externalId,
        marketplaceOrderId: record.marketplaceOrderId.toString(),
        sourceType: record.sourceType as PayoutSourceType,
        currency: record.currency,
        status: record.sourceType === "COD_CASH_HANDOVER" ? "COD_CASH_RECEIVED" : "PAID",
        signatureVerified: record.sourceType === "ONLINE_PAYMENT",
        grossPaise: record.grossPaise,
        restaurantFundedDiscountPaise: record.restaurantFundedDiscountPaise,
        marketplaceFundedDiscountPaise: record.marketplaceFundedDiscountPaise,
        commissionPaise: record.commissionPaise,
        commissionGstPaise: record.commissionGstPaise,
        refundPaise: record.refundPaise,
        chargebackPaise: record.chargebackPaise,
        adjustmentPaise: record.adjustmentPaise,
        netPaise: record.netPayablePaise,
        eligibleAt: record.eligibleAt,
        capturedAt: record.capturedAt,
      };
    });

    const preview = buildPayoutPreview({
      window: {
        periodStart: batch.periodStart,
        periodEnd: batch.periodEnd,
      },
      settlements: previewSettlements,
    });

    if (
      preview.checksum !== batch.checksum ||
      preview.totals.netPaise !== batch.netCents ||
      preview.totals.lineCount !== batch.lineCount
    ) {
      throw new Error("Batch checksum or totals changed before approval.");
    }

    if (batch.checksum !== input.expectedChecksum) {
      throw new Error("Submitted checksum does not match batch snapshot.");
    }

    const now = new Date();
    const [approved] = await tx
      .update(merchantPayoutBatches)
      .set({ status: "APPROVED", approvedAt: now, updatedAt: now })
      .where(and(
        eq(merchantPayoutBatches.id, batch.id),
        eq(merchantPayoutBatches.status, batch.status),
      ))
      .returning();
    if (!approved) throw new Error("Batch is no longer in a approvable state.");

    await tx.insert(merchantPayoutEvents).values({
      restaurantId: input.restaurantId,
      batchId: batch.id,
      eventType: "BATCH_APPROVED",
      detail: {
        reference: batch.reference,
        checksum: batch.checksum,
        amountPaise: batch.netCents,
        actor: input.actor,
      },
      createdAt: now,
    });

    await tx.insert(financialAuditEvents).values({
      restaurantId: input.restaurantId,
      eventType: "BATCH_APPROVED",
      entityType: "payout_batch",
      entityId: batch.id,
      previousValues: { status: batch.status },
      newValues: { status: "APPROVED", checksum: batch.checksum, netCents: batch.netCents },
      actor: input.actor,
      reason: "Admin approved payout batch",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    // Create outbox intent for the executor (no money moves yet).
    await tx.insert(merchantPayoutOutbox).values({
      restaurantId: input.restaurantId,
      batchId: batch.id,
      eventId: `payout_batch:${batch.reference}:approved`,
      jobType: "PAYOUT_BATCH_APPROVED",
      status: "PENDING",
      nextAttemptAt: now,
      payload: {
        reference: batch.reference,
        checksum: batch.checksum,
        amountPaise: batch.netCents,
        lineCount: batch.lineCount,
      },
    }).onConflictDoNothing({ target: merchantPayoutOutbox.eventId });

    return {
      batchId: batch.id,
      reference: batch.reference,
      status: "APPROVED",
      checksum: batch.checksum,
      netPaise: batch.netCents,
      lineCount: batch.lineCount,
    };
  });
}

/**
 * Execute an APPROVED batch: initiate the provider transfer.
 * Only APPROVED batches can be executed. Creates a payout instruction and
 * initiates the transfer with the provider.
 *
 * Idempotent: re-executing returns the existing instruction/status.
 */
export async function executeBatch(input: {
  batchId: string;
  restaurantId: number;
  destinationReference: string;
  idempotencyKey: string;
  actor: string;
}): Promise<BatchExecutionResult> {
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(and(
        eq(merchantPayoutBatches.id, input.batchId),
        eq(merchantPayoutBatches.restaurantId, input.restaurantId),
      ))
      .limit(1);
    if (!batch) throw new Error(`Batch ${input.batchId} not found.`);

    const currentStatus = normalizePayoutBatchStatus(batch.status);
    assertPayoutBatchTransition(currentStatus, "PROCESSING");

    // Check for an existing instruction for this batch.
    const [existingInstruction] = await tx
      .select()
      .from(marketplacePayoutInstructions)
      .where(eq(marketplacePayoutInstructions.batchId, batch.id))
      .limit(1);

    let result: { payoutReference: string; idempotencyKey: string; status: string };

    if (existingInstruction) {
      // Instruction exists: if already processing/paid, return it.
      if (isPaidBatchStatus(existingInstruction.status as any) || existingInstruction.status === "processing") {
        result = {
          payoutReference: existingInstruction.payoutReference,
          idempotencyKey: existingInstruction.idempotencyKey,
          status: existingInstruction.status,
        };
      } else {
        // Retry a failed instruction.
        result = await initiatePayoutTransfer({
          payoutReference: existingInstruction.payoutReference,
          restaurantId: input.restaurantId,
          amountPaise: existingInstruction.amountPaise,
          destinationReference: input.destinationReference,
          idempotencyKey: input.idempotencyKey,
          actor: input.actor,
        });
      }
    } else {
      // Dispatch a new instruction, then initiate transfer.
      const dispatched = await dispatchPayout({
        batchId: batch.id,
        restaurantId: input.restaurantId,
        amountPaise: batch.netCents,
        destinationReference: input.destinationReference,
        idempotencyKey: input.idempotencyKey,
        actor: input.actor,
      });
      result = await initiatePayoutTransfer({
        payoutReference: dispatched.payoutReference,
        restaurantId: input.restaurantId,
        amountPaise: batch.netCents,
        destinationReference: input.destinationReference,
        idempotencyKey: dispatched.idempotencyKey,
        actor: input.actor,
      });
    }

    // Advance batch to PROCESSING.
    const now = new Date();
    const [processing] = await tx
      .update(merchantPayoutBatches)
      .set({ status: "PROCESSING", updatedAt: now })
      .where(and(
        eq(merchantPayoutBatches.id, batch.id),
        eq(merchantPayoutBatches.status, "APPROVED"),
      ))
      .returning();

    if (!processing) {
      // Batch may have been moved concurrently; return the instruction result.
      return {
        payoutReference: result.payoutReference,
        idempotencyKey: result.idempotencyKey,
        status: result.status,
        amountPaise: batch.netCents,
      };
    }

    await tx.insert(merchantPayoutEvents).values({
      restaurantId: input.restaurantId,
      batchId: batch.id,
      eventType: "BATCH_PROCESSING",
      detail: {
        reference: batch.reference,
        payoutReference: result.payoutReference,
        amountPaise: batch.netCents,
        actor: input.actor,
      },
      createdAt: now,
    });

    await tx.insert(financialAuditEvents).values({
      restaurantId: input.restaurantId,
      eventType: "BATCH_EXECUTED",
      entityType: "payout_batch",
      entityId: batch.id,
      previousValues: { status: "APPROVED" },
      newValues: {
        status: "PROCESSING",
        payoutReference: result.payoutReference,
        amountPaise: batch.netCents,
      },
      actor: input.actor,
      reason: "Payout transfer initiated for approved batch",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    return {
      payoutReference: result.payoutReference,
      idempotencyKey: result.idempotencyKey,
      status: result.status,
      amountPaise: batch.netCents,
    };
  });
}

/**
 * Cancel a batch. Only DRAFT/VALIDATED/FROZEN/APPROVED batches can be
 * cancelled. PROCESSING/PAID/FAILED cannot be cancelled through this path.
 */
export async function cancelBatch(input: {
  batchId: string;
  restaurantId: number;
  actor: string;
  reason?: string;
}): Promise<{ batchId: string; reference: string; status: PayoutBatchStatus }> {
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(and(
        eq(merchantPayoutBatches.id, input.batchId),
        eq(merchantPayoutBatches.restaurantId, input.restaurantId),
      ))
      .limit(1);
    if (!batch) throw new Error(`Batch ${input.batchId} not found.`);

    const currentStatus = normalizePayoutBatchStatus(batch.status);
    assertPayoutBatchTransition(currentStatus, "CANCELLED");

    const now = new Date();
    const [cancelled] = await tx
      .update(merchantPayoutBatches)
      .set({ status: "CANCELLED", updatedAt: now })
      .where(and(
        eq(merchantPayoutBatches.id, batch.id),
        eq(merchantPayoutBatches.status, batch.status),
      ))
      .returning();
    if (!cancelled) throw new Error("Batch is no longer cancellable.");

    await tx.insert(merchantPayoutEvents).values({
      restaurantId: input.restaurantId,
      batchId: batch.id,
      eventType: "BATCH_CANCELLED",
      detail: { reference: batch.reference, reason: input.reason ?? null, actor: input.actor },
      createdAt: now,
    });

    await tx.insert(financialAuditEvents).values({
      restaurantId: input.restaurantId,
      eventType: "BATCH_CANCELLED",
      entityType: "payout_batch",
      entityId: batch.id,
      previousValues: { status: batch.status },
      newValues: { status: "CANCELLED", reason: input.reason ?? null },
      actor: input.actor,
      reason: "Admin cancelled payout batch",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    return {
      batchId: cancelled.id,
      reference: cancelled.reference,
      status: "CANCELLED",
    };
  });
}
