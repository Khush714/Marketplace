import "server-only";

import { generateBatchForRestaurant } from "@/db/settlement-batches";
import { getActiveSchedule, listActiveSettlementRestaurantIds } from "@/db/settlement-schedules";
import { isEnabled } from "@/lib/feature-flags";
import type { SettlementCycle } from "@/lib/settlement-schedule";

/**
 * Settlement batch generator orchestrator.
 *
 * Runs on a schedule (e.g. every processing day) to generate payout batches
 * for restaurants whose settlements are due. Idempotent: re-running creates no
 * duplicate batches. Safe to run in shadow mode (no money moved).
 */
export async function generateBatchesForProcessingDate(input: {
  processingDate: Date;
  restaurantIds?: number[];
  shadow?: boolean;
}): Promise<{
  processed: number;
  generated: number;
  skipped: number;
  results: { restaurantId: number; batchReference: string | null; status: string; error: string | null }[];
}> {
  if (!isEnabled("SETTLEMENT_BATCH_GENERATION_ENABLED")) {
    return {
      processed: 0, generated: 0, skipped: 0,
      results: [{ restaurantId: 0, batchReference: null, status: "disabled", error: "Batch generation is disabled by feature flag." }],
    };
  }

  const processingDate = new Date(input.processingDate);
  const restaurantIds = input.restaurantIds ?? await listActiveSettlementRestaurantIds();
  const dryRun = input.shadow === true;

  const results: { restaurantId: number; batchReference: string | null; status: string; error: string | null }[] = [];
  let generated = 0;
  let skipped = 0;

  for (const restaurantId of restaurantIds) {
    try {
      const schedule = await getActiveSchedule(restaurantId);
      if (!schedule) {
        skipped += 1;
        results.push({ restaurantId, batchReference: null, status: "no_schedule", error: null });
        continue;
      }

      const result = await generateBatchForRestaurant({
        restaurantId,
        processingDate,
        cycle: schedule.cycle as SettlementCycle,
        weeklyDay: schedule.weeklyDay,
        dryRun,
      });

      if (result.batch === null) {
        skipped += 1;
        results.push({ restaurantId, batchReference: null, status: "no_eligible_settlements", error: null });
      } else {
        generated += 1;
        results.push({
          restaurantId,
          batchReference: result.batch.reference,
          status: dryRun ? "shadow_preview" : result.batch.status,
          error: null,
        });
      }
    } catch (error) {
      results.push({
        restaurantId,
        batchReference: null,
        status: "error",
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  return {
    processed: restaurantIds.length,
    generated,
    skipped,
    results,
  };
}
