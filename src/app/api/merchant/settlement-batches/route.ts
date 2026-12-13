import { NextRequest, NextResponse } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { listBatchSummaries } from "@/db/settlement-batches";

export const dynamic = "force-dynamic";

/** List payout batches for the paired restaurant. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    const batches = await listBatchSummaries(auth.restaurantId);
    return NextResponse.json({ ok: true, batches }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch settlement batches." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
