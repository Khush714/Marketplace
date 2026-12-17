import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  merchantPayoutBatchLines,
  merchantPayoutBatches,
  type MerchantPayoutBatchRow,
} from "@/db/schema";
import { getPayoutAccount } from "@/db/merchant-compliance";
import { emptyMerchantPayoutFeed, toMerchantPayoutBatch } from "@/lib/merchant-payout-feed";
import { type PayoutBatchStatus } from "@/lib/payout-core";

/**
 * Compatibility-only boundary for the retired Merchant integration payout routes.
 *
 * Legacy preview/create/approve/settings mutation logic has been removed: the
 * settlement schedule + settlement batch system is the single source of truth.
 * Only the two read helpers below remain, used by the read-only/410 integration
 * route shims. They read settlement-batch-owned tables (merchant_payout_batches,
 * merchant_payout_batch_lines) and never create, approve, or mutate payable
 * balances.
 */
const FEED_BATCH_STATUSES = ["APPROVED", "PROCESSING", "PAID", "FAILED"];

/** Both `db` and a transaction expose the same select builder. */
type PayoutReadClient = { select: typeof db.select };

export type MerchantPayoutBatchLineDto = {
  settlementExternalId: string;
  amountPaise: number;
};

export type MerchantPayoutBatchDto = {
  reference: string;
  cycle: string;
  status: PayoutBatchStatus;
  periodStart: string;
  periodEnd: string;
  idempotencyKey: string;
  checksum: string;
  grossPaise: number;
  restaurantFundedDiscountPaise: number;
  marketplaceFundedDiscountPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
  netPaise: number;
  lineCount: number;
  approvedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  lines: MerchantPayoutBatchLineDto[];
  notice: string;
};

async function loadBatchLines(
  database: PayoutReadClient,
  batchIds: readonly string[],
): Promise<Map<string, MerchantPayoutBatchLineDto[]>> {
  const byBatch = new Map<string, MerchantPayoutBatchLineDto[]>();
  if (batchIds.length === 0) return byBatch;
  const rows = await database
    .select()
    .from(merchantPayoutBatchLines)
    .where(inArray(merchantPayoutBatchLines.batchId, [...batchIds]));
  for (const row of rows) {
    const list = byBatch.get(row.batchId) ?? [];
    list.push({ settlementExternalId: row.settlementExternalId, amountPaise: row.netCents });
    byBatch.set(row.batchId, list);
  }
  return byBatch;
}

function batchDto(
  row: MerchantPayoutBatchRow,
  lines: readonly MerchantPayoutBatchLineDto[],
): MerchantPayoutBatchDto {
  return {
    reference: row.reference,
    cycle: row.cycle,
    status: row.status as PayoutBatchStatus,
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    idempotencyKey: row.idempotencyKey,
    checksum: row.checksum,
    grossPaise: row.grossCents,
    restaurantFundedDiscountPaise: row.restaurantFundedDiscountCents,
    marketplaceFundedDiscountPaise: row.marketplaceFundedDiscountCents,
    commissionPaise: row.commissionCents,
    commissionGstPaise: row.commissionGstCents,
    refundPaise: row.refundCents,
    chargebackPaise: row.chargebackCents,
    adjustmentPaise: row.adjustmentCents,
    netPaise: row.netCents,
    lineCount: row.lineCount,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    lines: [...lines].sort((a, b) => a.settlementExternalId.localeCompare(b.settlementExternalId)),
    notice: row.status === "APPROVED"
      ? "Approved and queued. No bank transfer has been initiated by Marketplace."
      : "Preview only. Approval rechecks the money snapshot before queueing.",
  };
}

/** Read-only history of payout batches for one authenticated restaurant. */
export async function listMerchantPayoutBatches(restaurantId: number): Promise<MerchantPayoutBatchDto[]> {
  const batches = await db
    .select()
    .from(merchantPayoutBatches)
    .where(eq(merchantPayoutBatches.restaurantId, restaurantId))
    .orderBy(desc(merchantPayoutBatches.createdAt))
    .limit(100);
  const linesByBatch = await loadBatchLines(db, batches.map((batch) => batch.id));
  return batches.map((batch) => batchDto(batch, linesByBatch.get(batch.id) ?? []));
}
/** Merchant feed of approved payouts. Empty until a batch has been approved. */
export async function listMerchantPayoutFeed(restaurantId: number) {
  const batches = await db
    .select()
    .from(merchantPayoutBatches)
    .where(and(
      eq(merchantPayoutBatches.restaurantId, restaurantId),
      inArray(merchantPayoutBatches.status, FEED_BATCH_STATUSES),
    ))
    .orderBy(desc(merchantPayoutBatches.createdAt))
    .limit(100);
  if (batches.length === 0) return emptyMerchantPayoutFeed();

  const lines = await db
    .select()
    .from(merchantPayoutBatchLines)
    .where(and(
      eq(merchantPayoutBatchLines.restaurantId, restaurantId),
      inArray(merchantPayoutBatchLines.batchId, batches.map((batch) => batch.id)),
    ));
  const account = await getPayoutAccount(restaurantId);
  const byBatch = new Map<string, typeof lines>();
  for (const line of lines) {
    const list = byBatch.get(line.batchId) ?? [];
    list.push(line);
    byBatch.set(line.batchId, list);
  }

  const payouts = batches
    .map((batch) => toMerchantPayoutBatch({
      reference: batch.reference,
      status: batch.status as Parameters<typeof toMerchantPayoutBatch>[0]["status"],
      netPaise: batch.netCents,
      approvedAt: batch.approvedAt,
      createdAt: batch.createdAt,
      paidAt: batch.paidAt,
      maskedLabel: account?.maskedLabel ?? "",
      allocations: (byBatch.get(batch.id) ?? []).map((line) => ({
        settlementExternalId: line.settlementExternalId,
        netPaise: line.netCents,
      })),
    }))
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (payouts.length === 0) return emptyMerchantPayoutFeed();
  return { ok: true as const, available: true, payouts };
}
