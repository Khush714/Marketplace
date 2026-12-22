import "server-only";

import { and, eq, isNull } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { riderAdminSessions, type RiderAdminSessionRow } from "@/db/schema";
import { originDecision } from "@/lib/abuse";
import { checkRateLimit, rateLimited } from "@/lib/security/rate-limit";
import {
  RIDER_ADMIN_CSRF_HEADER,
  RIDER_ADMIN_SESSION_COOKIE,
  buildRiderAdminCsrfCookie,
  buildRiderAdminSessionCookie,
  clearRiderAdminSessionCookies,
  hashRiderAdminToken,
  makeRiderAdminToken,
  riderAdminCsrfMatches,
  riderAdminSessionIsLive,
} from "@/lib/rider-admin-session-core";

const READ_BUDGET = { limit: 240, windowMs: 60_000 };
const WRITE_BUDGET = { limit: 120, windowMs: 60_000 };

export type RiderAdminIdentity = {
  adminId: string;
  email: string;
  name: string;
  role: string;
};

export function cookieShouldBeSecure(req: Request): boolean {
  const proto = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return true;
  if (proto === "http") return false;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export async function createRiderAdminSession(admin: RiderAdminIdentity): Promise<{
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
}> {
  const sessionToken = makeRiderAdminToken();
  const csrfToken = makeRiderAdminToken();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
  await db.insert(riderAdminSessions).values({
    tokenHash: hashRiderAdminToken(sessionToken),
    csrfHash: hashRiderAdminToken(csrfToken),
    riderAdminId: admin.adminId,
    email: admin.email,
    name: admin.name,
    expiresAt,
  });
  return { sessionToken, csrfToken, expiresAt };
}

export function attachRiderAdminSessionCookies(
  res: Response,
  session: { sessionToken: string; csrfToken: string; expiresAt: Date },
  secure: boolean,
): void {
  const opts = { maxAgeSeconds: Math.floor((session.expiresAt.getTime() - Date.now()) / 1000), secure };
  res.headers.append("Set-Cookie", buildRiderAdminSessionCookie(session.sessionToken, opts));
  res.headers.append("Set-Cookie", buildRiderAdminCsrfCookie(session.csrfToken, opts));
}

export function clearRiderAdminCookies(res: Response, secure: boolean): void {
  for (const cookie of clearRiderAdminSessionCookies({ secure })) {
    res.headers.append("Set-Cookie", cookie);
  }
}

export type RiderAdminSessionResult =
  | { ok: true; session: RiderAdminSessionRow }
  | { ok: false; response: Response };

export async function requireRiderAdminSession(
  req: NextRequest,
  opts: { mutating: boolean },
): Promise<RiderAdminSessionResult> {
  if (opts.mutating && originDecision(req) === "cross-site") {
    return { ok: false, response: Response.json({ ok: false, error: "Request rejected" }, { status: 403 }) };
  }

  const token = String(req.cookies.get(RIDER_ADMIN_SESSION_COOKIE)?.value ?? "").trim();
  const [session] = token
    ? await db.select().from(riderAdminSessions).where(eq(riderAdminSessions.tokenHash, hashRiderAdminToken(token))).limit(1)
    : [];
  if (!riderAdminSessionIsLive(session)) {
    return {
      ok: false,
      response: Response.json(
        { ok: false, error: "Rider Super Admin sign-in required", code: "RIDER_SESSION_REQUIRED" },
        { status: 401 },
      ),
    };
  }

  const live = session as RiderAdminSessionRow;
  if (opts.mutating && !riderAdminCsrfMatches(live.csrfHash, req.headers.get(RIDER_ADMIN_CSRF_HEADER))) {
    return {
      ok: false,
      response: Response.json({ ok: false, error: "Request rejected", code: "CSRF_INVALID" }, { status: 403 }),
    };
  }

  const budget = checkRateLimit(
    `rider-admin-${opts.mutating ? "write" : "read"}:${live.id}`,
    opts.mutating ? WRITE_BUDGET.limit : READ_BUDGET.limit,
    opts.mutating ? WRITE_BUDGET.windowMs : READ_BUDGET.windowMs,
  );
  if (!budget.allowed) return { ok: false, response: rateLimited(budget.retryAfterSeconds) };

  void db
    .update(riderAdminSessions)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(riderAdminSessions.id, live.id), isNull(riderAdminSessions.revokedAt)))
    .catch(() => {});

  return { ok: true, session: live };
}

export async function revokeRiderAdminSession(token: string): Promise<void> {
  if (!token) return;
  await db
    .update(riderAdminSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(riderAdminSessions.tokenHash, hashRiderAdminToken(token)), isNull(riderAdminSessions.revokedAt)));
}
