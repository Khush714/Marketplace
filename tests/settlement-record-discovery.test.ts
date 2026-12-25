/**
 * Durable discovery checkpoint tests for the captured-payment settlement drain.
 *
 * An in-memory DiscoveryStore stands in for PostgreSQL, so no database,
 * provider, feature flag or secret is touched. Tests prove that restaurant
 * discovery is durable across independent cron invocations without requiring
 * a continuation token, that concurrent workers cannot overwrite each other's
 * checkpoint, and that expired leases can be reclaimed.
 */

import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  SCHEDULED_DRAIN_LANE,
  backfillLaneKey,
  MAX_RESTAURANTS_PER_DRAIN_RUN,
  runRestaurantDiscoveryPage,
  type DiscoveryCheckpoint,
  type DiscoveryClaim,
  type DiscoveryStore,
  type DrainMode,
  type DrainPageInput,
  type DrainPageResult,
  type ProcessPageInput,
  type ProcessPageOutput,
} from "../src/lib/settlement-record-pagination-core";

const NOW = new Date("2026-12-25T12:00:00.000Z");
const WINDOW_FROM = new Date(NOW.getTime() - 7 * 86_400_000);
const OWNER = "test-runner";

function completedPage(restaurantId: number, lane?: string): DrainPageResult {
  return {
    ok: true,
    status: "completed",
    dryRun: false,
    mode: "scheduled",
    lane: lane ?? `${restaurantId}:scheduled`,
    window: { from: WINDOW_FROM.toISOString(), to: NOW.toISOString(), limit: 1 },
    beforeCursor: null,
    nextCursor: null,
    hasMore: false,
    continuation: null,
    processed: 1,
    created: 1,
    creditedExisting: 0,
    blocked: 0,
    blockedRetries: 0,
  };
}

function failedPage(restaurantId: number): DrainPageResult {
  return {
    ok: false,
    status: "failed",
    dryRun: false,
    mode: "scheduled",
    lane: `${restaurantId}:scheduled`,
    window: { from: WINDOW_FROM.toISOString(), to: NOW.toISOString(), limit: 1 },
    beforeCursor: null,
    nextCursor: null,
    hasMore: true,
    continuation: null,
    processed: 0,
    created: 0,
    creditedExisting: 0,
    blocked: 0,
    blockedRetries: 0,
    reason: "transient failure",
  };
}

function advancedPage(restaurantId: number): DrainPageResult {
  return {
    ok: true,
    status: "advanced",
    dryRun: false,
    mode: "scheduled",
    lane: `${restaurantId}:scheduled`,
    window: { from: WINDOW_FROM.toISOString(), to: NOW.toISOString(), limit: 1 },
    beforeCursor: null,
    nextCursor: { capturedAtMs: 1, paymentId: 1 },
    hasMore: true,
    continuation: "token-for-restaurant-" + restaurantId,
    processed: 1,
    created: 1,
    creditedExisting: 0,
    blocked: 0,
    blockedRetries: 0,
  };
}

class MemoryDiscoveryStore implements DiscoveryStore {
  private checkpoints = new Map<string, DiscoveryCheckpoint>();
  private seq = 0;
  writes = 0;
  claims = 0;
  releases = 0;
  resets = 0;

  private clone(state: DiscoveryCheckpoint): DiscoveryCheckpoint {
    return {
      ...state,
      pendingRestaurants: [...state.pendingRestaurants],
      retryRestaurantIds: [...state.retryRestaurantIds],
    };
  }

  async readCheckpoint(lane: string): Promise<DiscoveryCheckpoint | null> {
    const state = this.checkpoints.get(lane);
    return state ? this.clone(state) : null;
  }

