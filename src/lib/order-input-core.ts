/**
 * Checkout input validation, as pure functions.
 *
 * Split from `api/orders/route.ts` for the usual reason — the decisions worth
 * asserting live where `node --test` can import them without `server-only` —
 * but the split also marks a boundary the route used to blur: what the CLIENT
 * is allowed to assert about an order, versus what the server derives.
 *
 * Pricing was never client-trusted. `computeBill` resolves the restaurant by
 * slug and prices every line from the menu row, and `createOrder` stores only
 * that bill — no total the client sends is ever read. What was missing was the
 * validation around it:
 *
 *   - Quantity was silently clamped inside `computeBill` (1..20), so a cart line
 *     of 0 became 1 and a line of 999 became 20: accepted, then quietly
 *     rewritten. A customer should be told "no" rather than charged a number
 *     they did not ask for, so both ends now reject outright.
 *   - Cart size was bounded only by the JSON body cap, so one request could
 *     name more distinct menu items than the browse page will ever render and
 *     force a single `inArray` lookup to resolve them all.
 *   - `paymentMethod` was an arbitrary string. Anything outside the online
 *     allowlist was treated as cash, so a crafted body could store "paypal"
 *     and have the order queued to the POS as a COD-style collection.
 *   - The parsed body was forwarded to `createOrder` as received, so trust
 *     rested on that function ignoring fields it was never given.
 *     `validateCheckout` builds the input from a whitelist instead: the client
 *     price/restaurant fields (`total`, `subtotal`, `discount`, `deliveryFee`,
 *     `price`, `restaurantName`) are not merely unused — they are never carried
 *     into the request at all.
 *
 * The bill preview (`api/orders/bill`) shares the cart half via `sanitizeCart`,
 * so the payment screen cannot preview a cart that checkout would refuse, and
 * `computeBill` imports `MAX_ITEM_QUANTITY` so its backstop clamp is the same
 * bound the routes enforce.
 */

import { mapPoint, type MapPoint } from "./delivery-address";
import { parseScheduledFor, parseTipCents } from "./checkout-extras-core";
import { isInboxToken } from "./customer-notification-copy";
import { parseLoyaltyPoints } from "./loyalty-core";
import { parseOfferCode } from "./merchant-offer";
import { isReferralCode, normalizeReferralCode } from "./referral-core";

/** Largest quantity one cart line may request. */
export const MAX_ITEM_QUANTITY = 99;

/** Most distinct menu items one cart may name. */
export const MAX_CART_ITEMS = 50;

/**
 * Free-text bounds. Checkout body fields used to be `trim()`-ed and stored
 * as-is into unbounded `text` columns, so a single request could park a
 * megabyte of customer name in an order row (and have it forwarded to the POS).
 * The JSON body cap stops the *aggregate*, not any one field, so each field
 * carries its own bound here — the same numbers the columns and the POS bridge
 * are sized for.
 */
export const MAX_CUSTOMER_NAME = 80;
export const MAX_ADDRESS_TEXT = 500;
export const MAX_INSTRUCTIONS = 500;
/** Matches the slug length the listing pages and `restaurants.slug` allow. */
export const MAX_RESTAURANT_SLUG = 120;

/**
 * The payment methods checkout accepts: UPI and card go through the provider,
 * cash on delivery settles at the door. Anything else — `netbanking`, `wallet`,
 * `paypal`, an attacker's invented string — would previously have been stored
 * verbatim and classified as cash by `isOnlinePayment`.
 */
export const CHECKOUT_PAYMENT_METHODS = ["upi", "card", "cod"] as const;

export type CheckoutPaymentMethod = (typeof CHECKOUT_PAYMENT_METHODS)[number];

export type OrderInputErrorCode =
  | "MISSING_FIELDS"
  | "EMPTY_CART"
  | "QUANTITY_OUT_OF_RANGE"
  | "CART_TOO_LARGE"
  | "PAYMENT_METHOD_NOT_ALLOWED"
  | "TERMS_NOT_ACCEPTED"
  | "INVALID_PROMO_CODE"
  | "INVALID_LOYALTY_POINTS"
  | "INVALID_TIP"
  | "INVALID_SCHEDULE";

