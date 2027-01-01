import { NextRequest } from "next/server";

import { guardRead } from "@/lib/abuse";
import {
  clearAccountSessionCookies,
  cookieShouldBeSecure,
  readAccountSessionToken,
  readAccountCsrfCookie,
  setAccountSessionCookies,
  requireAccountSession,
} from "@/lib/security/customer-account-session";
import { getAccountById } from "@/db/customer-accounts";

export const dynamic = "force-dynamic";

/** Who am I? Returns the authenticated account for a live session, or 401. */
export async function GET(req: NextRequest) {
  const blocked = await guardRead(req, "customerAccountRead");
  if (blocked) return blocked;

  const auth = await requireAccountSession(req, { mutating: false, renew: true });
  if (!auth.ok) return auth.response;

  const account = await getAccountById(auth.session.account.id);
  if (!account || account.status !== "active") {
    const res = Response.json(
      { ok: false, error: "Sign in required", code: "ACCOUNT_SESSION_REQUIRED" },
      { status: 401 },
    );
    clearAccountSessionCookies(res, cookieShouldBeSecure(req));
    return res;
  }

  const res = Response.json({
    ok: true,
    account: {
      id: account.id,
      phoneE164: account.phoneE164 ?? "",
      name: account.name ?? "",
      avatar: account.avatar ?? "",
    },
    sessionExpiresAt: (auth.renewedExpiresAt ?? auth.session.session.expiresAt).toISOString(),
  });

  if (auth.renewedExpiresAt) {
    const sessionToken = readAccountSessionToken(req);
    const csrfToken = readAccountCsrfCookie(req);

    if (sessionToken && csrfToken) {
      setAccountSessionCookies(
        res,
        { sessionToken, csrfToken, expiresAt: auth.renewedExpiresAt },
        cookieShouldBeSecure(req),
      );
    }
  }

  return res;
  // a convenience bound. For now, reads that renew extend server-side lifetime;
  // full cookie refresh can be handled on explicit re-auth flows if needed.
  return res;
}
