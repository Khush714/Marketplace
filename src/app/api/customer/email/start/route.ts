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
import { createCustomerEmailAuthChallenge } from "@/db/customer-accounts";
import { requireAccountSession } from "@/lib/security/customer-account-session";

export const dynamic = "force-dynamic";

/**
 * Verify an email address for an already signed-in account, then opt that
 * address into order-update emails. This is identity linking, not a sign-in
 * session flow; the OTP is still delivered to the claimed address.
 */
export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "customerAuthStart");
  if (blocked) return blocked;

  const auth = await requireAccountSession(req, { mutating: true });
  if (!auth.ok) return auth.response;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const email = normalizeCustomerEmail((parsed.body as { email?: unknown } | null)?.email);
  if (!email) {
    return Response.json({ ok: false, error: "A valid email address is required" }, { status: 400 });
  }

  const secret = getCustomerOtpSecret();
  if (!secret || !isCustomerEmailAuthAvailable()) {
    return Response.json({ ok: false, error: "Email updates are temporarily unavailable" }, { status: 503 });
  }

  const purpose = "email_updates";
  const prepared = prepareEmailOtp(email, purpose, secret);
  const delivery = await deliverCustomerEmailOtp({ email, code: prepared.code });
  if (!delivery.ok) {
    return Response.json({ ok: false, error: "Email updates are temporarily unavailable" }, { status: 503 });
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
    return Response.json({ ok: false, error: "Unable to send verification code" }, { status: 500 });
  }
}
