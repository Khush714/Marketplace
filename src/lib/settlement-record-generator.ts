import "server-only";

import { and, asc, desc, eq, gt, gte, inArray, lt, lte, or } from "drizzle-orm";
import { db } from "@/db";
import {
  marketplacePayments,
  orders,
  settlementRecords,
  restaurants,
  settlementLedgerEntries,
  financialAuditEvents,
  restaurantAgreements,
  restaurantAgreementTerms,
  type SettlementRecordRow,
} from "@/db/schema";
import { PAID_STATUSES } from "./payment-security-core";
import {
  assertSettlementEligible,
  decideSettlementAction,
  existingRecordMatchesCalculation,
  isCreditableNetPayablePaise,
  orderEligibleLedgerKey,
  resolveSettlementRecordLimit,
  SettlementBlockedError,
  type ExpectedSettlementRecord,
  type SettlementEligibilityInput,
  type SettlementRecordWindow,
  type SignedAgreementEvidence,
} from "./settlement-record-core";
import type { PaymentCursor } from "./settlement-record-pagination-core";
import {
  calculateNetPayable,
  buildSettlementComponents,
  type SettlementComponents,
} from "./settlement-calculation";

/**
 * Settlement record generator.
 *
 * Converts captured, signature-verified marketplace payments into immutable
 * settlement_records and their single `order_eligible` Available ledger credit.
 * One row per order per calculation version. This is the authoritative
 * order-level breakdown that feeds payout batches.
 *
 * Idempotent: re-running creates no duplicate eligible records (unique index
 * on restaurant_id + marketplace_order_id + calculation_version WHERE eligible)
 * and no duplicate `order_eligible` credits (stable key + existing-credit check).
 * The restaurant row is locked FOR UPDATE to serialize with payout batch
 * generation; every record + credit + audit write is one transaction.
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
  creditedExisting: number;
  skipped: number;
  blocked: number;
  truncated: boolean;
  processedPaymentIds: number[];
  createdPaymentIds: number[];
  creditedExistingPaymentIds: number[];
  nextCursor: PaymentCursor | null;
  hasMore: boolean;
  records: { id: number; externalId: string; netPayablePaise: number }[];
  preview: {
    paymentReference: string;
    restaurantId: number;
    marketplaceOrderId: number;
    externalId: string;
    netPayablePaise: number;
    action: "create_record_and_credit" | "credit_existing_record";
  }[];
  issues: {
    paymentId: number;
    paymentReference: string;
    restaurantId: number;
    marketplaceOrderId: number;
    reason: string;
  }[];
};

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function isSettlementRecordIdempotencyConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; constraint?: unknown };
  return (
    row.code === "23505" &&
    typeof row.constraint === "string" &&
    row.constraint.includes("settlement_records_restaurant_order_version_idx")
  );
}

function recordKey(restaurantId: number, marketplaceOrderId: number, calculationVersion: number): string {
  return `${restaurantId}:${marketplaceOrderId}:${calculationVersion}`;
}

function toComparableRecord(record: SettlementRecordRow): ExpectedSettlementRecord & { eligible: boolean } {
  return {
    externalId: record.externalId,
    sourceType: record.sourceType,
    calculationVersion: record.calculationVersion,
    currency: record.currency,
    grossPaise: record.grossPaise,
    restaurantFundedDiscountPaise: record.restaurantFundedDiscountPaise,
    marketplaceFundedDiscountPaise: record.marketplaceFundedDiscountPaise,
    commissionPaise: record.commissionPaise,
    commissionGstPaise: record.commissionGstPaise,
    refundPaise: record.refundPaise,
    chargebackPaise: record.chargebackPaise,
    adjustmentPaise: record.adjustmentPaise,
    netPayablePaise: record.netPayablePaise,
    commissionRateBps: record.commissionRateBps,
    commissionGstRateBps: record.commissionGstRateBps,
    agreementTermsId: record.agreementTermsId,
    eligible: record.eligible,
  };
}

/** Serialize with payout batch generation, which uses the same restaurant lock. */
async function lockRestaurant(tx: DbTx, restaurantId: number): Promise<void> {
  const [locked] = await tx
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1)
    .for("update");
  if (!locked) {
    throw new Error(`Restaurant ${restaurantId} not found.`);
  }
}

