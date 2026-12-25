import "server-only";

import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  financialAuditEvents,
  merchantPayoutRequestEvents,
  merchantPayoutRequests,
  restaurants,
  settlementLedgerEntries,
  type MerchantPayoutRequestRow,
} from "@/db/schema";
import {
  createMerchantPayoutRequest as createRequestCore,
  listMerchantPayoutRequests as listRequestsCore,
  transitionMerchantPayoutRequest as transitionRequestCore,
  type AuditEventInput,
  type CreatePayoutRequestInput,
  type LedgerMovementInput,
  type NewPayoutRequestRecord,
  type PayoutRequestDto,
  type PayoutRequestRecord,
  type PayoutRequestRepository,
  type PayoutRequestResult,
  type PayoutRequestStatus,
  type PayoutRequestStatusPatch,
  type PayoutRequestTx,
  type RequestEventInput,
  type TransitionPayoutRequestInput,
} from "@/lib/merchant-payout-requests-core";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function toRecord(row: MerchantPayoutRequestRow): PayoutRequestRecord {
  return { ...row, status: row.status as PayoutRequestStatus };
}

/** Every read and write for a payout request runs on the same transaction. */
export function createDrizzlePayoutRequestTx(tx: DbTx): PayoutRequestTx {
  return {
    lockRestaurant: async (restaurantId) => {
      // Matches generateBatchForRestaurant: serialize with scheduled generation.
      const rows = await tx
        .select({ id: restaurants.id })
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1)
        .for("update");
      return rows.length === 1;
    },

    sumAvailable: async (restaurantId) => {
      const [{ credits }] = await tx
        .select({ credits: sql<string>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::numeric` })
        .from(settlementLedgerEntries)
        .where(and(
          eq(settlementLedgerEntries.restaurantId, restaurantId),
          eq(settlementLedgerEntries.creditAccount, "available"),
        ));
      const [{ debits }] = await tx
        .select({ debits: sql<string>`coalesce(sum(${settlementLedgerEntries.amountPaise}), 0)::numeric` })
        .from(settlementLedgerEntries)
        .where(and(
          eq(settlementLedgerEntries.restaurantId, restaurantId),
          eq(settlementLedgerEntries.debitAccount, "available"),
        ));
      return { credits, debits };
    },

    findRequestByIdempotencyKey: async (restaurantId, idempotencyKey) => {
      const [row] = await tx
        .select()
        .from(merchantPayoutRequests)
        .where(and(
          eq(merchantPayoutRequests.restaurantId, restaurantId),
          eq(merchantPayoutRequests.idempotencyKey, idempotencyKey),
        ))
        .limit(1);
      return row ? toRecord(row) : null;
    },

    findRequestById: async (requestId) => {
      const [row] = await tx
        .select()
        .from(merchantPayoutRequests)
        .where(eq(merchantPayoutRequests.id, requestId))
        .limit(1);
      return row ? toRecord(row) : null;
    },

    lockRequest: async (requestId, restaurantId) => {
      const [row] = await tx
        .select()
        .from(merchantPayoutRequests)
        .where(and(
          eq(merchantPayoutRequests.id, requestId),
          eq(merchantPayoutRequests.restaurantId, restaurantId),
        ))
        .limit(1)
        .for("update");
      return row ? toRecord(row) : null;
    },

    insertRequest: async (input: NewPayoutRequestRecord) => {
      const [row] = await tx.insert(merchantPayoutRequests).values(input).returning();
      return toRecord(row);
    },

    updateRequestStatus: async (
      requestId,
      restaurantId,
      currentStatus,
      patch: PayoutRequestStatusPatch,
    ) => {
      const [row] = await tx
        .update(merchantPayoutRequests)
        .set(patch)
        .where(and(
          eq(merchantPayoutRequests.id, requestId),
          eq(merchantPayoutRequests.restaurantId, restaurantId),
          eq(merchantPayoutRequests.status, currentStatus),
        ))
        .returning();
      return row ? toRecord(row) : null;
    },

    insertLedgerMovement: async (input: LedgerMovementInput) => {
      await tx.insert(settlementLedgerEntries).values(input);
    },

    insertRequestEvent: async (input: RequestEventInput) => {
      await tx.insert(merchantPayoutRequestEvents).values(input);
    },

    insertAuditEvent: async (input: AuditEventInput) => {
      await tx.insert(financialAuditEvents).values(input);
    },
  };
}

export const merchantPayoutRequestRepo: PayoutRequestRepository = {
  transaction: <T>(fn: (tx: PayoutRequestTx) => Promise<T>): Promise<T> =>
    db.transaction((tx) => fn(createDrizzlePayoutRequestTx(tx))),
  listRequests: async (restaurantId, limit, status) => {
    const rows = await db
      .select()
      .from(merchantPayoutRequests)
      .where(and(
        restaurantId === null ? undefined : eq(merchantPayoutRequests.restaurantId, restaurantId),
        status ? eq(merchantPayoutRequests.status, status) : undefined,
      ))
      .orderBy(desc(merchantPayoutRequests.createdAt))
      .limit(limit);
    return rows.map(toRecord);
  },
};

export function createMerchantPayoutRequest(input: CreatePayoutRequestInput): Promise<PayoutRequestResult> {
  return createRequestCore(merchantPayoutRequestRepo, input);
}

export function transitionMerchantPayoutRequest(input: TransitionPayoutRequestInput): Promise<PayoutRequestResult> {
  return transitionRequestCore(merchantPayoutRequestRepo, input);
}

export function approveMerchantPayoutRequest(
  input: Omit<TransitionPayoutRequestInput, "action">,
): Promise<PayoutRequestResult> {
  return transitionMerchantPayoutRequest({ ...input, action: "APPROVE" });
}

export function rejectMerchantPayoutRequest(
  input: Omit<TransitionPayoutRequestInput, "action">,
): Promise<PayoutRequestResult> {
  return transitionMerchantPayoutRequest({ ...input, action: "REJECT" });
}

export function markMerchantPayoutRequestProcessing(
  input: Omit<TransitionPayoutRequestInput, "action">,
): Promise<PayoutRequestResult> {
  return transitionMerchantPayoutRequest({ ...input, action: "PROCESS" });
}

export function markMerchantPayoutRequestPaid(
  input: Omit<TransitionPayoutRequestInput, "action">,
): Promise<PayoutRequestResult> {
  return transitionMerchantPayoutRequest({ ...input, action: "PAY" });
}

export function listMerchantPayoutRequests(
  restaurantId: number | null,
  limit?: unknown,
  status?: unknown,
): Promise<PayoutRequestDto[]> {
  return listRequestsCore(merchantPayoutRequestRepo, restaurantId, limit, status);
}
