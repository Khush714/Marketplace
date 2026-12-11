import { NextRequest } from "next/server";

import { guardWrite, readJsonBody } from "@/lib/abuse";
import { normalizeCustomerEmail } from "@/lib/customer-account-core";
import {
  canExposeDevOtp,
  deliverCustomerEmailOtp,
  getCustomerOtpSecret,
  isCustomerEmailAuthAvailable,
  prepareEmailOtp,
} from "@/lib/customer-auth-otp";
import { createCustomerEmailAuthChallenge, getAccountByEmail } from "@/db/customer-accounts";

export const dynamic = "force-dynamic";

/** Start Marketplace email OTP sign-in. Generic responses; no account oracle by default. */
export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "customerAuthStart");
  if (blocked) return blocked;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = (parsed.body ?? {}) as { email?: unknown; intent?: unknown };

  const email = normalizeCustomerEmail(body.email);
  if (!email) {
    return Response.json({ ok: false, error: "A valid email address is required" }, { status: 400 });
  }

  const secret = getCustomerOtpSecret();
  if (!secret || !isCustomerEmailAuthAvailable()) {
    return Response.json({ ok: false, error: "Sign-in is temporarily unavailable" }, { status: 503 });
  }

  const intent = body.intent === "signin" || body.intent === "signup" ? body.intent : undefined;
  if (intent) {
    const existing = await getAccountByEmail(email).catch(() => null);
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
  }

  const purpose = "email_login";
  const prepared = prepareEmailOtp(email, purpose, secret);
  const delivery = await deliverCustomerEmailOtp({ email, code: prepared.code });
  if (!delivery.ok) {
    return Response.json({ ok: false, error: "Sign-in is temporarily unavailable" }, { status: 503 });
  }

  try {
    const challenge = await createCustomerEmailAuthChallenge({
      email,
      purpose,
      codeHash: prepared.codeHash,
    });
    const res: { ok: true; expiresAt: string; devCode?: string } = {
      ok: true,
      expiresAt: challenge.expiresAt.toISOString(),
    };
    if (canExposeDevOtp(delivery.delivered)) res.devCode = prepared.code;
    return Response.json(res);
  } catch {
    return Response.json({ ok: false, error: "Unable to start sign-in" }, { status: 500 });
  }
}