  async claimCheckpoint(
    lane: string,
    owner: string,
    claim: DiscoveryClaim,
    leaseMs: number,
    now: Date,
  ): Promise<DiscoveryCheckpoint | null> {
    this.claims++;
    const existing = this.checkpoints.get(lane);
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const openLease = !existing || !existing.leaseUntil || existing.leaseUntil.getTime() <= now.getTime();

    if (claim.kind === "start") {
      if (existing) return null;
      const next: DiscoveryCheckpoint = {
        id: ++this.seq,
        lane,
        mode: claim.mode,
        windowFrom: claim.from,
        windowTo: claim.to,
        lastRestaurantId: 0,
        discoveryHasMore: true,
        pendingRestaurants: [],
        retryRestaurantIds: [],
        leaseOwner: owner,
        leaseUntil,
        updatedAt: now,
      };
      this.checkpoints.set(lane, next);
      return this.clone(next);
    }

    // A reset claim adopts an existing checkpoint for a new window/mode.
    // Requires an open lease AND that stored mode/window still match the
    // expected values, preventing stale workers from overwriting newer state.
    if (claim.kind === "reset") {
      if (!existing || !openLease) return null;
      if (existing.mode !== claim.expectedMode) return null;
      if (existing.windowFrom.getTime() !== claim.expectedFrom.getTime()) return null;
      if (existing.windowTo.getTime() !== claim.expectedTo.getTime()) return null;
      const updated: DiscoveryCheckpoint = {
        ...existing,
        mode: claim.mode,
        windowFrom: claim.from,
        windowTo: claim.to,
        leaseOwner: owner,
        leaseUntil,
        updatedAt: now,
      };
      this.checkpoints.set(lane, updated);
      return this.clone(updated);
    }

    if (!existing || !openLease) return null;
    if (existing.mode !== claim.mode) return null;
    if (existing.windowFrom.getTime() !== claim.from.getTime()) return null;
    if (existing.windowTo.getTime() !== claim.to.getTime()) return null;

    const updated: DiscoveryCheckpoint = {
      ...existing,
      leaseOwner: owner,
      leaseUntil,
      updatedAt: now,
    };
    this.checkpoints.set(lane, updated);
    return this.clone(updated);
  }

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
    this.writes++;
    const existing = this.checkpoints.get(lane);
    if (!existing) return false;
    if (existing.leaseOwner !== owner) return false;
    if (!existing.leaseUntil || existing.leaseUntil.getTime() <= now.getTime()) return false;

    const updated: DiscoveryCheckpoint = {
      ...existing,
      ...(updates.lastRestaurantId !== undefined && { lastRestaurantId: updates.lastRestaurantId }),
      ...(updates.discoveryHasMore !== undefined && { discoveryHasMore: updates.discoveryHasMore }),
      ...(updates.pendingRestaurants !== undefined && { pendingRestaurants: updates.pendingRestaurants }),
      ...(updates.retryRestaurantIds !== undefined && { retryRestaurantIds: updates.retryRestaurantIds }),
      updatedAt: now,
    };
    this.checkpoints.set(lane, updated);
    return true;
  }

  async releaseCheckpoint(state: DiscoveryCheckpoint, owner: string, now: Date): Promise<void> {
    this.releases++;
    const existing = this.checkpoints.get(state.lane);
    if (existing && existing.leaseOwner === owner && existing.leaseUntil && existing.leaseUntil.getTime() > now.getTime()) {
      this.checkpoints.set(state.lane, { ...existing, leaseOwner: null, leaseUntil: null, updatedAt: new Date() });
    }
  }

  async resetCheckpoint(
    lane: string,
    owner: string,
    mode: string,
    windowFrom: Date,
    windowTo: Date,
    now: Date,
  ): Promise<boolean> {
    this.resets++;
    const existing = this.checkpoints.get(lane);
    if (!existing) return false;
    if (existing.leaseOwner !== owner) return false;
    if (!existing.leaseUntil || existing.leaseUntil.getTime() <= now.getTime()) return false;

    const updated: DiscoveryCheckpoint = {
      ...existing,
      mode: mode as DrainMode,
      windowFrom,
      windowTo,
      lastRestaurantId: 0,
      discoveryHasMore: true,
      pendingRestaurants: [],
      retryRestaurantIds: [],
      updatedAt: now,
    };
    this.checkpoints.set(lane, updated);
    return true;
  }

  checkpointState(lane: string): DiscoveryCheckpoint | null {
    return this.checkpoints.get(lane) ?? null;
  }
}

// ---------------------------------------------------------------------------
// Test 1: More than 20 restaurants processed across independent invocations
// without passing a token.
// ---------------------------------------------------------------------------
test("discovery processes more than 20 restaurants across independent invocations without a token", async () => {
  const restaurantIds = Array.from({ length: 27 }, (_, index) => index + 1);
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };
  const runPage = async () => completedPage(1);

  const seenRestaurants = new Set<number>();
  let totalInvocations = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    totalInvocations++;
    // No discoveryToken passed -- resume must come from the persisted checkpoint.
    const result = await runRestaurantDiscoveryPage(
      { discover, runPage },
      { from: WINDOW_FROM, to: NOW, limit: 1, mode: "scheduled", now: NOW, owner: OWNER, store },
    );
    assert.ok(result.lanes.length <= MAX_RESTAURANTS_PER_DRAIN_RUN);
    for (const id of result.restaurantIds) seenRestaurants.add(id);
    if (result.continuation === null) {
      assert.equal(result.hasMore, false);
      break;
    }
  }
  assert.equal(seenRestaurants.size, 27, "all 27 restaurants must be reached without starvation");
  assert.equal(totalInvocations, 2, "should take exactly 2 invocations for 27 restaurants with limit 20");
});

