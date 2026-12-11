import { NextRequest } from "next/server";

import { guardWrite, readJsonBody } from "@/lib/abuse";
import {
  challengeState,
  normalizeCustomerEmail,
  otpMatches,
} from "@/lib/customer-account-core";
import { getCustomerOtpSecret, isCustomerEmailAuthAvailable } from "@/lib/customer-auth-otp";
import {
  consumeChallenge,
  getLatestCustomerEmailChallenge,
  incrementChallengeAttempts,
  verifyEmailForAccount,
} from "@/db/customer-accounts";
import { requireAccountSession } from "@/lib/security/customer-account-session";

export const dynamic = "force-dynamic";

/** Complete verified-email linking and opt the account into order emails. */
export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "customerAuthVerify");
  if (blocked) return blocked;

  const auth = await requireAccountSession(req, { mutating: true });
  if (!auth.ok) return auth.response;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = (parsed.body ?? {}) as { email?: unknown; code?: unknown };
  const email = normalizeCustomerEmail(body.email);
  const code = String(body.code ?? "").trim();
  if (!email || !/^\d{4,8}$/.test(code)) {
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }

  const secret = getCustomerOtpSecret();
  if (!secret || !isCustomerEmailAuthAvailable()) {
    return Response.json({ ok: false, error: "Email updates are temporarily unavailable" }, { status: 503 });
  }

  const purpose = "email_updates";
  const challenge = await getLatestCustomerEmailChallenge(email, purpose);
  if (challengeState(challenge) || !challenge) {
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }
  if (!otpMatches(challenge.codeHash, code, `email:${email}`, purpose, secret)) {
    await incrementChallengeAttempts(challenge.id).catch(() => undefined);
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }
  if (!(await consumeChallenge(challenge.id).catch(() => false))) {
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }

  const account = await verifyEmailForAccount(auth.session.account.id, email).catch(() => null);
  if (!account) {
    return Response.json(
      { ok: false, error: "That email belongs to another account. Sign in with it to receive updates." },
      { status: 409 },
    );
  }
  return Response.json({
    ok: true,
    emailUpdatesOptIn: account.emailUpdatesOptIn,
    emailVerified: Boolean(account.emailVerifiedAt),
  });
}
