import { NextRequest } from "next/server";

import { guardWrite, readJsonBody } from "@/lib/abuse";
import {
  challengeState,
  normalizeAccountName,
  normalizeCustomerEmail,
  normalizePhoneE164,
  otpMatches,
} from "@/lib/customer-account-core";
import { getCustomerOtpSecret, isCustomerEmailAuthAvailable } from "@/lib/customer-auth-otp";
import {
  consumeChallenge,
  createCustomerAccountSession,
  getAccountByEmail,
  getAccountByPhone,
  getLatestCustomerEmailChallenge,
  getOrCreateVerifiedEmailAccount,
  incrementChallengeAttempts,
  updateAccountProfile,
} from "@/db/customer-accounts";
import { buildClearedCustomerSessionCookie } from "@/lib/customer-session-core";
import { cookieShouldBeSecure, setAccountSessionCookies } from "@/lib/security/customer-account-session";
import { emitSecurityEvent } from "@/lib/security/security-events";

export const dynamic = "force-dynamic";

/** Verify an email OTP and establish an authenticated account session. */
export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "customerAuthVerify");
  if (blocked) return blocked;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = (parsed.body ?? {}) as {
    email?: unknown;
    code?: unknown;
    name?: unknown;
    intent?: unknown;
    phone?: unknown;
  };

  const email = normalizeCustomerEmail(body.email);
  const code = String(body.code ?? "").trim();
  const name = normalizeAccountName(body.name);
  const intent = body.intent === "signin" || body.intent === "signup" ? body.intent : undefined;
  // Mobile is required contact data for email signup, but no phone OTP is sent
  // or verified here: the code is namespaced to the email address only.
  const phoneE164 = intent === "signup" ? normalizePhoneE164(body.phone) : null;

  if (!email || !/^\d{4,8}$/.test(code)) {
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }
  if (intent === "signup" && !name) {
    return Response.json({ ok: false, error: "Name is required to create an account" }, { status: 400 });
  }
  if (intent === "signup" && !phoneE164) {
    return Response.json({ ok: false, error: "A valid mobile number is required to create an account" }, { status: 400 });
  }

  const secret = getCustomerOtpSecret();
  if (!secret || !isCustomerEmailAuthAvailable()) {
    return Response.json({ ok: false, error: "Sign-in is temporarily unavailable" }, { status: 503 });
  }

  const purpose = "email_login";
  const challenge = await getLatestCustomerEmailChallenge(email, purpose);
  if (challengeState(challenge) || !challenge) {
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }

  const matches = otpMatches(challenge.codeHash, code, `email:${email}`, purpose, secret);
  if (!matches) {
    await incrementChallengeAttempts(challenge.id).catch(() => undefined);
    return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
  }
  try {
    const existing = await getAccountByEmail(email);
    const registered = Boolean(existing && existing.status === "active");
    if (intent === "signup" && registered) {
      return Response.json(
        { ok: false, code: "ALREADY_REGISTERED", error: "This email is already registered. Please sign in." },
        { status: 409 },
      );
    }
    if (intent === "signin" && !registered) {
      return Response.json(
        { ok: false, code: "ACCOUNT_NOT_FOUND", error: "No account found for this email. Please create an account." },
        { status: 404 },
      );
    }
    // A mobile already proven by another account is never silently reassigned.
    // Check before consuming the email code so a collision does not burn it.
    if (intent === "signup" && phoneE164) {
      const owner = await getAccountByPhone(phoneE164);
      if (owner && owner.id !== existing?.id) {
        return Response.json(
          {
            ok: false,
            code: "PHONE_ALREADY_REGISTERED",
            error: "This mobile number is already registered. Please sign in or use a different number.",
          },
          { status: 409 },
        );
      }
    }
    if (!(await consumeChallenge(challenge.id).catch(() => false))) {
      return Response.json({ ok: false, error: "Unable to verify code" }, { status: 400 });
    }

    const account = await getOrCreateVerifiedEmailAccount({ email, name, phoneE164: phoneE164 ?? undefined });
    if (name && !account.name) {
      const updated = await updateAccountProfile(account.id, { name });
      if (updated) Object.assign(account, updated);
    }

    const session = await createCustomerAccountSession(account.id);
    emitSecurityEvent("customer_auth_verified", {
      outcome: "success",
      accountId: account.id,
      sessionId: session.sessionId,
    });

    const res = Response.json({
      ok: true,
      account: {
        id: account.id,
        phoneE164: account.phoneE164 ?? "",
        email: account.email ?? "",
        emailVerified: Boolean(account.emailVerifiedAt),
        emailUpdatesOptIn: account.emailUpdatesOptIn,
        name: account.name ?? "",
        avatar: account.avatar ?? "",
      },
      expiresAt: session.expiresAt.toISOString(),
    });
    setAccountSessionCookies(
      res,
      {
        sessionToken: session.sessionToken,
        csrfToken: session.csrfToken,
        expiresAt: session.expiresAt,
      },
      cookieShouldBeSecure(req),
    );
    res.headers.append(
      "Set-Cookie",
      buildClearedCustomerSessionCookie({ secure: cookieShouldBeSecure(req) }),
    );
    return res;
  } catch (error) {
    if (error instanceof Error && error.message === "PHONE_ALREADY_REGISTERED") {
      return Response.json(
        {
          ok: false,
          code: "PHONE_ALREADY_REGISTERED",
          error: "This mobile number is already registered. Please sign in or use a different number.",
        },
        { status: 409 },
      );
    }
    return Response.json({ ok: false, error: "Unable to sign in" }, { status: 500 });
  }
}
