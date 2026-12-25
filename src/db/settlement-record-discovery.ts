import "server-only";

import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { db } from "@/db";
import {
  settlementRecordDiscoveryCheckpoints,
  type SettlementRecordDiscoveryCheckpointRow,
} from "@/db/schema";
import type {
  DiscoveryCheckpoint,
  DiscoveryClaim,
  DiscoveryStore,
  DrainMode,
} from "@/lib/settlement-record-pagination-core";

function toDiscoveryCheckpoint(row: SettlementRecordDiscoveryCheckpointRow): DiscoveryCheckpoint {
  return {
    id: row.id,
    lane: row.lane,
    mode: row.mode as DrainMode,
    windowFrom: row.windowFrom,
    windowTo: row.windowTo,
    lastRestaurantId: row.lastRestaurantId,
    discoveryHasMore: row.discoveryHasMore,
    pendingRestaurants: (row.pendingRestaurants ?? []) as Array<{ restaurantId: number; cursorToken: string }>,
    retryRestaurantIds: (row.retryRestaurantIds ?? []) as number[],
    leaseOwner: row.leaseOwner,
    leaseUntil: row.leaseUntil,
    updatedAt: row.updatedAt,
  };
}

/**
 * Durable global discovery checkpoint store, keyed by processing lane
 * (mode + window). All claims and updates are single-statement
 * compare-and-set operations so overlapping cron invocations cannot both
 * advance the same discovery position. A stale worker cannot overwrite a
 * checkpoint claimed by a newer worker because every update checks
 * `lease_owner` and `lease_until`.
 */
