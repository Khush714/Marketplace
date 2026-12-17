import { NextRequest } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";

export const dynamic = "force-dynamic";

/**
 * Legacy preview endpoint retired.
 * Settlement batches are generated from the settlement schedule/batch engine.
 * Previewing/creating legacy merchant_payout batches is no longer a source of truth.
 */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  return Response.json(
    {
      ok: false,
      available: false,
      error: "Legacy payout preview is retired. Use settlement schedule and settlement batch records.",
      code: "USE_SETTLEMENT_BATCHES",
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}
