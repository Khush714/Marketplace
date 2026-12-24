import "server-only";

import { and, desc, eq, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  codCashCollections,
  codCashHandovers,
  financialAuditEvents,
  marketplacePayments,
  orders,
  restaurants,
  settlementLedgerEntries,
  settlementRecords,
  restaurantAgreements,
  restaurantAgreementTerms,
} from "@/db/schema";
import {
  buildSettlementComponents,
  calculateNetPayable,
  validateComponents,
} from "@/lib/settlement-calculation";

export type CodHandoverRecipient = "RESTAURANT" | "SAVOUR";

export class CodHandoverError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = "CodHandoverError";
  }
}

export async function confirmCodCashHandover(input: {
  marketplaceOrderId: number;
  recipientType: CodHandoverRecipient;
  restaurantId?: number;
  receivedBy: string;
  receiptReference?: string | null;
  notes?: string | null;
  actor: string;
}) {
  const receivedBy = input.receivedBy.trim();
  const receiptReference = input.receiptReference?.trim() || null;
  const notes = input.notes?.trim() || null;

  if (!Number.isSafeInteger(input.marketplaceOrderId) || input.marketplaceOrderId <= 0) {
    throw new CodHandoverError("Invalid order ID.");
  }
  if (!receivedBy || receivedBy.length > 160) {
    throw new CodHandoverError("A valid recipient name is required.");
  }
  if (receiptReference && receiptReference.length > 160) {
    throw new CodHandoverError("Receipt reference is too long.");
  }
  if (notes && notes.length > 1000) {
    throw new CodHandoverError("Notes are too long.");
  }

  return db.transaction(async (tx) => {
    // Serialize all custody confirmations for this order.
    const [order] = await tx.select().from(orders)
      .where(eq(orders.id, input.marketplaceOrderId))
      .limit(1)
      .for("update");

    if (!order) throw new CodHandoverError("Order not found.", 404);
    if (input.restaurantId !== undefined && order.restaurantId !== input.restaurantId) {
      throw new CodHandoverError("This order does not belong to the authenticated restaurant.", 403);
    }
    if (order.paymentMethod.toLowerCase() !== "cod") {
      throw new CodHandoverError("Only COD orders can use cash handover confirmation.");
    }
    if (order.merchantStatus !== "COMPLETED") {
      throw new CodHandoverError("The order must be completed before cash handover can be confirmed.");
    }

    const [collection] = await tx.select().from(codCashCollections)
      .where(eq(codCashCollections.marketplaceOrderId, order.id))
      .limit(1);

    if (
      !collection ||
      collection.restaurantId !== order.restaurantId ||
      collection.amountPaise !== order.totalCents ||
      collection.amountPaise <= 0 ||
      collection.verificationMethod !== "SIGNED_DELIVERY_EVENT" ||
      !order.riderDeliveryTaskId ||
      collection.deliveryTaskId !== order.riderDeliveryTaskId
    ) {
      throw new CodHandoverError("A matching, verified rider COD collection is required.", 409);
    }

    const cashPayments = await tx.select().from(marketplacePayments)
      .where(and(
        eq(marketplacePayments.marketplaceOrderId, order.id),
        eq(marketplacePayments.provider, "cash"),
      ));

    if (
      cashPayments.length !== 1 ||
      cashPayments[0].status !== "UNPAID" ||
      cashPayments[0].amountCents !== order.totalCents ||
      cashPayments[0].currency !== "INR"
    ) {
      throw new CodHandoverError("The COD payment record is missing or inconsistent.", 409);
    }

    const [existing] = await tx.select().from(codCashHandovers)
      .where(eq(codCashHandovers.marketplaceOrderId, order.id))
      .limit(1);

    if (existing) {
      if (
        existing.restaurantId !== order.restaurantId ||
        existing.deliveryTaskId !== collection.deliveryTaskId ||
        existing.amountPaise !== collection.amountPaise ||
        existing.recipientType !== input.recipientType
      ) {
        throw new CodHandoverError("A handover already exists with different custody details.", 409);
      }

      if (existing.status === "CONFIRMED") {
        if (input.recipientType === "SAVOUR") {
          const [record] = await tx.select().from(settlementRecords)
            .where(and(
              eq(settlementRecords.restaurantId, order.restaurantId),
              eq(settlementRecords.marketplaceOrderId, order.id),
              eq(settlementRecords.eligible, true),
              eq(settlementRecords.sourceType, "COD_CASH_HANDOVER"),
            ))
            .limit(1);

          if (
            !record ||
            record.externalId !== `cod_handover:${existing.id}` ||
            record.currency !== "INR" ||
            !Number.isSafeInteger(record.netPayablePaise) ||
            record.netPayablePaise <= 0
          ) {
            throw new CodHandoverError("Confirmed Savour handover is missing a valid settlement record. Manual reconciliation is required.", 409);
          }

          const [ledger] = await tx.select().from(settlementLedgerEntries)
            .where(eq(settlementLedgerEntries.idempotencyKey, `ledger:cod_handover:${existing.id}:eligible`))
            .limit(1);

          if (
            !ledger ||
            ledger.restaurantId !== order.restaurantId ||
            ledger.entryType !== "cod_handover_eligible" ||
            ledger.debitAccount !== "pending" ||
            ledger.creditAccount !== "available" ||
            ledger.amountPaise !== record.netPayablePaise ||
            ledger.currency !== "INR" ||
            ledger.referenceType !== "settlement_record" ||
            ledger.referenceId !== String(record.id)
          ) {
            throw new CodHandoverError("Confirmed Savour handover is missing its matching ledger entry. Manual reconciliation is required.", 409);
          }
        }

        return { handover: existing, alreadyConfirmed: true };
      }

      if (existing.status !== "PENDING") {
        throw new CodHandoverError("This handover is not in a confirmable state.", 409);
      }
    }

    const now = new Date();
    let handover: typeof existing;

    if (existing) {
      const [updated] = await tx.update(codCashHandovers)
        .set({
          status: "CONFIRMED",
          receivedBy,
          receiptReference,
          notes,
          confirmedAt: now,
          updatedAt: now,
        })
        .where(and(
          eq(codCashHandovers.id, existing.id),
          eq(codCashHandovers.status, "PENDING"),
        ))
        .returning();

      if (!updated) throw new CodHandoverError("Handover state changed; retry the request.", 409);
      handover = updated;
    } else {
      const [created] = await tx.insert(codCashHandovers).values({
        marketplaceOrderId: order.id,
        restaurantId: order.restaurantId,
        deliveryTaskId: collection.deliveryTaskId,
        amountPaise: collection.amountPaise,
        recipientType: input.recipientType,
        status: "CONFIRMED",
        receivedBy,
        receiptReference,
        notes,
        confirmedAt: now,
        createdAt: now,
        updatedAt: now,
      }).returning();

      if (!created) throw new CodHandoverError("Could not create cash handover record.", 500);
      handover = created;
    }

    // Restaurant receipt ends COD custody reconciliation. It must not create
    // a Savour settlement record or an available-balance ledger credit.
    if (input.recipientType === "RESTAURANT") {
      await tx.insert(financialAuditEvents).values({
        restaurantId: order.restaurantId,
        eventType: "COD_CASH_HANDED_TO_RESTAURANT",
        entityType: "cod_cash_handover",
        entityId: String(handover.id),
        previousValues: { status: existing?.status ?? "NOT_CREATED" },
        newValues: {
          marketplaceOrderId: order.id,
          amountPaise: collection.amountPaise,
          recipientType: "RESTAURANT",
          receivedBy,
          receiptReference,
          confirmedAt: now.toISOString(),
        },
        actor: input.actor,
        reason: "Restaurant confirmed receipt of rider-collected COD cash.",
        sourceSystem: "marketplace",
        createdAt: now,
      });

      return { handover, alreadyConfirmed: false };
    }

    const [restaurant] = await tx.select().from(restaurants)
      .where(eq(restaurants.id, order.restaurantId))
      .limit(1);

    if (!restaurant) throw new CodHandoverError("Restaurant record not found.", 409);

    const [signedTerms] = await tx.select({ terms: restaurantAgreementTerms, agreement: restaurantAgreements })
      .from(restaurantAgreementTerms)
      .innerJoin(restaurantAgreements, eq(restaurantAgreementTerms.restaurantId, restaurantAgreements.restaurantId))
      .where(and(
        eq(restaurantAgreementTerms.restaurantId, order.restaurantId),
        inArray(restaurantAgreements.status, ["signed", "activated"]),
        lte(restaurantAgreementTerms.effectiveFrom, order.createdAt),
        lte(restaurantAgreementTerms.signedAt, order.createdAt),
        lte(restaurantAgreements.signedAt, order.createdAt),
      ))
      .orderBy(desc(restaurantAgreementTerms.effectiveFrom))
      .limit(1);
    if (!signedTerms || !signedTerms.terms.termsHash || !signedTerms.agreement.signedAt ||
        (!signedTerms.agreement.signedPdfUrl && !(signedTerms.agreement.esignReference && signedTerms.agreement.esignProvider !== "stub")) ||
        (!signedTerms.terms.signedPdfUrl && !(signedTerms.terms.esignReference && signedTerms.agreement.esignProvider !== "stub"))) {
      throw new CodHandoverError("COD settlement blocked: no activated, signed agreement terms with evidence.", 409);
    }

    if ((order.discountCents ?? 0) !== 0) {
      throw new CodHandoverError("COD settlement blocked: discount funding is not recorded; manual review is required.", 409);
    }

    // subtotal_cents is already integer paise; scaling by 100 would overpay 100x.
    const grossPaise = order.subtotalCents;
    const components = buildSettlementComponents({
      grossPaise,
      restaurantFundedDiscountPaise: 0,
      marketplaceFundedDiscountPaise: 0,
      commissionableBasePaise: grossPaise,
      commissionRateBps: signedTerms.terms.commissionRateBps,
      commissionGstRateBps: signedTerms.terms.commissionGstRateBps,
      refundPaise: 0,
    });
    validateComponents(components);

    const netPayablePaise = calculateNetPayable(components);
    if (!Number.isSafeInteger(netPayablePaise) || netPayablePaise <= 0) {
      throw new CodHandoverError("COD handover produces no positive merchant payable amount; manual review is required.", 409);
    }

    const externalId = `cod_handover:${handover.id}`;
    const [record] = await tx.insert(settlementRecords).values({
      restaurantId: order.restaurantId,
      marketplaceOrderId: order.id,
      externalId,
      sourceType: "COD_CASH_HANDOVER",
      calculationVersion: 1,
      grossPaise: components.grossPaise,
      agreementTermsId: signedTerms.terms.id,
      agreementVersion: signedTerms.terms.agreementVersion,
      commissionRateBps: signedTerms.terms.commissionRateBps,
      commissionGstRateBps: signedTerms.terms.commissionGstRateBps,
      restaurantFundedDiscountPaise: components.restaurantFundedDiscountPaise,
      marketplaceFundedDiscountPaise: components.marketplaceFundedDiscountPaise,
      commissionPaise: components.commissionPaise,
      commissionGstPaise: components.commissionGstPaise,
      refundPaise: components.refundPaise,
      chargebackPaise: components.chargebackPaise,
      adjustmentPaise: components.adjustmentPaise,
      netPayablePaise,
      currency: "INR",
      eligible: true,
      eligibleAt: now,
      capturedAt: null,
      createdAt: now,
      updatedAt: now,
    }).returning();

    if (!record) throw new CodHandoverError("Could not create COD settlement record.", 500);

    await tx.insert(settlementLedgerEntries).values({
      restaurantId: order.restaurantId,
      entryType: "cod_handover_eligible",
      debitAccount: "pending",
      creditAccount: "available",
      amountPaise: netPayablePaise,
      currency: "INR",
      referenceType: "settlement_record",
      referenceId: String(record.id),
      balanceAfterPaise: null,
      description: `COD cash received by Savour: ${externalId}`,
      idempotencyKey: `ledger:cod_handover:${handover.id}:eligible`,
      createdBy: input.actor,
      sourceSystem: "marketplace",
      createdAt: now,
    });

    await tx.insert(financialAuditEvents).values({
      restaurantId: order.restaurantId,
      eventType: "COD_CASH_HANDED_TO_SAVOUR",
      entityType: "cod_cash_handover",
      entityId: String(handover.id),
      previousValues: { status: existing?.status ?? "NOT_CREATED" },
      newValues: {
        marketplaceOrderId: order.id,
        amountPaise: collection.amountPaise,
        recipientType: "SAVOUR",
        receivedBy,
        receiptReference,
        confirmedAt: now.toISOString(),
        settlementRecordId: record.id,
        netPayablePaise,
        eligibleAt: now.toISOString(),
      },
      actor: input.actor,
      reason: "Savour confirmed receipt of rider-collected COD cash; settlement made eligible.",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    return { handover, settlementRecordId: record.id, netPayablePaise, alreadyConfirmed: false };
  });
}






