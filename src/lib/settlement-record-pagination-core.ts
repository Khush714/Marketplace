/**
 * Pure pagination and continuation policy for the captured-payment settlement
 * drain. No `server-only`, Drizzle or Next imports: the durable store and page
 * processor are injected, so every pagination, failure and concurrency case is
 * unit-testable without a database.
 *
 * The cursor is the composite `(captured_at, marketplace_payments.id)` of the
 * last payment examined on a page. Progress is persisted per
 * `(restaurant_id, lane)` and only after the whole page succeeds; a lease makes
 * overlapping cron invocations safe, and a durable blocked queue retries
 * business-blocked payments instead of skipping them forever.
 */

import { randomUUID } from "node:crypto";

import {
  MAX_SETTLEMENT_WINDOW_MS,
  resolveSettlementRecordWindow,
  SettlementBlockedError,
  type SettlementRecordWindow,
} from "./settlement-record-core";

export const SCHEDULED_DRAIN_LANE = "scheduled";
export const DEFAULT_DRAIN_LEASE_MS = 300_000;
export const MAX_BLOCKED_RETRIES_PER_PAGE = 50;
export const MAX_RESTAURANTS_PER_DRAIN_RUN = 20;
export const MAX_DISCOVERY_TOKEN_LENGTH = 8_192;
export const BLOCKED_RETRY_BASE_MS = 60_000;
export const BLOCKED_RETRY_MAX_MS = 86_400_000;
export const MAX_CURSOR_TOKEN_LENGTH = 512;

export type PaymentCursor = {
  capturedAtMs: number;
  paymentId: number;
};

export type DrainMode = "scheduled" | "backfill";

export type DrainLane = {
  restaurantId: number;
  lane: string;
};

export type CursorState = {
  id: number;
  restaurantId: number;
  lane: string;
  windowFrom: Date;
  windowTo: Date;
  cursor: PaymentCursor | null;
  pageNumber: number;
  processedCount: number;
  leaseOwner: string | null;
  leaseUntil: Date | null;
  updatedAt: Date;
};

export type BlockedPaymentRecord = {
  lane: string;
  restaurantId: number;
  paymentId: number;
  reason: string;
  attempts: number;
  lastCheckedAt: Date;
  retryAfter: Date;
};

export type BlockedPaymentIssue = {
  paymentId: number;
  reason: string;
};

export type ProcessPageInput = SettlementRecordWindow & {
  restaurantId: number;
  cursor: PaymentCursor | null;
  paymentIds?: number[];
  dryRun: boolean;
};

export type ProcessPageOutput = {
  processedPaymentIds: number[];
  createdPaymentIds: number[];
  creditedPaymentIds: number[];
  blocked: BlockedPaymentIssue[];
  nextCursor: PaymentCursor | null;
  hasMore: boolean;
};

/**
 * What a live claim must match before it can take the lane lease:
 * - `persisted`: no token, match the lane's current cursor (or create it);
 * - `cursor`: continuation token past a real payment, must match the stored cursor
 *   and the lane's recorded window;
 * - `start`: continuation token at the exact window-start sentinel, may
 *   initialize a fresh lane only when no cursor row exists.
 */
export type DrainClaim =
  | { kind: "persisted" }
  | { kind: "cursor"; cursor: PaymentCursor; from: Date; to: Date }
  | { kind: "start"; from: Date; to: Date };

/**
 * The durable operations the pagination orchestrator needs. Implemented with
 * PostgreSQL in `src/db/settlement-record-cursors.ts`.
 */
export type DrainStore = {
  readLane(lane: DrainLane): Promise<CursorState | null>;
  claimLane(
    lane: DrainLane,
    owner: string,
    claim: DrainClaim,
    leaseMs: number,
    now: Date,
  ): Promise<CursorState | null>;
  completeLane(input: {
    state: CursorState;
    owner: string;
    windowFrom: Date;
    windowTo: Date;
    cursor: PaymentCursor;
    pageNumber: number;
    processedCount: number;
    now: Date;
  }): Promise<boolean>;
  releaseLane(state: CursorState, owner: string): Promise<void>;
  renewLane(state: CursorState, owner: string, leaseMs: number, now: Date): Promise<boolean>;
  listDueBlocked(lane: string, restaurantId: number, limit: number, now: Date): Promise<BlockedPaymentRecord[]>;
  upsertBlocked(record: BlockedPaymentRecord): Promise<void>;
  resolveBlocked(lane: string, restaurantId: number, paymentIds: number[]): Promise<void>;
};

/**
 * Durable global discovery checkpoint state, keyed by processing lane
 * (mode + window). Persisted in PostgreSQL so a second cron invocation
 * resumes discovery from where the previous one left off, without needing
 * a continuation token.
 */
export type DiscoveryCheckpoint = {
  id: number;
  lane: string;
  mode: DrainMode;
  windowFrom: Date;
  windowTo: Date;
  lastRestaurantId: number;
  discoveryHasMore: boolean;
  pendingRestaurants: Array<{ restaurantId: number; cursorToken: string }>;
  retryRestaurantIds: number[];
  leaseOwner: string | null;
  leaseUntil: Date | null;
  updatedAt: Date;
};

