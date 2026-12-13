import { NextRequest, NextResponse } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { getActiveSchedule } from "@/db/settlement-schedules";

export const dynamic = "force-dynamic";

/** Current settlement schedule for the paired restaurant. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    const schedule = await getActiveSchedule(auth.restaurantId);
    if (!schedule) {
      return NextResponse.json({ ok: true, schedule: null }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ ok: true, schedule }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch settlement schedule." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