/**
 * A cart line after validation: every field read here was checked, every other
 * field the client sent was dropped.
 */
export interface SanitizedCartLine {
  menuItemId: number;
  quantity: number;
  /** Client-held price snapshot; advisory only (flagged stale, billed at DB price). */
  priceCents?: number;
  modifiers?: { optionId: number; quantity?: number }[];
}

export type CartResult =
  | { ok: true; items: SanitizedCartLine[] }
  | { ok: false; error: string; code: OrderInputErrorCode };

/**
 * The order input `createOrder` receives, rebuilt from a whitelist. Structurally
 * assignable to `CreateOrderInput` — and deliberately narrower: there is no
 * field here through which a client can name a price or a restaurant.
 */
export interface CheckoutRequest {
  restaurantSlug: string;
  items: SanitizedCartLine[];
  /** True only when the customer explicitly selected the restaurant offer. */
  applyOffer?: boolean;
  /**
   * Canonical Merchant App offer code the customer selected. A code is an
   * explicit opt-in like `applyOffer`; no discount amount is ever accepted from
   * the client. If both are present the code wins and the legacy flag is ignored.
   */
  promoCode?: string;
  /**
   * Browser-held invite code from a shared link. A malformed value is dropped;
   * a well-formed one is resolved server-side and never names a reward itself.
   */
  referralCode?: string;
  /** Absent when the client sent no usable label — the row keeps its "Home" default. */
  addressLabel?: string;
  addressText: string;
  customerName: string;
  /** Digits only, last 10. */
  phone: string;
  paymentMethod: CheckoutPaymentMethod;
  instructions?: string;
  /** Explicit opt-in for transactional email updates on this order. */
  emailUpdatesOptIn?: boolean;
  clientRequestId?: string;
  outletId?: string;
  /**
   * Browser-generated anonymous inbox token. Accepted only when it has the
   * expected high-entropy shape; the route hashes it before it reaches the DB.
   * A malformed or absent token is dropped, never rejected — notifications are
   * best-effort and must not stop a valid order.
   */
  inboxToken?: string;
  /**
   * Whole points the customer asked to redeem against THIS restaurant's wallet.
   * A selection only: balance, caps and paise value are recomputed server-side.
   */
  loyaltyPoints?: number;
  /** Selected delivery locality key; rechecked against the restaurant's served locality before the write. */
  localityKey?: string;
  /**
   * Optional pin from the address picker. Used only for the delivery-area
   * admission check; the coordinates are never persisted on the order.
   */
  deliveryLocation?: MapPoint;
  /** Customer-chosen gratuity in integer paise. Repriced into the server bill. */
  tipCents?: number;
  /** Optional ISO timestamp for a future slot, rechecked against published hours. */
  scheduledFor?: string;
}

export type CheckoutResult =
  | { ok: true; request: CheckoutRequest }
  | { ok: false; error: string; code: OrderInputErrorCode };

/** Coerce an unknown payment method to an accepted one, or null. */
export function checkoutPaymentMethod(raw: unknown): CheckoutPaymentMethod | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  return (CHECKOUT_PAYMENT_METHODS as readonly string[]).includes(value)
    ? (value as CheckoutPaymentMethod)
    : null;
}

/**
 * A quantity is valid only as an integer in 1..MAX_ITEM_QUANTITY. Numeric
 * strings (`"3"`) are accepted because form state round-trips as text; anything
 * fractional, non-numeric, zero or above the bound is not.
 */
export function quantityIsValid(raw: unknown): boolean {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number(raw)
        : NaN;
  return Number.isInteger(n) && n >= 1 && n <= MAX_ITEM_QUANTITY;
}

/**
 * Malformed modifier selectors are dropped rather than rejected: the authority
 * on whether a modifier belongs is `computeBill`, which resolves every option
 * against its linked group and fails the cart if one does not fit.
 */
function sanitizeModifiers(raw: unknown): { optionId: number; quantity?: number }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { optionId: number; quantity?: number }[] = [];
  for (const entry of raw) {
    const rec = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const optionId = Number(rec.optionId);
    if (!Number.isInteger(optionId) || optionId <= 0) continue;
    const quantity = Number(rec.quantity);
    out.push({ optionId, ...(Number.isInteger(quantity) && quantity >= 1 ? { quantity } : {}) });
  }
  return out.length ? out : undefined;
}

