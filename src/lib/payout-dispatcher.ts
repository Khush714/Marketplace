import "server-only";

import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { verifyRazorpayWebhookSignature } from "@/lib/payout-webhook";
import {
  merchantPayoutAccounts,
  merchantPayoutBatches,
  merchantPayoutBatchLines,
  merchantPayoutEvents,
  merchantPayoutRazorpayxFundAccounts,
  marketplacePayoutInstructions,
  marketplacePayoutEvents,
  settlementLedgerEntries,
  financialAuditEvents,
  payoutReconciliation,
  restaurants,
} from "@/db/schema";
import { eq, and, inArray } from "drizzle-orm";
type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
import {
  isBankUtr,
  isPaidBatchStatus,
  isTerminalBatchStatus,
  normalizePayoutBatchStatus,
} from "@/lib/payout-core";

export type DispatchResult = {
  payoutReference: string;
  idempotencyKey: string;
  status: string;
};

const RAZORPAY_API = "https://api.razorpay.com/v1";

function razorpayCreds(): { keyId: string; keySecret: string } | null {
  const keyId = (process.env.RAZORPAY_KEY_ID ?? "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET ?? "").trim();
  return keyId && keySecret ? { keyId, keySecret } : null;
}

function razorpayAuth(keyId: string, keySecret: string): string {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
}

export { verifyRazorpayWebhookSignature };

/**
 * Submit an authorized payout instruction for an approved batch.
 * Creates the instruction row and an append-only event.
 * Idempotent: same idempotencyKey returns the existing instruction.
 *
 * For a new instruction, the immutable snapshot of the restaurant's current
 * RazorpayX fund account (beneficiary) is captured inside the same
 * transaction. A new instruction cannot be created without a valid current
 * provider-bound beneficiary.
 */
export async function dispatchPayout(input: {
  batchId: string;
  restaurantId: number;
  amountPaise: number;
  destinationReference: string;
  idempotencyKey: string;
  actor: string;
}): Promise<DispatchResult> {
  // Idempotency: return existing instruction for the same key.
  const [existing] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing) {
    return {
      payoutReference: existing.payoutReference,
      idempotencyKey: existing.idempotencyKey,
      status: existing.status,
    };
  }

  return db.transaction(async (tx) => {
    const now = new Date();

    // Lock the restaurant row first to serialize beneficiary selection and dispatch.
    const [restaurant] = await tx
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(eq(restaurants.id, input.restaurantId))
      .limit(1)
      .for("update");

    if (!restaurant) {
      throw new Error(`Restaurant ${input.restaurantId} not found.`);
    }

    // Lock the saved payout account to verify the current beneficiary against it.
    const [payoutAccount] = await tx
      .select({
        id: merchantPayoutAccounts.id,
        destinationVersion: merchantPayoutAccounts.destinationVersion,
        destinationFingerprint: merchantPayoutAccounts.destinationFingerprint,
        destinationFingerprintKeyVersion: merchantPayoutAccounts.destinationFingerprintKeyVersion,
      })
      .from(merchantPayoutAccounts)
      .where(eq(merchantPayoutAccounts.restaurantId, input.restaurantId))
      .limit(1)
      .for("update");

    if (!payoutAccount) {
      throw new Error(`Payout account for restaurant ${input.restaurantId} not found.`);
    }

    // Select and lock the restaurant's current RazorpayX fund-account row.
    const [fundAccount] = await tx
      .select({
        id: merchantPayoutRazorpayxFundAccounts.id,
        contactRowId: merchantPayoutRazorpayxFundAccounts.contactRowId,
        payoutAccountId: merchantPayoutRazorpayxFundAccounts.payoutAccountId,
        payoutAccountReference: merchantPayoutRazorpayxFundAccounts.payoutAccountReference,
        destinationVersion: merchantPayoutRazorpayxFundAccounts.destinationVersion,
        destinationFingerprint: merchantPayoutRazorpayxFundAccounts.destinationFingerprint,
        destinationFingerprintKeyVersion: merchantPayoutRazorpayxFundAccounts.destinationFingerprintKeyVersion,
        accountType: merchantPayoutRazorpayxFundAccounts.accountType,
        bankPayoutMode: merchantPayoutRazorpayxFundAccounts.bankPayoutMode,
        providerContactId: merchantPayoutRazorpayxFundAccounts.providerContactId,
        providerFundAccountId: merchantPayoutRazorpayxFundAccounts.fundAccountId,
        destinationEncryptionKeyVersion: merchantPayoutRazorpayxFundAccounts.destinationEncryptionKeyVersion,
        selectionStatus: merchantPayoutRazorpayxFundAccounts.selectionStatus,
        providerBindingStatus: merchantPayoutRazorpayxFundAccounts.providerBindingStatus,
      })
      .from(merchantPayoutRazorpayxFundAccounts)
      .where(
        and(
          eq(merchantPayoutRazorpayxFundAccounts.restaurantId, input.restaurantId),
          eq(merchantPayoutRazorpayxFundAccounts.provider, "razorpayx"),
          eq(merchantPayoutRazorpayxFundAccounts.selectionStatus, "current"),
        ),
      )
      .limit(1)
      .for("update");

    if (!fundAccount) {
      throw new Error(
        `No current RazorpayX fund account found for restaurant ${input.restaurantId}.`,
      );
    }

    if (
      fundAccount.providerBindingStatus !== "bound" ||
      !fundAccount.providerFundAccountId ||
      !fundAccount.providerContactId
    ) {
      throw new Error(
        `Fund account for restaurant ${input.restaurantId} is not bound to a provider beneficiary.`,
      );
    }

    // Validate required snapshot fields are present.
    if (
      !fundAccount.contactRowId ||
      !fundAccount.payoutAccountId ||
      !fundAccount.destinationVersion ||
      !fundAccount.destinationFingerprint ||
      !fundAccount.destinationFingerprintKeyVersion ||
      !fundAccount.destinationEncryptionKeyVersion
    ) {
      throw new Error(
        `Fund account for restaurant ${input.restaurantId} has incomplete beneficiary snapshot data.`,
      );
    }

    // The current beneficiary must still match the saved payout account snapshot.
    if (
      payoutAccount.id !== fundAccount.payoutAccountId ||
      !payoutAccount.destinationVersion ||
      payoutAccount.destinationVersion !== fundAccount.destinationVersion ||
      !payoutAccount.destinationFingerprint ||
      payoutAccount.destinationFingerprint !== fundAccount.destinationFingerprint ||
      !payoutAccount.destinationFingerprintKeyVersion ||
      payoutAccount.destinationFingerprintKeyVersion !== fundAccount.destinationFingerprintKeyVersion
    ) {
      throw new Error(
        `Current beneficiary for restaurant ${input.restaurantId} does not match the saved payout account.`,
      );
    }

    // Validate account type and payout mode. Do not guess a mode.
    let payoutMode: string;
    if (fundAccount.accountType === "vpa") {
      payoutMode = "UPI";
    } else if (fundAccount.accountType === "bank_account") {
      if (
        fundAccount.bankPayoutMode !== "IMPS" &&
        fundAccount.bankPayoutMode !== "NEFT" &&
        fundAccount.bankPayoutMode !== "RTGS"
      ) {
        throw new Error(
          `Bank account fund account requires an explicit payout mode: IMPS, NEFT, or RTGS.`,
        );
      }
      payoutMode = fundAccount.bankPayoutMode;
    } else {
      throw new Error(
        `Unsupported fund account type: ${fundAccount.accountType}.`,
      );
    }

    const payoutReference = `po_${randomBytes(12).toString("hex")}`;

    const [instruction] = await tx
      .insert(marketplacePayoutInstructions)
      .values({
        restaurantId: input.restaurantId,
        batchId: input.batchId,
        payoutReference,
        idempotencyKey: input.idempotencyKey,
        amountPaise: input.amountPaise,
        currency: "INR",
        destinationReference: input.destinationReference,
        provider: "razorpayx",
        status: "created",
        // Immutable beneficiary snapshot from the locked current fund-account row.
        payoutAccountReference: fundAccount.payoutAccountReference,
        destinationVersion: fundAccount.destinationVersion,
        destinationFingerprint: fundAccount.destinationFingerprint,
        destinationFingerprintKeyVersion: fundAccount.destinationFingerprintKeyVersion,
        destinationEncryptionKeyVersion: fundAccount.destinationEncryptionKeyVersion,
        providerContactId: fundAccount.providerContactId,
        providerFundAccountId: fundAccount.providerFundAccountId,
        providerAccountType: fundAccount.accountType,
        payoutMode,
        contactRowId: fundAccount.contactRowId,
        fundAccountRowId: fundAccount.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(marketplacePayoutEvents).values({
      payoutId: instruction.id,
      eventType: "PAYOUT_CREATED",
      previousStatus: null,
      newStatus: "created",
      source: "batch_dispatch",
      providerReference: null,
      actor: input.actor,
      reason: "Payout instruction created from approved batch",
      eventTimestamp: now,
      idempotencyKey: input.idempotencyKey,
      createdAt: now,
    });

    // Ledger: reserved -> processing (money is now in flight).
    await tx.insert(settlementLedgerEntries).values({
      restaurantId: input.restaurantId,
      entryType: "batch_process",
      debitAccount: "reserved",
      creditAccount: "processing",
      amountPaise: input.amountPaise,
      currency: "INR",
      referenceType: "payout",
      referenceId: payoutReference,
      balanceAfterPaise: null,
      description: `Payout ${payoutReference} initiated for batch ${input.batchId}`,
      idempotencyKey: `ledger:batch_process:${payoutReference}:${now.getTime()}`,
      createdBy: input.actor,
      sourceSystem: "marketplace",
      createdAt: now,
    });

    await tx.insert(financialAuditEvents).values({
      restaurantId: input.restaurantId,
      eventType: "PAYOUT_INSTRUCTION_CREATED",
      entityType: "payout_instruction",
      entityId: instruction.id.toString(),
      previousValues: {},
      newValues: {
        payoutReference,
        amountPaise: input.amountPaise,
        destinationReference: input.destinationReference,
        batchId: input.batchId,
      },
      actor: input.actor,
      reason: "Payout instruction created from approved batch",
      sourceSystem: "marketplace",
      createdAt: now,
    });

    return {
      payoutReference,
      idempotencyKey: input.idempotencyKey,
      status: "created",
    };
  });
}

/**
 * Initiate a real transfer to the payment provider (Razorpay payouts).
 * Creates/updates the instruction with provider_payout_id and status "processing".
 * Idempotent: same idempotencyKey returns the existing provider payout.
 */
export async function initiatePayoutTransfer(input: {
  payoutReference: string;
  restaurantId: number;
  amountPaise: number;
  destinationReference: string;
  idempotencyKey: string;
  actor: string;
}): Promise<DispatchResult> {
  const [instruction] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, input.payoutReference))
    .limit(1);
  if (!instruction) throw new Error(`Payout instruction ${input.payoutReference} not found.`);

  // Idempotency: if a provider payout id already exists, return it.
  if (instruction.providerPayoutId) {
    return {
      payoutReference: instruction.payoutReference,
      idempotencyKey: instruction.idempotencyKey,
      status: instruction.status,
    };
  }

  // Legacy Razorpay Payouts transfers are disabled pending RazorpayX
  // beneficiary-bound integration. New transfer attempts are rejected before
  // any provider HTTP request is made.
  throw new Error(
    "Legacy Razorpay Payouts transfers are disabled pending RazorpayX beneficiary-bound integration.",
  );
}