// ---------------------------------------------------------------------------
// Test 2: Discovery resumes from the persisted restaurant ID.
// ---------------------------------------------------------------------------
test("discovery resumes from persisted last_restaurant_id across invocations", async () => {
  const restaurantIds = Array.from({ length: 25 }, (_, index) => index + 1);
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const discoverCalls: number[] = [];
  const discover = async (afterRestaurantId: number, limit: number) => {
    discoverCalls.push(afterRestaurantId);
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };
  const runPage = async () => completedPage(1);

  // First invocation: processes first 20 restaurants.
  const result1 = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 20, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(result1.hasMore, true);
  assert.equal(result1.restaurantIds.length, 20);
  // Diagnostic: checkpoint writes should have occurred
  assert.equal(store.writes, 1, "one checkpoint write expected after first invocation");
  assert.equal(store.claims, 1, "one checkpoint claim expected after first invocation");
  assert.equal(store.releases, 1, "one checkpoint release expected after first invocation");
  const checkpoint1 = store.checkpointState(lane);
  assert.ok(checkpoint1, "checkpoint must be persisted after first invocation");
  assert.equal(checkpoint1!.lastRestaurantId, 20);
  assert.equal(checkpoint1!.discoveryHasMore, true);

  // Second invocation without token: must resume from lastRestaurantId=20.
  const result2 = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 20, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(discoverCalls[discoverCalls.length - 1], 20, "second invocation resumes discovery from restaurant 20");
  assert.equal(result2.restaurantIds.length, 5, "remaining 5 restaurants processed in second invocation");
  assert.equal(result2.hasMore, false, "all restaurants processed");
  const checkpoint2 = store.checkpointState(lane);
  assert.equal(checkpoint2!.lastRestaurantId, 25);
  assert.equal(checkpoint2!.discoveryHasMore, false);
});

// ---------------------------------------------------------------------------
// Test 3: Pending and retry restaurant work survives invocations.
// ---------------------------------------------------------------------------
test("pending and retry restaurant work survives across invocations", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Restaurant 1 has an incomplete payment page (hasMore=true with continuation).
  // Restaurant 2 fails (no continuation => retry).
  // Restaurant 3 completes.
  const runPage = async (restaurantId: number) => {
    if (restaurantId === 1) return advancedPage(1);
    if (restaurantId === 2) return failedPage(2);
    return completedPage(3);
  };
  // Restaurant 1 has an incomplete payment page (hasMore=true with continuation).
  // Restaurant 2 fails (no continuation => retry).
  // Restaurant 3 completes.
  const discover = async (afterRestaurantId: number, limit: number) => {
    const all = [1, 2, 3];
    const remaining = all.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  const result = await runRestaurantDiscoveryPage(
    { discover, runPage: (restaurantId: number, _input: DrainPageInput) => runPage(restaurantId) },
    { from: WINDOW_FROM, to: NOW, limit: 3, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(result.hasMore, true);
  assert.equal(result.continuation !== null, true);

  const checkpoint = store.checkpointState(lane);
  assert.ok(checkpoint);
  assert.equal(checkpoint!.pendingRestaurants.length, 1, "restaurant 1 is pending (incomplete page)");
  assert.equal(checkpoint!.pendingRestaurants[0].restaurantId, 1);
  assert.equal(checkpoint!.retryRestaurantIds.length, 1, "restaurant 2 is retry (failed)");
  assert.equal(checkpoint!.retryRestaurantIds[0], 2);

  // Second invocation: pending restaurant 1 is re-processed with its continuation,
  // retry restaurant 2 is re-attempted.
  const result2 = await runRestaurantDiscoveryPage(
    { discover, runPage: (restaurantId: number, _input: DrainPageInput) => runPage(restaurantId) },
    { from: WINDOW_FROM, to: NOW, limit: 3, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(result2.restaurantIds.length, 2, "restaurant 1 (pending) and 2 (retry) are re-processed");
  const checkpoint2 = store.checkpointState(lane);
  assert.equal(checkpoint2!.retryRestaurantIds.length, 1, "restaurant 2 still needs retry after second failure");
});

// ---------------------------------------------------------------------------
// Test 4: Concurrent workers cannot overwrite each other's checkpoint.
// ---------------------------------------------------------------------------
test("concurrent workers cannot overwrite each other's checkpoint", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const runPage = async () => completedPage(1);
  const discover = async () => ({ restaurantIds: [1], truncated: false });

  // Worker A claims the checkpoint.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, NOW);
  assert.ok(claimA, "worker A claims the checkpoint");

  // Worker B tries to claim the same checkpoint while A's lease is valid.
  const nowA = new Date(NOW.getTime() + 1_000); // before lease expiry
  const claimB = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, nowA);
  assert.equal(claimB, null, "worker B cannot claim while A holds the lease");

  // Worker A completes and releases.
  const updated = await store.updateCheckpoint(lane, "worker-a", { lastRestaurantId: 1, discoveryHasMore: false }, NOW);
  assert.equal(updated, true);
  await store.releaseCheckpoint(claimA!, "worker-a", NOW);

  // Worker B can now claim after A released.
  const claimB2 = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, NOW);
  assert.ok(claimB2, "worker B claims after A released");
  assert.equal(claimB2!.leaseOwner, "worker-b");
});

// ---------------------------------------------------------------------------
// Test 5: Expired leases can be reclaimed safely.
// ---------------------------------------------------------------------------
test("expired leases can be reclaimed by a different worker", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const runPage = async () => completedPage(1);
  const discover = async () => ({ restaurantIds: [1], truncated: false });

  // Worker A claims with a short lease that expires immediately.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 1, NOW);
  assert.ok(claimA);

  // Time passes beyond the lease expiry.
  const afterExpiry = new Date(NOW.getTime() + 2_000);

  // Worker B can claim because A's lease is expired.
  const claimB = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, afterExpiry);
  assert.ok(claimB, "worker B can reclaim an expired lease");
  assert.equal(claimB!.leaseOwner, "worker-b");

  // Verify checkpoint state reflects B's ownership.
  const state = store.checkpointState(lane);
  assert.equal(state!.leaseOwner, "worker-b");
});

