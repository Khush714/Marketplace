import "server-only";

import { randomBytes } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { marketplacePayments, merchantPayoutAccounts, orders } from "@/db/schema";
import { sealPayoutDestination } from "@/lib/compliance-crypto";
import {
  maskPayout,
  MERCHANT_INVOICE_LIMIT,
  normalizePayoutInput,
  payoutDto,
  toComplianceInvoice,
  type MerchantComplianceInvoice,
  type MerchantPayoutDto,
  type MerchantPayoutInput,
} from "@/lib/merchant-compliance";
import {
  computeDestinationFingerprint,
  DESTINATION_FINGERPRINT_KEY_VERSION,
  resolveDestinationFingerprintKey,
} from "@/lib/razorpayx-payouts-service-pure";
import type { MerchantRevenueRange } from "@/lib/merchant-revenue";
import { toMerchantSettlement } from "@/lib/merchant-settlements";

/** Only real captures and reversals become invoice records; never unpaid intents. */
const INVOICE_PAYMENT_STATUSES = [
  "PAID", "CAPTURED", "PARTIALLY_REFUNDED", "REFUND_PENDING", "REFUNDED",
];

export async function getPayoutAccount(restaurantId: number) {
  const rows = await db
    .select()
    .from(merchantPayoutAccounts)
    .where(eq(merchantPayoutAccounts.restaurantId, restaurantId))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Upsert one payout destination per listing. The reference is generated on the
 * first save and deliberately retained on updates so the Merchant mirror keeps
 * the same external identity.
 */
export async function savePayoutAccount(
  restaurantId: number,
  input: MerchantPayoutInput,
): Promise<MerchantPayoutDto> {
  const normalizedInput = normalizePayoutInput(input);
  const encryptedDestination = sealPayoutDestination(normalizedInput);
  const maskedLabel = maskPayout(normalizedInput);

  const fingerprintKey = resolveDestinationFingerprintKey();
  if (!fingerprintKey) {
    throw new Error(
      "Destination fingerprint key is not configured. Set PAYOUT_DESTINATION_FINGERPRINT_KEY_V1.",
    );
  }

  const fingerprint = computeDestinationFingerprint(normalizedInput, fingerprintKey);

  const now = new Date();

  const [row] = await db
    .insert(merchantPayoutAccounts)
    .values({
      restaurantId,
      method: normalizedInput.method,
      encryptedDestination,
      maskedLabel,
      reference: `po_${randomBytes(12).toString("hex")}`,
      destinationFingerprint: fingerprint,
      destinationFingerprintKeyVersion: DESTINATION_FINGERPRINT_KEY_VERSION,
      destinationVersion: 1,
      status: "configured",
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: merchantPayoutAccounts.restaurantId,
      set: {
        method: normalizedInput.method,
        encryptedDestination,
        maskedLabel,
        destinationFingerprint: fingerprint,
        destinationFingerprintKeyVersion: DESTINATION_FINGERPRINT_KEY_VERSION,
        destinationVersion: sql`CASE WHEN ${merchantPayoutAccounts.destinationFingerprint} IS DISTINCT FROM ${fingerprint} OR ${merchantPayoutAccounts.destinationFingerprintKeyVersion} IS DISTINCT FROM ${DESTINATION_FINGERPRINT_KEY_VERSION} THEN ${merchantPayoutAccounts.destinationVersion} + 1 ELSE ${merchantPayoutAccounts.destinationVersion} END`,
        status: "configured",
        updatedAt: now,
      },
    })
    .returning();
  return payoutDto(row);
}

function withinRange(range: MerchantRevenueRange) {
  if (!range.fromDate || !range.toExclusive) return undefined;
  const issuedAt = marketplacePayments.capturedAt;
  return or(
    and(isNotNull(issuedAt), gte(issuedAt, range.fromDate), lt(issuedAt, range.toExclusive)),
    and(
      isNull(issuedAt),
      gte(marketplacePayments.updatedAt, range.fromDate),
      lt(marketplacePayments.updatedAt, range.toExclusive),
    ),
  );
}

/**
 * Invoice feed derived from signature-verified payments for one listing. Tenant
 * scope is always the paired restaurant from the bearer token, never a query
 * parameter. Kept bounded at the Merchant app's 500-row ceiling.
 */
export async function listComplianceInvoices(
  restaurantId: number,
  range: MerchantRevenueRange,
): Promise<MerchantComplianceInvoice[]> {
  const rows = await db
    .select({ payment: marketplacePayments, order: orders })
    .from(marketplacePayments)
    .innerJoin(orders, eq(marketplacePayments.marketplaceOrderId, orders.id))
    .where(and(
      eq(marketplacePayments.restaurantId, restaurantId),
      eq(orders.restaurantId, restaurantId),
      eq(marketplacePayments.signatureVerified, true),
      inArray(marketplacePayments.status, INVOICE_PAYMENT_STATUSES),
      withinRange(range),
    ))
    .orderBy(desc(marketplacePayments.updatedAt))
    .limit(MERCHANT_INVOICE_LIMIT);

  return rows.map(({ payment, order }) => {
    const settlement = toMerchantSettlement({
      paymentReference: payment.paymentReference,
      providerPaymentId: payment.providerPaymentId,
      currency: payment.currency,
      status: payment.status,
      signatureVerified: payment.signatureVerified,
      amountCents: payment.amountCents,
      refundedAmountCents: payment.refundedAmountCents,
      capturedAt: payment.capturedAt,
      updatedAt: payment.updatedAt,
      order: { id: order.id, code: order.code, platformFeeCents: order.platformFeeCents },
    });
    return toComplianceInvoice({
      paymentReference: payment.paymentReference,
      currency: payment.currency,
      settlementStatus: settlement.status,
      netPaise: settlement.netPaise,
      orderCode: order.code,
      customerName: order.customerName,
      issuedAt: payment.capturedAt ?? payment.updatedAt,
      updatedAt: payment.updatedAt,
      // GST fields from order (recorded at checkout)
      taxableValueCents: order.taxableValueCents,
      cgstCents: order.cgstCents,
      sgstCents: order.sgstCents,
      igstCents: order.igstCents,
      totalGstCents: order.totalGstCents,
      gstRateBps: order.gstRateBps,
      placeOfSupplyState: order.placeOfSupplyState ?? undefined,
      restaurantGstin: order.restaurantGstin ?? undefined,
      hsnSacCode: order.hsnSacCode ?? undefined,
    });
  });
}