/**
 * Record a provider status update for a payout instruction. Append-only event.
 * When the provider confirms "paid", the batch transitions to PAID and ledger
 * moves processing -> paid. This is the ONLY confirmation that matters:
 * API request acceptance is not success.
 */
export async function recordPayoutStatus(input: {
  payoutReference: string;
  previousStatus: string | null;
  newStatus: string;
  source: string;
  providerReference?: string;
  bankUtr?: string | null;
  actor?: string;
  reason?: string;
  idempotencyKey?: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const [instruction] = await tx
      .select()
      .from(marketplacePayoutInstructions)
      .where(eq(marketplacePayoutInstructions.payoutReference, input.payoutReference))
      .limit(1)
      .for("update");

    if (!instruction) throw new Error("Payout instruction not found.");

    const now = new Date();
    const bankUtr = input.newStatus === "paid" && isBankUtr(input.bankUtr)
      ? input.bankUtr!.trim()
      : null;

    const [event] = await tx
      .insert(marketplacePayoutEvents)
      .values({
        payoutId: instruction.id,
        eventType: "PAYOUT_STATUS_CHANGED",
        previousStatus: input.previousStatus,
        newStatus: input.newStatus,
        source: input.source,
        providerReference: input.providerReference ?? null,
        actor: input.actor ?? null,
        reason: input.reason ?? null,
        eventTimestamp: now,
        idempotencyKey: input.idempotencyKey ?? null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: marketplacePayoutEvents.id });

    if (!event) return;

    const updates: Record<string, unknown> = {
      status: input.newStatus,
      updatedAt: now,
    };

    if (input.newStatus === "processing") updates.initiatedAt = now;
    if (input.newStatus === "paid") updates.completedAt = now;
    if (input.providerReference) updates.providerPayoutId = input.providerReference;
    if (bankUtr) updates.bankUtr = bankUtr;
    if (input.reason !== undefined) updates.failureReason = input.reason;

    await tx
      .update(marketplacePayoutInstructions)
      .set(updates)
      .where(eq(marketplacePayoutInstructions.id, instruction.id));

    if (input.newStatus === "paid") {
      await completePayout(
        tx,
        input.payoutReference,
        bankUtr,
        input.actor ?? "system",
      );
    }
  });
}

