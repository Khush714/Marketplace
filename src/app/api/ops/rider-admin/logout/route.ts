import type { NextRequest } from "next/server";
import { guardWrite } from "@/lib/abuse";
import { RIDER_ADMIN_SESSION_COOKIE } from "@/lib/rider-admin-session-core";
import {
  clearRiderAdminCookies,
  cookieShouldBeSecure,
  revokeRiderAdminSession,
  requireRiderAdminSession,
} from "@/lib/rider-admin-session";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "riderAdminWrite");
  if (blocked) return blocked;

  const auth = await requireRiderAdminSession(req, { mutating: true });
  if (!auth.ok) return auth.response;

  await revokeRiderAdminSession(String(req.cookies.get(RIDER_ADMIN_SESSION_COOKIE)?.value ?? "").trim());
  const res = Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  clearRiderAdminCookies(res, cookieShouldBeSecure(req));
  return res;
}
