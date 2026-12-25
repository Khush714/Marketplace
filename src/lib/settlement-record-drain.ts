import "server-only";

import { and, asc, eq, gt, gte, inArray, lt } from "drizzle-orm";
import { db } from "@/db";
import { marketplacePayments } from "@/db/schema";
import { settlementRecordDrainStore } from "@/db/settlement-record-cursors";
import { settlementRecordDiscoveryStore } from "@/db/settlement-record-discovery";
import { isEnabled } from "./feature-flags";
import { PAID_STATUSES } from "./payment-security-core";
import { generateSettlementRecordsForWindow } from "./settlement-record-generator";
import { resolveSettlementRecordWindow, SettlementBlockedError } from "./settlement-record-core";
import {
  decodeDrainContinuationToken,
  runRestaurantDiscoveryPage,
  runSettlementDrainPage,
  MAX_RESTAURANTS_PER_DRAIN_RUN,
  type DrainMode,
  type DrainPageResult,
  type ProcessPageInput,
  type ProcessPageOutput,
} from "./settlement-record-pagination-core";

export { MAX_RESTAURANTS_PER_DRAIN_RUN };

export type SettlementRecordDrainResult = {
  ok: true;
  skipped: boolean;
  reason?: string;
  dryRun: boolean;
  window: { from: string; to: string; limit: number };
  lanes: DrainPageResult[];
  hasMore: boolean;
  continuation: string | null;
  restaurantsTruncated: boolean;
};

async function processSettlementPage(input: ProcessPageInput): Promise<ProcessPageOutput> {
  const generation = await generateSettlementRecordsForWindow({
    from: input.from,
    to: input.to,
    limit: input.limit,
    restaurantId: input.restaurantId,
    dryRun: input.dryRun,
    cursor: input.cursor,
    paymentIds: input.paymentIds,
  });
  return {
    processedPaymentIds: generation.processedPaymentIds,
    createdPaymentIds: generation.createdPaymentIds,
    creditedPaymentIds: generation.creditedExistingPaymentIds,
    blocked: generation.issues.map(({ paymentId, reason }) => ({ paymentId, reason })),
    nextCursor: generation.nextCursor,
    hasMore: input.paymentIds === undefined && generation.hasMore,
  };
}

async function listRestaurantsWithCapturedPayments(
  from: Date,
  to: Date,
  afterRestaurantId: number,
  limit: number,
): Promise<{ restaurantIds: number[]; truncated: boolean }> {
  const conditions = [
    eq(marketplacePayments.signatureVerified, true),
    inArray(marketplacePayments.status, [...PAID_STATUSES]),
    gte(marketplacePayments.capturedAt, from),
    lt(marketplacePayments.capturedAt, to),
  ];
  if (afterRestaurantId > 0) {
    conditions.push(gt(marketplacePayments.restaurantId, afterRestaurantId));
  }
  const rows = await db
    .selectDistinct({ restaurantId: marketplacePayments.restaurantId })
    .from(marketplacePayments)
    .where(and(...conditions))
    .orderBy(asc(marketplacePayments.restaurantId))
    .limit(limit + 1);
  return {
    restaurantIds: rows.slice(0, limit).map((r) => r.restaurantId),
    truncated: rows.length > limit,
  };
}

function laneHasMore(lane: DrainPageResult): boolean {
  return lane.hasMore || lane.status === "failed" || lane.status === "busy" || lane.status === "lease_lost";
}

/**
 * Bounded scheduled step between signature-verified capture and payout batch
 * generation. Fail-closed on the feature flag; dry-run traverses the same pages
 * without writing records, ledger entries, cursor state or blocked retry state.
 *
 * Restaurant discovery and per-restaurant `(captured_at, id)` payment lanes are
 * both bounded and resumable via continuation tokens bound to the same window.
 */
export async function drainCapturedPaymentsToSettlements(input: {
  now?: Date;
  lookbackDays?: number;
  limit?: number;
  dryRun?: boolean;
  restaurantId?: number;
  from?: Date;
  to?: Date;
  cursorToken?: string;
  owner?: string;
} = {}): Promise<SettlementRecordDrainResult> {
  const dryRun = input.dryRun === true;
  if (!isEnabled("SETTLEMENT_RECORD_GENERATION_ENABLED")) {
    return {
      ok: true,
      skipped: true,
      reason: "Settlement record generation disabled by feature flag.",
      dryRun,
      window: { from: "", to: "", limit: 0 },
      lanes: [],
      hasMore: false,
      continuation: null,
      restaurantsTruncated: false,
    };
  }

  const decoded = input.cursorToken ? decodeDrainContinuationToken(input.cursorToken) : null;
  const tokenWindow = decoded
    ? decoded.kind === "discovery"
      ? { from: decoded.discovery.from, to: decoded.discovery.to }
      : { from: decoded.restaurant.from, to: decoded.restaurant.to }
    : null;
  if (tokenWindow && (input.from !== undefined || input.to !== undefined) &&
      (input.from?.toISOString() !== tokenWindow.from || input.to?.toISOString() !== tokenWindow.to)) {
    throw new SettlementBlockedError("Continuation cursor belongs to a different window.");
  }
  if (decoded?.kind === "discovery" && input.restaurantId !== undefined) {
    throw new SettlementBlockedError("A restaurant discovery continuation cannot be used with restaurantId.");
  }
  if (decoded?.kind === "restaurant" && input.restaurantId === undefined) {
    throw new SettlementBlockedError("A continuation cursor requires restaurantId.");
  }

  const effectiveInput = tokenWindow && input.from === undefined && input.to === undefined
    ? { ...input, from: new Date(tokenWindow.from), to: new Date(tokenWindow.to) }
    : input;
  const window = resolveSettlementRecordWindow(effectiveInput);
  const base = {
    window: {
      from: window.from.toISOString(),
      to: window.to.toISOString(),
      limit: window.limit,
    },
    dryRun,
  };

  if (input.restaurantId !== undefined) {
    const lane = await runSettlementDrainPage(
      settlementRecordDrainStore,
      processSettlementPage,
      {
        ...input,
        restaurantId: input.restaurantId,
        from: input.from,
        to: input.to,
        now: input.now,
        dryRun,
      },
    );
    return {
      ok: true,
      skipped: false,
      ...base,
      lanes: [lane],
      hasMore: laneHasMore(lane),
      continuation: lane.continuation,
      restaurantsTruncated: false,
    };
  }

  const mode: DrainMode = decoded?.kind === "discovery"
    ? decoded.discovery.mode
    : input.from !== undefined || input.to !== undefined ? "backfill" : "scheduled";
  const discovery = await runRestaurantDiscoveryPage(
    {
      discover: (afterRestaurantId, limit) =>
        listRestaurantsWithCapturedPayments(window.from, window.to, afterRestaurantId, limit),
      runPage: (restaurantId, pageInput) =>
        runSettlementDrainPage(settlementRecordDrainStore, processSettlementPage, pageInput),
    },
    {
      from: window.from,
      to: window.to,
      limit: window.limit,
      mode,
      now: input.now,
      dryRun,
      owner: input.owner,
      discoveryToken: decoded?.kind === "discovery" ? input.cursorToken : undefined,
      store: settlementRecordDiscoveryStore,
    },
  );
  return {
    ok: true,
    skipped: false,
    ...base,
    lanes: discovery.lanes,
    hasMore: discovery.hasMore,
    continuation: discovery.continuation,
    restaurantsTruncated: discovery.restaurantsTruncated,
  };
}
