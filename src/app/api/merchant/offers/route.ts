import { NextRequest, NextResponse } from "next/server";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { handleMerchantOptions, withMerchantCors } from "@/lib/merchant-cors";

export const dynamic = "force-dynamic";

const TARGET_BASE = "/api/integration/merchant/offers";

export async function OPTIONS(req: NextRequest) {
  const preflight = handleMerchantOptions(req.headers.get("origin"));
  if (preflight) return preflight;
  return new NextResponse(null, { status: 403 });
}

async function proxy(req: NextRequest, target: string): Promise<NextResponse> {
  const origin = req.headers.get("origin");
  let auth: { restaurantId: number; businessId: string } | null;
  try {
    auth = await authenticateMerchantApp(req);
  } catch {
    return withMerchantCors(new NextResponse(JSON.stringify({ ok: false, error: "Internal server error" }), { status: 500 }), origin);
  }
  if (!auth) return withMerchantCors(new NextResponse(JSON.stringify({ ok: false, error: "Marketplace link is missing or expired. Connect this business again." }), { status: 401 }), origin);

  let url: URL;
  try {
    url = new URL(target, req.nextUrl.origin);
  } catch {
    return withMerchantCors(new NextResponse(JSON.stringify({ ok: false, error: "Internal server error" }), { status: 500 }), origin);
  }
  url.search = req.nextUrl.search;

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: req.method,
      headers: {
        "Authorization": req.headers.get("Authorization") || "",
        "Content-Type": "application/json",
      },
      body: req.method !== "GET" ? await req.text() : undefined,
    });
  } catch {
    return withMerchantCors(new NextResponse(JSON.stringify({ ok: false, error: "Upstream unavailable" }), { status: 502 }), origin);
  }

  const data = await res.json().catch(() => ({}));
  const res2 = NextResponse.json(data, { status: res.status });
  return withMerchantCors(res2, req.headers.get("origin"));
}

export async function GET(req: NextRequest) {
  return proxy(req, TARGET_BASE);
}

export async function POST(req: NextRequest) {
  return proxy(req, TARGET_BASE);
}

export async function PATCH(req: NextRequest) {
  return proxy(req, TARGET_BASE);
}

export async function DELETE(req: NextRequest) {
  return proxy(req, TARGET_BASE);
}