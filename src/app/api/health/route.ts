import { db } from "@/db";
import { sql } from "drizzle-orm";
import {
  merchantPayoutBatches,
  settlementSchedules,
  marketplacePayoutInstructions,
  settlementRecords,
} from "@/db/schema";
import { eq, gt } from "drizzle-orm";
import { isEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

/**
 * Extended health check. Verifies DB round-trip plus payout-system readiness:
 *   - Database connectivity
 *   - Feature flags for payout capabilities
 *   - Settlement schedules exist for active restaurants
 *   - Recent batch activity (batches created in last 48h)
 *   - Payout instructions table accessible
 *
 * Never returns secrets — only booleans, counts and classified failure reasons.
 */
export async function GET() {
  const checks: Record<string, unknown> = {};
  let healthy = true;

  // 1. Database round-trip.
  let dbOk = false;
  try {
    await db.execute(sql`select 1`);
    dbOk = true;
  } catch {
    // fall through, healthy = false
  }
  checks.database = dbOk;
  if (!dbOk) healthy = false;

  // 2. Feature flags.
  const flags = {
    SETTLEMENT_BATCH_GENERATION_ENABLED: isEnabled("SETTLEMENT_BATCH_GENERATION_ENABLED"),
    PAYOUT_EXECUTION_ENABLED: isEnabled("PAYOUT_EXECUTION_ENABLED"),
    PAYOUT_WEBHOOKS_ENABLED: isEnabled("PAYOUT_WEBHOOKS_ENABLED"),
    MERCHANT_SETTLEMENT_MIRROR_ENABLED: isEnabled("MERCHANT_SETTLEMENT_MIRROR_ENABLED"),
    FINANCIAL_RECONCILIATION_V2_ENABLED: isEnabled("FINANCIAL_RECONCILIATION_V2_ENABLED"),
  };
  checks.flags = flags;

  // 3. Settlement schedules exist.
  let scheduleCount = 0;
  try {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(settlementSchedules)
      .where(eq(settlementSchedules.status, "active"));
    scheduleCount = Number(count ?? 0);
  } catch {
    // table may not exist yet in pre-migration deployments
  }
  checks.activeSchedules = scheduleCount;

  // 4. Recent batch activity (last 48h).
  let recentBatchCount = 0;
  try {
    const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(merchantPayoutBatches)
      .where(gt(merchantPayoutBatches.createdAt, cutoff));
    recentBatchCount = Number(count ?? 0);
  } catch {
    // table may not exist yet
  }
  checks.recentBatches48h = recentBatchCount;

  // 5. Payout instructions table accessible.
  let payoutInstructionsOk = false;
  try {
    await db
      .select({ id: marketplacePayoutInstructions.id })
      .from(marketplacePayoutInstructions)
      .limit(1);
    payoutInstructionsOk = true;
  } catch {
    // fall through
  }
  checks.payoutInstructionsAccessible = payoutInstructionsOk;

  // 6. Settlement records table accessible.
  let settlementRecordsOk = false;
  try {
    await db
      .select({ id: settlementRecords.id })
      .from(settlementRecords)
      .limit(1);
    settlementRecordsOk = true;
  } catch {
    // fall through
  }
  checks.settlementRecordsAccessible = settlementRecordsOk;

  const ok = healthy && dbOk && payoutInstructionsOk && settlementRecordsOk;

  return Response.json(
    {
      ok,
      checks,
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
