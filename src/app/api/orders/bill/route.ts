import { NextRequest } from "next/server";
import { computeBill } from "@/db/queries";
import { guardWrite, readJsonBody } from "@/lib/abuse";
import { parseScheduledFor, parseTipCents } from "@/lib/checkout-extras-core";
import { isInboxToken } from "@/lib/customer-notification-copy";
import { hashInboxToken } from "@/lib/customer-notifications";
import { parseLoyaltyPoints } from "@/lib/loyalty-core";
import { parseOfferCode } from "@/lib/merchant-offer";
import { isReferralRewardCode, normalizeReferralCode, isReferralCode } from "@/lib/referral-core";
import { sanitizeCart } from "@/lib/order-input-core";

export const dynamic = "force-dynamic";

// Authoritative bill preview for the payment screen. Uses the exact same code
// path as createOrder, so the amount shown, charged and receipted always match.
//
// Unauthenticated by design — the customer has not paid yet and has no token —
// but it recomputes every total from the database, so a loop over it is a
// cheap-to-send, expensive-to-serve amplification. Budgeted and size-capped.
export async function POST(req: NextRequest) {
  const blocked = await guardWrite(req, "billPreview");
  if (blocked) return blocked;

  let body: {
    restaurantSlug?: unknown;
    items?: unknown;
    applyOffer?: unknown;
    promoCode?: unknown;
    referralCode?: unknown;
    tipCents?: unknown;
    scheduledFor?: unknown;
    inboxToken?: unknown;
    loyaltyPoints?: unknown;
    deliveryPincode?: unknown;
  };
  {
    const parsed = await readJsonBody(req);
    if (!parsed.ok) return parsed.response;
    body = parsed.body as typeof body;
  }

  const restaurantSlug = typeof body?.restaurantSlug === "string" ? body.restaurantSlug.trim() : "";
  if (!restaurantSlug) {
    return Response.json(
      { ok: false, error: "Missing or invalid required fields", code: "MISSING_FIELDS" },
      { status: 400 },
    );
  }

  // Same cart rules as POST /api/orders: empty carts, out-of-range quantities
  // and oversized carts are refused here too, so the amount shown at payment
  // always comes from a cart checkout would actually accept. Unlike the old
  // inline filter this rejects a bad line rather than silently dropping it —
  // a preview that omits a line disagrees with the order it claims to preview.
  const cart = sanitizeCart(body?.items);
  if (!cart.ok) {
    return Response.json({ ok: false, error: cart.error, code: cart.code }, { status: 400 });
  }

  // Offers are opt-in: a literal `true` selects the legacy listing offer, and a
  // code selects a Merchant App promotion instead. Both are re-resolved by the
  // same computeBill path createOrder uses, so the preview and the charge cannot
  // disagree. A malformed code is refused rather than silently ignored.
  const promoRequested =
    body?.promoCode !== undefined && body?.promoCode !== null && String(body.promoCode).trim() !== "";
  const promoCode = promoRequested ? parseOfferCode(body?.promoCode) : null;
  if (promoRequested && !promoCode) {
    return Response.json(
      { ok: false, error: "Enter a valid offer code", code: "INVALID_PROMO_CODE" },
      { status: 400 },
    );
  }

  // Attribution is a selection like the inbox token: a malformed invite claim
  // is dropped here, then resolved from its hash only when the order is written.
  const referralClaim = normalizeReferralCode(body?.referralCode);
  const referralCode = isReferralCode(referralClaim) ? referralClaim : "";

  const tip = parseTipCents(body?.tipCents);
  if (!tip.ok) {
    return Response.json({ ok: false, error: tip.error, code: "INVALID_TIP" }, { status: 400 });
  }
  const schedule = parseScheduledFor(body?.scheduledFor);
  if (!schedule.ok) {
    return Response.json({ ok: false, error: schedule.error, code: "INVALID_SCHEDULE" }, { status: 400 });
  }

  // Rewards preview: the browser sends only selections plus its existing inbox
  // token. Hashing happens here; no raw token or invented paise value is ever
  // passed into the bill. A friend reward needs the same token to prove it is
  // being used by the browser that earned it.
  const loyaltyPoints = parseLoyaltyPoints(body?.loyaltyPoints);
  const needsInbox = (loyaltyPoints !== null && loyaltyPoints > 0) || (promoCode ? isReferralRewardCode(promoCode) : false);
  if (loyaltyPoints === null || (needsInbox && !isInboxToken(body?.inboxToken))) {
    return Response.json(
      { ok: false, error: needsInbox ? "This reward needs your browser’s private code." : "Enter a valid number of reward points", code: "INVALID_LOYALTY_POINTS" },
      { status: 400 },
    );
  }
  const inboxHash = needsInbox ? hashInboxToken(String(body.inboxToken)) : null;

  const deliveryPincode = typeof body?.deliveryPincode === "string" ? body.deliveryPincode.trim() : "";
  const result = await computeBill(
    restaurantSlug,
    cart.items,
    body?.applyOffer === true,
    promoCode ?? undefined,
    { tipCents: tip.tipCents, scheduledFor: schedule.scheduledFor, inboxHash, loyaltyPoints,
      referralCode, deliveryPincode: deliveryPincode || undefined },
  );
  if (!result.ok) {
    // Same status mapping as POST /api/orders: an integration/outlet refusal is
    // 422 (the client's request named a restaurant that cannot take the order),
    // everything else stays a client 400.
    const status =
      result.code === "OUTLET_NOT_MAPPED" || result.code === "INTEGRATION_NOT_CONNECTED" ? 422 : 400;
    return Response.json({ ok: false, error: result.error, code: result.code }, { status });
  }
  return Response.json({
    ok: true,
    bill: result.bill,
    // Resolved redemption, not a client assertion. Zero until the balance and
    // program rules actually allow a discount.
    loyalty: result.loyalty,
    // The preview may charge for fewer lines than the client cart holds. Send
    // the server's dropped lines so checkout can say exactly what was removed.
    dropped: result.dropped,
    offer: result.offer,
    offerAvailable: result.offerAvailable,
    promo: result.promo ?? null,
    promoCode: result.promoCode ?? null,
  });
}