export const settlementRecordDiscoveryStore: DiscoveryStore = {
  async readCheckpoint(lane: string): Promise<DiscoveryCheckpoint | null> {
    const [row] = await db
      .select()
      .from(settlementRecordDiscoveryCheckpoints)
      .where(eq(settlementRecordDiscoveryCheckpoints.lane, lane))
      .limit(1);
    return row ? toDiscoveryCheckpoint(row) : null;
  },

  async claimCheckpoint(
    lane: string,
    owner: string,
    claim: DiscoveryClaim,
    leaseMs: number,
    now: Date,
  ): Promise<DiscoveryCheckpoint | null> {
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const openLease = or(
      isNull(settlementRecordDiscoveryCheckpoints.leaseUntil),
      lte(settlementRecordDiscoveryCheckpoints.leaseUntil, now),
    );

    if (claim.kind === "start") {
      // Initialize a fresh checkpoint only when no row exists for this lane.
      const [claimed] = await db
        .insert(settlementRecordDiscoveryCheckpoints)
        .values({
          lane,
          mode: claim.mode,
          windowFrom: claim.from,
          windowTo: claim.to,
          lastRestaurantId: 0,
          discoveryHasMore: true,
          pendingRestaurants: [] as Array<{ restaurantId: number; cursorToken: string }>,
          retryRestaurantIds: [] as number[],
          leaseOwner: owner,
          leaseUntil,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: settlementRecordDiscoveryCheckpoints.lane })
        .returning();
      return claimed ? toDiscoveryCheckpoint(claimed) : null;
    }

    // A reset claim adopts an existing checkpoint for a new window/mode.
    // It requires an open lease AND that the stored mode/window still match
    // the expected values read at the start of this invocation, preventing a
    // stale worker from overwriting a newer checkpoint after its lease was
    // released. The lease, mode, and window are all updated atomically.
    if (claim.kind === "reset") {
      const [claimed] = await db
        .update(settlementRecordDiscoveryCheckpoints)
        .set({
          mode: claim.mode,
          windowFrom: claim.from,
          windowTo: claim.to,
          leaseOwner: owner,
          leaseUntil,
          updatedAt: now,
        })
        .where(and(
          eq(settlementRecordDiscoveryCheckpoints.lane, lane),
          openLease,
          eq(settlementRecordDiscoveryCheckpoints.mode, claim.expectedMode),
          eq(settlementRecordDiscoveryCheckpoints.windowFrom, claim.expectedFrom),
          eq(settlementRecordDiscoveryCheckpoints.windowTo, claim.expectedTo),
        ))
        .returning();
      return claimed ? toDiscoveryCheckpoint(claimed) : null;
    }

    // A persisted checkpoint may only be claimed when its lease is open
    // (expired or unowned), preventing overlapping claims.
    const [claimed] = await db
      .update(settlementRecordDiscoveryCheckpoints)
      .set({ leaseOwner: owner, leaseUntil, updatedAt: now })
      .where(and(
        eq(settlementRecordDiscoveryCheckpoints.lane, lane),
        openLease,
        eq(settlementRecordDiscoveryCheckpoints.mode, claim.mode),
        eq(settlementRecordDiscoveryCheckpoints.windowFrom, claim.from),
        eq(settlementRecordDiscoveryCheckpoints.windowTo, claim.to),
      ))
      .returning();
    return claimed ? toDiscoveryCheckpoint(claimed) : null;
  },

  async updateCheckpoint(
    lane: string,
    owner: string,
    updates: {
      lastRestaurantId?: number;
      discoveryHasMore?: boolean;
      pendingRestaurants?: Array<{ restaurantId: number; cursorToken: string }>;
      retryRestaurantIds?: number[];
    },
    now: Date,
  ): Promise<boolean> {
    const setClause: Record<string, unknown> = { updatedAt: now };
    if (updates.lastRestaurantId !== undefined) {
      setClause.lastRestaurantId = updates.lastRestaurantId;
    }
    if (updates.discoveryHasMore !== undefined) {
      setClause.discoveryHasMore = updates.discoveryHasMore;
    }
    if (updates.pendingRestaurants !== undefined) {
      setClause.pendingRestaurants = updates.pendingRestaurants;
    }
    if (updates.retryRestaurantIds !== undefined) {
      setClause.retryRestaurantIds = updates.retryRestaurantIds;
    }

    const [row] = await db
      .update(settlementRecordDiscoveryCheckpoints)
      .set(setClause)
      .where(and(
        eq(settlementRecordDiscoveryCheckpoints.lane, lane),
        eq(settlementRecordDiscoveryCheckpoints.leaseOwner, owner),
        gt(settlementRecordDiscoveryCheckpoints.leaseUntil, now),
      ))
      .returning({ id: settlementRecordDiscoveryCheckpoints.id });
    return Boolean(row);
  },

  async releaseCheckpoint(state: DiscoveryCheckpoint, owner: string, now: Date): Promise<void> {
    await db
      .update(settlementRecordDiscoveryCheckpoints)
      .set({ leaseOwner: null, leaseUntil: null, updatedAt: new Date() })
      .where(and(
        eq(settlementRecordDiscoveryCheckpoints.id, state.id),
        eq(settlementRecordDiscoveryCheckpoints.leaseOwner, owner),
        gt(settlementRecordDiscoveryCheckpoints.leaseUntil, now),
      ));
  },

  async resetCheckpoint(
    lane: string,
    owner: string,
    mode: string,
    windowFrom: Date,
    windowTo: Date,
    now: Date,
  ): Promise<boolean> {
    // Only the worker that owns the lease may reset the checkpoint. The lease
    // must still be valid (unexpired). Preserves lease_owner/lease_until so a
    // concurrent worker cannot steal the checkpoint between reset and reuse.
    const [row] = await db
      .update(settlementRecordDiscoveryCheckpoints)
      .set({
        mode,
        windowFrom,
        windowTo,
        lastRestaurantId: 0,
        discoveryHasMore: true,
        pendingRestaurants: [] as Array<{ restaurantId: number; cursorToken: string }>,
        retryRestaurantIds: [] as number[],
        updatedAt: now,
      })
      .where(and(
        eq(settlementRecordDiscoveryCheckpoints.lane, lane),
        eq(settlementRecordDiscoveryCheckpoints.leaseOwner, owner),
        gt(settlementRecordDiscoveryCheckpoints.leaseUntil, now),
      ))
      .returning({ id: settlementRecordDiscoveryCheckpoints.id });
    return Boolean(row);
  },
};