async function findExistingCredit(tx: DbTx, recordId: number): Promise<boolean> {
  const key = orderEligibleLedgerKey(recordId);
  const [credit] = await tx
    .select({ id: settlementLedgerEntries.id })
    .from(settlementLedgerEntries)
    .where(and(
      eq(settlementLedgerEntries.entryType, "order_eligible"),
      eq(settlementLedgerEntries.referenceType, "order"),
      or(
        eq(settlementLedgerEntries.referenceId, recordId.toString()),
        eq(settlementLedgerEntries.idempotencyKey, key),
      ),
    ))
    .limit(1);
  return Boolean(credit);
}

/**
 * Inserts the single Available credit for a settlement record. Checks both the
 * `(reference_type, reference_id)` pair and the stable idempotency key so
 * retries and legacy timestamp-keyed credits cannot double-credit.
 */
async function ensureOrderEligibleCredit(
  tx: DbTx,
  record: SettlementRecordRow,
  netPayablePaise: number,
  currency: string,
  now: Date,
): Promise<boolean> {
  if (await findExistingCredit(tx, record.id)) return false;

  const [inserted] = await tx
    .insert(settlementLedgerEntries)
    .values({
      restaurantId: record.restaurantId,
      entryType: "order_eligible",
      debitAccount: "pending",
      creditAccount: "available",
      amountPaise: netPayablePaise,
      currency,
      referenceType: "order",
      referenceId: record.id.toString(),
      balanceAfterPaise: null,
      description: `Order eligible for settlement: ${record.externalId}`,
      idempotencyKey: orderEligibleLedgerKey(record.id),
      createdBy: "system",
      sourceSystem: "marketplace",
      createdAt: now,
    })
    .onConflictDoNothing({ target: settlementLedgerEntries.idempotencyKey })
    .returning({ id: settlementLedgerEntries.id });

  if (inserted) return true;
  if (await findExistingCredit(tx, record.id)) return false;
  throw new Error(`Unable to record order_eligible credit for settlement record ${record.id}.`);
}

async function creditExistingRecordIfNeeded(
  record: SettlementRecordRow,
  expected: ExpectedSettlementRecord,
  now: Date,
): Promise<boolean> {
  if (!existingRecordMatchesCalculation(toComparableRecord(record), expected)) {
    throw new SettlementBlockedError(
      `Settlement blocked for record ${record.id}: existing eligible record does not match the authoritative calculation.`,
    );
  }

  return db.transaction(async (tx) => {
    await lockRestaurant(tx, record.restaurantId);
    const [fresh] = await tx
      .select()
      .from(settlementRecords)
      .where(eq(settlementRecords.id, record.id))
      .limit(1);
    if (!fresh || !existingRecordMatchesCalculation(toComparableRecord(fresh), expected)) {
      throw new SettlementBlockedError(
        `Settlement blocked for record ${record.id}: existing eligible record changed or does not match the authoritative calculation.`,
      );
    }
    const credited = await ensureOrderEligibleCredit(tx, fresh, expected.netPayablePaise, expected.currency, now);
    if (!credited) return false;

    await tx.insert(financialAuditEvents).values({
      restaurantId: fresh.restaurantId,
      eventType: "SETTLEMENT_CREDIT_REPAIRED",
      entityType: "settlement_record",
      entityId: fresh.id.toString(),
      previousValues: {},
      newValues: {
        idempotencyKey: orderEligibleLedgerKey(fresh.id),
        amountPaise: expected.netPayablePaise,
        entryType: "order_eligible",
      },
      actor: "system",
      reason: "Missing order_eligible Available credit restored for an eligible settlement record.",
      sourceSystem: "marketplace",
      createdAt: now,
    });
    return true;
  });
}

/**
 * Generate settlement records for captured payments in a time window.
 * Bounded by `limit` (default 100, max 500) and per-order error isolation;
 * `dryRun` validates and previews without writing any financial rows.
 */