export type DiscoveryClaim =
  | { kind: "start"; mode: DrainMode; from: Date; to: Date }
  | { kind: "persisted"; mode: DrainMode; from: Date; to: Date }
  | { kind: "reset"; mode: DrainMode; from: Date; to: Date; expectedMode: DrainMode; expectedFrom: Date; expectedTo: Date };

export type DiscoveryStore = {
  readCheckpoint(lane: string): Promise<DiscoveryCheckpoint | null>;
  claimCheckpoint(
    lane: string,
    owner: string,
    claim: DiscoveryClaim,
    leaseMs: number,
    now: Date,
  ): Promise<DiscoveryCheckpoint | null>;
  updateCheckpoint(
    lane: string,
    owner: string,
    updates: {
      lastRestaurantId?: number;
      discoveryHasMore?: boolean;
      pendingRestaurants?: Array<{ restaurantId: number; cursorToken: string }>;
      retryRestaurantIds?: number[];
    },
    now: Date,
  ): Promise<boolean>;
  releaseCheckpoint(state: DiscoveryCheckpoint, owner: string, now: Date): Promise<void>;
  resetCheckpoint(
    lane: string,
    owner: string,
    mode: string,
    windowFrom: Date,
    windowTo: Date,
    now: Date,
  ): Promise<boolean>;
};

export type ContinuationTokenPayload = {
  restaurantId: number;
  lane: string;
  from: string;
  to: string;
  mode: DrainMode;
  /** `paymentId: 0` at `from` is the window-start sentinel. */
  cursor: PaymentCursor;
};

export type DrainPageInput = {
  restaurantId: number;
  mode?: DrainMode;
  from?: Date;
  to?: Date;
  lookbackDays?: number;
  limit?: number;
  dryRun?: boolean;
  cursorToken?: string;
  now?: Date;
  owner?: string;
  leaseMs?: number;
};

export type DrainPageResult = {
  ok: boolean;
  status: "preview" | "advanced" | "completed" | "busy" | "failed" | "lease_lost";
  dryRun: boolean;
  mode: DrainMode;
  lane: string;
  window: { from: string; to: string; limit: number };
  beforeCursor: PaymentCursor | null;
  nextCursor: PaymentCursor | null;
  hasMore: boolean;
  continuation: string | null;
  processed: number;
  created: number;
  creditedExisting: number;
  blocked: number;
  blockedRetries: number;
  reason?: string;
  error?: string;
};

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Strict ascending order over the composite `(captured_at, id)` cursor. */
export function comparePaymentCursor(a: PaymentCursor, b: PaymentCursor): number {
  if (a.capturedAtMs !== b.capturedAtMs) return a.capturedAtMs < b.capturedAtMs ? -1 : 1;
  if (a.paymentId !== b.paymentId) return a.paymentId < b.paymentId ? -1 : 1;
  return 0;
}

export function isAfterPaymentCursor(candidate: PaymentCursor, cursor: PaymentCursor): boolean {
  return comparePaymentCursor(candidate, cursor) > 0;
}

/** Allows the start-of-window sentinel `paymentId: 0`; emitted cursors have id > 0. */
export function assertValidPaymentCursor(cursor: PaymentCursor): void {
  if (
    !cursor ||
    !Number.isFinite(cursor.capturedAtMs) ||
    cursor.capturedAtMs < 0 ||
    !Number.isSafeInteger(cursor.paymentId) ||
    cursor.paymentId < 0
  ) {
    throw new SettlementBlockedError("Invalid settlement drain cursor.");
  }
}

export function cursorAtWindowStart(from: Date): PaymentCursor {
  return { capturedAtMs: from.getTime(), paymentId: 0 };
}

export function isWindowStartCursor(cursor: PaymentCursor, from: Date): boolean {
  return cursor.capturedAtMs === from.getTime() && cursor.paymentId === 0;
}

export function backfillLaneKey(from: Date, to: Date): string {
  return `backfill:${from.toISOString()}:${to.toISOString()}`;
}

