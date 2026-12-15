import "server-only";

import { and, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db";
import {
  marketplacePayments,
  orders,
  settlementRecords,
  restaurants,
  settlementLedgerEntries,
  financialAuditEvents,
} from "@/db/schema";
import {
  calculateNetPayable,
  buildComponentsFromPaymentOrder,
  type SettlementComponents,
} from "./settlement-calculation";

/**
 * Settlement record generator.
 *
 * Converts captured, signature-verified marketplace payments into immutable
 * settlement_records. One row per order per calculation version. This is the
 * authoritative order-level breakdown that feeds payout batches.
 *
 * Idempotent: re-running creates no duplicate eligible records (unique index
 * on restaurant_id + marketplace_order_id + calculation_version WHERE eligible).
 *
 * Calculation rules (integer paise throughout, no double counting):
 *   gross_paise          = order total (food value, credit)
 *   commission_paise     = marketplace platform fee (deduction)
 *   commission_gst_paise = GST on commission, where contractually applicable
 *   refund_paise         = verified refund amount (deduction)
 *   chargeback_paise     = chargeback amount (adjustment)
 *   adjustment_paise     = approved manual adjustment (credit if positive, debit if negative)
 *   net_payable_paise    = gross - discounts - commission - commission_gst - refunds - chargebacks + adjustments
 *
 * Customer GST, restaurant GST, and TCS are never included in settlement
 * records — they are not the restaurant's money and must not be double-counted.
 */

export type SettlementRecordInput = {
  restaurantId: number;
  marketplaceOrderId: number;
  externalId: string;
  grossPaise: number;
  commissionPaise: number;
  commissionGstPaise: number;
  refundPaise: number;
  chargebackPaise: number;
  adjustmentPaise: number;
  currency: string;
  capturedAt: Date | null;
  calculationVersion?: number;
};

export type SettlementRecordResult = {
  created: number;
  skipped: number;
  records: { id: number; externalId: string; netPayablePaise: number }[];
};

function isSettlementRecordIdempotencyConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; constraint?: unknown };
  return (
    row.code === "23505" &&
    typeof row.constraint === "string" &&
    row.constraint.includes("settlement_records_restaurant_order_version_idx")
  );
}

/**
 * Generate settlement records for all captured payments in a time window
 * that don't already have a settlement record.
 */