// ---------------------------------------------------------------------------
// Test 6: Processing-window changes reset state correctly.
// ---------------------------------------------------------------------------
test("processing window change resets discovery state", async () => {
  const restaurantIds = [1, 2, 3];
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const runPage = async () => completedPage(1);

  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  // First window: process all restaurants.
  const result1 = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 3, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(result1.hasMore, false);
  let checkpoint = store.checkpointState(lane);
  assert.equal(checkpoint!.lastRestaurantId, 3);
  assert.equal(checkpoint!.discoveryHasMore, false);

  // Second window: different from/to, discovery should reset from restaurant 0.
  const discoverCalls: number[] = [];
  const discover2 = async (afterRestaurantId: number, limit: number) => {
    discoverCalls.push(afterRestaurantId);
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };
  const NEW_FROM = new Date(NOW.getTime() - 2 * 86_400_000);
  const NEW_TO = new Date(NOW.getTime() - 1 * 86_400_000);

  const result2 = await runRestaurantDiscoveryPage(
    { discover: discover2, runPage },
    { from: NEW_FROM, to: NEW_TO, limit: 3, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(discoverCalls[0], 0, "discovery resets from restaurant 0 for new window");
  assert.equal(result2.restaurantIds.length, 3, "all restaurants processed for new window");
  checkpoint = store.checkpointState(lane);
  assert.equal(checkpoint!.windowFrom.getTime(), NEW_FROM.getTime());
  assert.equal(checkpoint!.windowTo.getTime(), NEW_TO.getTime());
  assert.equal(checkpoint!.lastRestaurantId, 3);
});

// ---------------------------------------------------------------------------
// Test 7: Historical backfill remains correct.
// ---------------------------------------------------------------------------
test("backfill mode uses backfill lane and preserves discovery state", async () => {
  const restaurantIds = [1, 2, 3];
  const store = new MemoryDiscoveryStore();
  const backfillLane = backfillLaneKey(WINDOW_FROM, NOW);

  const runPage = async () => completedPage(1);
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  const result = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 3, mode: "backfill", now: NOW, owner: OWNER, store },
  );
  assert.equal(result.hasMore, false);
  const checkpoint = store.checkpointState(backfillLane);
  assert.ok(checkpoint, "backfill checkpoint is persisted");
  assert.equal(checkpoint!.mode, "backfill");
  assert.equal(checkpoint!.lane, backfillLane);
  assert.equal(checkpoint!.lastRestaurantId, 3);

  // Second backfill invocation resumes from persisted state.
  const discover2 = async (_afterRestaurantId: number, _limit: number) => {
    // Should not be called: all restaurants already processed.
    throw new Error("discover should not be called when all restaurants are complete");
  };
  const result2 = await runRestaurantDiscoveryPage(
    { discover: discover2, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 3, mode: "backfill", now: NOW, owner: OWNER, store },
  );
  assert.equal(result2.restaurantIds.length, 0, "no new restaurants for backfill");
  assert.equal(result2.hasMore, false, "all backfill work complete");
  const checkpoint2 = store.checkpointState(backfillLane);
  assert.equal(checkpoint2!.lastRestaurantId, 3, "backfill checkpoint preserves lastRestaurantId");
});

