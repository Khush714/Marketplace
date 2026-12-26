import { and, asc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  settlementRecordDrainBlocked,
  settlementRecordDrainCursors,
  type SettlementRecordDrainBlockedRow,
  type SettlementRecordDrainCursorRow,
} from "@/db/schema";
import type {
  BlockedPaymentRecord,
  CursorState,
  DrainClaim,
  DrainLane,
  DrainStore,
} from "@/lib/settlement-record-pagination-core";

export type DbClient = NodePgDatabase<Record<string, never>>;

function toCursorState(row: SettlementRecordDrainCursorRow): CursorState {
  return {
    id: row.id,
    restaurantId: row.restaurantId,
    lane: row.lane,
    windowFrom: row.windowFrom,
    windowTo: row.windowTo,
    cursor: row.cursorCapturedAt && row.cursorPaymentId
      ? { capturedAtMs: row.cursorCapturedAt.getTime(), paymentId: row.cursorPaymentId }
      : null,
    pageNumber: row.pageNumber,
    processedCount: row.processedCount,
    leaseOwner: row.leaseOwner,
    leaseUntil: row.leaseUntil,
    updatedAt: row.updatedAt,
  };
}

function toBlockedRecord(row: SettlementRecordDrainBlockedRow): BlockedPaymentRecord {
  return {
    lane: row.lane,
    restaurantId: row.restaurantId,
    paymentId: row.paymentId,
    reason: row.reason,
    attempts: row.attempts,
    lastCheckedAt: row.lastCheckedAt,
    retryAfter: row.retryAfter,
  };
}

/**
 * Creates a lease-guarded continuation store for settlement drain lanes using
 * the provided Drizzle database instance. All claims and completions are
 * single-statement compare-and-set operations so overlapping cron invocations
 * cannot both advance the same cursor.
 */
