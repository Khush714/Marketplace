import { NextRequest, NextResponse } from "next/server";

import { requireCronAuth } from "@/lib/cron-auth";
import { drainCapturedPaymentsToSettlements } from "@/lib/settlement-record-drain";
import { SettlementBlockedError } from "@/lib/settlement-record-core";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Separate scheduled step that converts signature-verified captured payments
 * into eligible settlement records and their single `order_eligible` Available
 * ledger credit, before the daily payout batch scheduler consumes them.
 *
 * Bounded per run (default 100 payments, 7-day lookback) with a durable
 * `(captured_at, id)` continuation cursor per restaurant. `?dryRun=1` traverses
 * the same pages without any writes. Fail-closed until
 * SETTLEMENT_RECORD_GENERATION_ENABLED is set. `?restaurantId=`, `?from=` +
 * `?to=` and `?cursor=` support staged rollout and bounded historical backfill.
 */
async function run(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const dryRunRaw = params.get("dryRun");
  let dryRun = false;
  if (dryRunRaw !== null) {
    const normalized = dryRunRaw.toLowerCase();
    if (["1", "true", "on"].includes(normalized)) dryRun = true;
    else if (!["0", "false", "off"].includes(normalized)) {
      return NextResponse.json(
        { ok: false, error: "Invalid dryRun parameter." },
        { status: 400, headers: NO_STORE },
      );
    }
  }

  const optionalInt = (name: string): number | undefined | null => {
    const raw = params.get(name);
    if (raw === null) return undefined;
    if (!/^[1-9]\d*$/.test(raw)) return null;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  };

  const limit = optionalInt("limit");
  const lookbackDays = optionalInt("lookbackDays");
  const restaurantId = optionalInt("restaurantId");
  if (limit === null || lookbackDays === null || restaurantId === null) {
    return NextResponse.json(
      { ok: false, error: "limit, lookbackDays and restaurantId must be positive integers." },
      { status: 400, headers: NO_STORE },
    );
  }

  const parseTimestamp = (name: string): Date | undefined | null => {
    const raw = params.get(name);
    if (raw === null) return undefined;
    if (!ISO_TIMESTAMP.test(raw)) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? new Date(ms) : null;
  };
  const from = parseTimestamp("from");
  const to = parseTimestamp("to");
  if (from === null || to === null) {
    return NextResponse.json(
      { ok: false, error: "from and to must be valid ISO timestamps." },
      { status: 400, headers: NO_STORE },
    );
  }
  if ((from === undefined) !== (to === undefined)) {
    return NextResponse.json(
      { ok: false, error: "from and to must be supplied together for a historical backfill." },
      { status: 400, headers: NO_STORE },
    );
  }

  const cursor = params.get("cursor") ?? undefined;
  if (cursor !== undefined && cursor.length > 512) {
    return NextResponse.json(
      { ok: false, error: "Invalid continuation cursor." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const result = await drainCapturedPaymentsToSettlements({
      dryRun,
      limit,
      lookbackDays,
      restaurantId,
      from,
      to,
      cursorToken: cursor,
    });
    return NextResponse.json(result, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof SettlementBlockedError) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 400, headers: NO_STORE },
      );
    }
    throw error;
  }
}

export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  return run(req);
}

export async function GET(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  return run(req);
}
