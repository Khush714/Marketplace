import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { requireOpsToken } from "@/lib/ops-auth";
import { settlementScheduleRequests } from "@/db/schema";

export const dynamic = "force-dynamic";

/**
 * Admin: list settlement schedule change requests.
 * Requires ops token. Used by the ops console to review merchant requests
 * to change their settlement cycle (DAILY/T1/T2/WEEKLY) and approve or reject them.
 * When x-restaurant-id header is present, results are scoped to that restaurant.
 */
export async function GET(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  try {
    const restaurantIdHeader = req.headers.get("x-restaurant-id") ?? "";
    const restaurantId = /^\d+$/.test(restaurantIdHeader) ? Number(restaurantIdHeader) : null;

    const where = restaurantId != null
      ? eq(settlementScheduleRequests.restaurantId, restaurantId)
      : undefined;

    const rows = await db
      .select()
      .from(settlementScheduleRequests)
      .where(where)
      .orderBy(desc(settlementScheduleRequests.createdAt))
      .limit(200);

    return NextResponse.json(
      {
        ok: true,
        requests: rows.map((row) => ({
          id: row.id,
          restaurantId: row.restaurantId,
          currentScheduleId: row.currentScheduleId ?? null,
          requestedCycle: row.requestedCycle,
          requestedWeeklyDay: row.requestedWeeklyDay ?? null,
          requestedEffectiveAt: row.requestedEffectiveAt?.toISOString() ?? null,
          requestedBy: row.requestedBy,
          reason: row.reason ?? null,
          idempotencyKey: row.idempotencyKey,
          decision: row.decision,
          decisionReason: row.decisionReason ?? null,
          eligibilitySnapshot: row.eligibilitySnapshot,
          policyVersion: row.policyVersion ?? null,
          reviewedBy: row.reviewedBy ?? null,
          decidedAt: row.decidedAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch schedule change requests." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
