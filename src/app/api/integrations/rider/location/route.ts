import { NextRequest } from "next/server";
import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders, riderLocationPings } from "@/db/schema";

export const dynamic = "force-dynamic";

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Rider app (or delivery network webhook) posts a live GPS ping for a delivery
 * task. Authenticated by `x-savour-timestamp` + `x-savour-signature` HMAC
 * using `RIDER_LOCATION_SECRET` — the same shared secret pattern as rider
 * events, but scoped to location pings only.
 *
 * Only the latest ping per delivery task matters. The client polls this via
 * GET /api/orders/[code]/rider-location and animates the rider toward the
 * latest position.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.RIDER_LOCATION_SECRET;
  if (!secret) return Response.json({ ok: false, error: "not_configured" }, { status: 503 });

  const ts = req.headers.get("x-savour-timestamp") ?? "";
  const sig = req.headers.get("x-savour-signature") ?? "";
  if (!/^\d{9,12}$/.test(ts) || !/^[0-9a-f]{64}$/i.test(sig)) {
    return Response.json({ ok: false, error: "bad_signature" }, { status: 401 });
  }
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) {
    return Response.json({ ok: false, error: "stale" }, { status: 401 });
  }

  const raw = await req.text();
  const expected = crypto.createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
  if (!safeEqualHex(expected, sig.toLowerCase())) {
    return Response.json({ ok: false, error: "bad_signature" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: "bad_json" }, { status: 400 });
  }

  const deliveryTaskId = typeof body.deliveryTaskId === "string" ? body.deliveryTaskId.trim() : "";
  const marketplaceOrderId = typeof body.marketplaceOrderId === "number" ? body.marketplaceOrderId : null;
  const latitude = typeof body.latitude === "number" ? body.latitude : null;
  const longitude = typeof body.longitude === "number" ? body.longitude : null;
  const accuracyMeters = typeof body.accuracyMeters === "number" ? body.accuracyMeters : null;
  const speedMps = typeof body.speedMps === "number" ? body.speedMps : null;
  const headingDegrees = typeof body.headingDegrees === "number" ? body.headingDegrees : null;

  if (!deliveryTaskId || !marketplaceOrderId || latitude == null || longitude == null) {
    return Response.json({ ok: false, error: "missing_fields" }, { status: 400 });
  }

  // Verify the order exists and is rider-managed for this task.
  const [order] = await db
    .select({ id: orders.id, riderDeliveryTaskId: orders.riderDeliveryTaskId, riderManaged: orders.riderManaged })
    .from(orders)
    .where(and(eq(orders.id, marketplaceOrderId), eq(orders.riderManaged, true)))
    .limit(1);
  if (!order) {
    return Response.json({ ok: false, error: "order_not_found_or_not_rider_managed" }, { status: 404 });
  }
  if (order.riderDeliveryTaskId && order.riderDeliveryTaskId !== deliveryTaskId) {
    return Response.json({ ok: false, error: "delivery_task_mismatch" }, { status: 409 });
  }

  await db.insert(riderLocationPings).values({
    deliveryTaskId,
    marketplaceOrderId,
    latitude,
    longitude,
    accuracyMeters,
    speedMps,
    headingDegrees,
    recordedAt: new Date(),
  });

  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
