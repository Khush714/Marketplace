import { isLocalMediaUrl } from "./media-core";
import { validateImageUrl } from "./image-policy";

/* ------------------------------- formatting ------------------------------ */

export function formatINR(cents: number): string {
  const rupees = cents / 100;
  const hasFraction = cents % 100 !== 0;
  return `₹${rupees.toLocaleString("en-IN", {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  })}`;
}

export function priceSymbol(level: number): string {
  return "₹".repeat(Math.max(1, Math.min(4, level)));
}

/**
 * Average cost for one person. Shows a measured rupee range when the platform
 * has one (e.g. ₹200–400 per person); otherwise falls back to the price symbol
 * alone so unmeasured kitchens keep the compact look they had before.
 */
export function costForOneText(
  lowCents: number | null,
  highCents: number | null,
  priceLevel: number,
): string {
  if (lowCents != null && lowCents > 0 && highCents != null && highCents > 0) {
    const low = Math.round(lowCents / 100);
    const high = Math.round(highCents / 100);
    return `₹${low}–${high} per person`;
  }
  return priceSymbol(priceLevel);
}

export function greetingFor(date = new Date()): string {
  const h = date.getHours();
  if (h < 5) return "Up late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  if (h < 21) return "Good evening";
  return "Late night cravings";
}

export function formatK(count: number): string {
  return count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : `${count}`;
}

/**
 * A listing with no ratings must never render a star score: `rating` carries a
 * schema default purely so seeded rows are sortable, so a brand-new listing
 * would otherwise launch to customers as a fabricated "4.2 (1k ratings)".
 * Everything customer-facing gates on this instead of on `rating` alone.
 */
export function isUnrated(ratingsCount: number | null | undefined): boolean {
  return !ratingsCount || ratingsCount <= 0;
}

/**
 * Whether a listing has a real measured distance, as opposed to the platform
 * simply not knowing. The counterpart to `isUnrated`: a newly onboarded
 * restaurant has no distance, and printing the schema's demo default for it
 * would put an invented "2.0 km" in front of customers.
 */
export function hasDistance(distanceKm: number | null | undefined): boolean {
  return typeof distanceKm === "number" && Number.isFinite(distanceKm) && distanceKm >= 0;
}

/** Customer-facing distance text, or "Nearby" when unmeasured. */
export function formatDistance(distanceKm: number | null | undefined): string {
  return hasDistance(distanceKm) ? `${(distanceKm as number).toFixed(1)} km` : "Nearby";
}

export function formatClock(date: Date): string {
  return date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  return `${date} · ${formatClock(d)}`;
}

/* ----------------------------- order tracking ---------------------------- */

export interface OrderStage {
  key: string;
  label: string;
  sub: string;
  at: number; // seconds after order creation
}

/** Accelerated demo timeline — full journey in ~3.5 minutes. */
export const ORDER_STAGES: OrderStage[] = [
  { key: "placed", label: "Order placed", sub: "We got your order", at: 0 },
  { key: "confirmed", label: "Order confirmed", sub: "Restaurant confirmed your order", at: 8 },
  { key: "preparing", label: "Being prepared", sub: "Chefs are on it", at: 30 },
  { key: "ready", label: "Order ready", sub: "Packed & sealed for pickup", at: 95 },
  { key: "rider", label: "Rider assigned", sub: "Your rider is heading to the restaurant", at: 112 },
  { key: "on_the_way", label: "On the way", sub: "Cruising through the city to you", at: 130 },
  { key: "delivered", label: "Delivered", sub: "Enjoy your meal", at: 200 },
];

export const DELIVERY_TOTAL_SECONDS = ORDER_STAGES[ORDER_STAGES.length - 1].at;

export function orderProgress(createdAt: Date, now = new Date()) {
  const elapsed = Math.max(0, (now.getTime() - createdAt.getTime()) / 1000);
  let stageIndex = 0;
  for (let i = 0; i < ORDER_STAGES.length; i++) {
    if (elapsed >= ORDER_STAGES[i].at) stageIndex = i;
  }
  const stage = ORDER_STAGES[stageIndex];
  const delivered = stage.key === "delivered";
  // Rider movement: restaurant → home between "ready" and "delivered"
  const rideStart = ORDER_STAGES[3].at;
  const rideEnd = DELIVERY_TOTAL_SECONDS;
  const riderProgress = delivered ? 1 : Math.min(1, Math.max(0, (elapsed - rideStart) / (rideEnd - rideStart)));
  const eta = new Date(createdAt.getTime() + rideEnd * 1000);
  const etaSeconds = Math.max(0, Math.round((eta.getTime() - now.getTime()) / 1000));
  return { elapsed, stageIndex, stage, delivered, riderProgress, eta, etaSeconds };
}

