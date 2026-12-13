import { NextRequest, NextResponse } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { listScheduleRequests } from "@/db/settlement-schedules";

export const dynamic = "force-dynamic";

/** Schedule change request history for the paired restaurant. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    const requests = await listScheduleRequests(auth.restaurantId);
    return NextResponse.json({ ok: true, requests }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch schedule history." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
