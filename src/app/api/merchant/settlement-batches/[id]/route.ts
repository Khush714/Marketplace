import { NextRequest, NextResponse } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { getBatch, getBatchLines } from "@/db/settlement-batches";

type RouteContext = { params: Promise<{ id: string }> };

/** Details of one settlement batch, including its line items. */
export async function GET(req: NextRequest, context: RouteContext) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  const { id } = await context.params;

  try {
    const batch = await getBatch(auth.restaurantId, id);
    if (!batch) {
      return NextResponse.json({ ok: false, error: "Batch not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const lines = await getBatchLines(id);
    return NextResponse.json({ ok: true, batch, lines }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch batch details." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