/**
 * Internal: finalize a paid payout. Moves ledger processing -> paid, updates
 * the batch to PAID so the Merchant feed mirrors it, and creates a
 * reconciliation record with UTR evidence.
 *
 * Idempotent on durable evidence, not on the instruction's status: a paid
 * instruction from an earlier partial write can still be completed by a later
 * provider confirmation without double-posting the ledger or reconciliation.
 */
async function completePayout(
  tx: DbTx,
  payoutReference: string,
  utr: string | null,
  actor: string,
): Promise<void> {
  const now = new Date();

  const [instruction] = await tx
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, payoutReference))
    .limit(1);
  if (!instruction) return;

  const bankUtr = utr && isBankUtr(utr) ? utr.trim() : null;
  let wroteSideEffect = false;

  if (bankUtr && bankUtr !== instruction.bankUtr) {
    await tx
      .update(marketplacePayoutInstructions)
      .set({ bankUtr, updatedAt: now })
      .where(eq(marketplacePayoutInstructions.id, instruction.id));
    wroteSideEffect = true;
  }

  // Ledger: processing -> paid. Stable idempotency key so a retry of this
  // function cannot insert a duplicate ledger row for the same payout.
  const ledgerIdempotencyKey = `ledger:batch_paid:${payoutReference}`;
  const [existingLedger] = await tx
    .select({ id: settlementLedgerEntries.id })
    .from(settlementLedgerEntries)
    .where(eq(settlementLedgerEntries.idempotencyKey, ledgerIdempotencyKey))
    .limit(1);
  if (!existingLedger) {
    await tx.insert(settlementLedgerEntries).values({
      restaurantId: instruction.restaurantId,
      entryType: "batch_paid",
      debitAccount: "processing",
      creditAccount: "paid",
      amountPaise: instruction.amountPaise,
      currency: instruction.currency,
      referenceType: "payout",
      referenceId: payoutReference,
      balanceAfterPaise: null,
      description: `Payout ${payoutReference} confirmed paid${bankUtr ? ` (UTR: ${bankUtr})` : ""}`,
      idempotencyKey: ledgerIdempotencyKey,
      createdBy: actor,
      sourceSystem: "marketplace",
      createdAt: now,
    });
    wroteSideEffect = true;
  }

  // Update batch status to PAID if linked so Merchant sees the same payout state.
  if (instruction.batchId) {
    const [batch] = await tx
      .select()
      .from(merchantPayoutBatches)
      .where(eq(merchantPayoutBatches.id, instruction.batchId))
      .limit(1);
    if (batch && !isTerminalBatchStatus(batch.status as any)) {
      await tx
        .update(merchantPayoutBatches)
        .set({ status: "PAID", paidAt: now, updatedAt: now })
        .where(eq(merchantPayoutBatches.id, batch.id));

      await tx.insert(merchantPayoutEvents).values({
        restaurantId: instruction.restaurantId,
        batchId: batch.id,
        eventType: "BATCH_PAID",
        detail: { reference: batch.reference, payoutReference, utr: bankUtr },
        createdAt: now,
      });
      wroteSideEffect = true;
    }
  }

  // Reconciliation record: expected vs actual amount, with bank UTR evidence.
  // Resolve any active row first to honour payout_reconciliation_batch_open_idx.
  if (instruction.batchId) {
    const [existingRecon] = await tx
      .select({ id: payoutReconciliation.id })
      .from(payoutReconciliation)
      .where(and(
        eq(payoutReconciliation.batchId, instruction.batchId),
        eq(payoutReconciliation.restaurantId, instruction.restaurantId),
        eq(payoutReconciliation.status, "matched"),
      ))
      .limit(1);
    if (!existingRecon) {
      const hasUtr = isBankUtr(bankUtr ?? instruction.bankUtr);
      await tx
        .update(payoutReconciliation)
        .set({ status: "resolved", resolvedAt: now, resolvedBy: actor })
        .where(and(
          eq(payoutReconciliation.batchId, instruction.batchId),
          eq(payoutReconciliation.restaurantId, instruction.restaurantId),
          inArray(payoutReconciliation.status, ["open", "matched", "exception"]),
        ));
      await tx.insert(payoutReconciliation).values({
        restaurantId: instruction.restaurantId,
        batchId: instruction.batchId,
        payoutInstructionId: instruction.id,
        reconciliationDate: now.toISOString().slice(0, 10),
        expectedAmountPaise: instruction.amountPaise,
        actualAmountPaise: instruction.amountPaise,
        variancePaise: 0,
        status: hasUtr ? "matched" : "open",
        exceptionKind: hasUtr ? null : "missing_utr",
        exceptionDetail: hasUtr ? null : "Provider confirmed payment but no bank UTR is recorded.",
        resolvedAt: hasUtr ? now : null,
        resolvedBy: hasUtr ? actor : null,
        createdAt: now,
        updatedAt: now,
      });
      wroteSideEffect = true;
    }
  }

  if (wroteSideEffect) {
    await tx.insert(financialAuditEvents).values({
      restaurantId: instruction.restaurantId,
      eventType: "PAYOUT_CONFIRMED_PAID",
      entityType: "payout_instruction",
      entityId: instruction.id.toString(),
      previousValues: { status: instruction.status },
      newValues: { status: "paid", bankUtr },
      actor,
      reason: "Provider confirmed payout payment; UTR recorded",
      sourceSystem: "marketplace",
      createdAt: now,
    });
  }
}