export function createSettlementRecordDrainStore(db: DbClient): DrainStore {
  return {
    async readLane(lane: DrainLane): Promise<CursorState | null> {
      const [row] = await db
        .select()
        .from(settlementRecordDrainCursors)
        .where(and(
          eq(settlementRecordDrainCursors.restaurantId, lane.restaurantId),
          eq(settlementRecordDrainCursors.lane, lane.lane),
        ))
        .limit(1);
      return row ? toCursorState(row) : null;
    },

    async claimLane(
      lane: DrainLane,
      owner: string,
      claim: DrainClaim,
      leaseMs: number,
      now: Date,
    ): Promise<CursorState | null> {
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const openLease = or(
        isNull(settlementRecordDrainCursors.leaseUntil),
        lte(settlementRecordDrainCursors.leaseUntil, now),
      );
      if (claim.kind === "start") {
        // A fresh-lane dry-run continuation may initialize the lane only when no
        // cursor row exists; ON CONFLICT DO NOTHING prevents overlapping claims.
        const [claimed] = await db
          .insert(settlementRecordDrainCursors)
          .values({
            restaurantId: lane.restaurantId,
            lane: lane.lane,
            windowFrom: claim.from,
            windowTo: claim.to,
            leaseOwner: owner,
            leaseUntil,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: [settlementRecordDrainCursors.restaurantId, settlementRecordDrainCursors.lane] })
          .returning();
        return claimed ? toCursorState(claimed) : null;
      }
      if (claim.kind === "cursor") {
        // A continuation token may only be claimed if the durable cursor still
        // matches the position the token was minted at.
        const [claimed] = await db
          .update(settlementRecordDrainCursors)
          .set({ leaseOwner: owner, leaseUntil, updatedAt: now })
          .where(and(
            eq(settlementRecordDrainCursors.restaurantId, lane.restaurantId),
            eq(settlementRecordDrainCursors.lane, lane.lane),
            openLease,
            eq(settlementRecordDrainCursors.cursorCapturedAt, new Date(claim.cursor.capturedAtMs)),
            eq(settlementRecordDrainCursors.cursorPaymentId, claim.cursor.paymentId),
            eq(settlementRecordDrainCursors.windowFrom, claim.from),
            eq(settlementRecordDrainCursors.windowTo, claim.to),
          ))
          .returning();
        return claimed ? toCursorState(claimed) : null;
      }

      const [claimed] = await db
        .insert(settlementRecordDrainCursors)
        .values({
          restaurantId: lane.restaurantId,
          lane: lane.lane,
          windowFrom: now,
          windowTo: now,
          leaseOwner: owner,
          leaseUntil,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [settlementRecordDrainCursors.restaurantId, settlementRecordDrainCursors.lane],
          set: { leaseOwner: owner, leaseUntil, updatedAt: now },
          setWhere: or(openLease, eq(settlementRecordDrainCursors.leaseOwner, owner)),
        })
        .returning();
      return claimed ? toCursorState(claimed) : null;
    },

    async completeLane(input): Promise<boolean> {
      const [row] = await db
        .update(settlementRecordDrainCursors)
        .set({
          windowFrom: input.windowFrom,
          windowTo: input.windowTo,
          // The window-start sentinel (paymentId 0) is stored as (NULL, NULL);
          // the CHECK constraint only permits a timestamp with a positive payment id.
          cursorCapturedAt: input.cursor.paymentId === 0 ? null : new Date(input.cursor.capturedAtMs),
          cursorPaymentId: input.cursor.paymentId === 0 ? null : input.cursor.paymentId,
          pageNumber: input.pageNumber,
          processedCount: input.processedCount,
          leaseOwner: null,
          leaseUntil: null,
          updatedAt: input.now,
        })
        .where(and(
          eq(settlementRecordDrainCursors.id, input.state.id),
          eq(settlementRecordDrainCursors.leaseOwner, input.owner),
          gt(settlementRecordDrainCursors.leaseUntil, input.now),
        ))
        .returning({ id: settlementRecordDrainCursors.id });
      return Boolean(row);
    },

    async releaseLane(state: CursorState, owner: string): Promise<void> {
      await db
        .update(settlementRecordDrainCursors)
        .set({ leaseOwner: null, leaseUntil: null, updatedAt: new Date() })
        .where(and(
          eq(settlementRecordDrainCursors.id, state.id),
          eq(settlementRecordDrainCursors.leaseOwner, owner),
        ));
    },

    async renewLane(state: CursorState, owner: string, leaseMs: number, now: Date): Promise<boolean> {
      // Renew the lease only if the row exists, is owned by the same caller, and
      // the existing lease is still strictly unexpired. Sets the new expiry to
      // now + leaseMs and refreshes updatedAt. Never revives an expired lease.
      const leaseUntil = new Date(now.getTime() + leaseMs);
      const [row] = await db
        .update(settlementRecordDrainCursors)
        .set({ leaseUntil, updatedAt: now })
        .where(and(
          eq(settlementRecordDrainCursors.id, state.id),
          eq(settlementRecordDrainCursors.leaseOwner, owner),
          gt(settlementRecordDrainCursors.leaseUntil, now),
        ))
        .returning({ id: settlementRecordDrainCursors.id });
      return Boolean(row);
    },

    async listDueBlocked(lane: string, restaurantId: number, limit: number, now: Date): Promise<BlockedPaymentRecord[]> {
      const rows = await db
        .select()
        .from(settlementRecordDrainBlocked)
        .where(and(
          eq(settlementRecordDrainBlocked.lane, lane),
          eq(settlementRecordDrainBlocked.restaurantId, restaurantId),
          lte(settlementRecordDrainBlocked.retryAfter, now),
        ))
        .orderBy(asc(settlementRecordDrainBlocked.retryAfter), asc(settlementRecordDrainBlocked.paymentId))
        .limit(limit);
      return rows.map(toBlockedRecord);
    },

    async upsertBlocked(record: BlockedPaymentRecord): Promise<void> {
      await db
        .insert(settlementRecordDrainBlocked)
        .values({
          lane: record.lane,
          restaurantId: record.restaurantId,
          paymentId: record.paymentId,
          reason: record.reason,
          attempts: record.attempts,
          lastCheckedAt: record.lastCheckedAt,
          retryAfter: record.retryAfter,
          createdAt: record.lastCheckedAt,
          updatedAt: record.lastCheckedAt,
        })
        .onConflictDoUpdate({
          target: [settlementRecordDrainBlocked.lane, settlementRecordDrainBlocked.paymentId],
          set: {
            reason: record.reason,
            attempts: record.attempts,
            lastCheckedAt: record.lastCheckedAt,
            retryAfter: record.retryAfter,
            updatedAt: record.lastCheckedAt,
          },
        });
    },

    async resolveBlocked(lane: string, restaurantId: number, paymentIds: number[]): Promise<void> {
      if (paymentIds.length === 0) return;
      await db
        .delete(settlementRecordDrainBlocked)
        .where(and(
          eq(settlementRecordDrainBlocked.lane, lane),
          eq(settlementRecordDrainBlocked.restaurantId, restaurantId),
          inArray(settlementRecordDrainBlocked.paymentId, paymentIds),
        ));
    },
  };
}
