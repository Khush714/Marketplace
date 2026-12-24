import "server-only";

import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { verifyRazorpayWebhookSignature } from "@/lib/payout-webhook";
import {
  merchantPayoutBatches,
  merchantPayoutBatchLines,
  merchantPayoutEvents,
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

  const payoutReference = `po_${randomBytes(12).toString("hex")}`;
  const now = new Date();

  const [instruction] = await db
    .insert(marketplacePayoutInstructions)
    .values({
      restaurantId: input.restaurantId,
      batchId: input.batchId,
      payoutReference,
      idempotencyKey: input.idempotencyKey,
      amountPaise: input.amountPaise,
      currency: "INR",
      destinationReference: input.destinationReference,
      status: "created",
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await db.insert(marketplacePayoutEvents).values({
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
  await db.insert(settlementLedgerEntries).values({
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

  await db.insert(financialAuditEvents).values({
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
  const creds = razorpayCreds();
  const now = new Date();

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

  let providerPayoutId: string | null = null;
  let providerStatus = "created";

  if (creds) {
    // Razorpay payouts: fund a transfer to a beneficiary. The destinationReference
    // is expected to be a registered Razorpay beneficiary id or UPI handle.
    try {
      const res = await fetch(`${RAZORPAY_API}/payouts`, {
        method: "POST",
        headers: {
          Authorization: razorpayAuth(creds.keyId, creds.keySecret),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          account_number: null, // destinationReference carries the beneficiary
          amount: input.amountPaise, // paise
          currency: "INR",
          mode: "UPI", // payout mode; destinationReference holds the UPI/VPA
          purpose: "payout",
          reference: input.idempotencyKey,
          narration: `Savour payout ${input.payoutReference}`,
          utp: null,
          vpa: input.destinationReference.includes("@") ? input.destinationReference : undefined,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          id?: string; status?: string; utr?: string;
        };
        providerPayoutId = typeof data.id === "string" && data.id ? data.id : null;
        providerStatus = typeof data.status === "string" ? data.status : "processing";
        // Razorpay payout response may include a bank UTR directly. The provider payout
        // id is never a bank UTR; recordPayoutStatus finalizes the paid path idempotently.
        const bankUtr = typeof data.utr === "string" && isBankUtr(data.utr) ? data.utr.trim() : null;
        if (bankUtr) {
          if (providerPayoutId) {
            await db
              .update(marketplacePayoutInstructions)
              .set({ providerPayoutId, updatedAt: now })
              .where(eq(marketplacePayoutInstructions.id, instruction.id));
          }
          await recordPayoutStatus({
            payoutReference: input.payoutReference,
            previousStatus: instruction.status,
            newStatus: "paid",
            source: "provider_response",
            providerReference: providerPayoutId ?? undefined,
            bankUtr,
            actor: input.actor,
            reason: "UTR returned in provider payout response",
            idempotencyKey: `${input.idempotencyKey}:provider_paid`,
          });
          return {
            payoutReference: instruction.payoutReference,
            idempotencyKey: instruction.idempotencyKey,
            status: "paid",
          };
        }
      }
    } catch {
      // Provider unreachable — leave instruction in "created"; reconciliation surfaces it.
    }
  }

  // No provider configured or provider call failed: record intent only.
  const updates: Record<string, unknown> = {
    status: providerStatus,
    updatedAt: now,
  };
  if (providerPayoutId) updates.providerPayoutId = providerPayoutId;
  if (providerStatus === "processing") updates.initiatedAt = now;

  await db
    .update(marketplacePayoutInstructions)
    .set(updates)
    .where(eq(marketplacePayoutInstructions.id, instruction.id));

  await db.insert(marketplacePayoutEvents).values({
    payoutId: instruction.id,
    eventType: "PAYOUT_TRANSFER_INITIATED",
    previousStatus: instruction.status,
    newStatus: providerStatus,
    source: creds ? "provider_api" : "intent_only",
    providerReference: providerPayoutId ?? null,
    actor: input.actor,
    reason: creds
      ? "Transfer initiated with Razorpay payouts API"
      : "Razorpay not configured; intent recorded only",
    idempotencyKey: input.idempotencyKey,
    eventTimestamp: now,
    createdAt: now,
  });

  await db.insert(financialAuditEvents).values({
    restaurantId: input.restaurantId,
    eventType: "PAYOUT_TRANSFER_INITIATED",
    entityType: "payout_instruction",
    entityId: instruction.id.toString(),
    previousValues: { status: instruction.status },
    newValues: { status: providerStatus, providerPayoutId },
    actor: input.actor,
    reason: "Transfer initiated for payout instruction",
    sourceSystem: "marketplace",
    createdAt: now,
  });

  return {
    payoutReference: instruction.payoutReference,
    idempotencyKey: instruction.idempotencyKey,
    status: providerStatus,
  };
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
  if (instruction.status !== "failed") {
    throw new Error(`Only failed payouts can be retried (current: ${instruction.status}).`);
  }

  return initiatePayoutTransfer({
    payoutReference: input.payoutReference,
    restaurantId: input.restaurantId,
    amountPaise: input.amountPaise,
    destinationReference: input.destinationReference,
    idempotencyKey: input.idempotencyKey,
    actor: input.actor,
  });
}