/**
 * Reverse a previously paid payout. Creates a reversal event and marks the
 * instruction as reversed. The restaurant's entitlement is not reduced.
 */
export async function reversePayout(input: {
  payoutReference: string;
  reversalReference: string;
  actor: string;
  reason: string;
}): Promise<void> {
  const [instruction] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, input.payoutReference))
    .limit(1);
  if (!instruction) throw new Error("Payout instruction not found.");
  if (instruction.status !== "paid") throw new Error("Only paid payouts can be reversed.");

  const now = new Date();
  await db
    .update(marketplacePayoutInstructions)
    .set({
      status: "reversed",
      reversalReference: input.reversalReference,
      updatedAt: now,
    })
    .where(eq(marketplacePayoutInstructions.id, instruction.id));

  await db.insert(marketplacePayoutEvents).values({
    payoutId: instruction.id,
    eventType: "PAYOUT_REVERSED",
    previousStatus: "paid",
    newStatus: "reversed",
    source: "reversal",
    providerReference: null,
    actor: input.actor,
    reason: input.reason,
    eventTimestamp: now,
    idempotencyKey: null,
    createdAt: now,
  });
}

/**
 * Retry a failed payout transfer. Idempotent: same idempotencyKey returns
 * existing instruction. Only FAILED instructions can be retried.
 */
export async function retryPayout(input: {
  payoutReference: string;
  restaurantId: number;
  amountPaise: number;
  idempotencyKey: string;
  actor: string;
}): Promise<DispatchResult> {
  const [instruction] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, input.payoutReference))
    .limit(1);
  if (!instruction) throw new Error(`Payout instruction ${input.payoutReference} not found.`);
  if (instruction.restaurantId !== input.restaurantId) throw new Error("Payout instruction restaurant mismatch.");
  if (instruction.amountPaise !== input.amountPaise) throw new Error("Payout instruction amount mismatch.");
  if (!instruction.destinationReference) throw new Error("Payout instruction has no saved destination reference.");
  if (instruction.status !== "failed") {
    throw new Error(`Only failed payouts can be retried (current: ${instruction.status}).`);
  }

  return initiatePayoutTransfer({
    payoutReference: input.payoutReference,
    restaurantId: input.restaurantId,
    amountPaise: input.amountPaise,
    destinationReference: instruction.destinationReference,
    idempotencyKey: input.idempotencyKey,
    actor: input.actor,
  });
}
