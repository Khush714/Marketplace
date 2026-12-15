import { NextRequest, NextResponse } from "next/server";
import { getPartnerMenu } from "@/db/partner-menu";
import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { handleMerchantOptions, withMerchantCors } from "@/lib/merchant-cors";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  const preflight = handleMerchantOptions(req.headers.get("origin"));
  if (preflight) return preflight;
  return new NextResponse(null, { status: 403 });
}

function cors(res: Response, origin: string | null): NextResponse {
  const nextRes = res instanceof NextResponse ? res : new NextResponse(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
  return withMerchantCors(nextRes, origin);
}

export async function GET(req: NextRequest) {
  const origin = req.headers.get("origin");
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return cors(blocked, origin);
  const auth = await authenticateMerchantApp(req);
  if (!auth) return cors(unauthenticatedMerchantApp(), origin);
  const menu = await getPartnerMenu(auth.restaurantId);
  if (!menu) return cors(Response.json({ ok: false, error: "Merchant not found" }, { status: 404 }), origin);
  return cors(Response.json({ ok: true, menu }, { headers: { "Cache-Control": "no-store" } }), origin);
}