/* ---------------------------------- misc --------------------------------- */

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function makeOrderCode(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `CRV-${s}`;
}

/**
 * Single-use invite that lets a restaurant connect itself to the marketplace.
 *
 * This is a bearer credential — `POST /api/partner/connect` accepts whoever
 * presents one — so it must come from a CSPRNG, not `Math.random()`. The code
 * lives in domain.ts (imported by client components), so use the Web Crypto
 * `globalThis.crypto` rather than `node:crypto`, which would break the client
 * bundle.
 *
 * 5 symbols drawn with rejection sampling. The alphabet has 31 characters,
 * which does NOT divide 256 evenly (256 % 31 === 8), so a plain `byte % 31`
 * would make the first 8 symbols ~12.5% more likely than the rest. Bytes at or
 * above 248 are therefore discarded rather than folded, which keeps the
 * distribution uniform. Rejection costs about 3% of draws.
 */
export function makeConnectionCode(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const limit = 256 - (256 % chars.length); // 248
  const out: string[] = [];
  const buf = new Uint8Array(16);
  while (out.length < 5) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b >= limit) continue;
      out.push(chars[b % chars.length]);
      if (out.length === 5) break;
    }
  }
  return `CNX-${out.join("")}`;
}

/**
 * Integration session lifetimes now live in `integration-session-core.ts`
 * (absolute `expires_at` + sliding `idle_expires_at`), not here.
 */

/** Fallback imagery for restaurants onboarded via a connection code. */
export const DEFAULT_RESTAURANT_IMAGE =
  "https://images.pexels.com/photos/28674660/pexels-photo-28674660.jpeg?auto=compress&cs=tinysrgb&fit=crop&h=627&w=1200";
export const DEFAULT_RESTAURANT_HERO =
  "https://images.pexels.com/photos/24554391/pexels-photo-24554391.jpeg?auto=compress&cs=tinysrgb&fit=crop&h=627&w=1200";
/** Fallback artwork for a dish authored in the partner menu editor. */
export const DEFAULT_DISH_IMAGE =
  "https://images.pexels.com/photos/1640777/pexels-photo-1640777.jpeg?auto=compress&cs=tinysrgb&fit=crop&h=627&w=800";

/**
 * The write-boundary filter for image URLs: keep only what `lib/image-policy.ts`
 * allows `next/image` to fetch, otherwise fall back to known-good artwork.
 *
 * Partner-authored rows and POS payloads feed straight into `next/image`, which
 * optimizes remote images by having the SERVER fetch them — so this is not just
 * a rendering guard. A `javascript:`/`data:`/relative value throws at render
 * time, but an arbitrary absolute https URL is worse: it points the optimizer's
 * request at a host (or an internal address) of the writer's choosing. The
 * shared policy narrows that to the allowlisted CDNs and refuses private and
 * reserved hosts; see that module for the full rationale.
 */
export function sanitizeImageUrl(raw: unknown, fallback: string): string {
  return isLocalMediaUrl(raw) ? (raw as string) : validateImageUrl(raw) ?? fallback;
}

export const DELIVERY_FREE_ABOVE_CENTS = 49900;
export const DELIVERY_FEE_CENTS = 3900;
export const PLATFORM_FEE_CENTS = 600;

/** Client-side bill preview — the server recomputes authoritative totals at order time. */
export function estimateBill(subtotalCents: number) {
  const deliveryFee = subtotalCents >= DELIVERY_FREE_ABOVE_CENTS ? 0 : DELIVERY_FEE_CENTS;
  const platformFee = PLATFORM_FEE_CENTS;
  return {
    deliveryFee,
    platformFee,
    total: subtotalCents + deliveryFee + platformFee,
    freeDelivery: deliveryFee === 0,
  };
}

/* The exact bill a restaurant contract produces. The server applies this at
   order time — the payment & receipt must use the same numbers, so this single
   function is shared by the bill endpoint, createOrder and the client confirm. */
export interface BillBreakdown {
  subtotalCents: number;
  discountCents: number;
  deliveryFeeCents: number;
  platformFeeCents: number;
  totalCents: number;
  // GST fields (added when restaurant is GST-registered)
  taxableValueCents?: number;
  cgstCents?: number;
  sgstCents?: number;
  igstCents?: number;
  totalGstCents?: number;
  gstRateBps?: number;
  placeOfSupplyState?: string;
}

/**
 * Authoritative order bill for a restaurant offer + cart.
 *
 * `applyOffer` is an explicit customer choice. Restaurant offers are never
 * applied automatically — a shopper who did not tick the offer must be charged
 * the undiscounted bill, and the checkout and order paths must agree on it.
 */