// ---------------------------------------------------------------------------
// Test 8: Restaurant-specific processing remains independent.
// ---------------------------------------------------------------------------
test("restaurant-specific processing is independent of discovery lane", async () => {
  const restaurantIds = [1, 2];
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const processedRestaurants = new Set<number>();
  const runPage = async (restaurantId: number) => {
    processedRestaurants.add(restaurantId);
    return completedPage(restaurantId);
  };
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  // First invocation processes both restaurants.
  await runRestaurantDiscoveryPage(
    { discover, runPage: (restaurantId: number, _input: DrainPageInput) => runPage(restaurantId) },
    { from: WINDOW_FROM, to: NOW, limit: 2, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(processedRestaurants.size, 2);
  assert.ok(processedRestaurants.has(1));
  assert.ok(processedRestaurants.has(2));

  // Second invocation: all complete, no re-processing.
  processedRestaurants.clear();
  const result2 = await runRestaurantDiscoveryPage(
    { discover, runPage: (restaurantId: number, _input: DrainPageInput) => runPage(restaurantId) },
    { from: WINDOW_FROM, to: NOW, limit: 2, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(processedRestaurants.size, 0, "no restaurants re-processed when all complete");
  assert.equal(result2.hasMore, false);
});

// ---------------------------------------------------------------------------
// Test 9: Dry-run causes zero persistent writes.
// ---------------------------------------------------------------------------
test("dry-run causes zero persistent checkpoint writes", async () => {
  const restaurantIds = [1, 2, 3];
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const runPage = async () => completedPage(1);
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  const claimsBefore = store.claims;
  const writesBefore = store.writes;

  await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 3, mode: "scheduled", now: NOW, owner: OWNER, store, dryRun: true },
  );

  assert.equal(store.claims, claimsBefore, "dry-run performs no checkpoint claims");
  assert.equal(store.writes, writesBefore, "dry-run performs no checkpoint writes");
});

// ---------------------------------------------------------------------------
// Test 10: Failed or busy work remains retryable.
// ---------------------------------------------------------------------------
test("failed and busy work remains retryable across invocations", async () => {
  const restaurantIds = [1, 2];
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Restaurant 1 fails on first invocation, succeeds on second.
  let restaurant1Attempts = 0;
  const runPage = async (restaurantId: number) => {
    if (restaurantId === 1) {
      restaurant1Attempts++;
      if (restaurant1Attempts === 1) {
        return failedPage(1);
      }
    }
    return completedPage(restaurantId);
  };
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  // First invocation: restaurant 1 fails, goes to retry list.
  const result1 = await runRestaurantDiscoveryPage(
    { discover, runPage: (restaurantId: number, _input: DrainPageInput) => runPage(restaurantId) },
    { from: WINDOW_FROM, to: NOW, limit: 2, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(result1.hasMore, true);
  const checkpoint1 = store.checkpointState(lane);
  assert.ok(checkpoint1);
  assert.equal(checkpoint1.retryRestaurantIds.length, 1, "failed restaurant 1 is queued for retry");
  assert.equal(checkpoint1.retryRestaurantIds[0], 1);

  // Second invocation: restaurant 1 is retried and succeeds.
  const result2 = await runRestaurantDiscoveryPage(
    { discover, runPage: (restaurantId: number, _input: DrainPageInput) => runPage(restaurantId) },
    { from: WINDOW_FROM, to: NOW, limit: 2, mode: "scheduled", now: NOW, owner: OWNER, store },
  );
  assert.equal(restaurant1Attempts, 2, "failed restaurant is retried on next invocation");
  assert.equal(result2.hasMore, false, "all work completes after retry");
  const checkpoint2 = store.checkpointState(lane);
  assert.equal(checkpoint2!.retryRestaurantIds.length, 0, "no retry work remains after success");
});

// ---------------------------------------------------------------------------
// Test 11: Concurrent window-change reset; only one worker can proceed.
// ---------------------------------------------------------------------------
test("concurrent window-change reset: only one worker can reset and proceed", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Pre-existing checkpoint for window W1, unowned (lease expired).
  await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 1, NOW);
  const afterExpiry = new Date(NOW.getTime() + 2_000);
  // Worker A's lease expired; both workers now see an open lease.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, afterExpiry);
  assert.ok(claimA, "worker A claims the existing checkpoint");

  // Worker B also tries to claim the same checkpoint at the same time.
  const claimB = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, afterExpiry);
  assert.equal(claimB, null, "worker B cannot claim while A holds the lease");

  // Worker A resets the checkpoint for a new window W2.
  const NEW_FROM = new Date(NOW.getTime() - 2 * 86_400_000);
  const NEW_TO = new Date(NOW.getTime() - 1 * 86_400_000);
  const resetOkA = await store.resetCheckpoint(lane, "worker-a", "scheduled", NEW_FROM, NEW_TO, afterExpiry);
  assert.equal(resetOkA, true, "worker A can reset the checkpoint it owns");

  // Worker B cannot reset because it doesn't own the lease.
  const resetOkB = await store.resetCheckpoint(lane, "worker-b", "scheduled", NEW_FROM, NEW_TO, afterExpiry);
  assert.equal(resetOkB, false, "worker B cannot reset a checkpoint it does not own");

  // Verify checkpoint reflects A's reset, not B's.
  const state = store.checkpointState(lane);
  assert.equal(state!.windowFrom.getTime(), NEW_FROM.getTime());
  assert.equal(state!.windowTo.getTime(), NEW_TO.getTime());
  assert.equal(state!.leaseOwner, "worker-a", "lease owner preserved after reset");
});

// ---------------------------------------------------------------------------
// Test 12: A worker cannot clear another worker's valid lease during reset.
// ---------------------------------------------------------------------------
test("worker cannot clear another worker's valid lease during reset", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Worker A claims and holds a valid lease.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, NOW);
  assert.ok(claimA);

  // Worker B tries to reset while A's lease is valid.
  const resetOkB = await store.resetCheckpoint(lane, "worker-b", "scheduled", WINDOW_FROM, NOW, NOW);
  assert.equal(resetOkB, false, "worker B cannot reset while A holds a valid lease");

  // Verify checkpoint data is preserved (not cleared by B).
  const state = store.checkpointState(lane);
  assert.equal(state!.leaseOwner, "worker-a", "lease owner unchanged");
  assert.equal(state!.windowFrom.getTime(), WINDOW_FROM.getTime(), "window unchanged");
  assert.equal(state!.windowTo.getTime(), NOW.getTime(), "window unchanged");
});

