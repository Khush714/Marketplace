import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { orders, riderLocationPings } from "@/db/schema";
import { orderAuthorized } from "@/lib/order-authorized";
import { guardRead } from "@/lib/abuse";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/orders/[code]/rider-location/stream
 *
 * Server-Sent Events stream of rider location updates for this order.
 *
 * Authenticated by the order's signed token (x-order-token) or a bearer
 * tracking token (x-tracking-token), both verified by orderAuthorized.
 *
 * Immediately sends the latest rider location (if any), then polls for new
 * pings every 2 seconds and pushes them as SSE events with `event: location`.
 * Client uses EventSource which auto-reconnects on connection loss.
 *
 * Returns 404 when the order is not rider-managed or has no rider yet.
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

  // Grab the latest ping so we can send it immediately and know where to
  // resume polling from.
  const [latest] = await db
    .select()
    .from(riderLocationPings)
    .where(eq(riderLocationPings.marketplaceOrderId, order.id))
    .orderBy(desc(riderLocationPings.recordedAt))
    .limit(1);

  const encoder = new TextEncoder();
  const stream = new TransformStream();
  const writer = stream.writable.getWriter();

  const write = (data: Record<string, unknown>) => {
    const payload = `data: ${JSON.stringify(data)}\n\n`;
    return writer.write(encoder.encode(payload));
  };

  const sendPing = (ping: typeof riderLocationPings.$inferSelect) => {
    const staleSeconds = Math.max(
      0,
      Math.floor((Date.now() - ping.recordedAt.getTime()) / 1000),
    );
    return write({
      type: "location",
      location: {
        latitude: ping.latitude,
        longitude: ping.longitude,
        accuracyMeters: ping.accuracyMeters ?? null,
        speedMps: ping.speedMps ?? null,
        headingDegrees: ping.headingDegrees ?? null,
        recordedAt: ping.recordedAt,
        staleSeconds,
      },
    });
  };

  // Send the latest location immediately (if any).
  let lastSeenId = latest?.id ?? 0;
  if (latest) {
    await sendPing(latest);
  }

  // Poll for new pings every 2 seconds and push them as SSE events.
  let pollInterval: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const pollLoop = async () => {
    while (!closed) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (closed) break;

      try {
        const [ping] = await db
          .select()
          .from(riderLocationPings)
          .where(
            and(
              eq(riderLocationPings.marketplaceOrderId, order.id),
              gt(riderLocationPings.id, lastSeenId),
            ),
          )
          .orderBy(desc(riderLocationPings.recordedAt))
          .limit(1);

        if (ping) {
          lastSeenId = ping.id;
          await sendPing(ping);
        }
      } catch {
        // Swallow poll errors; next iteration retries.
      }
    }
  };

  pollLoop().catch(() => undefined);

  // Ensure the stream is closed when the client disconnects.
  const abortController = new AbortController();
  req.signal.addEventListener("abort", () => {
    closed = true;
    abortController.abort();
    writer.close().catch(() => undefined);
  });

  return new Response(stream.readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
