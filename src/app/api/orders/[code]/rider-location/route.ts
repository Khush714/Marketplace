import { getLatestRiderLocation, getOrderByCode, getOrderByTrackingToken } from "@/db/queries";
import { guardRead } from "@/lib/abuse";
import { orderAuthorized } from "@/lib/order-authorized";
import { isTrackingToken } from "@/lib/order-tracking";

export const dynamic = "force-dynamic";

/**
 * Customer fetches the rider's latest GPS ping for this order.
 *
 * Access is the order's signed token OR a live customer session bound to the
 * code — both are checked by `orderAuthorized`. Returns 404 when the rider has
 * never pinged or the order is not rider-managed, so the client knows to show
 * "location unavailable" rather than a stale dot.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ code: string }> },
) {
  const throttled = guardRead(req, "orderLookup");
  if (throttled) return throttled;
  const { code } = await ctx.params;
  if (!(await orderAuthorized(req, code))) {
    // A shared tracking link carries its own bearer token. It grants this read
    // only when it resolves to the very same order code in the path.
    const shared = req.headers.get("x-tracking-token");
    const sharedOrder = shared && isTrackingToken(shared) ? await getOrderByTrackingToken(shared) : null;
    if (!sharedOrder || sharedOrder.code !== code) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
  }
  const order = await getOrderByCode(code);
  if (!order) return Response.json({ error: "Not found" }, { status: 404 });
  if (!order.riderManaged || !order.riderDeliveryTaskId) {
    return Response.json({ error: "No live rider for this order" }, { status: 404 });
  }
  const location = await getLatestRiderLocation(order.id);
  if (!location) {
    return Response.json({ error: "No rider location" }, { status: 404 });
  }
  return Response.json({
    location,
    order: {
      code: order.code,
      restaurantName: order.restaurantName,
      restaurantLocation: order.restaurantLocation,
      deliveryLocation: order.deliveryLocation,
      fulfilment: order.fulfilment,
    },
  }, { headers: { "Cache-Control": "no-store" } });
}
