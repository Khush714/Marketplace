import { NextRequest, NextResponse } from "next/server";

import { guardBudget } from "@/lib/abuse";
import { authenticateMerchantApp, unauthenticatedMerchantApp } from "@/lib/merchant-app-auth";
import { listMerchantNotifications, markMerchantNotificationRead } from "@/lib/merchant-notifications";

export const dynamic = "force-dynamic";

/** List merchant notifications for the paired restaurant. */
export async function GET(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceRead");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  try {
    const notifications = await listMerchantNotifications(auth.restaurantId, 50);
    return NextResponse.json({ ok: true, notifications }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to fetch notifications." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

/** Mark a notification as read. */
export async function PATCH(req: NextRequest) {
  const blocked = guardBudget(req, "merchantServiceWrite");
  if (blocked) return blocked;
  const auth = await authenticateMerchantApp(req);
  if (!auth) return unauthenticatedMerchantApp();

  const url = new URL(req.url);
  const notificationId = Number(url.searchParams.get("id"));
  if (!Number.isFinite(notificationId)) {
    return NextResponse.json({ ok: false, error: "Invalid notification id." }, { status: 400 });
  }

  try {
    await markMerchantNotificationRead(auth.restaurantId, notificationId);
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: "Unable to mark notification as read." },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
