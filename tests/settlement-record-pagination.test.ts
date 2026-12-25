/**
 * Isolated pagination and recovery tests for the captured-payment settlement
 * drain. An in-memory DrainStore and synthetic page processor stand in for
 * PostgreSQL and `generateSettlementRecordsForWindow`, so no database, provider,
 * feature flag or secret is touched.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BLOCKED_RETRY_BASE_MS,
  SCHEDULED_DRAIN_LANE,
  backfillLaneKey,
  comparePaymentCursor,
  computeBlockedRetryAfter,
  cursorAtWindowStart,
  decodeContinuationCursor,
  decodeDrainContinuationToken,
  decodeRestaurantDiscoveryCursor,
  encodeContinuationCursor,
  encodeRestaurantDiscoveryCursor,
  isAfterPaymentCursor,
  isWindowStartCursor,
  MAX_RESTAURANTS_PER_DRAIN_RUN,
  runRestaurantDiscoveryPage,
  runSettlementDrainPage,
  type BlockedPaymentRecord,
  type CursorState,
  type DrainClaim,
  type DrainLane,
  type DrainStore,
  type PaymentCursor,
  type ProcessPageInput,
  type ProcessPageOutput,
} from "../src/lib/settlement-record-pagination-core";

type SyntheticPayment = {
  id: number;
  capturedAtMs: number;
  restaurantId?: number;
  kind?: "eligible" | "credited" | "repair" | "blocked";
  failOnce?: boolean;
};

const NOW = new Date();
const DAY = 86_400_000;
const WINDOW_FROM = new Date(NOW.getTime() - 7 * DAY);
const OWNER = "test-runner";

const laneKey = (lane: DrainLane) => `${lane.restaurantId}:${lane.lane}`;

function makePayments(count: number, startMs = WINDOW_FROM.getTime() + 1_000): SyntheticPayment[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    // Deliberately share capturedAt for many payments to exercise the id tie-breaker.
    capturedAtMs: startMs + Math.floor(index / 10) * 1_000,
  }));
}

class MemoryDrainStore implements DrainStore {
  lanes = new Map<string, CursorState>();
  blocked = new Map<string, BlockedPaymentRecord>();
  seq = 0;
  writes = 0;

  private cloneState(state: CursorState): CursorState {
    return { ...state, cursor: state.cursor ? { ...state.cursor } : null };
  }

  private blockedKey(lane: string, paymentId: number) {
    return `${lane}:${paymentId}`;
  }

  async readLane(lane: DrainLane): Promise<CursorState | null> {
    const state = this.lanes.get(laneKey(lane));
    return state ? this.cloneState(state) : null;
  }

  async claimLane(
    lane: DrainLane,
    owner: string,
    claim: DrainClaim,
    leaseMs: number,
    now: Date,
  ): Promise<CursorState | null> {
    const key = laneKey(lane);
    const existing = this.lanes.get(key);
    if (claim.kind === "start") {
      if (existing) return null;
      const next: CursorState = {
        id: ++this.seq,
        restaurantId: lane.restaurantId,
        lane: lane.lane,
        windowFrom: claim.from,
        windowTo: claim.to,
        cursor: null,
        pageNumber: 0,
        processedCount: 0,
        leaseOwner: owner,
        leaseUntil: new Date(now.getTime() + leaseMs),
        updatedAt: now,
      };
      this.lanes.set(key, next);
      this.writes += 1;
      return this.cloneState(next);
    }
    if (existing?.leaseUntil && existing.leaseUntil.getTime() > now.getTime()) return null;
    if (claim.kind === "cursor" &&
        (!existing?.cursor || comparePaymentCursor(existing.cursor, claim.cursor) !== 0 ||
          existing.windowFrom.getTime() !== claim.from.getTime() ||
          existing.windowTo.getTime() !== claim.to.getTime())) return null;
    const next: CursorState = existing
      ? { ...this.cloneState(existing), leaseOwner: owner, leaseUntil: new Date(now.getTime() + leaseMs), updatedAt: now }
      : {
          id: ++this.seq,
          restaurantId: lane.restaurantId,
          lane: lane.lane,
          windowFrom: now,
          windowTo: now,
          cursor: null,
          pageNumber: 0,
          processedCount: 0,
          leaseOwner: owner,
          leaseUntil: new Date(now.getTime() + leaseMs),
          updatedAt: now,
        };
    this.lanes.set(key, next);
    this.writes += 1;
    return this.cloneState(next);
  }

  async completeLane(input: {
    state: CursorState;
    owner: string;
    windowFrom: Date;
    windowTo: Date;
    cursor: PaymentCursor;
    pageNumber: number;
    processedCount: number;
    now: Date;
  }): Promise<boolean> {
    const key = `${input.state.restaurantId}:${input.state.lane}`;
    const existing = this.lanes.get(key);
    if (!existing || existing.id !== input.state.id || existing.leaseOwner !== input.owner ||
        !existing.leaseUntil || existing.leaseUntil.getTime() <= input.now.getTime()) return false;
    this.lanes.set(key, {
      ...existing,
      windowFrom: input.windowFrom,
      windowTo: input.windowTo,
      cursor: input.cursor.paymentId === 0 ? null : { ...input.cursor },
      pageNumber: input.pageNumber,
      processedCount: input.processedCount,
      leaseOwner: null,
      leaseUntil: null,
      updatedAt: input.now,
    });
    this.writes += 1;
    return true;
  }

  async releaseLane(state: CursorState, owner: string): Promise<void> {
    const key = `${state.restaurantId}:${state.lane}`;
    const existing = this.lanes.get(key);
    if (existing && existing.leaseOwner === owner) {
      this.lanes.set(key, { ...existing, leaseOwner: null, leaseUntil: null });
    }
  }

  async renewLane(state: CursorState, owner: string, leaseMs: number, now: Date): Promise<boolean> {
    const key = `${state.restaurantId}:${state.lane}`;
    const existing = this.lanes.get(key);
    if (!existing || existing.id !== state.id || existing.leaseOwner !== owner ||
        !existing.leaseUntil || existing.leaseUntil.getTime() <= now.getTime()) return false;
    this.lanes.set(key, {
      ...existing,
      leaseUntil: new Date(now.getTime() + leaseMs),
      updatedAt: now,
    });
    return true;
  }

  async listDueBlocked(lane: string, restaurantId: number, limit: number, now: Date): Promise<BlockedPaymentRecord[]> {
    return Array.from(this.blocked.values())
      .filter((b) => b.lane === lane && b.restaurantId === restaurantId && b.retryAfter.getTime() <= now.getTime())
      .sort((a, b) => a.paymentId - b.paymentId)
      .slice(0, limit)
      .map((b) => ({ ...b }));
  }

  async upsertBlocked(record: BlockedPaymentRecord): Promise<void> {
    this.blocked.set(this.blockedKey(record.lane, record.paymentId), { ...record });
    this.writes += 1;
  }

  async resolveBlocked(lane: string, restaurantId: number, paymentIds: number[]): Promise<void> {
    for (const id of paymentIds) this.blocked.delete(this.blockedKey(lane, id));
    this.writes += 1;
  }

  laneState(lane: DrainLane) {
    return this.lanes.get(laneKey(lane)) ?? null;
  }

  blockedEntries() {
    return Array.from(this.blocked.values());
  }
}

function makeProcessor(payments: SyntheticPayment[]) {
  const writtenIds = new Set<number>();
  const repairIds = new Set<number>();
  const failedIds = new Set<number>();
  const blockedReasons = new Map<number, string | undefined>();

  const processor = async (input: ProcessPageInput): Promise<ProcessPageOutput> => {
    const ordered = payments
      .filter((p) => p.restaurantId === undefined || p.restaurantId === input.restaurantId)
      .sort((a, b) => comparePaymentCursor(
        { capturedAtMs: a.capturedAtMs, paymentId: a.id },
        { capturedAtMs: b.capturedAtMs, paymentId: b.id },
      ));

    let candidates: SyntheticPayment[];
    if (input.paymentIds !== undefined) {
      const ids = new Set(input.paymentIds);
      candidates = ordered.filter((p) => ids.has(p.id));
    } else {
      candidates = ordered.filter((p) =>
        !input.cursor || isAfterPaymentCursor({ capturedAtMs: p.capturedAtMs, paymentId: p.id }, input.cursor));
    }
    const truncated = candidates.length > input.limit;
    candidates = candidates.slice(0, input.limit);

    const blocked: { paymentId: number; reason: string }[] = [];
    const createdPaymentIds: number[] = [];
    const creditedPaymentIds: number[] = [];
    for (const payment of candidates) {
      if (!input.dryRun && payment.failOnce && !failedIds.has(payment.id)) {
        failedIds.add(payment.id);
        throw new Error(`Simulated DB transaction failure on payment ${payment.id}.`);
      }
      const blockedReason = blockedReasons.has(payment.id)
        ? blockedReasons.get(payment.id)
        : (payment.kind === "blocked" ? "no signed agreement evidence" : undefined);
      if (blockedReason) {
        blocked.push({ paymentId: payment.id, reason: blockedReason });
        continue;
      }
      if (input.dryRun) {
        if (payment.kind === "repair" || repairIds.has(payment.id)) creditedPaymentIds.push(payment.id);
        else if (payment.kind !== "credited") createdPaymentIds.push(payment.id);
        continue;
      }
      if (payment.kind === "credited" || writtenIds.has(payment.id)) continue;
      if (payment.kind === "repair" || repairIds.has(payment.id)) {
        repairIds.add(payment.id);
        creditedPaymentIds.push(payment.id);
        continue;
      }
      writtenIds.add(payment.id);
      createdPaymentIds.push(payment.id);
    }

    const last = candidates[candidates.length - 1];
    return {
      processedPaymentIds: candidates.map((p) => p.id),
      createdPaymentIds,
      creditedPaymentIds,
      blocked,
      nextCursor: last ? { capturedAtMs: last.capturedAtMs, paymentId: last.id } : input.cursor,
      hasMore: input.paymentIds === undefined && truncated,
    };
  };

  return {
    processor,
    writtenIds,
    blockPayment: (id: number, reason = "no signed agreement evidence") => blockedReasons.set(id, reason),
    unblockPayment: (id: number) => blockedReasons.set(id, undefined),
  };
}

function page(store: DrainStore, processor: (i: ProcessPageInput) => Promise<ProcessPageOutput>, overrides = {}) {
  return runSettlementDrainPage(store, processor, {
    restaurantId: 1,
    limit: 100,
    owner: OWNER,
    now: NOW,
    ...overrides,
  });
}

test("composite cursor strictly orders ties by payment id", () => {
  const a = { capturedAtMs: 1_000, paymentId: 1 };
  const b = { capturedAtMs: 1_000, paymentId: 2 };
  const c = { capturedAtMs: 1_001, paymentId: 1 };
  assert.ok(comparePaymentCursor(a, b) < 0);
  assert.ok(isAfterPaymentCursor(b, a));
  assert.ok(isAfterPaymentCursor(c, b));
  assert.equal(comparePaymentCursor(a, a), 0);
  assert.equal(computeBlockedRetryAfter(NOW, 1).getTime() - NOW.getTime(), BLOCKED_RETRY_BASE_MS);
  assert.equal(computeBlockedRetryAfter(NOW, 100).getTime() - NOW.getTime(), 86_400_000);
});

test("more than 100 payments advance through multiple pages and repeat safely", async () => {
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(makePayments(250));
  const positions: PaymentCursor[] = [];
  let token: string | undefined;
  let pages = 0;
  while (true) {
    const res = await page(store, processor, { cursorToken: token });
    assert.equal(res.ok, true);
    pages += 1;
    positions.push(res.nextCursor!);
    assert.equal(res.processed, Math.min(100, 250 - (pages - 1) * 100));
    if (!res.hasMore) {
      assert.equal(res.status, "completed");
      assert.equal(res.created, 50);
      break;
    }
    assert.equal(res.status, "advanced");
    token = res.continuation!;
    assert.ok(pages < 10, "pagination must terminate");
  }
  assert.equal(writtenIds.size, 250);
  assert.equal(pages, 3);
  for (let i = 1; i < positions.length; i++) {
    assert.ok(isAfterPaymentCursor(positions[i], positions[i - 1]));
  }
  const laneState = store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!;
  assert.deepEqual(laneState.cursor, positions[2]);
  assert.equal(laneState.pageNumber, 3);
  assert.equal(laneState.processedCount, 250);

  const repeat = await page(store, processor);
  assert.equal(repeat.status, "completed");
  assert.equal(repeat.processed, 0);
  assert.equal(repeat.created, 0);
  assert.equal(writtenIds.size, 250);
});

test("more than 500 payments traverse all pages at the maximum limit", async () => {
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(makePayments(1_200));
  let token: string | undefined;
  const counts: number[] = [];
  for (let i = 0; i < 4; i++) {
    const res = await page(store, processor, { limit: 500, cursorToken: token });
    counts.push(res.created);
    token = res.continuation ?? undefined;
    if (!res.hasMore) break;
  }
  assert.deepEqual(counts, [500, 500, 200]);
  assert.equal(writtenIds.size, 1_200);
  assert.equal(decodeContinuationCursor(token!).cursor.paymentId, 1_200);
});

test("already-credited, blocked and credit-repair payments do not stall later payments", async () => {
  const payments = makePayments(12);
  payments[0].kind = "credited";
  payments[1].kind = "blocked";
  payments[2].kind = "blocked";
  payments[3].kind = "repair";
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);

  const first = await page(store, processor, { limit: 4 });
  assert.equal(first.status, "advanced");
  assert.equal(first.created, 0);
  assert.equal(first.creditedExisting, 1);
  assert.equal(first.blocked, 2);
  assert.equal(store.blockedEntries().length, 2);

  const second = await page(store, processor, { limit: 4, cursorToken: first.continuation });
  assert.equal(second.created, 4);
  const third = await page(store, processor, { limit: 4, cursorToken: second.continuation });
  assert.equal(third.status, "completed");
  assert.equal(third.created, 4);
  assert.equal(writtenIds.size, 8);

  // Later runs retry the durable blocked queue even after the forward scan completed.
  const retry = await page(store, processor, {
    limit: 4,
    now: new Date(NOW.getTime() + BLOCKED_RETRY_BASE_MS + 1),
  });
  assert.equal(retry.blockedRetries, 2);
  assert.equal(retry.blocked, 0, "blocked retries are reported separately from the forward page");
  assert.equal(store.blockedEntries().every((b) => b.attempts === 2), true);

  // Once agreement evidence is fixed, the blocked payments are processed and resolved.
  const harness = makeProcessor(payments);
  harness.unblockPayment(payments[1].id);
  harness.unblockPayment(payments[2].id);
  const recovered = await page(store, harness.processor, {
    limit: 4,
    now: new Date(NOW.getTime() + BLOCKED_RETRY_BASE_MS * 4),
  });
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.created, 0);
  assert.equal(recovered.processed, 0);
  assert.equal(recovered.blockedRetries, 2);
  assert.equal(harness.writtenIds.size, 2, "both previously blocked payments were created on retry");
  assert.equal(store.blockedEntries().length, 0, "resolved blocked payments leave the durable queue");
});

test("a failed page does not advance the cursor and retries every payment", async () => {
  const payments = makePayments(10);
  payments[2].failOnce = true;
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);

  const failed = await page(store, processor, { limit: 5 });
  assert.equal(failed.status, "failed");
  assert.equal(failed.ok, false);
  assert.match(failed.error!, /Simulated DB transaction failure/);
  assert.deepEqual(failed.nextCursor, { capturedAtMs: WINDOW_FROM.getTime(), paymentId: 0 });
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.cursor, null);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.leaseOwner, null);

  const retried = await page(store, processor, { limit: 5 });
  assert.equal(retried.created, 3, "the two payments written before the failure are idempotently skipped");
  assert.deepEqual(retried.beforeCursor, { capturedAtMs: WINDOW_FROM.getTime(), paymentId: 0 });
  assert.equal(writtenIds.size, 5);
  const rest = await page(store, processor, { limit: 5, cursorToken: retried.continuation });
  assert.equal(rest.status, "completed");
  assert.equal(writtenIds.size, 10);
});

test("concurrent invocations on the same restaurant lane are serialized", async () => {
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(makePayments(300));
  const [a, b] = await Promise.all([
    page(store, processor, { limit: 100, owner: "cron-a" }),
    page(store, processor, { limit: 100, owner: "cron-b" }),
  ]);
  assert.equal(a.status, "advanced");
  assert.equal(b.status, "busy");
  assert.equal(writtenIds.size, 100);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.leaseOwner, null);

  const token = a.continuation!;
  const [c, d] = await Promise.all([
    page(store, processor, { limit: 100, cursorToken: token, owner: "cron-a" }),
    page(store, processor, { limit: 100, cursorToken: token, owner: "cron-b" }),
  ]);
  assert.equal([c.status, d.status].sort().join(","), "advanced,busy");
  assert.equal(writtenIds.size, 200);
});

test("restaurants advance on independent cursors", async () => {
  const payments = [
    ...makePayments(4, WINDOW_FROM.getTime() + 1_000).map((p) => ({ ...p, restaurantId: 1 })),
    ...makePayments(6, WINDOW_FROM.getTime() + 1_000).map((p) => ({ ...p, id: p.id + 100, restaurantId: 2 })),
  ];
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);
  const r1 = await page(store, processor, { restaurantId: 1, limit: 2 });
  const r2 = await page(store, processor, { restaurantId: 2, limit: 2 });
  assert.equal(r1.lane, SCHEDULED_DRAIN_LANE);
  assert.equal(r2.lane, SCHEDULED_DRAIN_LANE);
  assert.notDeepEqual(r1.nextCursor, r2.nextCursor);
  assert.deepEqual(writtenIds.size, 4);
  assert.notEqual(
    store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.id,
    store.laneState({ restaurantId: 2, lane: SCHEDULED_DRAIN_LANE })!.id,
  );
});

test("historical backfill uses a bounded window and independent lane", async () => {
  const from = new Date(NOW.getTime() - 20 * DAY);
  const to = new Date(NOW.getTime() - 10 * DAY);
  const payments = makePayments(130, from.getTime() + 1_000);
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);
  const base = { from, to, limit: 50 };

  const first = await page(store, processor, base);
  assert.equal(first.mode, "backfill");
  assert.equal(first.lane, backfillLaneKey(from, to));
  assert.equal(first.created, 50);
  assert.equal(first.hasMore, true);
  const second = await page(store, processor, { ...base, cursorToken: first.continuation });
  assert.equal(second.created, 50);
  const third = await page(store, processor, { ...base, cursorToken: second.continuation });
  assert.equal(third.status, "completed");
  assert.equal(third.created, 30);
  assert.equal(writtenIds.size, 130);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE }), null);

  await assert.rejects(
    page(store, processor, { from: new Date(NOW.getTime() - 40 * DAY), to: NOW, limit: 50 }),
    /cannot exceed 31 days/,
  );
});

test("dry run traverses the same pages without any persistent writes", async () => {
  const payments = makePayments(230);
  payments[0].kind = "blocked";
  const liveStore = new MemoryDrainStore();
  const live = makeProcessor(payments);
  const previewStore = new MemoryDrainStore();
  const preview = makeProcessor(payments);

  let previewToken: string | undefined;
  let liveToken: string | undefined;
  for (let i = 0; i < 3; i++) {
    const p = await page(previewStore, preview.processor, { limit: 100, dryRun: true, cursorToken: previewToken });
    const l = await page(liveStore, live.processor, { limit: 100, cursorToken: liveToken });
    assert.equal(p.status, "preview");
    assert.deepEqual(p.nextCursor, l.nextCursor);
    assert.equal(p.hasMore, l.hasMore);
    assert.equal(p.created, l.created);
    assert.equal(p.blocked, l.blocked);
    assert.equal(p.continuation, l.continuation);
    previewToken = p.continuation ?? undefined;
    liveToken = l.continuation ?? undefined;
  }
  assert.equal(previewStore.writes, 0);
  assert.equal(previewStore.blockedEntries().length, 0);
  assert.equal(preview.writtenIds.size, 0);
  assert.equal(previewStore.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE }), null);
  assert.equal(live.writtenIds.size, 229);
  assert.equal(liveStore.blockedEntries().length, 1);
});

test("continuation tokens reject tampering, cross-restaurant reuse and window drift", async () => {
  const token = encodeContinuationCursor({
    restaurantId: 1,
    lane: SCHEDULED_DRAIN_LANE,
    from: WINDOW_FROM.toISOString(),
    to: NOW.toISOString(),
    mode: "scheduled",
    cursor: { capturedAtMs: WINDOW_FROM.getTime() + 1_000, paymentId: 5 },
  });
  assert.deepEqual(decodeContinuationCursor(token).cursor, { capturedAtMs: WINDOW_FROM.getTime() + 1_000, paymentId: 5 });
  assert.throws(() => decodeContinuationCursor("not-a-token"), /Invalid continuation cursor/);
  assert.throws(() => decodeContinuationCursor("x".repeat(600)), /Invalid continuation cursor/);
  const otherRestaurant = decodeContinuationCursor(token);
  await assert.rejects(
    runSettlementDrainPage(new MemoryDrainStore(), async () => ({
      processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
    }), { restaurantId: 2, cursorToken: encodeContinuationCursor(otherRestaurant) }),
    /different restaurant/,
  );
});

test("equal capturedAt timestamps paginate by payment ID and never repeat cursor rows", async () => {
  const sharedAt = WINDOW_FROM.getTime() + 60_000;
  const payments = makePayments(12, sharedAt).map((p) => ({ ...p, capturedAtMs: sharedAt }));
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);

  const first = await page(store, processor, { limit: 5 });
  assert.deepEqual(first.nextCursor, { capturedAtMs: sharedAt, paymentId: 5 });
  assert.deepEqual(first.beforeCursor, { capturedAtMs: WINDOW_FROM.getTime(), paymentId: 0 });
  const second = await page(store, processor, { limit: 5, cursorToken: first.continuation });
  assert.deepEqual(second.beforeCursor, first.nextCursor);
  assert.ok(second.processed > 0);
  const secondIds = payments
    .filter((p) => comparePaymentCursor({ capturedAtMs: p.capturedAtMs, paymentId: p.id }, second.beforeCursor!) > 0)
    .slice(0, 5)
    .map((p) => p.id);
  assert.deepEqual(Array.from(writtenIds).sort((a, b) => a - b), [1, 2, 3, 4, 5, ...secondIds].sort((a, b) => a - b));

  const third = await page(store, processor, { limit: 5, cursorToken: second.continuation });
  assert.equal(third.status, "completed");
  assert.equal(writtenIds.size, 12);
  assert.equal(decodeContinuationCursor(first.continuation!).cursor.paymentId, 5);
});

test("an unexpired lease completes and an expired lease cannot", async () => {
  const store = new MemoryDrainStore();
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const claimed = await store.claimLane(lane, "owner-a", { kind: "persisted" }, 1_000, NOW);
  assert.ok(claimed);
  const cursor: PaymentCursor = { capturedAtMs: WINDOW_FROM.getTime() + 1_000, paymentId: 1 };

  const expired = await store.completeLane({
    state: claimed!,
    owner: "owner-a",
    windowFrom: WINDOW_FROM,
    windowTo: NOW,
    cursor,
    pageNumber: 1,
    processedCount: 1,
    now: new Date(NOW.getTime() + 1_001),
  });
  assert.equal(expired, false, "expired lease must not complete");
  assert.equal(store.laneState(lane)!.cursor, null);

  const valid = await store.completeLane({
    state: claimed!,
    owner: "owner-a",
    windowFrom: WINDOW_FROM,
    windowTo: NOW,
    cursor,
    pageNumber: 1,
    processedCount: 1,
    now: new Date(NOW.getTime() + 999),
  });
  assert.equal(valid, true, "unexpired lease by the same owner must complete");
  assert.deepEqual(store.laneState(lane)!.cursor, cursor);
  assert.equal(store.laneState(lane)!.leaseOwner, null);
});

test("a fresh-lane dry-run window-start continuation initializes live processing without dry-run writes", async () => {
  const startToken = encodeContinuationCursor({
    restaurantId: 1,
    lane: SCHEDULED_DRAIN_LANE,
    from: WINDOW_FROM.toISOString(),
    to: NOW.toISOString(),
    mode: "scheduled",
    cursor: cursorAtWindowStart(WINDOW_FROM),
  });
  assert.equal(isWindowStartCursor(decodeContinuationCursor(startToken).cursor, WINDOW_FROM), true);

  // Dry-run on a fresh lane with no candidates emits a window-start continuation.
  const emptyStore = new MemoryDrainStore();
  const empty = makeProcessor([]);
  const dryEmpty = await page(emptyStore, empty.processor, { limit: 3, dryRun: true });
  assert.equal(dryEmpty.status, "preview");
  assert.equal(emptyStore.writes, 0);
  assert.equal(emptyStore.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE }), null);
  assert.deepEqual(decodeContinuationCursor(dryEmpty.continuation!).cursor, cursorAtWindowStart(WINDOW_FROM));

  // The same token used live initializes the lane and processes all pages.
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(makePayments(7));
  const first = await page(store, processor, { limit: 3, cursorToken: startToken });
  assert.equal(first.status, "advanced");
  assert.equal(first.created, 3);
  const second = await page(store, processor, { limit: 3, cursorToken: first.continuation });
  assert.equal(second.created, 3);
  const third = await page(store, processor, { limit: 3, cursorToken: second.continuation });
  assert.equal(third.status, "completed");
  assert.equal(third.created, 1);
  assert.equal(writtenIds.size, 7);
});

test("overlapping start-sentinel claims cannot both initialize a lane", async () => {
  const startToken = encodeContinuationCursor({
    restaurantId: 1,
    lane: SCHEDULED_DRAIN_LANE,
    from: WINDOW_FROM.toISOString(),
    to: NOW.toISOString(),
    mode: "scheduled",
    cursor: cursorAtWindowStart(WINDOW_FROM),
  });
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(makePayments(10));
  const [a, b] = await Promise.all([
    page(store, processor, { limit: 4, cursorToken: startToken, owner: "cron-a" }),
    page(store, processor, { limit: 4, cursorToken: startToken, owner: "cron-b" }),
  ]);
  assert.equal([a.status, b.status].sort().join(","), "advanced,busy");
  assert.equal(writtenIds.size, 4);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.leaseOwner, null);
});

test("blocked retries stay durable while later pages advance", async () => {
  const payments = makePayments(9);
  payments[1].kind = "blocked";
  payments[4].kind = "blocked";
  const store = new MemoryDrainStore();
  const { processor, writtenIds, blockPayment } = makeProcessor(payments);
  blockPayment(payments[4].id, "discount funding or refund allocation is not recorded");

  const first = await page(store, processor, { limit: 3 });
  assert.equal(first.blocked, 1);
  const second = await page(store, processor, { limit: 3, cursorToken: first.continuation });
  assert.equal(second.blocked, 1);
  const third = await page(store, processor, { limit: 3, cursorToken: second.continuation });
  assert.equal(third.status, "completed");
  assert.equal(third.created, 3);
  assert.equal(writtenIds.size, 7);
  const blocked = store.blockedEntries();
  assert.equal(blocked.length, 2);
  assert.equal(blocked.some((b) => b.reason.includes("discount funding or refund")), true);

  const retryTime = new Date(NOW.getTime() + BLOCKED_RETRY_BASE_MS + 1);
  const retry = await page(store, processor, { limit: 3, now: retryTime });
  assert.equal(retry.blockedRetries, 2);
  assert.equal(retry.blocked, 0, "retries are reported separately from the completed forward scan");
  assert.equal(store.blockedEntries().every((b) => b.attempts === 2), true);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.leaseOwner, null);
});

test("a hard failure on the last payment of a page never advances the cursor", async () => {
  const payments = makePayments(5);
  payments[4].failOnce = true;
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);

  const failed = await page(store, processor, { limit: 5 });
  assert.equal(failed.status, "failed");
  assert.equal(failed.ok, false);
  assert.equal(failed.nextCursor!.paymentId, 0);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.cursor, null);
  assert.equal(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.leaseOwner, null);
  assert.equal(writtenIds.size, 4);

  const recovered = await page(store, processor, { limit: 5 });
  assert.equal(recovered.status, "completed");
  assert.equal(recovered.created, 1);
  assert.equal(writtenIds.size, 5);
});

test("rolling scheduled windows continue safely and backfill lanes never share cursors", async () => {
  const nearNow = NOW.getTime() - DAY;
  const payments = makePayments(8, nearNow);
  const store = new MemoryDrainStore();
  const { processor, writtenIds } = makeProcessor(payments);

  const first = await page(store, processor, { limit: 3 });
  assert.equal(first.created, 3);
  const laterClock = new Date(NOW.getTime() + 2 * DAY);
  const second = await page(store, processor, { limit: 3, now: laterClock });
  assert.equal(second.created, 3);
  assert.ok(isAfterPaymentCursor(second.beforeCursor!, first.beforeCursor!));
  assert.equal(writtenIds.size, 6);

  // When the rolling window moves past the stored cursor, the lane resets to
  // the new window-start sentinel (stored as NULL/NULL, CHECK-safe).
  const farClock = new Date(NOW.getTime() + 8 * DAY);
  const freshPayments = makePayments(3, NOW.getTime() + 2 * DAY);
  const fresh = makeProcessor(freshPayments);
  const third = await page(store, fresh.processor, { limit: 3, now: farClock });
  assert.equal(third.created, 3);
  assert.deepEqual(third.beforeCursor, cursorAtWindowStart(new Date(farClock.getTime() - 7 * DAY)));
  assert.ok((store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.cursor?.paymentId ?? 0) > 0);

  // A backfill window gets its own lane with independent continuation state.
  const backFrom = new Date(NOW.getTime() - 20 * DAY);
  const backTo = new Date(NOW.getTime() - 10 * DAY);
  const backPayments = makePayments(4, backFrom.getTime() + 1_000);
  const backStore = new MemoryDrainStore();
  const back = makeProcessor(backPayments);
  const backFirst = await page(backStore, back.processor, { limit: 2, from: backFrom, to: backTo });
  assert.equal(backFirst.lane, backfillLaneKey(backFrom, backTo));
  assert.equal(backFirst.created, 2);
  const backSecond = await page(backStore, back.processor, {
    limit: 2, from: backFrom, to: backTo, cursorToken: backFirst.continuation,
  });
  assert.equal(backSecond.created, 2);
  assert.equal(back.writtenIds.size, 4);

  const otherBackFrom = new Date(NOW.getTime() - 30 * DAY);
  const otherBackTo = new Date(NOW.getTime() - 21 * DAY);
  const other = await page(backStore, back.processor, { limit: 2, from: otherBackFrom, to: otherBackTo });
  assert.notEqual(other.lane, backFirst.lane);
  await assert.rejects(
    page(backStore, back.processor, { limit: 2, from: backFrom, to: backTo, cursorToken: other.continuation }),
    /outside its window|lane does not match/,
  );

  // A scheduled token from a different window cannot rebind an existing lane;
  // only a fresh no-token scheduled run may advance the rolling window.
  const storedCursor = store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.cursor!;
  const driftedFrom = new Date(farClock.getTime() - 8 * DAY);
  const driftedTo = new Date(farClock.getTime() - DAY);
  const crossWindowToken = encodeContinuationCursor({
    restaurantId: 1,
    lane: SCHEDULED_DRAIN_LANE,
    from: driftedFrom.toISOString(),
    to: driftedTo.toISOString(),
    mode: "scheduled",
    cursor: storedCursor,
  });
  const crossWindow = await page(store, processor, { limit: 2, cursorToken: crossWindowToken });
  assert.equal(crossWindow.status, "busy", "a different window's token must not claim the scheduled lane");
  assert.deepEqual(store.laneState({ restaurantId: 1, lane: SCHEDULED_DRAIN_LANE })!.cursor, storedCursor);
});

test("restaurant discovery beyond 20 restaurants drains every restaurant without starvation", async () => {
  const restaurantIds = Array.from({ length: 27 }, (_, index) => index + 1);
  const payments: SyntheticPayment[] = [];
  for (const restaurantId of restaurantIds) {
    payments.push({ id: restaurantId * 2 - 1, restaurantId, capturedAtMs: WINDOW_FROM.getTime() + 1_000 });
    payments.push({ id: restaurantId * 2, restaurantId, capturedAtMs: WINDOW_FROM.getTime() + 2_000 });
  }
  const store = new MemoryDrainStore();
  const { processor } = makeProcessor(payments);
  const createdCounts = new Map<number, number>();
  const countingProcessor = async (input: ProcessPageInput) => {
    const output = await processor(input);
    for (const id of output.createdPaymentIds) createdCounts.set(id, (createdCounts.get(id) ?? 0) + 1);
    return output;
  };
  const discover = async (afterRestaurantId: number, limit: number) => {
    const remaining = restaurantIds.filter((id) => id > afterRestaurantId);
    return { restaurantIds: remaining.slice(0, limit), truncated: remaining.length > limit };
  };
  const runPage = (restaurantId: number, input: Parameters<Parameters<typeof runRestaurantDiscoveryPage>[0]["runPage"]>[1]) => {
    assert.equal(input.mode, "scheduled");
    assert.equal(restaurantId, input.restaurantId);
    return runSettlementDrainPage(store, countingProcessor, input);
  };

  let token: string | undefined;
  let firstToken: string | undefined;
  const seenRestaurants = new Set<number>();
  const batches: number[] = [];
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await runRestaurantDiscoveryPage(
      { discover, runPage },
      { from: WINDOW_FROM, to: NOW, limit: 1, mode: "scheduled", now: NOW, owner: OWNER, discoveryToken: token },
    );
    assert.ok(result.lanes.length <= MAX_RESTAURANTS_PER_DRAIN_RUN);
    assert.equal(result.hasMore, result.continuation !== null);
    batches.push(result.restaurantIds.length);
    for (const id of result.restaurantIds) seenRestaurants.add(id);
    if (result.continuation === null) {
      assert.equal(result.hasMore, false);
      assert.equal(result.restaurantsTruncated, false);
      token = undefined;
      break;
    }
    const decoded = decodeRestaurantDiscoveryCursor(result.continuation);
    assert.equal(decoded.from, WINDOW_FROM.toISOString());
    assert.equal(decoded.to, NOW.toISOString());
    assert.equal(decoded.mode, "scheduled");
    assert.equal(decoded.lane, SCHEDULED_DRAIN_LANE);
    firstToken ??= result.continuation;
    token = result.continuation;
  }
  assert.equal(token, undefined, "discovery must terminate");
  assert.equal(seenRestaurants.size, 27, "all 27 restaurants must be reached");
  assert.equal(createdCounts.size, 54);
  assert.equal(Array.from(createdCounts.values()).every((count) => count === 1), true, "each payment is processed once");
  assert.equal(batches[0], MAX_RESTAURANTS_PER_DRAIN_RUN);
  assert.equal(decodeRestaurantDiscoveryCursor(firstToken!).lastRestaurantId, 20);
});

test("discovery continuations are bound to their window and cannot be confused with payment tokens", async () => {
  const discovery = encodeRestaurantDiscoveryCursor({
    kind: "restaurant-discovery",
    lane: backfillLaneKey(WINDOW_FROM, NOW),
    from: WINDOW_FROM.toISOString(),
    to: NOW.toISOString(),
    mode: "backfill",
    lastRestaurantId: 20,
    discoveryHasMore: false,
    pending: [],
    retryRestaurantIds: [],
  });
  const payment = encodeContinuationCursor({
    restaurantId: 1,
    lane: SCHEDULED_DRAIN_LANE,
    from: WINDOW_FROM.toISOString(),
    to: NOW.toISOString(),
    mode: "scheduled",
    cursor: { capturedAtMs: WINDOW_FROM.getTime() + 1_000, paymentId: 1 },
  });
  assert.equal(decodeDrainContinuationToken(discovery).kind, "discovery");
  assert.equal(decodeDrainContinuationToken(payment).kind, "restaurant");
  assert.throws(() => decodeContinuationCursor(discovery), /Invalid continuation cursor/);
  assert.throws(() => decodeRestaurantDiscoveryCursor(payment), /Invalid continuation cursor/);
  assert.throws(() => decodeRestaurantDiscoveryCursor("x".repeat(9_000)), /Invalid continuation cursor/);

  const noDeps = {
    discover: async () => ({ restaurantIds: [], truncated: false }),
    runPage: async () => { throw new Error("unexpected page run"); },
  };
  await assert.rejects(
    runRestaurantDiscoveryPage(noDeps, {
      from: WINDOW_FROM, to: new Date(NOW.getTime() + 1_000), limit: 2, mode: "backfill", discoveryToken: discovery,
    }),
    /different window/,
  );
  await assert.rejects(
    runRestaurantDiscoveryPage(noDeps, {
      from: WINDOW_FROM, to: NOW, limit: 2, mode: "scheduled", discoveryToken: discovery,
    }),
    /different window/,
  );

  const crossWindowPending = encodeRestaurantDiscoveryCursor({
    kind: "restaurant-discovery",
    lane: backfillLaneKey(WINDOW_FROM, NOW),
    from: WINDOW_FROM.toISOString(),
    to: NOW.toISOString(),
    mode: "backfill",
    lastRestaurantId: 20,
    discoveryHasMore: false,
    pending: [{ restaurantId: 1, cursorToken: payment }],
    retryRestaurantIds: [],
  });
  assert.throws(() => decodeRestaurantDiscoveryCursor(crossWindowPending), /different window or restaurant/);
});

test("unique invocation owners cannot complete or release a lease reclaimed by a newer worker", async () => {
  const store = new MemoryDrainStore();
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const ownerA = await store.claimLane(lane, "worker-a", { kind: "persisted" }, 1_000, NOW);
  assert.ok(ownerA);
  const reclaimAt = new Date(NOW.getTime() + 1_001);
  const ownerB = await store.claimLane(lane, "worker-b", { kind: "persisted" }, 5_000, reclaimAt);
  assert.ok(ownerB);
  const cursorB: PaymentCursor = { capturedAtMs: WINDOW_FROM.getTime() + 1_000, paymentId: 7 };
  assert.equal(await store.completeLane({
    state: ownerB!,
    owner: "worker-b",
    windowFrom: WINDOW_FROM,
    windowTo: NOW,
    cursor: cursorB,
    pageNumber: 1,
    processedCount: 1,
    now: new Date(reclaimAt.getTime() + 1_000),
  }), true);
  const reclaimed = await store.claimLane(lane, "worker-b-2", { kind: "persisted" }, 5_000, new Date(reclaimAt.getTime() + 2_000));
  assert.ok(reclaimed);

  assert.equal(await store.completeLane({
    state: ownerA!,
    owner: "worker-a",
    windowFrom: WINDOW_FROM,
    windowTo: NOW,
    cursor: { capturedAtMs: WINDOW_FROM.getTime() + 9_000, paymentId: 99 },
    pageNumber: 2,
    processedCount: 9,
    now: new Date(reclaimAt.getTime() + 2_000),
  }), false, "expired worker A cannot complete");
  await store.releaseLane(ownerA!, "worker-a");

  const after = store.laneState(lane)!;
  assert.equal(after.leaseOwner, "worker-b-2");
  assert.equal(after.leaseUntil!.getTime(), reclaimAt.getTime() + 2_000 + 5_000);
  assert.deepEqual(after.cursor, cursorB);
  assert.equal(after.pageNumber, 1);

  // Production default owners are cryptographically random UUIDs, not a shared literal.
  const owners: string[] = [];
  class OwnerSpyStore extends MemoryDrainStore {
    async claimLane(
      target: DrainLane,
      owner: string,
      claim: DrainClaim,
      leaseMs: number,
      at: Date,
    ): Promise<CursorState | null> {
      owners.push(owner);
      return super.claimLane(target, owner, claim, leaseMs, at);
    }
  }
  for (const restaurantId of [11, 12]) {
    await runSettlementDrainPage(new OwnerSpyStore(), async () => ({
      processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
    }), { restaurantId, from: WINDOW_FROM, to: NOW, limit: 2, now: NOW });
  }
  assert.equal(owners.length, 2);
  assert.notEqual(owners[0], owners[1]);
  for (const owner of owners) {
    assert.match(owner, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
});

// ---------------------------------------------------------------------------
// Lease renewal tests
// ---------------------------------------------------------------------------

test("current owner can renew before expiry", async () => {
  const store = new MemoryDrainStore();
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const claimed = await store.claimLane(lane, "worker-a", { kind: "persisted" }, 1_000, NOW);
  assert.ok(claimed);

  const renewed = await store.renewLane(claimed!, "worker-a", 1_000, new Date(NOW.getTime() + 500));
  assert.equal(renewed, true);

  const state = store.laneState(lane)!;
  assert.equal(state.leaseOwner, "worker-a");
  assert.equal(state.leaseUntil!.getTime(), new Date(NOW.getTime() + 500).getTime() + 1_000);
});

test("expired owner cannot renew", async () => {
  const store = new MemoryDrainStore();
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const claimed = await store.claimLane(lane, "worker-a", { kind: "persisted" }, 1_000, NOW);
  assert.ok(claimed);

  const afterExpiry = new Date(NOW.getTime() + 2_000);

  const renewed = await store.renewLane(claimed!, "worker-a", 1_000, afterExpiry);
  assert.equal(renewed, false, "expired owner cannot renew");

  const state = store.laneState(lane)!;
  assert.equal(state.leaseUntil!.getTime(), NOW.getTime() + 1_000);
});

test("previous owner cannot renew after another worker reclaims", async () => {
  const store = new MemoryDrainStore();
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const claimedA = await store.claimLane(lane, "worker-a", { kind: "persisted" }, 1_000, NOW);
  assert.ok(claimedA);

  const afterExpiry = new Date(NOW.getTime() + 2_000);
  const claimedB = await store.claimLane(lane, "worker-b", { kind: "persisted" }, 1_000, afterExpiry);
  assert.ok(claimedB);

  const renewedA = await store.renewLane(claimedA!, "worker-a", 1_000, afterExpiry);
  assert.equal(renewedA, false, "previous owner cannot renew after reclaim");

  const renewedB = await store.renewLane(claimedB!, "worker-b", 1_000, afterExpiry);
  assert.equal(renewedB, true, "current owner can renew");

  const state = store.laneState(lane)!;
  assert.equal(state.leaseOwner, "worker-b");
  assert.equal(state.leaseUntil!.getTime(), afterExpiry.getTime() + 1_000);
});

test("failed renewal prevents cursor advancement", async () => {
  const testNow = new Date();
  const testWindowFrom = new Date(testNow.getTime() - 7 * DAY);
  const lane: DrainLane = { restaurantId: 1, lane: backfillLaneKey(testWindowFrom, testNow) };

  class RenewFailingStore extends MemoryDrainStore {
    async renewLane(state: CursorState, owner: string, leaseMs: number, now: Date): Promise<boolean> {
      return false;
    }
  }

  const failingStore = new RenewFailingStore();
  const result = await runSettlementDrainPage(failingStore, async (input) => {
    // Sleep past the first heartbeat interval so renewal is attempted.
    await new Promise((resolve) => setTimeout(resolve, 600));
    return {
      processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
    };
  }, { restaurantId: 1, from: testWindowFrom, to: testNow, limit: 2, leaseMs: 1_000, now: testNow });

  assert.equal(result.status, "lease_lost", "failed renewal reports lease_lost");
  assert.equal(result.hasMore, true, "lease loss signals more work remains");

  const state = failingStore.laneState(lane)!;
  assert.equal(state.pageNumber, 0, "cursor was not advanced");
  assert.equal(state.processedCount, 0, "no payments processed");
});

test("long-running processor can renew and complete successfully", async () => {
  const testNow = new Date();
  const testWindowFrom = new Date(testNow.getTime() - 7 * DAY);
  const lane: DrainLane = { restaurantId: 1, lane: backfillLaneKey(testWindowFrom, testNow) };
  const leaseMs = 1_000;

  let renewCount = 0;
  class RenewingStore extends MemoryDrainStore {
    async renewLane(state: CursorState, owner: string, leaseMsParam: number, at: Date): Promise<boolean> {
      renewCount += 1;
      return super.renewLane(state, owner, leaseMsParam, at);
    }
  }

  const renewingStore = new RenewingStore();

  let processorCalls = 0;
  const result = await runSettlementDrainPage(renewingStore, async (input) => {
    processorCalls += 1;
    if (processorCalls === 1) {
      await new Promise((resolve) => setTimeout(resolve, leaseMs + 100));
    }
    return {
      processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
    };
  }, { restaurantId: 1, from: testWindowFrom, to: testNow, limit: 2, leaseMs, now: testNow });

  assert.equal(result.status, "completed", "long-running processor completes after renewals");
  assert.ok(renewCount >= 1, "at least one renewal occurred during processing");

  const state = renewingStore.laneState(lane)!;
  assert.equal(state.leaseOwner, null, "lease released on completion");
  assert.equal(state.pageNumber, 1, "cursor advanced");
});

test("heartbeat stops after completion and does not leave timers", async () => {
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const testNow = new Date();
  const testWindowFrom = new Date(testNow.getTime() - 7 * DAY);

  let renewCount = 0;
  class RenewingStore extends MemoryDrainStore {
    async renewLane(state: CursorState, owner: string, leaseMsParam: number, at: Date): Promise<boolean> {
      renewCount += 1;
      return super.renewLane(state, owner, leaseMsParam, at);
    }
  }

  const renewingStore = new RenewingStore();
  const result = await runSettlementDrainPage(renewingStore, async () => ({
    processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
  }), { restaurantId: 1, from: testWindowFrom, to: testNow, limit: 2, now: testNow });

  assert.equal(result.status, "completed");
  const renewsAfterCompletion = renewCount;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(renewCount, renewsAfterCompletion, "no renewals after completion");
});

test("heartbeat stops after failure and does not leave timers", async () => {
  const testNow = new Date();
  const testWindowFrom = new Date(testNow.getTime() - 7 * DAY);
  const lane: DrainLane = { restaurantId: 1, lane: backfillLaneKey(testWindowFrom, testNow) };

  let renewCount = 0;
  class RenewingStore extends MemoryDrainStore {
    async renewLane(state: CursorState, owner: string, leaseMsParam: number, at: Date): Promise<boolean> {
      renewCount += 1;
      return super.renewLane(state, owner, leaseMsParam, at);
    }
  }

  const renewingStore = new RenewingStore();
  const result = await runSettlementDrainPage(renewingStore, async () => {
    throw new Error("processor failure");
  }, { restaurantId: 1, from: testWindowFrom, to: testNow, limit: 2, now: testNow });

  assert.equal(result.status, "failed", "processor failure reports failed");
  const renewsAfterFailure = renewCount;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(renewCount, renewsAfterFailure, "no renewals after failure");

  const state = renewingStore.laneState(lane)!;
  assert.equal(state.leaseOwner, null, "lease released on failure");
});

test("rejected renewLane promise marks lease lost", async () => {
  const testNow = new Date();
  const testWindowFrom = new Date(testNow.getTime() - 7 * DAY);
  const lane: DrainLane = { restaurantId: 1, lane: backfillLaneKey(testWindowFrom, testNow) };

  class RejectingStore extends MemoryDrainStore {
    async renewLane(state: CursorState, owner: string, leaseMs: number, now: Date): Promise<boolean> {
      throw new Error("renewal rejected");
    }
  }

  const rejectingStore = new RejectingStore();
  const result = await runSettlementDrainPage(rejectingStore, async (input) => {
    // Sleep past the first heartbeat interval so renewal is attempted.
    await new Promise((resolve) => setTimeout(resolve, 600));
    return {
      processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
    };
  }, { restaurantId: 1, from: testWindowFrom, to: testNow, limit: 2, leaseMs: 1_000, now: testNow });

  assert.equal(result.status, "lease_lost", "rejected renewal reports lease_lost");

  const state = rejectingStore.laneState(lane)!;
  assert.equal(state.pageNumber, 0, "cursor was not advanced");
  assert.equal(state.processedCount, 0, "no payments processed");
});

test("completeLane receives a fresh timestamp after processing", async () => {
  const lane: DrainLane = { restaurantId: 1, lane: SCHEDULED_DRAIN_LANE };
  const invocationNow = new Date(Date.now() - 1_000);
  const windowFrom = new Date(invocationNow.getTime() - 14 * DAY);
  const windowTo = new Date(invocationNow.getTime() - 1 * DAY);

  class CompletionTimestampStore extends MemoryDrainStore {
    capturedCompletionNow: Date | null = null;

    async completeLane(input: {
      state: CursorState;
      owner: string;
      windowFrom: Date;
      windowTo: Date;
      cursor: PaymentCursor;
      pageNumber: number;
      processedCount: number;
      now: Date;
    }): Promise<boolean> {
      this.capturedCompletionNow = input.now;
      return super.completeLane(input);
    }
  }

  const completionStore = new CompletionTimestampStore();
  const result = await runSettlementDrainPage(completionStore, async () => ({
    processedPaymentIds: [], createdPaymentIds: [], creditedPaymentIds: [], blocked: [], nextCursor: null, hasMore: false,
  }), { restaurantId: 1, from: windowFrom, to: windowTo, limit: 2, leaseMs: 10_000, now: invocationNow });

  assert.equal(result.status, "completed", "processing should complete successfully");
  const captured = completionStore.capturedCompletionNow;
  assert.ok(captured, "completeLane should have been called");
  assert.ok(captured.getTime() > invocationNow.getTime(),
    "completion timestamp must be later than the invocation timestamp");
});


// ---------------------------------------------------------------------------
// Live wiring tests
// ---------------------------------------------------------------------------
test("live wiring, migration and cron route uphold the pagination contract", () => {
  const read = (relative: string) => readFileSync(join(process.cwd(), relative), "utf8").replace(/\r\n/g, "\n");
  const generator = read("src/lib/settlement-record-generator.ts");
  assert.match(generator, /if \(input\.paymentIds !== undefined\) \{[\s\S]*?inArray\(marketplacePayments\.id, input\.paymentIds\)[\s\S]*?\} else \{[\s\S]*?gte\(marketplacePayments\.capturedAt, input\.from\)[\s\S]*?lt\(marketplacePayments\.capturedAt, input\.to\)[\s\S]*?if \(input\.cursor\)[\s\S]*?gt\(marketplacePayments\.capturedAt, cursorAt\)[\s\S]*?eq\(marketplacePayments\.capturedAt, cursorAt\)[\s\S]*?gt\(marketplacePayments\.id, input\.cursor\.paymentId\)/);
  assert.match(generator, /inArray\(marketplacePayments\.id, input\.paymentIds\)/);
  assert.match(generator, /orderBy\(asc\(marketplacePayments\.capturedAt\), asc\(marketplacePayments\.id\)\)/);
  assert.match(generator, /\.limit\(Math\.max\(limit, input\.paymentIds\?\.length \?\? 0\) \+ 1\)/);
  assert.match(generator, /const grossPaise = order\.subtotalCents;/);

  const core = read("src/lib/settlement-record-pagination-core.ts");
  assert.doesNotMatch(core, /"drain"/);
  const store = read("src/lib/settlement-record-cursors-core.ts");
  assert.match(store, /onConflictDoUpdate/);
  assert.match(store, /onConflictDoNothing\(\{ target: \[settlementRecordDrainCursors\.restaurantId, settlementRecordDrainCursors\.lane\] \}\)/);
  assert.match(store, /leaseOwner: owner/);
  assert.match(store, /eq\(settlementRecordDrainCursors\.leaseOwner, input\.owner\),\s*\n\s*gt\(settlementRecordDrainCursors\.leaseUntil, input\.now\)/);
  assert.match(store, /eq\(settlementRecordDrainCursors\.windowFrom, claim\.from\)/);
  assert.match(store, /eq\(settlementRecordDrainCursors\.windowTo, claim\.to\)/);
  assert.match(store, /lte\(settlementRecordDrainBlocked\.retryAfter, now\)/);

  const migration = "src/db/migrations/20261225_settlement_record_drain_cursors.sql";
  assert.equal(existsSync(join(process.cwd(), migration)), true);
  assert.match(read(migration), /CREATE TABLE IF NOT EXISTS public\.settlement_record_drain_cursors/);
  assert.match(read(migration), /CREATE TABLE IF NOT EXISTS public\.settlement_record_drain_blocked/);
  assert.match(read(migration), /settlement_record_drain_cursors_cursor_pair_chk/);

  const drain = read("src/lib/settlement-record-drain.ts");
  assert.match(drain, /isEnabled\("SETTLEMENT_RECORD_GENERATION_ENABLED"\)/);
  assert.match(drain, /runSettlementDrainPage\(/);
  assert.match(drain, /resolveSettlementRecordWindow\(/);
  assert.match(read("src/lib/settlement-record-pagination-core.ts"), /MAX_RESTAURANTS_PER_DRAIN_RUN = 20/);
  assert.match(drain, /gt\(marketplacePayments\.restaurantId, afterRestaurantId\)/);
  assert.match(drain, /runRestaurantDiscoveryPage\(/);
  assert.match(core, /const leaseOwner = randomUUID\(\);/);

  const route = read("src/app/api/cron/settlement-record-generate/route.ts");
  assert.equal(route.match(/requireCronAuth\(req\)/g)?.length, 2);
  assert.match(route, /parseTimestamp\("from"\)/);
  assert.match(route, /parseTimestamp\("to"\)/);
  assert.match(route, /params\.get\("cursor"\)/);
  assert.match(route, /"Cache-Control": "no-store"/);
  assert.doesNotMatch(route, /req\.json\(\)/);

  assert.match(read("src/lib/feature-flags.ts"), /SETTLEMENT_RECORD_GENERATION_ENABLED: false/);
  for (const path of [
    "src/app/api/integrations/payments/webhook/route.ts",
    "src/app/api/orders/[code]/pay/verify/route.ts",
  ]) {
    assert.doesNotMatch(read(path), /generateSettlementRecords|drainCapturedPaymentsToSettlements/);
  }
});
