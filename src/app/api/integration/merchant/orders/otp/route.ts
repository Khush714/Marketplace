import { NextRequest } from "next/server";
import { setMerchantOrderDeliveryOtp } from "@/db/merchant-orders";
import { guardBudget, readJsonBody } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";

export const dynamic = "force-dynamic";

/**
 * Lightweight OTP-only sync from the paired Merchant App.
 *
 * The delivery-completion OTP is derived by the Rider and only exists while a
 * rider is assigned. Rather than piggyback it on a kitchen status transition
 * (which an already-dispatched order may never hit again), the Merchant App
 * refreshes it here so the customer can read it on the tracking page. This
 * endpoint never changes order status or any other field.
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
  await setMerchantOrderDeliveryOtp({
    restaurantId: auth.restaurantId,
    orderCode,
    deliveryOtp: record.deliveryOtp,
    deliveryOtpExpiresAt: record.otpExpiresAt,
  }).catch(() => undefined);
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}