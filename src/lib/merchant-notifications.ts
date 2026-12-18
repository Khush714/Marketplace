import "server-only";

import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { merchantNotifications } from "@/db/schema";

export type MerchantNotificationKind =
  | "settlement_schedule_approved"
  | "settlement_schedule_rejected";

export type MerchantNotificationDto = {
  id: number;
  restaurantId: number;
  kind: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  read: boolean;
  createdAt: string;
};

/** Create a merchant notification. Best-effort: failures never block the caller. */
export async function createMerchantNotification(input: {
  restaurantId: number;
  kind: MerchantNotificationKind;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(merchantNotifications).values({
      restaurantId: input.restaurantId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      data: input.data ?? {},
      read: false,
    });
  } catch {
    // Notification writes must never fail a decision flow.
  }
}

/** List notifications for a restaurant, newest first. */
export async function listMerchantNotifications(
  restaurantId: number,
  limit = 50,
): Promise<MerchantNotificationDto[]> {
  const rows = await db
    .select()
    .from(merchantNotifications)
    .where(eq(merchantNotifications.restaurantId, restaurantId))
    .orderBy(desc(merchantNotifications.createdAt))
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    restaurantId: row.restaurantId,
    kind: row.kind,
    title: row.title,
    body: row.body,
    data: (row.data as Record<string, unknown> ?? {}),
    read: row.read,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** Mark a notification as read. */
export async function markMerchantNotificationRead(
  restaurantId: number,
  notificationId: number,
): Promise<void> {
  try {
    await db
      .update(merchantNotifications)
      .set({ read: true })
      .where(eq(merchantNotifications.id, notificationId));
  } catch {
    // Best-effort.
  }
}
