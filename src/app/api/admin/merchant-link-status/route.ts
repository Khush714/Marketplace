import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { merchantAppLinks } from "@/db/schema";
import { requireOpsToken } from "@/lib/ops-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const denied = await requireOpsToken(req);
  if (denied) return denied;

  const url = new URL(req.url);
  const restaurantId = url.searchParams.get("restaurant_id");

  if (!restaurantId) {
    return Response.json({ ok: false, error: "restaurant_id required" }, { status: 400 });
  }

  const id = Number(restaurantId);
  if (isNaN(id)) {
    return Response.json({ ok: false, error: "Invalid restaurant_id" }, { status: 400 });
  }

  const [link] = await db
    .select({
      id: merchantAppLinks.id,
      restaurantId: merchantAppLinks.restaurantId,
      businessId: merchantAppLinks.businessId,
      createdAt: merchantAppLinks.createdAt,
      lastUsedAt: merchantAppLinks.lastUsedAt,
    })
    .from(merchantAppLinks)
    .where(eq(merchantAppLinks.restaurantId, id))
    .limit(1);

  if (!link) {
    return Response.json({ ok: true, linked: false, message: "No merchant app link found" });
  }

  return Response.json({
    ok: true,
    linked: true,
    link: {
      id: link.id,
      restaurantId: link.restaurantId,
      businessId: link.businessId,
      createdAt: link.createdAt.toISOString(),
      lastUsedAt: link.lastUsedAt?.toISOString() ?? null,
    },
  });
}