export function billFor(
  subtotalCents: number,
  offerPercent: number,
  offerMaxCents: number,
  applyOffer = false,
): BillBreakdown {
  let discountCents = 0;
  if (applyOffer) {
    if (offerPercent > 0) {
      discountCents = Math.min(Math.round((subtotalCents * offerPercent) / 100), offerMaxCents);
    } else if (offerMaxCents > 0 && subtotalCents >= offerMaxCents * 3) {
      discountCents = offerMaxCents;
    }
  }
  const deliveryFeeCents =
    subtotalCents >= DELIVERY_FREE_ABOVE_CENTS ? 0 : DELIVERY_FEE_CENTS;
  const platformFeeCents = PLATFORM_FEE_CENTS;
  return {
    subtotalCents,
    discountCents,
    deliveryFeeCents,
    platformFeeCents,
    totalCents: subtotalCents - discountCents + deliveryFeeCents + platformFeeCents,
  };
}

/**
 * Calculate GST breakdown for a bill.
 *
 * @param bill - The base bill (subtotal, discount, deliveryFee, platformFee, total)
 * @param tipCents - Tip amount in paise (added to taxable value)
 * @param gstRateBps - GST rate in basis points (500 = 5%, 1800 = 18%)
 * @param gstInclusive - Whether prices are GST-inclusive (true) or exclusive (false)
 * @param restaurantStateCode - 2-char state code of restaurant (e.g., "24" for Gujarat)
 * @param customerStateCode - 2-char state code of customer delivery address
 * @returns BillBreakdown with GST fields populated
 */
export function calculateGst(
  bill: BillBreakdown,
  tipCents: number,
  gstRateBps: number,
  gstInclusive: boolean,
  restaurantStateCode: string | undefined | null,
  customerStateCode: string | undefined | null,
): BillBreakdown {
  const safeRateBps = Number.isFinite(gstRateBps) && gstRateBps > 0 ? Math.floor(gstRateBps) : 0;
  const safeTip = Math.max(0, Math.floor(tipCents || 0));
  // Base consideration: food + fees - discount + tip.
  const base = bill.subtotalCents - bill.discountCents + bill.deliveryFeeCents + bill.platformFeeCents + safeTip;

  if (!restaurantStateCode || safeRateBps === 0) {
    // Not GST-configured: no GST line, total is the base amount.
    return {
      ...bill,
      totalCents: base,
      taxableValueCents: base,
      cgstCents: 0,
      sgstCents: 0,
      igstCents: 0,
      totalGstCents: 0,
      gstRateBps: safeRateBps,
      placeOfSupplyState: restaurantStateCode ?? customerStateCode ?? undefined,
    };
  }

  const rate = safeRateBps / 10000; // 500 bps = 5%
  let taxableValueCents: number;
  let totalGstCents: number;
  let totalCents: number;
  if (gstInclusive) {
    // Prices already include GST: extract GST; charged total stays the same.
    taxableValueCents = Math.round(base / (1 + rate));
    totalGstCents = base - taxableValueCents;
    totalCents = base;
  } else {
    // GST-exclusive: add GST on top of the charged amount.
    taxableValueCents = base;
    totalGstCents = Math.round(taxableValueCents * rate);
    totalCents = taxableValueCents + totalGstCents;
  }

  // Place of supply defaults to supplier location for restaurant service.
  // If customer state is unknown, treat as intra-state for a stable split.
  const isIntraState = !customerStateCode || restaurantStateCode === customerStateCode;
  let cgstCents = 0;
  let sgstCents = 0;
  let igstCents = 0;
  if (isIntraState) {
    cgstCents = Math.round(totalGstCents / 2);
    sgstCents = totalGstCents - cgstCents;
  } else {
    igstCents = totalGstCents;
  }

  return {
    ...bill,
    totalCents,
    taxableValueCents,
    cgstCents,
    sgstCents,
    igstCents,
    totalGstCents,
    gstRateBps: safeRateBps,
    placeOfSupplyState: customerStateCode ?? restaurantStateCode,
  };
}

/**
 * Derive 2-char state code from 6-digit PIN code.
 * Uses a minimal mapping for major states; extend as needed.
 */
