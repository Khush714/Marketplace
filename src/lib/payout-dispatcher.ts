import "server-only";

import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { merchantPayoutBatches, merchantPayoutBatchLines, marketplacePayoutInstructions, marketplacePayoutEvents } from "@/db/schema";
import { eq, and } from "drizzle-orm";

export type DispatchResult = {
  payoutReference: string;
  idempotencyKey: string;
  status: string;
};

/**
 * Submit an authorized payout instruction for an approved batch.
 * This does not invoke a real transfer provider — it creates the instruction
 * row and an append-only event. A future phase wires the authorized transfer
 * infrastructure behind a feature flag.
 */
export async function dispatchPayout(input: {
  batchId: string;
  restaurantId: number;
  amountPaise: number;
  destinationReference: string;
  idempotencyKey: string;
  actor: string;
}): Promise<DispatchResult> {
  const payoutReference = `po_${randomBytes(12).toString("hex")}`;
  const now = new Date();

  const [instruction] = await db
    .insert(marketplacePayoutInstructions)
    .values({
      restaurantId: input.restaurantId,
      batchId: input.batchId as unknown as number,
      payoutReference,
      idempotencyKey: input.idempotencyKey,
      amountPaise: input.amountPaise,
      currency: "INR",
      destinationReference: input.destinationReference,
      status: "created",
      createdAt: now,
      updatedAt: now,
    } as any)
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

  return {
    payoutReference,
    idempotencyKey: input.idempotencyKey,
    status: "created",
  };
}

/**
 * Record a provider status update for a payout instruction. Append-only event.
 */
export async function recordPayoutStatus(input: {
  payoutReference: string;
  previousStatus: string | null;
  newStatus: string;
  source: string;
  providerReference?: string;
  actor?: string;
  reason?: string;
  idempotencyKey?: string;
}): Promise<void> {
  const [instruction] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.payoutReference, input.payoutReference))
    .limit(1);
  if (!instruction) throw new Error("Payout instruction not found.");

  const now = new Date();
  const updates: Record<string, unknown> = { status: input.newStatus, updatedAt: now };

  if (input.newStatus === "processing") updates.initiatedAt = now;
  if (input.newStatus === "paid") updates.completedAt = now;
  if (input.providerReference) updates.providerPayoutId = input.providerReference;
  if (input.reason !== undefined) updates.failureReason = input.reason;

  await db
    .update(marketplacePayoutInstructions)
    .set(updates)
    .where(eq(marketplacePayoutInstructions.id, instruction.id));

  await db.insert(marketplacePayoutEvents).values({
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
  });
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
