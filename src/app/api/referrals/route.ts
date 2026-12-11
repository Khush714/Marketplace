import { NextRequest } from "next/server";
import { guardRead, guardWrite, readJsonBody } from "@/lib/abuse";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { hashInboxToken } from "@/lib/customer-notifications";
import { isReferralCode } from "@/lib/referral-core";
import { requireAccountSession } from "@/lib/security/customer-account-session";
import {
  ReferralError,
  createOrGetInvite,
  referralSummary,
} from "@/db/referral-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Device-scoped referral panel. Both capabilities travel in a POST body: the
 * browser inbox token is hashed here, and an invite code is never logged. There
 * is deliberately no URL token — links carry only the opaque public invite code.
 *
 * The intent header is not a secret; it only selects the read or write abuse
 * budget before the body is parsed, so either kind of call is charged first.
 */
export async function POST(req: NextRequest) {
  const writing = req.headers.get("x-referral-intent") === "create";
  const blocked = writing
    ? await guardWrite(req, "referralWrite")
    : guardRead(req, "referralRead");
  if (blocked) return blocked;

  // Creating or rotating an invite is an account action. The device inbox token
  // in the body is still the capability that identifies which invite to reuse,
  // but a guest must sign in before the service will mint or replace one.
  if (writing) {
    const auth = await requireAccountSession(req, { mutating: true });
    if (!auth.ok) {
      auth.response.headers.set("Cache-Control", "no-store");
      return auth.response;
    }
  }

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  const body = (parsed.body ?? {}) as Record<string, unknown>;
  const token = typeof body.token === "string" ? body.token : "";
  const restaurant = typeof body.restaurant === "string" ? body.restaurant : "";
  const code = typeof body.code === "string" ? body.code : "";
  const rotate = writing && body.rotate === true;
  if (!isInboxToken(token)) return bad("Invalid notification token", 400, "INVALID_TOKEN");
  if (code && !isReferralCode(code)) return bad("That invite link isn’t valid.", 400, "INVALID_REFERRAL");

  try {
    const inboxHash = hashInboxToken(token);
    if (writing) {
      const created = await createOrGetInvite({ restaurantSlug: restaurant, inboxHash, code, rotate });
      const summary = await referralSummary(inboxHash, restaurant, created.invite.code);
      return Response.json(summary, { headers: NO_STORE });
    }
    const summary = await referralSummary(inboxHash, restaurant, code);
    return Response.json(summary, { headers: NO_STORE });
  } catch (error) {
    return failure(error);
  }
}

/** GET would have to carry the device token in a URL; referrals are POST-only. */
export async function GET() {
  return Response.json(
    { ok: false, error: "Use POST for referral requests.", code: "METHOD_NOT_ALLOWED" },
    { status: 405, headers: { ...NO_STORE, Allow: "POST" } },
  );
}

function bad(error: string, status: number, code: string): Response {
  return Response.json({ ok: false, error, code }, { status, headers: NO_STORE });
}

/** Only expected messages leave the route; no raw token or code is echoed. */
function failure(error: unknown): Response {
  if (error instanceof ReferralError) return bad(error.message, error.status, error.code);
  console.error("[referrals] request failed", error);
  return bad("Could not load your invites.", 500, "REFERRAL_FAILED");
}
