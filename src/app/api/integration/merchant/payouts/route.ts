import { NextRequest } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { emptyMerchantPayoutFeed } from "@/lib/merchant-payout-feed";
import { listMerchantPayoutFeed } from "@/db/merchant-payouts";

export const dynamic = "force-dynamic";

/**
 * Legacy compatibility feed.
 * Mirrors approved/processing/paid/failed payout batches from the settlement
 * batch system. No bank transfer is initiated by this route.
 */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  try {
    const feed = await listMerchantPayoutFeed(auth.restaurantId);
    return Response.json(feed, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json(emptyMerchantPayoutFeed(), { headers: { "Cache-Control": "no-store" } });
  }
}
