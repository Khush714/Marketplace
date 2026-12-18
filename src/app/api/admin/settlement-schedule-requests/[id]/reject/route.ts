import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireOpsToken } from "@/lib/ops-auth";
import { readJsonBody } from "@/lib/abuse";
import { rejectScheduleRequest } from "@/db/settlement-schedules";
import { createMerchantNotification } from "@/lib/merchant-notifications";
import { db } from "@/db";
import { settlementScheduleRequests } from "@/db/schema";

type RouteContext = { params: Promise<{ id: string }> };

/** Reject a schedule change request and notify the merchant. */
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

  const decisionReason = typeof body.decisionReason === "string" && body.decisionReason.trim().length > 0
    ? body.decisionReason
    : "Rejected by administrator.";
  const reviewedBy = typeof body.reviewedBy === "string" ? body.reviewedBy : "admin";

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

    const result = await rejectScheduleRequest(requestId, reviewedBy, decisionReason);
    if (!result) {
      return NextResponse.json({ ok: false, error: "Request not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    // Notify the merchant of the rejection.
    await createMerchantNotification({
      restaurantId: request.restaurantId,
      kind: "settlement_schedule_rejected",
      title: "Settlement schedule change rejected",
      body: `Your request to change the settlement cycle was rejected. Reason: ${decisionReason}`,
      data: {
        requestId: result.id,
        decision: result.decision,
        decisionReason: result.decisionReason,
      },
    });

    return NextResponse.json({ ok: true, request: result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to reject request." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