export function stateCodeFromPincode(pincode: string): string | null {
  if (!pincode || pincode.length !== 6) return null;
  const prefix = pincode.slice(0, 2);
  // First 2 digits of PIN broadly map to state (simplified)
  const pinToState: Record<string, string> = {
    "11": "07", // Delhi
    "12": "06", // Haryana
    "13": "06", // Haryana
    "14": "03", // Punjab
    "15": "03", // Punjab
    "16": "04", // Chandigarh
    "17": "02", // Himachal Pradesh
    "18": "01", // Jammu & Kashmir
    "19": "01", // Jammu & Kashmir / Ladakh
    "20": "09", // Uttar Pradesh
    "21": "09", // Uttar Pradesh
    "22": "09", // Uttar Pradesh
    "23": "09", // Uttar Pradesh
    "24": "24", // Gujarat
    "25": "08", // Rajasthan
    "26": "08", // Rajasthan
    "27": "27", // Maharashtra
    "28": "27", // Maharashtra
    "29": "29", // Karnataka
    "30": "08", // Rajasthan
    "31": "08", // Rajasthan
    "32": "08", // Rajasthan
    "33": "08", // Rajasthan
    "34": "08", // Rajasthan
    "35": "19", // West Bengal
    "36": "24", // Gujarat
    "37": "24", // Gujarat
    "38": "24", // Gujarat
    "39": "24", // Gujarat
    "40": "27", // Maharashtra
    "41": "27", // Maharashtra
    "42": "27", // Maharashtra
    "43": "27", // Maharashtra
    "44": "27", // Maharashtra
    "45": "23", // Madhya Pradesh
    "46": "23", // Madhya Pradesh
    "47": "23", // Madhya Pradesh
    "48": "23", // Madhya Pradesh
    "49": "22", // Chhattisgarh
    "50": "36", // Telangana
    "51": "28", // Andhra Pradesh
    "52": "28", // Andhra Pradesh
    "53": "28", // Andhra Pradesh
    "54": "28", // Andhra Pradesh
    "55": "28", // Andhra Pradesh
    "56": "29", // Karnataka
    "57": "29", // Karnataka
    "58": "29", // Karnataka
    "59": "29", // Karnataka
    "60": "33", // Tamil Nadu
    "61": "33", // Tamil Nadu
    "62": "33", // Tamil Nadu
    "63": "33", // Tamil Nadu
    "64": "33", // Tamil Nadu
    "65": "33", // Tamil Nadu
    "66": "33", // Tamil Nadu
    "67": "32", // Kerala
    "68": "32", // Kerala
    "69": "32", // Kerala
    "70": "19", // West Bengal
    "71": "19", // West Bengal
    "72": "19", // West Bengal
    "73": "19", // West Bengal
    "74": "19", // West Bengal
    "75": "21", // Odisha
    "76": "21", // Odisha
    "77": "21", // Odisha
    "78": "18", // Assam
    "79": "18", // Assam / North East
    "80": "10", // Bihar
    "81": "10", // Bihar
    "82": "20", // Jharkhand
    "83": "20", // Jharkhand
    "84": "10", // Bihar
    "85": "10", // Bihar
  };
  return pinToState[prefix] ?? null;
}

export const CUISINES = [
  "Burgers",
  "Pizza",
  "Sushi",
  "North Indian",
  "Biryani",
  "Ramen",
  "Mexican",
  "Italian",
  "Healthy",
  "Desserts",
  "Fried Chicken",
  "Cafe",
] as const;

/* -------------------------------- locations ------------------------------ */

export interface Locality {
  key: string;
  name: string; // must match restaurants.locality values in the DB
  city: string;
  pincode: string;
  lat: number;
  lng: number;
}

export const LOCALITIES: Locality[] = [
  { key: "old-city", name: "Old City", city: "Bharuch", pincode: "392001", lat: 21.6947, lng: 72.9974 },
  { key: "zadeshwar", name: "Zadeshwar", city: "Bharuch", pincode: "392011", lat: 21.7275, lng: 73.031 },
  { key: "maktampur", name: "Maktampur", city: "Bharuch", pincode: "392012", lat: 21.7388, lng: 73.0382 },
];

export const DEFAULT_LOCALITY = LOCALITIES[0];

export function localityByKey(key?: string | null): Locality {
  return LOCALITIES.find((l) => l.key === key) ?? DEFAULT_LOCALITY;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/** Great-circle distance in km (Haversine). */
export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Max distance from a served locality before we auto-assign it.
 * Beyond this we treat the user as "not served" instead of guessing.
 */
export const DELIVERY_RADIUS_KM = 25;

export interface LocalityMatch {
  locality: Locality;
  distanceKm: number;
  served: boolean;
}

/** Snap raw GPS coordinates to the nearest known locality within delivery range. */
export function localityNear(lat: number, lng: number): LocalityMatch {
  let best = DEFAULT_LOCALITY;
  let bestD = Infinity;
  for (const l of LOCALITIES) {
    const d = distanceKm(lat, lng, l.lat, l.lng);
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }
  return { locality: best, distanceKm: bestD, served: bestD <= DELIVERY_RADIUS_KM };
}

/** Append (or override) the ?loc= param on a relative href, preserving other params. */
export function withLoc(href: string, key?: string | null): string {
  if (!key) return href;
  const [path, qs = ""] = href.split("?");
  const params = new URLSearchParams(qs);
  params.set("loc", key);
  const enc = params.toString();
  return enc ? `${path}?${enc}` : path;
}