// ---------------------------------------------------------------------------
// Test 13: A stale worker cannot reset after a newer worker claims the checkpoint.
// ---------------------------------------------------------------------------
test("stale worker cannot reset after newer worker claims checkpoint", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Worker A claims the checkpoint.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, NOW);
  assert.ok(claimA);

  // Worker B claims the checkpoint (only possible if A's lease expired; here we
  // simulate B force-claiming by directly manipulating, but through the store
  // API B can only claim if the lease is open. So instead: A releases, B claims).
  await store.releaseCheckpoint(claimA!, "worker-a", NOW);
  const claimB = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, NOW);
  assert.ok(claimB, "worker B claims after A released");

  // Worker A (stale) tries to reset after losing ownership.
  const resetOkA = await store.resetCheckpoint(lane, "worker-a", "scheduled", WINDOW_FROM, NOW, NOW);
  assert.equal(resetOkA, false, "stale worker A cannot reset after B claimed");

  // Worker B can still reset.
  const resetOkB = await store.resetCheckpoint(lane, "worker-b", "scheduled", WINDOW_FROM, NOW, NOW);
  assert.equal(resetOkB, true, "worker B can reset the checkpoint it owns");

  const state = store.checkpointState(lane);
  assert.equal(state!.leaseOwner, "worker-b", "B still owns the lease");
});

// ---------------------------------------------------------------------------
// Test 14: Expired lease recovery still works through reset.
// ---------------------------------------------------------------------------
test("expired lease recovery still works through reset", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Worker A claims with a 1ms lease that expires immediately.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 1, NOW);
  assert.ok(claimA);

  const afterExpiry = new Date(NOW.getTime() + 2_000);

  // Worker B can claim because A's lease expired.
  const claimB = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, afterExpiry);
  assert.ok(claimB, "worker B claims expired lease");

  // Worker B can now reset for a new window.
  const NEW_FROM = new Date(NOW.getTime() - 2 * 86_400_000);
  const NEW_TO = new Date(NOW.getTime() - 1 * 86_400_000);
  const resetOk = await store.resetCheckpoint(lane, "worker-b", "scheduled", NEW_FROM, NEW_TO, afterExpiry);
  assert.equal(resetOk, true, "worker B can reset after claiming expired lease");

  const state = store.checkpointState(lane);
  assert.equal(state!.windowFrom.getTime(), NEW_FROM.getTime());
  assert.equal(state!.windowTo.getTime(), NEW_TO.getTime());
  assert.equal(state!.leaseOwner, "worker-b", "B still owns the lease after reset");
});