/**
 * Validate a submitted cart: non-empty, every line well-formed, every quantity
 * inside the bound, no more than MAX_CART_ITEMS distinct items. Rejected
 * wholesale on the first bad line — a preview that silently omits a line is a
 * preview that disagrees with the order it claims to preview.
 */
export function sanitizeCart(raw: unknown): CartResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "Your cart is empty", code: "EMPTY_CART" };
  }

  const items: SanitizedCartLine[] = [];
  for (const entry of raw) {
    const rec = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const menuItemId = Number(rec.menuItemId);
    if (!Number.isInteger(menuItemId) || menuItemId <= 0) {
      return { ok: false, error: "Missing or invalid required fields", code: "MISSING_FIELDS" };
    }
    if (!quantityIsValid(rec.quantity)) {
      return {
        ok: false,
        error: `Each item's quantity must be between 1 and ${MAX_ITEM_QUANTITY}`,
        code: "QUANTITY_OUT_OF_RANGE",
      };
    }
    const priceCents =
      typeof rec.priceCents === "number" && Number.isFinite(rec.priceCents)
        ? rec.priceCents
        : undefined;
    const modifiers = sanitizeModifiers(rec.modifiers);
    items.push({
      menuItemId,
      quantity: Number(rec.quantity),
      ...(priceCents !== undefined ? { priceCents } : {}),
      ...(modifiers ? { modifiers } : {}),
    });
  }

  if (new Set(items.map((i) => i.menuItemId)).size > MAX_CART_ITEMS) {
    return {
      ok: false,
      error: `Carts are limited to ${MAX_CART_ITEMS} different items`,
      code: "CART_TOO_LARGE",
    };
  }

  return { ok: true, items };
}

/**
 * Validate a checkout request and rebuild it as a whitelist input for
 * `createOrder`. Order of checks: required fields, then cart, then payment
 * method — the cheapest refusals first, and the cart is never priced for a
 * request that cannot pay for it.
 */