export function encodeContinuationCursor(payload: ContinuationTokenPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Reject malformed, oversized, cross-tenant or out-of-window tokens. */
export function decodeContinuationCursor(token: string): ContinuationTokenPayload {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_CURSOR_TOKEN_LENGTH) {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  const value = parsed as Record<string, unknown>;
  if (value.kind !== undefined) throw new SettlementBlockedError("Invalid continuation cursor.");
  if (!isPositiveInt(value.restaurantId)) throw new SettlementBlockedError("Invalid continuation cursor.");
  if (typeof value.lane !== "string" || value.lane.length === 0 || value.lane.length > 200) {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  if (value.mode !== "scheduled" && value.mode !== "backfill") {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  if (typeof value.from !== "string" || typeof value.to !== "string") {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  const from = new Date(value.from);
  const to = new Date(value.to);
  if (
    from.toISOString() !== value.from ||
    to.toISOString() !== value.to ||
    from.getTime() >= to.getTime() ||
    to.getTime() - from.getTime() > MAX_SETTLEMENT_WINDOW_MS
  ) {
    throw new SettlementBlockedError("Invalid continuation cursor window.");
  }
  const cursor = value.cursor as Partial<PaymentCursor> | null;
  if (!cursor || typeof cursor !== "object") throw new SettlementBlockedError("Invalid continuation cursor.");
  const normalized: PaymentCursor = {
    capturedAtMs: cursor.capturedAtMs as number,
    paymentId: cursor.paymentId as number,
  };
  assertValidPaymentCursor(normalized);
  if (normalized.capturedAtMs < from.getTime() || normalized.capturedAtMs >= to.getTime()) {
    throw new SettlementBlockedError("Continuation cursor is outside its window.");
  }
  if (!isPositiveInt(normalized.paymentId) && !isWindowStartCursor(normalized, from)) {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  const expectedLane = value.mode === "backfill" ? backfillLaneKey(from, to) : SCHEDULED_DRAIN_LANE;
  if (value.lane !== expectedLane) {
    throw new SettlementBlockedError("Continuation cursor lane does not match its mode or window.");
  }
  return {
    restaurantId: value.restaurantId,
    lane: value.lane,
    from: value.from,
    to: value.to,
    mode: value.mode,
    cursor: normalized,
  };
}

export type RestaurantDiscoveryCursorEntry = {
  restaurantId: number;
  cursorToken: string;
};

export type RestaurantDiscoveryTokenPayload = {
  kind: "restaurant-discovery";
  lane: string;
  from: string;
  to: string;
  mode: DrainMode;
  /** Highest restaurant id whose discovery batch has been reached. */
  lastRestaurantId: number;
  /** True while additional restaurant IDs remain undiscovered. */
  discoveryHasMore: boolean;
  /** Per-restaurant payment-page continuations still owed from earlier batches. */
  pending: RestaurantDiscoveryCursorEntry[];
  /** Incomplete restaurants whose lease was busy with no persisted cursor yet. */
  retryRestaurantIds: number[];
};

/** Carries both the discovery boundary and any unfinished per-restaurant pages. */
export function encodeRestaurantDiscoveryCursor(payload: RestaurantDiscoveryTokenPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Reject malformed, oversized, cross-window or cross-mode discovery tokens. */
export function decodeRestaurantDiscoveryCursor(token: string): RestaurantDiscoveryTokenPayload {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_DISCOVERY_TOKEN_LENGTH) {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  if (!parsed || typeof parsed !== "object") throw new SettlementBlockedError("Invalid continuation cursor.");
  const value = parsed as Record<string, unknown>;
  if (value.kind !== "restaurant-discovery") throw new SettlementBlockedError("Invalid continuation cursor.");
  if (value.mode !== "scheduled" && value.mode !== "backfill") {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  if (typeof value.from !== "string" || typeof value.to !== "string") {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  const from = new Date(value.from);
  const to = new Date(value.to);
  if (
    from.toISOString() !== value.from ||
    to.toISOString() !== value.to ||
    from.getTime() >= to.getTime() ||
    to.getTime() - from.getTime() > MAX_SETTLEMENT_WINDOW_MS
  ) {
    throw new SettlementBlockedError("Invalid continuation cursor window.");
  }
  if (!Number.isSafeInteger(value.lastRestaurantId) || (value.lastRestaurantId as number) < 0 ||
      typeof value.discoveryHasMore !== "boolean") {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  const expectedLane = value.mode === "backfill" ? backfillLaneKey(from, to) : SCHEDULED_DRAIN_LANE;
  if (value.lane !== expectedLane) {
    throw new SettlementBlockedError("Continuation cursor lane does not match its mode or window.");
  }
  if (!Array.isArray(value.pending) || value.pending.length > MAX_RESTAURANTS_PER_DRAIN_RUN ||
      !Array.isArray(value.retryRestaurantIds) || value.retryRestaurantIds.length > MAX_RESTAURANTS_PER_DRAIN_RUN) {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  const seen = new Set<number>();
  const pending: RestaurantDiscoveryCursorEntry[] = [];
  for (const entry of value.pending) {
    if (!entry || typeof entry !== "object") throw new SettlementBlockedError("Invalid continuation cursor.");
    const item = entry as Record<string, unknown>;
    if (!isPositiveInt(item.restaurantId) || typeof item.cursorToken !== "string" ||
        seen.has(item.restaurantId)) {
      throw new SettlementBlockedError("Invalid continuation cursor.");
    }
    const decoded = decodeContinuationCursor(item.cursorToken);
    if (decoded.restaurantId !== item.restaurantId ||
        decoded.from !== value.from ||
        decoded.to !== value.to ||
        decoded.mode !== value.mode ||
        decoded.lane !== expectedLane) {
      throw new SettlementBlockedError("Continuation cursor belongs to a different window or restaurant.");
    }
    seen.add(item.restaurantId);
    pending.push({ restaurantId: item.restaurantId, cursorToken: item.cursorToken });
  }
  const retryRestaurantIds: number[] = [];
  for (const id of value.retryRestaurantIds) {
    if (!isPositiveInt(id) || seen.has(id)) throw new SettlementBlockedError("Invalid continuation cursor.");
    seen.add(id);
    retryRestaurantIds.push(id);
  }
  return {
    kind: "restaurant-discovery",
    lane: expectedLane,
    from: value.from,
    to: value.to,
    mode: value.mode,
    lastRestaurantId: value.lastRestaurantId as number,
    discoveryHasMore: value.discoveryHasMore as boolean,
    pending,
    retryRestaurantIds,
  };
}

export type DrainContinuationToken =
  | { kind: "restaurant"; restaurant: ContinuationTokenPayload }
  | { kind: "discovery"; discovery: RestaurantDiscoveryTokenPayload };

/** Distinguish per-restaurant payment continuations from discovery tokens. */
export function decodeDrainContinuationToken(token: string): DrainContinuationToken {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    throw new SettlementBlockedError("Invalid continuation cursor.");
  }
  if (parsed && typeof parsed === "object" &&
      (parsed as Record<string, unknown>).kind === "restaurant-discovery") {
    return { kind: "discovery", discovery: decodeRestaurantDiscoveryCursor(token) };
  }
  return { kind: "restaurant", restaurant: decodeContinuationCursor(token) };
}

/** Bounded exponential backoff so blocked payments are retried, never dropped. */
export function computeBlockedRetryAfter(now: Date, attempts: number): Date {
  const exponent = Math.min(Math.max(attempts - 1, 0), 16);
  const delayMs = Math.min(BLOCKED_RETRY_BASE_MS * 2 ** exponent, BLOCKED_RETRY_MAX_MS);
  return new Date(now.getTime() + delayMs);
}

function uniqueIds(ids: number[]): number[] {
  return Array.from(new Set(ids));
}

function cursorWithinWindow(cursor: PaymentCursor, from: Date, to: Date): boolean {
  return cursor.capturedAtMs >= from.getTime() && cursor.capturedAtMs < to.getTime();
}

function applyBlockedState(
  store: DrainStore,
  lane: string,
  restaurantId: number,
  output: ProcessPageOutput,
  now: Date,
  due: BlockedPaymentRecord[],
): Promise<void> {
  const processed = new Set(output.processedPaymentIds);
  const blockedMap = new Map(output.blocked.map((issue) => [issue.paymentId, issue.reason]));
  const resolved = uniqueIds(Array.from(processed).filter((id) => !blockedMap.has(id)));
  return (async () => {
    if (resolved.length > 0) await store.resolveBlocked(lane, restaurantId, resolved);
    const dueById = new Map(due.map((b) => [b.paymentId, b]));
    for (const [paymentId, reason] of blockedMap) {
      const attempts = (dueById.get(paymentId)?.attempts ?? 0) + 1;
      await store.upsertBlocked({
        lane,
        restaurantId,
        paymentId,
        reason,
        attempts,
        lastCheckedAt: now,
        retryAfter: computeBlockedRetryAfter(now, attempts),
      });
    }
  })();
}

/**
 * Process one bounded page for one restaurant. On any hard failure the cursor
 * is never advanced past the failed position and the lease is released, so the
 * next invocation retries the same page without losing payments.
 */
export async function runSettlementDrainPage(
  store: DrainStore,
  processor: (input: ProcessPageInput) => Promise<ProcessPageOutput>,
  input: DrainPageInput,
): Promise<DrainPageResult> {
  const now = input.now ?? new Date();
  const token = input.cursorToken ? decodeContinuationCursor(input.cursorToken) : null;
  if (token && token.restaurantId !== input.restaurantId) {
    throw new SettlementBlockedError("Continuation cursor belongs to a different restaurant.");
  }
  const hasExplicitWindow = input.from !== undefined || input.to !== undefined;
  if (token && hasExplicitWindow &&
      (token.from !== input.from?.toISOString() || token.to !== input.to?.toISOString())) {
    throw new SettlementBlockedError("Continuation cursor belongs to a different window.");
  }

  const window = token && !hasExplicitWindow
    ? {
        from: new Date(token.from),
        to: new Date(token.to),
        limit: resolveSettlementRecordWindow({ ...input, now }).limit,
      }
    : resolveSettlementRecordWindow({ ...input, now });
  if (!token && window.to.getTime() > now.getTime()) {
    throw new SettlementBlockedError("Settlement record window cannot extend into the future.");
  }
  if (token && (window.from.toISOString() !== token.from || window.to.toISOString() !== token.to)) {
    throw new SettlementBlockedError("Continuation cursor belongs to a different window.");
  }

  const mode: DrainMode = token ? token.mode : input.mode ?? (hasExplicitWindow ? "backfill" : "scheduled");
  const lane = token
    ? token.lane
    : mode === "backfill" ? backfillLaneKey(window.from, window.to) : SCHEDULED_DRAIN_LANE;
  const drainLane: DrainLane = { restaurantId: input.restaurantId, lane };
  const dryRun = input.dryRun === true;
  const leaseMs = input.leaseMs ?? DEFAULT_DRAIN_LEASE_MS;
  const leaseOwner = randomUUID();

  // Heartbeat state for lease renewal during live processing. Renewal keeps
  // the lane lease alive while blocked retries and payment processing run.
  let leaseLost = false;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let heartbeatPromise: Promise<void> | null = null;

  const renewLease = async (): Promise<void> => {
    // Prevent overlapping renewal calls.
    if (heartbeatPromise) return;
    if (!heartbeatTimer || !claimed) return; // already stopped or no claim

    heartbeatPromise = (async () => {
      try {
        const renewalNow = new Date();
        const renewed = await store.renewLane(claimed, leaseOwner, leaseMs, renewalNow);
        if (!renewed) {
          leaseLost = true;
          const timer = heartbeatTimer;
          if (timer) {
            clearInterval(timer);
            heartbeatTimer = null;
          }
        }
      } catch {
        // A rejected renewLane means the lease is lost.
        leaseLost = true;
        const timer = heartbeatTimer;
        if (timer) {
          clearInterval(timer);
          heartbeatTimer = null;
        }
      } finally {
        heartbeatPromise = null;
      }
    })();

    await heartbeatPromise;
  };

  if (!dryRun) {
    heartbeatTimer = setInterval(() => {
      void renewLease();
    }, Math.max(100, Math.floor(leaseMs / 2)));
  }

  const result = (status: DrainPageResult["status"], overrides: Partial<DrainPageResult> = {}): DrainPageResult => ({
    ok: status !== "failed" && status !== "lease_lost",
    status,
    dryRun,
    mode,
    lane,
    window: {
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      limit: window.limit,
    },
    beforeCursor: null,
    nextCursor: null,
    hasMore: false,
    continuation: null,
    processed: 0,
    created: 0,
    creditedExisting: 0,
    blocked: 0,
    blockedRetries: 0,
    ...overrides,
  });

  const stopHeartbeat = async (): Promise<void> => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    // Await any in-flight renewal so we don't leave unhandled promises.
    if (heartbeatPromise) {
      await heartbeatPromise;
    }
  };

  const continuationFor = (cursor: PaymentCursor): string => encodeContinuationCursor({
    restaurantId: input.restaurantId,
    lane,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    mode,
    cursor,
  });

  // Dry run: traverse the exact same pages as live processing, including due
  // blocked retries, but never claim or update cursor/blocked state.
  if (dryRun) {
    const state = await store.readLane(drainLane);
    const persisted = state?.cursor && cursorWithinWindow(state.cursor, window.from, window.to)
      ? state.cursor
      : null;
    const startCursor = token?.cursor ?? persisted ?? cursorAtWindowStart(window.from);
    assertValidPaymentCursor(startCursor);
    const due = await store.listDueBlocked(lane, input.restaurantId, Math.min(window.limit, MAX_BLOCKED_RETRIES_PER_PAGE), now);
    const preview = await processor({
      ...window,
      restaurantId: input.restaurantId,
      cursor: startCursor,
      paymentIds: due.length > 0 ? due.map((b) => b.paymentId) : undefined,
      dryRun: true,
    });
    const nextCursor = preview.nextCursor ?? startCursor;
    return result("preview", {
      beforeCursor: startCursor,
      nextCursor,
      hasMore: preview.hasMore,
      continuation: continuationFor(nextCursor),
      processed: preview.processedPaymentIds.length,
      created: preview.createdPaymentIds.length,
      creditedExisting: preview.creditedPaymentIds.length,
      blocked: preview.blocked.length,
      blockedRetries: due.length,
    });
  }

  // Every live run — scheduled, backfill or token continuation — takes the
  // restaurant lane lease. A start-sentinel token may initialize a fresh lane
  // only when no cursor row exists; other tokens must match the stored cursor,
  // so overlapping continuations conflict instead of processing a page twice.
  const claim: DrainClaim = token
    ? isWindowStartCursor(token.cursor, window.from)
      ? { kind: "start", from: window.from, to: window.to }
      : { kind: "cursor", cursor: token.cursor, from: window.from, to: window.to }
    : { kind: "persisted" };
  const claimed = await store.claimLane(drainLane, leaseOwner, claim, leaseMs, now);
  if (!claimed) {
    await stopHeartbeat();
    const state = await store.readLane(drainLane);
    const cursor = state?.cursor && cursorWithinWindow(state.cursor, window.from, window.to)
      ? state.cursor
      : null;
    return result("busy", {
      reason: "Another run holds the settlement drain cursor lease.",
      beforeCursor: cursor,
      nextCursor: cursor,
      continuation: cursor ? continuationFor(cursor) : null,
    });
  }

  const persisted = claimed.cursor && cursorWithinWindow(claimed.cursor, window.from, window.to)
    ? claimed.cursor
    : null;
  const startCursor = token?.cursor ?? persisted ?? cursorAtWindowStart(window.from);
  assertValidPaymentCursor(startCursor);

  try {
    const due = await store.listDueBlocked(lane, input.restaurantId, Math.min(window.limit, MAX_BLOCKED_RETRIES_PER_PAGE), now);
    let blockedRetries = 0;
    if (due.length > 0) {
      const retryOutput = await processor({
        ...window,
        restaurantId: input.restaurantId,
        cursor: startCursor,
        paymentIds: due.map((b) => b.paymentId),
        dryRun: false,
      });
      await applyBlockedState(store, lane, input.restaurantId, retryOutput, now, due);
      blockedRetries = due.length;
    }

    const output = await processor({
      ...window,
      restaurantId: input.restaurantId,
      cursor: startCursor,
      dryRun: false,
    });
    await applyBlockedState(store, lane, input.restaurantId, output, now, due);
    const nextCursor = output.nextCursor ?? startCursor;
    assertValidPaymentCursor(nextCursor);

    if (leaseLost) {
      await stopHeartbeat();
      return result("lease_lost", {
        reason: "Lease renewal failed; no page was marked complete.",
        beforeCursor: startCursor,
        nextCursor,
        hasMore: true,
        continuation: continuationFor(nextCursor),
        processed: output.processedPaymentIds.length,
        created: output.createdPaymentIds.length,
        creditedExisting: output.creditedPaymentIds.length,
        blocked: output.blocked.length,
        blockedRetries,
      });
    }

    // Stop the heartbeat and await any in-flight renewal before completing.
    await stopHeartbeat();
    const completionNow = new Date();
    const completed = await store.completeLane({
      state: claimed,
      owner: leaseOwner,
      windowFrom: window.from,
      windowTo: window.to,
      cursor: nextCursor,
      pageNumber: claimed.pageNumber + 1,
      processedCount: claimed.processedCount + output.processedPaymentIds.length,
      now: completionNow,
    });
    if (!completed) {
      return result("lease_lost", {
        reason: "Cursor lease was lost before the page completed; no page was marked complete.",
        beforeCursor: startCursor,
        nextCursor,
        hasMore: true,
        continuation: continuationFor(nextCursor),
        processed: output.processedPaymentIds.length,
        created: output.createdPaymentIds.length,
        creditedExisting: output.creditedPaymentIds.length,
        blocked: output.blocked.length,
        blockedRetries,
      });
    }

    return result(output.hasMore ? "advanced" : "completed", {
      beforeCursor: startCursor,
      nextCursor,
      hasMore: output.hasMore,
      continuation: continuationFor(nextCursor),
      processed: output.processedPaymentIds.length,
      created: output.createdPaymentIds.length,
      creditedExisting: output.creditedPaymentIds.length,
      blocked: output.blocked.length,
      blockedRetries,
    });
  } catch (error) {
    await stopHeartbeat();
    if (leaseLost) {
      return result("lease_lost", {
        reason: "Lease renewal failed; cursor was not advanced.",
        beforeCursor: startCursor,
        nextCursor: startCursor,
        hasMore: true,
        continuation: continuationFor(startCursor),
      });
    }
    try {
      await store.releaseLane(claimed, leaseOwner);
    } catch {
      // Keep the original failure; the lease expires on its own if release fails.
    }
    return result("failed", {
      reason: "Page failed; cursor was not advanced.",
      error: error instanceof Error ? error.message : "Unknown error",
      beforeCursor: startCursor,
      nextCursor: startCursor,
      hasMore: true,
      continuation: continuationFor(startCursor),
    });
  }
}

export type RestaurantDiscoveryPageInput = {
  from: Date;
  to: Date;
  limit: number;
  mode: DrainMode;
  now?: Date;
  dryRun?: boolean;
  owner?: string;
  leaseMs?: number;
  discoveryToken?: string;
  /** Optional durable discovery checkpoint store. When provided, discovery
   *  state is read from and written to the store instead of relying solely on
   *  continuation tokens, so independent cron invocations can resume without
   *  a token. Dry runs never write. */
  store?: DiscoveryStore;
};

export type RestaurantDiscoveryPageResult = {
  restaurantIds: number[];
  lanes: DrainPageResult[];
  hasMore: boolean;
  restaurantsTruncated: boolean;
  continuation: string | null;
  /** Busy/lease status when the checkpoint could not be claimed. */
  status?: "busy" | "advanced" | "completed" | "lease_lost";
  dryRun?: boolean;
  mode?: DrainMode;
  lane?: string;
  window?: { from: string; to: string; limit: number };
  reason?: string;
};

/**
 * Bounded, resumable restaurant discovery. Unfinished payment pages from the
 * previous discovery batch are always drained before discovering the next
 * slice of restaurants, so no restaurant is starved and `hasMore` stays true
 * until both payment pages and discovery are exhausted.
 */
export async function runRestaurantDiscoveryPage(
  deps: {
    discover: (afterRestaurantId: number, limit: number) => Promise<{ restaurantIds: number[]; truncated: boolean }>;
    runPage: (restaurantId: number, input: DrainPageInput) => Promise<DrainPageResult>;
  },
  input: RestaurantDiscoveryPageInput,
): Promise<RestaurantDiscoveryPageResult> {
  const token = input.discoveryToken ? decodeRestaurantDiscoveryCursor(input.discoveryToken) : null;
  if (token && (
    token.from !== input.from.toISOString() ||
    token.to !== input.to.toISOString() ||
    token.mode !== input.mode
  )) {
    throw new SettlementBlockedError("Continuation cursor belongs to a different window.");
  }
  // Each discovery invocation gets a unique lease identity, independent of the
  // supplied owner. This prevents two invocations that happen to supply the
  // same owner string from interfering with each other's leases on the shared
  // discovery checkpoint lane. The supplied owner is preserved for logical /
  // audit purposes but is never used for lease compare-and-set.
  const leaseOwner = randomUUID();
  const now = input.now ?? new Date();
  const dryRun = input.dryRun === true;
  const lane = input.mode === "backfill"
    ? backfillLaneKey(input.from, input.to)
    : SCHEDULED_DRAIN_LANE;
  const store = input.store;
  const leaseMs = input.leaseMs ?? DEFAULT_DRAIN_LEASE_MS;

  // When a durable store is available and this is a live (non-dry-run)
  // invocation, claim the global checkpoint lease so independent cron
  // invocations resume from persisted state without needing a continuation
  // token. The claim is compare-and-set on lease_owner and lease_until, so
  // overlapping workers cannot both advance the same lane. Dry runs never
  // claim or write persistent checkpoints.
  let checkpoint: DiscoveryCheckpoint | null = null;
  let claimed = false;
  if (store && !dryRun) {
    const existing = await store.readCheckpoint(lane);
    const windowMatches = existing
      ? existing.windowFrom.getTime() === input.from.getTime() &&
        existing.windowTo.getTime() === input.to.getTime() &&
        existing.mode === input.mode
      : false;

    // Determine the claim kind. When the window changed for an existing
    // checkpoint, we skip the initial claim and go straight to reset below
    // (a "start" claim would fail because the row already exists).
    let initialClaim: DiscoveryClaim | null = null;
    if (token) {
      initialClaim = { kind: "persisted", mode: input.mode, from: input.from, to: input.to };
    } else if (windowMatches) {
      initialClaim = { kind: "persisted", mode: input.mode, from: input.from, to: input.to };
    } else if (!existing) {
      initialClaim = { kind: "start", mode: input.mode, from: input.from, to: input.to };
    }

    if (initialClaim) {
      checkpoint = await store.claimCheckpoint(lane, leaseOwner, initialClaim, leaseMs, now);
      if (!checkpoint) {
        return {
          restaurantIds: [],
          lanes: [],
          hasMore: false,
          restaurantsTruncated: false,
          continuation: null,
          status: "busy",
          dryRun,
          mode: input.mode,
          lane,
          window: {
            from: input.from.toISOString(),
            to: input.to.toISOString(),
            limit: input.limit,
          },
          reason: "Another run holds the settlement discovery checkpoint lease.",
        };
      }
      claimed = true;
    }

    // A discovery token must match the claimed checkpoint's lane and mode.
    if (token && checkpoint && (token.lane !== checkpoint.lane || token.mode !== checkpoint.mode)) {
      await store.releaseCheckpoint(checkpoint, leaseOwner, now);
      throw new SettlementBlockedError("Continuation cursor belongs to a different window.");
    }

    // When the processing window changed for an existing checkpoint, use a
    // "reset" claim to atomically adopt the checkpoint for the new window.
    // The reset claim verifies that the stored mode/window still match the
    // values read at the start of this invocation, preventing a stale worker
    // from overwriting a newer checkpoint after its lease was released.
    if (!token && existing && !windowMatches) {
      checkpoint = await store.claimCheckpoint(lane, leaseOwner, {
        kind: "reset",
        mode: input.mode,
        from: input.from,
        to: input.to,
        expectedMode: existing.mode,
        expectedFrom: existing.windowFrom,
        expectedTo: existing.windowTo,
      }, leaseMs, now);
      if (!checkpoint) {
        return {
          restaurantIds: [],
          lanes: [],
          hasMore: false,
          restaurantsTruncated: false,
          continuation: null,
          status: "busy",
          dryRun,
          mode: input.mode,
          lane,
          window: {
            from: input.from.toISOString(),
            to: input.to.toISOString(),
            limit: input.limit,
          },
          reason: "Another run holds the settlement discovery checkpoint lease.",
        };
      }
      claimed = true;
      checkpoint = {
        ...checkpoint,
        lastRestaurantId: 0,
        discoveryHasMore: true,
        pendingRestaurants: [],
        retryRestaurantIds: [],
      };
    }
  } else if (store) {
    // Dry run: read the persisted checkpoint for state without claiming it.
    checkpoint = await store.readCheckpoint(lane);
  }

  try {
    // Starting state: durable checkpoint (DB) takes precedence, then token,
    // then fresh state. This lets a second invocation resume without a token.
    const pendingEntries = checkpoint?.pendingRestaurants ?? token?.pending ?? [];
    const retryIds = checkpoint?.retryRestaurantIds ?? token?.retryRestaurantIds ?? [];
    let lastRestaurantId = checkpoint?.lastRestaurantId ?? token?.lastRestaurantId ?? 0;
    let discoveryHasMore = checkpoint?.discoveryHasMore ?? token?.discoveryHasMore ?? true;

    const restaurantIds: number[] = [];
    const lanes: DrainPageResult[] = [];

    // Drain unfinished payment pages from the previous discovery batch first,
    // so no restaurant is starved and hasMore stays true until exhausted.
    for (const entry of pendingEntries) {
      restaurantIds.push(entry.restaurantId);
      lanes.push(await deps.runPage(entry.restaurantId, {
        restaurantId: entry.restaurantId,
        mode: input.mode,
        from: input.from,
        to: input.to,
        limit: input.limit,
        cursorToken: entry.cursorToken,
        dryRun: input.dryRun,
        now,
        owner: leaseOwner,
        leaseMs: input.leaseMs,
      }));
    }
    for (const restaurantId of retryIds) {
      if (restaurantIds.includes(restaurantId)) continue;
      restaurantIds.push(restaurantId);
      lanes.push(await deps.runPage(restaurantId, {
        restaurantId,
        mode: input.mode,
        from: input.from,
        to: input.to,
        limit: input.limit,
        dryRun: input.dryRun,
        now,
        owner: leaseOwner,
        leaseMs: input.leaseMs,
      }));
    }

    // Discover new restaurants up to the per-run capacity.
    const capacity = MAX_RESTAURANTS_PER_DRAIN_RUN - lanes.length;
    if (capacity > 0 && discoveryHasMore) {
      const discovered = await deps.discover(lastRestaurantId, capacity);
      discoveryHasMore = discovered.truncated;
      for (const restaurantId of discovered.restaurantIds.slice(0, capacity)) {
        if (restaurantIds.includes(restaurantId)) continue;
        restaurantIds.push(restaurantId);
        lastRestaurantId = Math.max(lastRestaurantId, restaurantId);
        lanes.push(await deps.runPage(restaurantId, {
          restaurantId,
          mode: input.mode,
          from: input.from,
          to: input.to,
          limit: input.limit,
          dryRun: input.dryRun,
          now,
          owner: leaseOwner,
          leaseMs: input.leaseMs,
        }));
      }
    }

    // Build pending and retry lists from incomplete lanes.
    const pending: RestaurantDiscoveryCursorEntry[] = [];
    const retryRestaurantIds: number[] = [];
    for (let index = 0; index < lanes.length; index++) {
      const laneResult = lanes[index];
      const incomplete = laneResult.hasMore || laneResult.status === "failed" ||
        laneResult.status === "busy" || laneResult.status === "lease_lost";
      if (!incomplete) continue;
      if (laneResult.continuation) {
        pending.push({ restaurantId: restaurantIds[index], cursorToken: laneResult.continuation });
      } else {
        retryRestaurantIds.push(restaurantIds[index]);
      }
    }

    const hasMore = discoveryHasMore || pending.length > 0 || retryRestaurantIds.length > 0;

    // Persist checkpoint state and release the lease (never on dry run).
    // If updateCheckpoint returns false, the lease was lost (expired or
    // reclaimed by another worker); do not report success and do not release
    // a lease that no longer belongs to this invocation.
    if (store && claimed && checkpoint && !dryRun) {
      const persisted = await store.updateCheckpoint(lane, leaseOwner, {
        lastRestaurantId,
        discoveryHasMore,
        pendingRestaurants: pending,
        retryRestaurantIds,
      }, now);
      if (!persisted) {
        return {
          restaurantIds,
          lanes,
          hasMore: true,
          restaurantsTruncated: discoveryHasMore,
          continuation: null,
          status: "lease_lost",
          dryRun,
          mode: input.mode,
          lane,
          window: {
            from: input.from.toISOString(),
            to: input.to.toISOString(),
            limit: input.limit,
          },
          reason: "Checkpoint lease was lost before persistence; no durable progress recorded.",
        };
      }
      await store.releaseCheckpoint(checkpoint, leaseOwner, now);
    }

    if (!hasMore) {
      return { restaurantIds, lanes, hasMore: false, restaurantsTruncated: false, continuation: null };
    }
    return {
      restaurantIds,
      lanes,
      hasMore: true,
      restaurantsTruncated: discoveryHasMore,
      continuation: encodeRestaurantDiscoveryCursor({
        kind: "restaurant-discovery",
        lane,
        from: input.from.toISOString(),
        to: input.to.toISOString(),
        mode: input.mode,
        lastRestaurantId,
        discoveryHasMore,
        pending,
        retryRestaurantIds,
      }),
    };
  } catch (error) {
    // Release the lease on any failure so the next invocation can claim it.
    if (store && claimed && checkpoint) {
      try {
        await store.releaseCheckpoint(checkpoint, leaseOwner, now);
      } catch {
        // Lease expires on its own if release fails.
      }
    }
    throw error;
  }
}