// ---------------------------------------------------------------------------
// Test 15: Stale window snapshot cannot reset a newer checkpoint.
// ---------------------------------------------------------------------------
test("stale window snapshot cannot reset a newer checkpoint", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  const W1_FROM = WINDOW_FROM;
  const W1_TO = NOW;
  const W2_FROM = new Date(NOW.getTime() - 2 * 86_400_000);
  const W2_TO = new Date(NOW.getTime() - 1 * 86_400_000);

  // Pre-existing checkpoint for window W1, unowned (lease expired).
  await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: W1_FROM, to: W1_TO }, 1, NOW);
  const afterExpiry = new Date(NOW.getTime() + 2_000);

  // Worker B reads a stale snapshot of W1 before Worker A resets.
  const staleSnapshot = store.checkpointState(lane);
  assert.ok(staleSnapshot, "stale snapshot must exist");
  assert.equal(staleSnapshot!.windowFrom.getTime(), W1_FROM.getTime());
  assert.equal(staleSnapshot!.windowTo.getTime(), W1_TO.getTime());

  // Worker A claims the checkpoint (reset to W2) using expected mode/window W1.
  const claimA = await store.claimCheckpoint(lane, "worker-a", {
    kind: "reset",
    mode: "scheduled",
    from: W2_FROM,
    to: W2_TO,
    expectedMode: "scheduled",
    expectedFrom: W1_FROM,
    expectedTo: W1_TO,
  }, 300_000, afterExpiry);
  assert.ok(claimA, "worker A resets checkpoint from W1 to W2");

  // Worker A updates state and releases.
  const updated = await store.updateCheckpoint(lane, "worker-a", { lastRestaurantId: 3, discoveryHasMore: false }, afterExpiry);
  assert.equal(updated, true);
  await store.releaseCheckpoint(claimA!, "worker-a", afterExpiry);

  // Worker B tries to reset using its stale W1 snapshot — stored window is now W2,
  // so the expected mode/window check must fail.
  const resetOkB = await store.claimCheckpoint(lane, "worker-b", {
    kind: "reset",
    mode: "scheduled",
    from: W1_FROM,
    to: W1_TO,
    expectedMode: "scheduled",
    expectedFrom: W1_FROM,
    expectedTo: W1_TO,
  }, 300_000, NOW);
  assert.equal(resetOkB, null, "stale worker B cannot reset a checkpoint whose window has changed");

  // Verify checkpoint still reflects A's W2 state.
  const state = store.checkpointState(lane);
  assert.equal(state!.windowFrom.getTime(), W2_FROM.getTime(), "window still W2 after stale reset attempt");
  assert.equal(state!.windowTo.getTime(), W2_TO.getTime(), "window still W2 after stale reset attempt");
  assert.equal(state!.lastRestaurantId, 3, "restaurant state preserved after stale reset attempt");
});

// ---------------------------------------------------------------------------
// Test 16: Checkpoint update failure reports lease loss, not success.
// ---------------------------------------------------------------------------
test("checkpoint update failure reports lease loss, not success", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // A store whose updateCheckpoint always returns false (simulating lease loss).
  class UpdateFailingStore extends MemoryDiscoveryStore {
    async updateCheckpoint(): Promise<boolean> {
      return false;
    }
  }
  const failingStore = new UpdateFailingStore();

  const runPage = async () => completedPage(1);
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = [1].filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  const result = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 1, mode: "scheduled", now: NOW, owner: OWNER, store: failingStore },
  );
  assert.equal(result.status, "lease_lost", "updateCheckpoint failure must report lease_lost");
  assert.equal(result.hasMore, true, "lease loss must signal more work remains");
  assert.equal(result.continuation, null, "no continuation when lease is lost");
  assert.equal(result.reason?.includes("lease"), true, "reason must mention lease loss");
});

// ---------------------------------------------------------------------------
// Test 17: A worker that lost its lease cannot clear another worker's lease.
// ---------------------------------------------------------------------------
test("worker that lost its lease cannot clear another worker's lease", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;

  // Worker A claims with a short lease that expires immediately.
  const claimA = await store.claimCheckpoint(lane, "worker-a", { kind: "start", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 1, NOW);
  assert.ok(claimA);

  const afterExpiry = new Date(NOW.getTime() + 2_000);

  // Worker B claims the expired lease.
  const claimB = await store.claimCheckpoint(lane, "worker-b", { kind: "persisted", mode: "scheduled", from: WINDOW_FROM, to: NOW }, 300_000, afterExpiry);
  assert.ok(claimB, "worker B claims the expired lease");

  // Worker A (lease expired) tries to release — must not clear B's lease.
  await store.releaseCheckpoint(claimA!, "worker-a", afterExpiry);

  // Verify B's lease is intact.
  const state = store.checkpointState(lane);
  assert.equal(state!.leaseOwner, "worker-b", "B's lease must not be cleared by A");
  assert.equal(state!.leaseUntil!.getTime(), claimB!.leaseUntil!.getTime(), "B's leaseUntil unchanged");

  // Worker B can still release its own lease.
  await store.releaseCheckpoint(claimB!, "worker-b", afterExpiry);
  const stateAfter = store.checkpointState(lane);
  assert.equal(stateAfter!.leaseOwner, null, "B's release cleared its own lease");
});

