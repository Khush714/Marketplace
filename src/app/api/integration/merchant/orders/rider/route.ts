import { NextRequest } from "next/server";
import { markMerchantOrderRiderManaged } from "@/db/merchant-orders";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";

export const dynamic = "force-dynamic";

/**
 * Records that the paired Merchant App handed this delivery to Savour Rider.
 *
 * Sent only after Rider accepted the task. From then on the rider drives
 * pickup and completion, so Marketplace hides and rejects the manual
 * CONFIRM_PICKUP/CONFIRM_DELIVERY actions. This endpoint never changes the
 * kitchen status; it only marks who owns the remaining delivery stages.
 */
export async function POST(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ ok: false, error: "Invalid request" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;
  const orderCode = typeof record.orderCode === "string" ? record.orderCode.trim() : "";
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(orderCode)) {
    return Response.json({ ok: false, error: "Invalid order reference" }, { status: 400 });
  }
  const result = await markMerchantOrderRiderManaged({
    restaurantId: auth.restaurantId,
    orderCode,
    deliveryTaskId: record.deliveryTaskId,
  });
  if (!result.ok) {
    const status = result.reason === "NOT_FOUND" ? 404 : 409;
    return Response.json({ ok: false, error: result.reason === "NOT_FOUND" ? "Order not found" : "This order cannot be rider-managed." }, { status });
  }
  return Response.json(
    { ok: true, order: result.order, ...(result.duplicate ? { duplicate: true } : {}) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