export function validateCheckout(raw: unknown): CheckoutResult {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;

  const restaurantSlug =
    typeof body.restaurantSlug === "string"
      ? body.restaurantSlug.trim().slice(0, MAX_RESTAURANT_SLUG)
      : "";
  const customerName =
    typeof body.customerName === "string"
      ? body.customerName.trim().slice(0, MAX_CUSTOMER_NAME)
      : "";
  const addressText =
    typeof body.addressText === "string"
      ? body.addressText.trim().slice(0, MAX_ADDRESS_TEXT)
      : "";
  const digits = String(body.phone ?? "").replace(/\D/g, "");
  if (!restaurantSlug || !customerName || !addressText || digits.length < 10) {
    return { ok: false, error: "Missing or invalid required fields", code: "MISSING_FIELDS" };
  }

  // Consent is enforced here, not only by the checkbox in `checkout/page.tsx`.
  // The UI binding decides whether the button lights up; this decides whether
  // the order exists, so a direct POST cannot place one without it.
  if (body.acceptedTerms !== true) {
    return {
      ok: false,
      error: "Accept the terms and privacy policy to place your order",
      code: "TERMS_NOT_ACCEPTED",
    };
  }

  const cart = sanitizeCart(body.items);
  if (!cart.ok) return cart;

  const paymentMethod = checkoutPaymentMethod(body.paymentMethod);
  if (!paymentMethod) {
    return {
      ok: false,
      error: "Choose UPI, card or cash on delivery",
      code: "PAYMENT_METHOD_NOT_ALLOWED",
    };
  }

  const addressLabel =
    typeof body.addressLabel === "string" && body.addressLabel.trim()
      ? body.addressLabel.trim().slice(0, 80)
      : undefined;
  const instructions =
    typeof body.instructions === "string" && body.instructions.trim()
      ? body.instructions.trim().slice(0, MAX_INSTRUCTIONS)
      : undefined;
  const clientRequestId =
    typeof body.clientRequestId === "string" && body.clientRequestId.trim()
      ? body.clientRequestId.trim().slice(0, 80)
      : undefined;
  // Best-effort: a bad token only disables this order's inbox, it never fails checkout.
  const inboxToken = isInboxToken(body.inboxToken) ? body.inboxToken.slice(0, 128) : undefined;
  // Rewards need a wallet key. A malformed point count is refused (unlike the
  // inbox token, which only disables notifications); points without a usable
  // token are refused too so a crafted request cannot spend another device's
  // wallet by naming an account or an id.
  const loyaltyPoints = parseLoyaltyPoints(body.loyaltyPoints);
  if (loyaltyPoints === null) {
    return {
      ok: false,
      error: "Enter a valid number of reward points",
      code: "INVALID_LOYALTY_POINTS",
    };
  }
  if (loyaltyPoints > 0 && !inboxToken) {
    return {
      ok: false,
      error: "Sign in and allow notifications to use reward points",
      code: "INVALID_LOYALTY_POINTS",
    };
  }
  const outletId =
    typeof body.outletId === "string" && body.outletId.trim()
      ? body.outletId.trim().slice(0, 64)
      : undefined;
  const localityKey =
    typeof body.localityKey === "string" && body.localityKey.trim()
      ? body.localityKey.trim().toLowerCase().slice(0, 40)
      : undefined;
  // A malformed pin is dropped, never rejected: the address text and locality
  // claim still go through their existing checks.
  const deliveryLocation = mapPoint(body.deliveryLocation);

  // Delivery pincode for GST place-of-supply determination. Optional; best-effort.
  const deliveryPincode =
    typeof body.deliveryPincode === "string" && /^\d{6}$/.test(body.deliveryPincode.trim())
      ? body.deliveryPincode.trim()
      : undefined;

  // A code is a *selection*, not a price assertion. Reject malformed input here
  // so no half-formed string ever reaches the database lookup; existence,
  // schedule, minimum order and usage are checked on the authoritative bill.
  const promoRequested =
    body.promoCode !== undefined && body.promoCode !== null && String(body.promoCode).trim() !== "";
  const promoCode = promoRequested ? parseOfferCode(body.promoCode) : null;
  if (promoRequested && !promoCode) {
    return {
      ok: false,
      error: "Enter a valid offer code",
      code: "INVALID_PROMO_CODE",
    };
  }

  // Referral attribution is best-effort like the inbox token: a malformed code
  // is dropped, never used to fail an otherwise valid order. Eligibility is
  // decided later from the hashed row, not from this browser-held claim.
  const referralClaim = normalizeReferralCode(body.referralCode);
  const referralCode = isReferralCode(referralClaim) ? referralClaim : "";

  const tip = parseTipCents(body.tipCents);
  if (!tip.ok) return { ok: false, error: tip.error, code: "INVALID_TIP" };
  const schedule = parseScheduledFor(body.scheduledFor);
  if (!schedule.ok) return { ok: false, error: schedule.error, code: "INVALID_SCHEDULE" };

  return {
    ok: true,
    request: {
      restaurantSlug,
      items: cart.items,
      // Only a literal true opts in. Any other value (string, number, object)
      // is treated as no selection — never as a discount the client invented.
      ...(body.applyOffer === true ? { applyOffer: true } : {}),
      ...(promoCode ? { promoCode } : {}),
      ...(referralCode ? { referralCode } : {}),
      ...(addressLabel !== undefined ? { addressLabel } : {}),
      addressText,
      customerName,
      phone: digits.slice(-10),
      paymentMethod,
      ...(instructions !== undefined ? { instructions } : {}),
      ...(body.emailUpdatesOptIn === true ? { emailUpdatesOptIn: true } : {}),
      ...(clientRequestId !== undefined ? { clientRequestId } : {}),
      ...(inboxToken !== undefined ? { inboxToken } : {}),
      ...(loyaltyPoints > 0 ? { loyaltyPoints } : {}),
      ...(outletId !== undefined ? { outletId } : {}),
      ...(localityKey !== undefined ? { localityKey } : {}),
      ...(deliveryLocation ? { deliveryLocation } : {}),
      ...(deliveryPincode ? { deliveryPincode } : {}),
      ...(tip.tipCents > 0 ? { tipCents: tip.tipCents } : {}),
      ...(schedule.scheduledFor ? { scheduledFor: schedule.scheduledFor } : {}),
    },
  };
}
