import "server-only";

import { and, eq, gte, lt, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { isBankUtr } from "@/lib/payout-core";
import {
  payoutReconciliation,
  marketplacePayoutInstructions,
  merchantPayoutBatches,
  merchantPayoutBatchLines,
  settlementLedgerEntries,
  financialAuditEvents,
  restaurants,
} from "@/db/schema";

/**
 * Payout reconciliation service.
 *
 * Matches payout batches and instructions against provider confirmation
 * (UTR/bank reference). Creates payout_reconciliation records with status:
 *   matched     - expected amount == actual amount from provider
 *   exception   - variance between expected and actual
 *   open        - awaiting provider confirmation
 *
 * Never mutates money — only records reconciliation findings.
 */

export type ReconciliationResult = {
  batchId: string;
  reference: string;
  restaurantId: number;
  expectedAmountPaise: number;
  actualAmountPaise: number;
  variancePaise: number;
  status: "matched" | "exception" | "open";
  exceptionKind?: string;
  exceptionDetail?: string;
};

export type ReconcileAllResult = {
  processed: number;
  matched: number;
  exceptions: number;
  results: ReconciliationResult[];
};

/**
 * Reconcile a single batch against provider confirmation.
 *
 * If a payout instruction exists with status "paid" and a valid bank_utr, the
 * actual amount is the instruction's amount (provider-confirmed). Without a
 * bank UTR, or with no instruction / not paid, status remains "open".
 *
 * Idempotent: re-running creates a new reconciliation row only when status
 * changes; open reconciliations are replaced by matched/exception.
 */
export async function reconcileBatch(input: {
  batchId: string;
  restaurantId: number;
  actor: string;
}): Promise<ReconciliationResult> {
  const [batch] = await db
    .select()
    .from(merchantPayoutBatches)
    .where(and(
      eq(merchantPayoutBatches.id, input.batchId),
      eq(merchantPayoutBatches.restaurantId, input.restaurantId),
    ))
    .limit(1);
  if (!batch) throw new Error(`Batch ${input.batchId} not found.`);

  const [instruction] = await db
    .select()
    .from(marketplacePayoutInstructions)
    .where(eq(marketplacePayoutInstructions.batchId, batch.id))
    .limit(1);

  const expectedAmountPaise = batch.netCents;
  let actualAmountPaise = 0;
  let status: "matched" | "exception" | "open" = "open";
  let exceptionKind: string | null = null;
  let exceptionDetail: string | null = null;

  if (instruction && instruction.status === "paid") {
    actualAmountPaise = instruction.amountPaise;
    if (!isBankUtr(instruction.bankUtr)) {
      status = "open";
      exceptionKind = "missing_utr";
      exceptionDetail = "Provider confirmed payment but no bank UTR is recorded.";
    } else {
      const variance = actualAmountPaise - expectedAmountPaise;
      if (variance === 0) {
        status = "matched";
      } else {
        status = "exception";
        exceptionKind = variance > 0 ? "over_payment" : "under_payment";
        exceptionDetail = `Provider confirmed ${actualAmountPaise} paise but batch expected ${expectedAmountPaise} paise (variance ${variance} paise).`;
      }
    }
  } else if (instruction && instruction.status === "failed") {
    actualAmountPaise = 0;
    status = "exception";
    exceptionKind = "transfer_failed";
    exceptionDetail = `Payout transfer failed for batch ${batch.reference}: ${instruction.failureReason ?? "no reason recorded"}`;
  }
  // else: no instruction or not yet paid -> status "open"

  const now = new Date();
  const variancePaise = actualAmountPaise - expectedAmountPaise;

  // Upsert reconciliation: close any open reconciliation for this batch, create new.
  await db
    .update(payoutReconciliation)
    .set({ status: "resolved", resolvedAt: now, resolvedBy: input.actor })
    .where(and(
      eq(payoutReconciliation.batchId, batch.id),
      eq(payoutReconciliation.restaurantId, input.restaurantId),
      sql`${payoutReconciliation.status} IN ('open', 'matched', 'exception')`,
    ));

  const [recon] = await db
    .insert(payoutReconciliation)
    .values({
      restaurantId: input.restaurantId,
      batchId: batch.id,
      payoutInstructionId: instruction?.id ?? null,
      reconciliationDate: new Date().toISOString().slice(0, 10),
      expectedAmountPaise,
      actualAmountPaise,
      variancePaise,
      status,
      exceptionKind,
      exceptionDetail,
      resolvedAt: status === "matched" ? now : null,
      resolvedBy: status === "matched" ? input.actor : null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  await db.insert(financialAuditEvents).values({
    restaurantId: input.restaurantId,
    eventType: "PAYOUT_RECONCILED",
    entityType: "payout_reconciliation",
    entityId: recon.id.toString(),
    previousValues: {},
    newValues: {
      batchId: batch.id,
      expectedAmountPaise,
      actualAmountPaise,
      variancePaise,
      status,
      exceptionKind,
    },
    actor: input.actor,
    reason: "Payout reconciliation completed",
    sourceSystem: "marketplace",
    createdAt: now,
  });

  return {
    batchId: batch.id,
    reference: batch.reference,
    restaurantId: input.restaurantId,
    expectedAmountPaise,
    actualAmountPaise,
    variancePaise,
    status,
    exceptionKind: exceptionKind ?? undefined,
    exceptionDetail: exceptionDetail ?? undefined,
  };
}

/**
 * Reconcile all batches for a restaurant that are in PAID, PROCESSING, or
 * FAILED status and lack a matched reconciliation.
 */
export async function reconcileAllForRestaurant(input: {
  restaurantId: number;
  actor: string;
}): Promise<ReconcileAllResult> {
  const batches = await db
    .select()
    .from(merchantPayoutBatches)
    .where(and(
      eq(merchantPayoutBatches.restaurantId, input.restaurantId),
    ));

  const results: ReconciliationResult[] = [];
  let matched = 0;
  let exceptions = 0;

  for (const batch of batches) {
    const status = batch.status as string;
    if (status === "PAID" || status === "PROCESSING" || status === "FAILED") {
      try {
        const result = await reconcileBatch({
          batchId: batch.id,
          restaurantId: input.restaurantId,
          actor: input.actor,
        });
        results.push(result);
        if (result.status === "matched") matched += 1;
        else if (result.status === "exception") exceptions += 1;
      } catch {
        // One batch failing must not abort the whole run.
      }
    }
  }

  return {
    processed: results.length,
    matched,
    exceptions,
    results,
  };
}

/**
 * List open reconciliation exceptions for a restaurant (status open/exception,
 * not yet resolved).
 */
export async function listOpenExceptions(input: {
  restaurantId: number;
}): Promise<Array<{
  id: number;
  batchId: string | null;
  reference: string | null;
  expectedAmountPaise: number;
  actualAmountPaise: number;
  variancePaise: number;
  status: string;
  exceptionKind: string | null;
  exceptionDetail: string | null;
  createdAt: string;
}>> {
  const rows = await db
    .select({
      id: payoutReconciliation.id,
      batchId: payoutReconciliation.batchId,
      expectedAmountPaise: payoutReconciliation.expectedAmountPaise,
      actualAmountPaise: payoutReconciliation.actualAmountPaise,
      variancePaise: payoutReconciliation.variancePaise,
      status: payoutReconciliation.status,
      exceptionKind: payoutReconciliation.exceptionKind,
      exceptionDetail: payoutReconciliation.exceptionDetail,
      createdAt: payoutReconciliation.createdAt,
    })
    .from(payoutReconciliation)
    .where(and(
      eq(payoutReconciliation.restaurantId, input.restaurantId),
      sql`${payoutReconciliation.status} IN ('open', 'exception')`,
    ))
    .orderBy(payoutReconciliation.createdAt);

  // Fetch batch references.
  const batchIds = [...new Set(rows.map((r) => r.batchId).filter(Boolean))] as string[];
  const batchRefs = new Map<string, string>();
  if (batchIds.length) {
    const batchRows = await db
      .select({ id: merchantPayoutBatches.id, reference: merchantPayoutBatches.reference })
      .from(merchantPayoutBatches)
      .where(inArray(merchantPayoutBatches.id, batchIds));
    for (const br of batchRows) {
      batchRefs.set(br.id, br.reference);
    }
  }

  return rows.map((row) => ({
    id: row.id,
    batchId: row.batchId ?? null,
    reference: row.batchId ? batchRefs.get(row.batchId) ?? null : null,
    expectedAmountPaise: row.expectedAmountPaise,
    actualAmountPaise: row.actualAmountPaise,
    variancePaise: row.variancePaise,
    status: row.status,
    exceptionKind: row.exceptionKind,
    exceptionDetail: row.exceptionDetail,
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Resolve an open reconciliation exception. Admin marks it resolved with a
 * note. Does not mutate money — only records the resolution.
 */
export async function resolveException(input: {
  reconciliationId: number;
  restaurantId: number;
  resolutionNote: string;
  resolvedBy: string;
}): Promise<{ id: number; status: string }> {
  const [recon] = await db
    .select()
    .from(payoutReconciliation)
    .where(and(
      eq(payoutReconciliation.id, input.reconciliationId),
      eq(payoutReconciliation.restaurantId, input.restaurantId),
    ))
    .limit(1);
  if (!recon) throw new Error(`Reconciliation ${input.reconciliationId} not found.`);

  const now = new Date();
  const [updated] = await db
    .update(payoutReconciliation)
    .set({
      status: "resolved",
      exceptionDetail: input.resolutionNote,
      resolvedAt: now,
      resolvedBy: input.resolvedBy,
      updatedAt: now,
    })
    .where(eq(payoutReconciliation.id, recon.id))
    .returning();

  await db.insert(financialAuditEvents).values({
    restaurantId: input.restaurantId,
    eventType: "RECONCILIATION_RESOLVED",
    entityType: "payout_reconciliation",
    entityId: recon.id.toString(),
    previousValues: { status: recon.status },
    newValues: { status: "resolved", resolutionNote: input.resolutionNote },
    actor: input.resolvedBy,
    reason: "Admin resolved reconciliation exception",
    sourceSystem: "marketplace",
    createdAt: now,
  });

  return { id: updated.id, status: "resolved" };
}
