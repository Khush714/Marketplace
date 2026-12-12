import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { restaurants } from "@/db/schema";
import { getLoyaltyCustomerView } from "@/db/loyalty";
import { guardRead } from "@/lib/abuse";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { hashInboxToken } from "@/lib/customer-notifications";

export const dynamic = "force-dynamic";

/**
 * Customer rewards view for one listing.
 *
 * The browser proves ownership of its inbox token; the server hashes it before
 * any lookup, exactly like the notification inbox. No account id, phone, email
 * or raw token is accepted from the request. The response is advisory only —
 * checkout re-reads the wallet and applies the program caps again in the order
 * transaction, so a stale balance can never become an invented discount.
 */
export async function GET(req: NextRequest) {
  const blocked = await guardRead(req, "loyaltyRead");
  if (blocked) return blocked;

  const url = new URL(req.url);
  const token = url.searchParams.get("token");
  const slugOrId = url.searchParams.get("restaurant") ?? url.searchParams.get("slug") ?? "";
  if (!isInboxToken(token) || !slugOrId.trim()) {
    return Response.json({ ok: false, error: "Invalid rewards request" }, { status: 400 });
  }

  const raw = slugOrId.trim();
  const [row] = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(
      /^\d+$/.test(raw)
        ? eq(restaurants.id, Number(raw))
        : and(eq(restaurants.slug, raw), eq(restaurants.isActive, true)),
    )
    .limit(1);
  if (!row) return Response.json({ ok: false, error: "Restaurant not found" }, { status: 404 });

  const view = await getLoyaltyCustomerView(row.id, hashInboxToken(token));
  return Response.json(
    { ok: true, loyalty: view },
    { headers: { "Cache-Control": "no-store" } },
  );
}