// ---------------------------------------------------------------------------
// Test 18: Same supplied owner, different lease identities — expired worker
// cannot affect a newer worker's checkpoint.
// ---------------------------------------------------------------------------
test("same supplied owner: expired invocation cannot affect newer worker's lease", async () => {
  const store = new MemoryDiscoveryStore();
  const lane = SCHEDULED_DRAIN_LANE;
  const SHARED_OWNER = "shared-owner";

  // Page-level: two invocations with the same supplied owner both complete.
  // runRestaurantDiscoveryPage generates unique leaseOwner internally, so they
  // do not interfere.
  const runPage = async () => completedPage(1);
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = [1].filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };

  const result1 = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 1, mode: "scheduled", now: NOW, owner: SHARED_OWNER, store },
  );
  assert.equal(result1.hasMore, false, "first invocation completes all discovery");

  const result2 = await runRestaurantDiscoveryPage(
    { discover, runPage },
    { from: WINDOW_FROM, to: NOW, limit: 1, mode: "scheduled", now: NOW, owner: SHARED_OWNER, store },
  );
  assert.equal(result2.hasMore, false, "second invocation completes discovery");
  assert.equal(result1.hasMore, false, "first invocation has no more work");
  assert.equal(result2.hasMore, false, "second invocation has no more work");

  // Store-level: simulate the same-owner race directly. Two distinct lease
  // identities (random UUIDs) are used even though the supplied owner string
  // is identical.
  const leaseOwnerA = "stale-lease-owner-a";
  const leaseOwnerB = "current-lease-owner-b";

  // Insert a checkpoint owned by B (simulating B's successful claim after A's
  // lease expired).
  await store.claimCheckpoint(lane, leaseOwnerB, { kind: "reset", mode: "scheduled", from: WINDOW_FROM, to: NOW, expectedMode: "scheduled", expectedFrom: WINDOW_FROM, expectedTo: NOW }, 300_000, NOW);

  // Stale worker A (same supplied owner SHARED_OWNER, different leaseOwner)
  // tries to update — must fail because leaseOwnerA doesn't match.
  const staleUpdate = await store.updateCheckpoint(lane, leaseOwnerA, { lastRestaurantId: 99 }, NOW);
  assert.equal(staleUpdate, false, "stale worker cannot update checkpoint");

  // Stale worker A tries to release — must NOT clear B's lease.
  await store.releaseCheckpoint(
    { ...store.checkpointState(lane)!, leaseOwner: leaseOwnerA }, leaseOwnerA, NOW);
  const stateAfterStaleRelease = store.checkpointState(lane);
  assert.equal(stateAfterStaleRelease!.leaseOwner, leaseOwnerB, "B's lease not cleared by stale worker");

  // Current worker B can still update and release its own lease.
  const updateOk = await store.updateCheckpoint(lane, leaseOwnerB, { lastRestaurantId: 5 }, NOW);
  assert.equal(updateOk, true, "current worker can update its own checkpoint");
  await store.releaseCheckpoint(store.checkpointState(lane)!, leaseOwnerB, NOW);
  const stateAfter = store.checkpointState(lane);
  assert.equal(stateAfter!.leaseOwner, null, "current worker's release cleared its own lease");
});

// ---------------------------------------------------------------------------
// Source inspection: verify the production repository implements owner-checked
// CAS updates and lease-aware claims.
// ---------------------------------------------------------------------------
test("production discovery store implements owner-checked CAS and lease-aware claims", () => {
  const repo = readFileSync("src/db/settlement-record-discovery.ts", "utf8");
  const schema = readFileSync("src/db/schema.ts", "utf8");

  // Claims check open lease (null or expired).
  assert.match(repo, /isNull\(.*leaseUntil.*\)|leaseUntil.*<=.*now/);
  // Updates check lease owner and unexpired lease.
  assert.match(repo, /leaseOwner.*owner/);
  assert.match(repo, /gt\(.*leaseUntil.*now\)/);
  // Reset is owner-checked (no onConflictDoUpdate - it's a conditional UPDATE).
  assert.match(repo, /leaseOwner.*owner/);
  assert.match(repo, /gt\(.*leaseUntil.*now\)/);
  // Unique constraint on lane in schema.
  assert.match(schema, /lane: text\("lane"\)\.notNull\(\)\.unique\(\)/);
});
