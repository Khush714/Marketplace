import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireOpsToken } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { adminApproveScheduleChange } from "@/lib/schedule-change-service";
import { createMerchantNotification } from "@/lib/merchant-notifications";
import { db } from "@/db";
import { settlementScheduleRequests } from "@/db/schema";

type RouteContext = { params: Promise<{ id: string }> };

/** Approve a schedule change request (admin override). Activates the new
 * settlement schedule from the next eligible boundary and notifies the
 * merchant of the decision. */
export async function POST(req: NextRequest, context: RouteContext) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body as Record<string, unknown>;

  const { id } = await context.params;
  const requestId = Number(id);
  if (!Number.isFinite(requestId)) {
    return NextResponse.json({ ok: false, error: "Invalid request id." }, { status: 400 });
  }

  const reviewedBy = typeof body.reviewedBy === "string" ? body.reviewedBy : "admin";
  const decisionReason = typeof body.decisionReason === "string" ? body.decisionReason : undefined;

  try {
    // Fetch the request to get the restaurantId for notification.
    const [request] = await db
      .select({ restaurantId: settlementScheduleRequests.restaurantId })
      .from(settlementScheduleRequests)
      .where(eq(settlementScheduleRequests.id, requestId))
      .limit(1);
    if (!request) {
      return NextResponse.json({ ok: false, error: "Request not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    const result = await adminApproveScheduleChange({
      requestId,
      reviewedBy,
      decisionReason,
    });

    // Notify the merchant of the decision.
    await createMerchantNotification({
      restaurantId: request.restaurantId,
      kind: "settlement_schedule_approved",
      title: "Settlement schedule change approved",
      body: `Your settlement cycle has been changed to ${result.newCycle}. Effective from ${result.effectiveAt?.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}.`,
      data: {
        requestId: result.requestId,
        previousCycle: result.previousCycle,
        newCycle: result.newCycle,
        effectiveAt: result.effectiveAt?.toISOString() ?? null,
        decisionReason: result.reason,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        request: {
          id: result.requestId,
          decision: result.decision,
          effectiveAt: result.effectiveAt?.toISOString() ?? null,
          previousCycle: result.previousCycle,
          newCycle: result.newCycle,
          weeklyDay: result.weeklyDay,
          decisionReason: result.reason,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("[approve schedule request]", error);
    return NextResponse.json(
      { ok: false, error: "Unable to approve request.", detail: error instanceof Error ? error.message : String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
