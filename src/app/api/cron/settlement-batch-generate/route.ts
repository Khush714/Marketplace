import { NextRequest, NextResponse } from "next/server";
import { generateBatchesForProcessingDate } from "@/lib/settlement-batch-generator";
import { autoApprovePendingRequests } from "@/lib/schedule-change-service";
import { requireCronAuth } from "@/lib/cron-auth";
import { isEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Scheduled settlement batch generation.
 *
 * Runs once per processing day (Asia/Kolkata) to generate payout batches for
 * all restaurants whose settlements are due. Idempotent: re-running creates no
 * duplicate batches. Safe to run in shadow mode with
 * SETTLEMENT_BATCH_GENERATION_ENABLED unset.
 *
 * Stages (set via feature flags / env):
 *   Stage 1 (internal/test):      Only restaurants with internal/test IDs.
 *   Stage 2 (selected real):      A configured allowlist of restaurant IDs.
 *   Stage 3 (all eligible):       Every restaurant with an active schedule.
 *
 * The stage is controlled by SETTLEMENT_BATCH_GENERATION_ENABLED and the
 * optional BATCH_GENERATION_RESTAURANT_IDS env var (comma-separated allowlist).
 * When unset, all restaurants with active schedules are processed.
 */
async function run() {
  if (!isEnabled("SETTLEMENT_BATCH_GENERATION_ENABLED")) {
    return NextResponse.json(
      { ok: true, skipped: true, reason: "Batch generation disabled by feature flag." },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  // Apply eligible cycle-change requests before generation so boundaries are respected.
  const scheduleChanges = isEnabled("SETTLEMENT_SCHEDULE_AUTOMATION_ENABLED")
    ? await autoApprovePendingRequests({ limit: 100 })
    : { processed: 0, approved: 0, skipped: 0, results: [] as const };

  // Use Asia/Kolkata "today" for the processing date so the daily cutoff and
  // weekly Friday logic align with the restaurant-facing schedule.
  const now = new Date();
  const ist = new Date(now.getTime() + 5 * 3_600_000 + 30 * 60_000);
  const processingDate = new Date(
    Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()),
  );

  const restaurantIdsRaw = process.env.BATCH_GENERATION_RESTAURANT_IDS;
  let restaurantIds: number[] | undefined;

  if (restaurantIdsRaw !== undefined && restaurantIdsRaw.trim() !== "") {
    const entries = restaurantIdsRaw.split(",").map((value) => value.trim());
    const parsedIds = entries.map((value) => Number(value));

    const invalid =
      entries.some((value) => !/^[1-9]\d*$/.test(value)) ||
      parsedIds.some((value) => !Number.isSafeInteger(value) || value <= 0) ||
      new Set(parsedIds).size !== parsedIds.length;

    if (invalid) {
      return NextResponse.json(
        {
          ok: false,
          error: "Invalid BATCH_GENERATION_RESTAURANT_IDS. Provide unique, positive integer IDs separated by commas.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    restaurantIds = parsedIds;
  }

  const result = await generateBatchesForProcessingDate({
    processingDate,
    restaurantIds,
    shadow: false,
  });

  return NextResponse.json(
    { ok: true, scheduleChanges, ...result, processingDate: processingDate.toISOString() },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  return run();
}

export async function GET(req: NextRequest) {
  const denied = requireCronAuth(req);
  if (denied) return denied;
  return run();
}
