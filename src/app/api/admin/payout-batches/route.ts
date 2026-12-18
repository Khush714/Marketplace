import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { merchantPayoutBatches, merchantPayoutBatchLines } from "@/db/schema";
import { requireOpsToken } from "@/lib/ops-auth";
import { normalizePayoutBatchStatus } from "@/lib/payout-core";

export const dynamic = "force-dynamic";

/**
 * Admin: list payout batches. When x-restaurant-id header is present,
 * results are scoped to that restaurant.
 * Requires ops token (separated from Merchant App token).
 */
export async function GET(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  try {
    const restaurantIdHeader = req.headers.get("x-restaurant-id") ?? "";
    const restaurantId = /^\d+$/.test(restaurantIdHeader) ? Number(restaurantIdHeader) : null;

    const where = restaurantId != null
      ? eq(merchantPayoutBatches.restaurantId, restaurantId)
      : undefined;

    const rows = await db
      .select()
      .from(merchantPayoutBatches)
      .where(where)
      .orderBy(desc(merchantPayoutBatches.createdAt))
      .limit(200);

    const batches = await Promise.all(
      rows.map(async (row) => {
        const lines = await db
          .select()
          .from(merchantPayoutBatchLines)
          .where(eq(merchantPayoutBatchLines.batchId, row.id));
        return {
          id: row.id,
          reference: row.reference,
          restaurantId: row.restaurantId,
          cycle: row.cycle,
          status: normalizePayoutBatchStatus(row.status),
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
          lines: lines.map((line) => ({
            id: line.id,
            settlementExternalId: line.settlementExternalId,
            marketplaceOrderId: line.marketplaceOrderId,
            sourceType: line.sourceType,
            eligibleAt: line.eligibleAt?.toISOString() ?? null,
            grossCents: line.grossCents,
            restaurantFundedDiscountCents: line.restaurantFundedDiscountCents,
            marketplaceFundedDiscountCents: line.marketplaceFundedDiscountCents,
            commissionCents: line.commissionCents,
            commissionGstCents: line.commissionGstCents,
            refundCents: line.refundCents,
            chargebackCents: line.chargebackCents,
            adjustmentCents: line.adjustmentCents,
            netCents: line.netCents,
            currency: line.currency,
            capturedAt: line.capturedAt?.toISOString() ?? null,
            reservedPaise: line.reservedPaise,
            allocatedPaise: line.allocatedPaise,
          })),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      }),
    );

    return NextResponse.json({ ok: true, batches }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch payout batches." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

