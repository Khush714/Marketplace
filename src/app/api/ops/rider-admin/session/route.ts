import type { NextRequest } from "next/server";
import { guardRead } from "@/lib/abuse";
import {
  RIDER_ADMIN_CSRF_COOKIE,
  RIDER_ADMIN_CSRF_HEADER,
  riderAdminSessionIsLive,
} from "@/lib/rider-admin-session-core";
import { requireRiderAdminSession } from "@/lib/rider-admin-session";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const blocked = guardRead(req, "riderAdminRead");
  if (blocked) return blocked;
  const result = await requireRiderAdminSession(req, { mutating: false });
  if (!result.ok) return result.response;

  const s = result.session;
  return Response.json({
    ok: riderAdminSessionIsLive(s),
    admin: {
      adminId: s.riderAdminId,
      email: s.email,
      name: s.name,
      role: "SUPER_ADMIN",
    },
    csrfCookie: RIDER_ADMIN_CSRF_COOKIE,
    csrfHeader: RIDER_ADMIN_CSRF_HEADER,
    expiresAt: s.expiresAt.toISOString(),
  }, { headers: { "Cache-Control": "no-store" } });
}
