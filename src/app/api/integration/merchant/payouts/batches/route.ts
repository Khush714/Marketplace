import { NextRequest } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { listMerchantPayoutBatches } from "@/db/merchant-payouts";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

/** Legacy compatibility list endpoint backed by settlement payout batch records. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  const batches = await listMerchantPayoutBatches(auth.restaurantId);
  return Response.json({ ok: true, batches, source: "settlement_batches" }, NO_STORE);
}

/** Legacy manual batch creation is retired; cron/settlement-batch generator owns creation. */
export async function POST(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();
  return Response.json(
    {
      ok: false,
      error: "Manual legacy payout batch creation is retired. Batches are generated from settlement schedules.",
      code: "USE_SETTLEMENT_BATCH_GENERATION",
    },
    { status: 410, ...NO_STORE },
  );
}
