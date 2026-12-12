import { and, desc, eq, gt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { merchantOrderEvents, orders } from "@/db/schema";
import { orderAuthorized } from "@/lib/order-authorized";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_AGE_MS = 4 * 60 * 60 * 1000; // 4 minutes: forces client re-auth + reconnect
const POLL_MS = 2000; // poll interval between DB checks

/**
 * Authenticated realtime channel (Server-Sent Events) for ONE customer's order.
 *
 * Path: /api/orders/[code]/stream
 * Auth: `x-order-token` header (HMAC token minted at checkout) verified against
 *       the order's code via `orderAuthorized`. Falls back to customer session.
 * - Streams `merchant_order_events` for that order, ordered by id (serial, monotonic).
 * - Clients dedupe on id and resume with Last-Event-ID.
 * - Connection lifetime is capped so clients re-authenticate; clients fall back
 *   to polling if the stream fails.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const { code } = await ctx.params;

  if (!(await orderAuthorized(req, code))) {
    return NextResponse.json({ error: { code: "UNAUTHORIZED", message: "Not authorised" } }, { status: 401 });
  }

  // Resolve the order row so we can stream events for this specific order id.
  const [order] = await db.select({ id: orders.id, code: orders.code }).from(orders).where(eq(orders.code, code.toUpperCase())).limit(1);
  if (!order) return NextResponse.json({ error: { code: "NOT_FOUND", message: "Not found" } }, { status: 404 });

  const enc = new TextEncoder();
  let lastId = 0;
  const rawLast = req.headers.get("last-event-id") ?? "";
  if (rawLast) {
    const n = Number(rawLast);
    if (Number.isFinite(n)) lastId = n;
  }

  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => { if (!closed) controller.enqueue(enc.encode(s)); };
      const started = Date.now();
      let lastPing = 0;

      // On first connection with no Last-Event-ID, set the cursor to the most
      // recent event so we don't replay history. If the events table isn't
      // available yet, start from 0 and let the polling loop handle it.
      if (!lastId) {
        try {
          const [latest] = await db
            .select({ id: merchantOrderEvents.id })
            .from(merchantOrderEvents)
            .where(eq(merchantOrderEvents.orderId, order.id))
            .orderBy(desc(merchantOrderEvents.id))
            .limit(1);
          if (latest) lastId = latest.id;
        } catch { /* events table may not be provisioned yet; start from 0 */ }
      }

      send("retry: 3000\n\n");
      req.signal.addEventListener("abort", () => { closed = true; try { controller.close(); } catch { /* already closed */ } });
      while (!closed && Date.now() - started < MAX_AGE_MS) {
        try {
          const rows = await db
            .select({ id: merchantOrderEvents.id, fromStatus: merchantOrderEvents.fromStatus, toStatus: merchantOrderEvents.toStatus, reason: merchantOrderEvents.reason, createdAt: merchantOrderEvents.createdAt })
            .from(merchantOrderEvents)
            .where(and(eq(merchantOrderEvents.orderId, order.id), lastId ? gt(merchantOrderEvents.id, lastId) : undefined))
            .orderBy(desc(merchantOrderEvents.id))
            .limit(50);

          for (const r of rows) {
            lastId = r.id;
            send(`id: ${r.id}\nevent: order_status\ndata: ${JSON.stringify({
              id: r.id, orderId: order.id, orderCode: order.code,
              fromStatus: r.fromStatus, toStatus: r.toStatus, reason: r.reason,
              createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
            })}\n\n`);
          }
          if (Date.now() - lastPing > 15_000) { send(`: ping ${Date.now()}\n\n`); lastPing = Date.now(); }
        } catch { /* transient DB error: keep the stream, retry next tick */ }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      if (!closed) { closed = true; try { controller.close(); } catch { /* noop */ } }
    },
    cancel() { closed = true; },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
