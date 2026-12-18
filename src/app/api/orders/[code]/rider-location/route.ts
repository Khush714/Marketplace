import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { orders, riderLocationPings } from "@/db/schema";
import { orderAuthorized } from "@/lib/order-authorized";
import { guardRead } from "@/lib/abuse";

export const dynamic = "force-dynamic";

/**
 * GET /api/orders/[code]/rider-location
 *
 * Returns the latest rider GPS ping for this order. Authenticated by the
 * order's signed token (x-order-token) or a bearer tracking token
 * (x-tracking-token), both verified by orderAuthorized.
 *
 * Returns 404 when the rider has never pinged or the order is not
 * rider-managed, so the client knows to show "location unavailable" rather
 * than a stale dot.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ code: string }> },
) {
  const throttled = guardRead(req, "orderLookup");
  if (throttled) return throttled;

  const { code } = await params;
  if (!(await orderAuthorized(req, code))) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  const [order] = await db
    .select({ id: orders.id, riderManaged: orders.riderManaged })
    .from(orders)
    .where(eq(orders.code, code))
    .limit(1);
  if (!order) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  if (!order.riderManaged) {
    return Response.json({ error: "No live rider for this order" }, { status: 404 });
  }

  const [ping] = await db
    .select()
    .from(riderLocationPings)
    .where(eq(riderLocationPings.marketplaceOrderId, order.id))
    .orderBy(desc(riderLocationPings.recordedAt))
    .limit(1);
  if (!ping) {
    return Response.json({ error: "No rider location" }, { status: 404 });
  }

  const staleSeconds = Math.max(
    0,
    Math.floor((Date.now() - ping.recordedAt.getTime()) / 1000),
  );

  return Response.json(
    {
      location: {
        latitude: ping.latitude,
        longitude: ping.longitude,
        accuracyMeters: ping.accuracyMeters ?? null,
        speedMps: ping.speedMps ?? null,
        headingDegrees: ping.headingDegrees ?? null,
        recordedAt: ping.recordedAt,
        staleSeconds,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