export async function generateSettlementRecordsForWindow(input: SettlementRecordWindow & {
  calculationVersion?: number;
  restaurantId?: number;
  dryRun?: boolean;
  cursor?: PaymentCursor | null;
  paymentIds?: number[];
}): Promise<SettlementRecordResult> {
  const calculationVersion = input.calculationVersion ?? 1;
  const limit = resolveSettlementRecordLimit(input.limit);
  const dryRun = input.dryRun ?? false;
  const now = new Date();
  const empty: SettlementRecordResult = {
    created: 0,
    creditedExisting: 0,
    skipped: 0,
    blocked: 0,
    truncated: false,
    processedPaymentIds: [],
    createdPaymentIds: [],
    creditedExistingPaymentIds: [],
    nextCursor: null,
    hasMore: false,
    records: [],
    preview: [],
    issues: [],
  };

  if (input.paymentIds !== undefined && input.paymentIds.length === 0) return empty;

  const conditions = [
    eq(marketplacePayments.signatureVerified, true),
    inArray(marketplacePayments.status, [...PAID_STATUSES]),
  ];
  if (input.paymentIds !== undefined) {
    // Explicit blocked-payment retries are bounded by MAX_BLOCKED_RETRIES_PER_PAGE
    // and must still be retried when the scheduled sliding window has moved on.
    conditions.push(inArray(marketplacePayments.id, input.paymentIds));
  } else {
    conditions.push(
      gte(marketplacePayments.capturedAt, input.from),
      lt(marketplacePayments.capturedAt, input.to),
    );
    if (input.cursor) {
      const cursorAt = new Date(input.cursor.capturedAtMs);
      conditions.push(or(
        gt(marketplacePayments.capturedAt, cursorAt),
        and(
          eq(marketplacePayments.capturedAt, cursorAt),
          gt(marketplacePayments.id, input.cursor.paymentId),
        ),
      )!);
    }
  }
  if (input.restaurantId !== undefined) {
    conditions.push(eq(marketplacePayments.restaurantId, input.restaurantId));
  }

  const fetched = await db
    .select({
      payment: marketplacePayments,
      order: orders,
      restaurant: restaurants,
    })
    .from(marketplacePayments)
    .innerJoin(orders, eq(marketplacePayments.marketplaceOrderId, orders.id))
    .innerJoin(restaurants, eq(marketplacePayments.restaurantId, restaurants.id))
    .where(and(...conditions))
    .orderBy(asc(marketplacePayments.capturedAt), asc(marketplacePayments.id))
    .limit(Math.max(limit, input.paymentIds?.length ?? 0) + 1);

  const truncated = fetched.length > limit;
  const candidates = fetched.slice(0, limit);
  const last = candidates[candidates.length - 1];
  const result: SettlementRecordResult = {
    ...empty,
    truncated,
    processedPaymentIds: candidates.map((c) => c.payment.id),
    nextCursor: last?.payment.capturedAt
      ? { capturedAtMs: last.payment.capturedAt.getTime(), paymentId: last.payment.id }
      : null,
    hasMore: truncated,
  };

  if (candidates.length === 0) return result;

  // Load existing eligible records only for this bounded candidate set.
  const externalIds = candidates.map((c) => `payment:${c.payment.paymentReference}`);
  const restaurantIds = Array.from(new Set(candidates.map((c) => c.payment.restaurantId)));
  const orderIds = Array.from(new Set(candidates.map((c) => c.payment.marketplaceOrderId)));
  const existingRows = await db
    .select()
    .from(settlementRecords)
    .where(and(
      eq(settlementRecords.calculationVersion, calculationVersion),
      eq(settlementRecords.eligible, true),
      or(
        inArray(settlementRecords.externalId, externalIds),
        and(
          inArray(settlementRecords.restaurantId, restaurantIds),
          inArray(settlementRecords.marketplaceOrderId, orderIds),
        ),
      ),
    ));

  const existingByKey = new Map<string, SettlementRecordRow>();
  const existingByExternal = new Map<string, SettlementRecordRow>();
  for (const row of existingRows) {
    existingByKey.set(recordKey(row.restaurantId, row.marketplaceOrderId, row.calculationVersion), row);
    existingByExternal.set(row.externalId, row);
  }

  const recordIds = existingRows.map((row) => row.id.toString());
  const creditedRecordIds = new Set<string>();
  if (recordIds.length > 0) {
    const credits = await db
      .select({ referenceId: settlementLedgerEntries.referenceId, idempotencyKey: settlementLedgerEntries.idempotencyKey })
      .from(settlementLedgerEntries)
      .where(and(
        eq(settlementLedgerEntries.entryType, "order_eligible"),
        eq(settlementLedgerEntries.referenceType, "order"),
        or(
          inArray(settlementLedgerEntries.referenceId, recordIds),
          inArray(settlementLedgerEntries.idempotencyKey, recordIds.map((id) => orderEligibleLedgerKey(Number(id)))),
        ),
      ));
    for (const credit of credits) {
      creditedRecordIds.add(credit.referenceId);
      const match = /^ledger:order_eligible:(\d+)$/.exec(credit.idempotencyKey);
      if (match) creditedRecordIds.add(match[1]);
    }
  }

  for (const { payment, order } of candidates) {
    const externalId = `payment:${payment.paymentReference}`;
    const issue = (reason: string) => {
      result.blocked += 1;
      result.issues.push({
        paymentId: payment.id,
        paymentReference: payment.paymentReference,
        restaurantId: payment.restaurantId,
        marketplaceOrderId: payment.marketplaceOrderId,
        reason,
      });
    };

    try {
      if (!payment.capturedAt) {
        throw new SettlementBlockedError(`Settlement blocked for order ${order.id}: capture timestamp is missing.`);
      }
      const capturedAt = payment.capturedAt;
      const [signedTerms] = await db
        .select({ terms: restaurantAgreementTerms, agreement: restaurantAgreements })
        .from(restaurantAgreementTerms)
        .innerJoin(restaurantAgreements, eq(restaurantAgreementTerms.restaurantId, restaurantAgreements.restaurantId))
        .where(and(
          eq(restaurantAgreementTerms.restaurantId, payment.restaurantId),
          inArray(restaurantAgreements.status, ["signed", "activated"]),
          lte(restaurantAgreementTerms.effectiveFrom, capturedAt),
          lte(restaurantAgreementTerms.signedAt, capturedAt),
          lte(restaurantAgreements.signedAt, capturedAt),
        ))
        .orderBy(desc(restaurantAgreementTerms.effectiveFrom))
        .limit(1);

      const evidence: SignedAgreementEvidence | null = signedTerms
        ? {
            termsHash: signedTerms.terms.termsHash,
            signedAt: signedTerms.agreement.signedAt,
            signedPdfUrl: signedTerms.agreement.signedPdfUrl,
            esignReference: signedTerms.agreement.esignReference,
            esignProvider: signedTerms.agreement.esignProvider,
          }
        : null;
      const eligibility: SettlementEligibilityInput = {
        orderId: order.id,
        capturedAt: payment.capturedAt,
        orderDiscountPaise: order.discountCents ?? 0,
        refundedPaise: payment.refundedAmountCents ?? 0,
        signedTerms: evidence,
      };
      assertSettlementEligible(eligibility);

      // Also require the terms themselves to carry signature evidence.
      if (!signedTerms ||
          (!signedTerms.terms.signedPdfUrl &&
            !(signedTerms.terms.esignReference && signedTerms.agreement.esignProvider !== "stub"))) {
        throw new SettlementBlockedError(
          `Settlement blocked for order ${order.id}: no activated, signed agreement terms with evidence.`,
        );
      }

      // subtotal_cents is already integer paise; scaling by 100 would overpay 100x.
      const grossPaise = order.subtotalCents;
      const components: SettlementComponents = buildSettlementComponents({
        grossPaise,
        restaurantFundedDiscountPaise: 0,
        marketplaceFundedDiscountPaise: 0,
        commissionableBasePaise: grossPaise,
        commissionRateBps: signedTerms.terms.commissionRateBps,
        commissionGstRateBps: signedTerms.terms.commissionGstRateBps,
        refundPaise: 0,
      });

      const netPayablePaise = calculateNetPayable(components);
      if (!isCreditableNetPayablePaise(netPayablePaise)) {
        throw new SettlementBlockedError(
          `Settlement blocked for order ${order.id}: net payable is not a positive integer paise amount.`,
        );
      }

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

      const expected: ExpectedSettlementRecord = {
        externalId,
        sourceType: "ONLINE_PAYMENT",
        calculationVersion,
        currency: recordInput.currency,
        grossPaise: recordInput.grossPaise,
        restaurantFundedDiscountPaise: 0,
        marketplaceFundedDiscountPaise: 0,
        commissionPaise: recordInput.commissionPaise,
        commissionGstPaise: recordInput.commissionGstPaise,
        refundPaise: 0,
        chargebackPaise: 0,
        adjustmentPaise: 0,
        netPayablePaise,
        commissionRateBps: signedTerms.terms.commissionRateBps,
        commissionGstRateBps: signedTerms.terms.commissionGstRateBps,
        agreementTermsId: signedTerms.terms.id,
      };

      const existingRecord =
        existingByKey.get(recordKey(payment.restaurantId, payment.marketplaceOrderId, calculationVersion)) ??
        existingByExternal.get(externalId);
      const existingMatches = existingRecord
        ? existingRecordMatchesCalculation(toComparableRecord(existingRecord), expected)
        : false;
      const action = decideSettlementAction({
        hasExistingRecord: Boolean(existingRecord),
        existingRecordMatches: existingMatches,
        hasExistingCredit: existingRecord ? creditedRecordIds.has(existingRecord.id.toString()) : false,
        dryRun,
      });

      if (action === "skip_already_credited") {
        result.skipped += 1;
        continue;
      }
      if (action === "blocked_existing_mismatch") {
        issue("existing eligible settlement record does not match the authoritative calculation");
        continue;
      }
      if (action === "preview_create" || action === "preview_credit") {
        result.preview.push({
          paymentReference: payment.paymentReference,
          restaurantId: payment.restaurantId,
          marketplaceOrderId: payment.marketplaceOrderId,
          externalId,
          netPayablePaise,
          action: action === "preview_create" ? "create_record_and_credit" : "credit_existing_record",
        });
        result.skipped += 1;
        continue;
      }
      if (action === "credit_existing_record" && existingRecord) {
        const credited = await creditExistingRecordIfNeeded(existingRecord, expected, now);
        if (credited) {
          result.creditedExisting += 1;
          result.creditedExistingPaymentIds.push(payment.id);
        } else result.skipped += 1;
        continue;
      }

      try {
        const outcome = await db.transaction(async (tx) => {
          await lockRestaurant(tx, payment.restaurantId);
          const [already] = await tx
            .select()
            .from(settlementRecords)
            .where(and(
              eq(settlementRecords.restaurantId, recordInput.restaurantId),
              eq(settlementRecords.marketplaceOrderId, recordInput.marketplaceOrderId),
              eq(settlementRecords.calculationVersion, calculationVersion),
              eq(settlementRecords.eligible, true),
            ))
            .limit(1);
          if (already) return { kind: "existing" as const, record: already };

          const [record] = await tx
            .insert(settlementRecords)
            .values({
              restaurantId: recordInput.restaurantId,
              marketplaceOrderId: recordInput.marketplaceOrderId,
              externalId: recordInput.externalId,
              calculationVersion: recordInput.calculationVersion,
              grossPaise: recordInput.grossPaise,
              agreementTermsId: signedTerms.terms.id,
              agreementVersion: signedTerms.terms.agreementVersion,
              commissionRateBps: signedTerms.terms.commissionRateBps,
              commissionGstRateBps: signedTerms.terms.commissionGstRateBps,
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
              sourceType: "ONLINE_PAYMENT",
              eligibleAt: recordInput.capturedAt,
              capturedAt: recordInput.capturedAt,
              createdAt: now,
              updatedAt: now,
            })
            .returning();

          await ensureOrderEligibleCredit(tx, record, netPayablePaise, recordInput.currency, now);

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

          return { kind: "created" as const, record };
        });

        if (outcome.kind === "existing") {
          const credited = await creditExistingRecordIfNeeded(outcome.record, expected, now);
          if (credited) {
            result.creditedExisting += 1;
            result.creditedExistingPaymentIds.push(payment.id);
          } else result.skipped += 1;
          continue;
        }

        result.created += 1;
        result.createdPaymentIds.push(payment.id);
        result.records.push({
          id: outcome.record.id,
          externalId: outcome.record.externalId,
          netPayablePaise,
        });
      } catch (error) {
        if (!isSettlementRecordIdempotencyConflict(error)) throw error;
        const [existing] = await db
          .select()
          .from(settlementRecords)
          .where(and(
            eq(settlementRecords.restaurantId, recordInput.restaurantId),
            eq(settlementRecords.marketplaceOrderId, recordInput.marketplaceOrderId),
            eq(settlementRecords.calculationVersion, calculationVersion),
            eq(settlementRecords.eligible, true),
          ))
          .limit(1);
        if (!existing) throw error;
        const credited = await creditExistingRecordIfNeeded(existing, expected, now);
        if (credited) {
          result.creditedExisting += 1;
          result.creditedExistingPaymentIds.push(payment.id);
        } else result.skipped += 1;
      }
    } catch (error) {
      if (error instanceof SettlementBlockedError) {
        issue(error.message);
        continue;
      }
      throw error;
    }
  }

  return result;
}

/**
 * Generate settlement records for a single restaurant's captured payments
 * in a time window.
 */
export async function generateSettlementRecordsForRestaurant(
  restaurantId: number,
  input: SettlementRecordWindow & {
    calculationVersion?: number;
    dryRun?: boolean;
    cursor?: PaymentCursor | null;
    paymentIds?: number[];
  },
): Promise<SettlementRecordResult> {
  return generateSettlementRecordsForWindow({
    from: input.from,
    to: input.to,
    limit: input.limit,
    calculationVersion: input.calculationVersion,
    dryRun: input.dryRun,
    cursor: input.cursor,
    paymentIds: input.paymentIds,
    restaurantId,
  });
}
