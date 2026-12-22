import type { NextRequest } from "next/server";
import { guardWrite, readJsonBody } from "@/lib/abuse";
import { callRiderAdminApi, riderBridgeConfigured, riderBridgeIdentity } from "@/lib/rider-admin-bridge";
import {
  attachRiderAdminSessionCookies,
  cookieShouldBeSecure,
  createRiderAdminSession,
} from "@/lib/rider-admin-session";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "riderAdminLogin");
  if (blocked) return blocked;
  if (!riderBridgeConfigured()) {
    return Response.json(
      { ok: false, error: "Rider admin integration is not configured on this deployment", code: "RIDER_BRIDGE_UNAVAILABLE" },
      { status: 503 },
    );
  }

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body as { email?: unknown; password?: unknown };
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200 || !password || password.length > 200) {
    return Response.json({ ok: false, error: "Valid Rider admin email and password are required" }, { status: 400 });
  }

  const result = await callRiderAdminApi({
    path: "auth/verify",
    method: "POST",
    body: { email, password },
    adminId: "service",
    ...(req.headers.get("x-forwarded-for")
      ? { headers: { "x-forwarded-for": req.headers.get("x-forwarded-for") as string } }
      : {}),
  });
  if (!result.ok) {
    return Response.json(
      { ok: false, error: result.error, code: result.code, details: result.details },
      { status: result.status },
    );
  }

  const admin = riderBridgeIdentity(result.data);
  if (!admin || admin.role !== "SUPER_ADMIN") {
    return Response.json({ ok: false, error: "Super admin access required", code: "SUPER_ADMIN_REQUIRED" }, { status: 403 });
  }

  const session = await createRiderAdminSession(admin);
  const res = Response.json({ ok: true, admin }, { headers: { "Cache-Control": "no-store" } });
  attachRiderAdminSessionCookies(res, session, cookieShouldBeSecure(req));
  return res;
}