export async function generateSettlementRecordsForWindow(input: {
  from: Date;
  to: Date;
  calculationVersion?: number;
  restaurantId?: number;
}): Promise<SettlementRecordResult> {
  const calculationVersion = input.calculationVersion ?? 1;
  const now = new Date();

  const conditions = [
    eq(marketplacePayments.signatureVerified, true),
    gte(marketplacePayments.capturedAt, input.from),
    lt(marketplacePayments.capturedAt, input.to),
  ];
  if (input.restaurantId !== undefined) {
    conditions.push(eq(marketplacePayments.restaurantId, input.restaurantId));
  }

  // Fetch captured, signature-verified payments without an existing settlement record.
  const rows = await db
    .select({
      payment: marketplacePayments,
      order: orders,
      restaurant: restaurants,
    })
    .from(marketplacePayments)
    .innerJoin(orders, eq(marketplacePayments.marketplaceOrderId, orders.id))
    .innerJoin(restaurants, eq(marketplacePayments.restaurantId, restaurants.id))
    .where(and(...conditions))
    .orderBy(marketplacePayments.capturedAt);

  // Load existing settlement record external IDs for dedup.
  const existingExternalIds = new Set<string>();
  if (rows.length > 0) {
    const existing = await db
      .select({ externalId: settlementRecords.externalId })
      .from(settlementRecords)
      .where(
        and(
          eq(settlementRecords.calculationVersion, calculationVersion),
          eq(settlementRecords.eligible, true),
        ),
      );
    for (const row of existing) {
      existingExternalIds.add(row.externalId);
    }
  }

  const created: SettlementRecordResult["records"] = [];
  let createdCount = 0;
  let skippedCount = 0;

  for (const { payment, order, restaurant } of rows) {
    const externalId = `payment:${payment.paymentReference}`;
    if (existingExternalIds.has(externalId)) {
      skippedCount += 1;
      continue;
    }

    const gstRateBps = restaurant.gstRateBps ?? 0;
    const components: SettlementComponents = buildComponentsFromPaymentOrder({
      amountCents: payment.amountCents,
      platformFeeCents: order.platformFeeCents,
      refundedAmountCents: payment.refundedAmountCents,
      gstRateBps,
    });

    const netPayablePaise = calculateNetPayable(components);

    const recordInput: SettlementRecordInput = {
      restaurantId: payment.restaurantId,
      marketplaceOrderId: payment.marketplaceOrderId,
      externalId,
      grossPaise: components.grossPaise,
      commissionPaise: components.commissionPaise,
      commissionGstPaise: components.commissionGstPaise,
      refundPaise: components.refundPaise,
      chargebackPaise: components.chargebackPaise,
      adjustmentPaise: components.adjustmentPaise,
      currency: payment.currency,
      capturedAt: payment.capturedAt,
      calculationVersion,
    };

    const record = await db.transaction(async (tx) => {
      const [record] = await tx
      .insert(settlementRecords)
      .values({
        restaurantId: recordInput.restaurantId,
        marketplaceOrderId: recordInput.marketplaceOrderId,
        externalId: recordInput.externalId,
        calculationVersion: recordInput.calculationVersion,
        grossPaise: recordInput.grossPaise,
        restaurantFundedDiscountPaise: 0,
        marketplaceFundedDiscountPaise: 0,
        commissionPaise: recordInput.commissionPaise,
        commissionGstPaise: recordInput.commissionGstPaise,
        refundPaise: recordInput.refundPaise,
        chargebackPaise: recordInput.chargebackPaise,
        adjustmentPaise: recordInput.adjustmentPaise,
        netPayablePaise,
        currency: recordInput.currency,
        eligible: true,
        capturedAt: recordInput.capturedAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // Ledger entry: pending -> available (order becomes eligible for payout).
    await tx.insert(settlementLedgerEntries).values({
      restaurantId: record.restaurantId,
      entryType: "order_eligible",
      debitAccount: "pending",
      creditAccount: "available",
      amountPaise: netPayablePaise,
      currency: recordInput.currency,
      referenceType: "order",
      referenceId: record.id.toString(),
      balanceAfterPaise: null,
      description: `Order eligible for settlement: ${record.externalId}`,
      idempotencyKey: `ledger:order_eligible:${record.id}:${now.getTime()}`,
      createdBy: "system",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    // Audit event.
    await tx.insert(financialAuditEvents).values({
      restaurantId: record.restaurantId,
      eventType: "SETTLEMENT_RECORD_CREATED",
      entityType: "settlement_record",
      entityId: record.id.toString(),
      previousValues: {},
      newValues: {
        externalId: record.externalId,
        netPayablePaise,
        calculationVersion,
      },
      actor: "system",
      reason: "Settlement record generated from captured payment.",
      sourceSystem: "marketplace",
      createdAt: now,
    });

      return record;
    }).catch(async (error: unknown) => {
      if (!isSettlementRecordIdempotencyConflict(error)) throw error;

      const [existingRecord] = await db
        .select({ id: settlementRecords.id })
        .from(settlementRecords)
        .where(
          and(
            eq(settlementRecords.restaurantId, recordInput.restaurantId),
            eq(settlementRecords.marketplaceOrderId, recordInput.marketplaceOrderId),
            eq(settlementRecords.calculationVersion, calculationVersion),
            eq(settlementRecords.eligible, true),
          ),
        )
        .limit(1);

      if (!existingRecord) throw error;
      return null;
    });

    if (!record) {
      skippedCount += 1;
      continue;
    }

    created.push({
      id: record.id,
      externalId: record.externalId,
      netPayablePaise,
    });
    createdCount += 1;
  }

  return { created: createdCount, skipped: skippedCount, records: created };
}

/**
 * Generate settlement records for a single restaurant's captured payments
 * in a time window.
 */
export async function generateSettlementRecordsForRestaurant(
  restaurantId: number,
  input: { from: Date; to: Date; calculationVersion?: number },
): Promise<SettlementRecordResult> {
  return generateSettlementRecordsForWindow({
    from: input.from,
    to: input.to,
    calculationVersion: input.calculationVersion,
    restaurantId,
  });
}