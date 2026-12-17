import "server-only";
import { and, desc, eq, isNotNull, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import { merchantOffers, orders, restaurants, referralRewards } from "@/db/schema";
import {
  offersForRestaurant,
  publicMerchantOfferDto,
  type MerchantOfferInput,
  type MerchantOfferMetrics,
  type PublicMerchantOffer,
} from "@/lib/merchant-offer";

/** Every read and write is scoped to the restaurant resolved from the bearer token. */
export async function listMerchantOffers(restaurantId: number) {
  return db.select().from(merchantOffers)
    .where(eq(merchantOffers.restaurantId, restaurantId))
    .orderBy(desc(merchantOffers.createdAt)).limit(500);
}

export async function findMerchantOffer(restaurantId: number, id: string) {
  const [row] = await db.select().from(merchantOffers)
    .where(and(eq(merchantOffers.restaurantId, restaurantId), eq(merchantOffers.id, id), eq(merchantOffers.archived, false)))
    .limit(1);
  return row ?? null;
}

function toColumns(input: MerchantOfferInput) {
  return {
    code: input.code,
    title: input.title,
    description: input.description,
    discountType: input.discountType,
    value: input.value,
    minOrder: input.minOrder,
    maxDiscount: input.maxDiscount,
    startsAt: input.startsAt ? new Date(input.startsAt) : null,
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    usageLimit: input.usageLimit,
    active: input.active,
  };
}

export async function createMerchantOffer(restaurantId: number, input: MerchantOfferInput) {
  const [row] = await db.insert(merchantOffers).values({ ...toColumns(input), restaurantId }).returning();
  return row;
}

export async function updateMerchantOffer(restaurantId: number, id: string, changes: Partial<ReturnType<typeof toColumns>> & { active?: boolean }) {
  const [row] = await db.update(merchantOffers)
    .set({ ...changes, updatedAt: new Date() })
    .where(and(eq(merchantOffers.restaurantId, restaurantId), eq(merchantOffers.id, id), eq(merchantOffers.archived, false)))
    .returning();
  return row ?? null;
}

export async function archiveMerchantOffer(restaurantId: number, id: string) {
  const [row] = await db.update(merchantOffers)
    .set({ archived: true, active: false, updatedAt: new Date() })
    .where(and(eq(merchantOffers.restaurantId, restaurantId), eq(merchantOffers.id, id), eq(merchantOffers.archived, false)))
    .returning({ id: merchantOffers.id });
  return Boolean(row);
}

/**
 * Redemptions and their money are read from the orders that actually used each
 * code. Every stamped order counts, including cancelled ones — releasing
 * capacity on cancellation would let a single customer churn a limited offer.
 * Sums stay as bigint until the driver boundary so a busy restaurant cannot
 * overflow int4; the Merchant App contract still caps each value at int4.
 */
export async function redemptionMetricsForRestaurant(
  restaurantId: number,
): Promise<Map<string, MerchantOfferMetrics>> {
  const rows = await db
    .select({
      code: orders.offerCode,
      redemptions: sql<number>`count(*)::int`,
      discountGiven: sql<number>`coalesce(sum(${orders.discountCents}), 0)::bigint`.mapWith(Number),
      influencedGross: sql<number>`coalesce(sum(${orders.totalCents}), 0)::bigint`.mapWith(Number),
    })
    .from(orders)
    .where(and(eq(orders.restaurantId, restaurantId), isNotNull(orders.offerCode)))
    .groupBy(orders.offerCode);
  return new Map(rows.map((row) => [row.code as string, {
    redemptions: Number(row.redemptions),
    discountGiven: Number(row.discountGiven),
    influencedGross: Number(row.influencedGross),
  }]));
}

/** Active, unarchived offers with real redemption counts, newest first. */
function selectPublicOffers(restaurantId: number) {
  return db
    .select({
      offer: merchantOffers,
      redemptions: sql<number>`count(${orders.id})::int`,
    })
    .from(merchantOffers)
    .leftJoin(
      orders,
      and(
        eq(orders.restaurantId, merchantOffers.restaurantId),
        eq(orders.offerCode, merchantOffers.code),
      ),
    )
    .where(and(
      eq(merchantOffers.restaurantId, restaurantId),
      eq(merchantOffers.active, true),
      eq(merchantOffers.archived, false),
      // Referral rewards are minted as merchant offers but must never appear
      // in the public promotion feed — they are delivered only via in-app
      // notification to the inviter's browser.
      notExists(
        db
          .select({ id: referralRewards.id })
          .from(referralRewards)
          .where(eq(referralRewards.offerId, merchantOffers.id)),
      ),
    ))
    .groupBy(merchantOffers.id)
    .orderBy(desc(merchantOffers.createdAt));
}

/**
 * Public listing for a restaurant slug. Resolving the slug inside the accessor
 * means neither the page nor the API route can accidentally query offers with a
 * raw client-supplied id — the only public identity is the canonical slug.
 */
export async function listPublicMerchantOffersForSlug(
  slug: string,
  now = new Date(),
): Promise<PublicMerchantOffer[]> {
  const normalized = String(slug ?? "").trim().slice(0, 120);
  if (!normalized) return [];
  const [restaurant] = await db
    .select({ id: restaurants.id })
    .from(restaurants)
    .where(and(eq(restaurants.slug, normalized), eq(restaurants.isActive, true)))
    .limit(1);
  if (!restaurant) return [];
  const rows = await selectPublicOffers(restaurant.id);
  return offersForRestaurant(rows, restaurant.id)
    .slice(0, 100)
    .map(({ offer, redemptions }) => publicMerchantOfferDto(offer, Number(redemptions), now));
}

/**
 * Look up the row a customer's code can resolve to. Schedule, minimum order and
 * usage policy are evaluated by `evaluateMerchantOffer` on the bill path, so a
 * display-only DTO can never be the thing a discount is calculated from.
 */
export async function findRedeemableMerchantOffer(restaurantId: number, code: string) {
  const rows = await db
    .select({
      offer: merchantOffers,
      redemptions: sql<number>`count(${orders.id})::int`,
    })
    .from(merchantOffers)
    .leftJoin(
      orders,
      and(
        eq(orders.restaurantId, merchantOffers.restaurantId),
        eq(orders.offerCode, merchantOffers.code),
      ),
    )
    .where(and(
      eq(merchantOffers.restaurantId, restaurantId),
      eq(merchantOffers.code, code),
      eq(merchantOffers.active, true),
      eq(merchantOffers.archived, false),
    ))
    .groupBy(merchantOffers.id);
  const row = offersForRestaurant(rows, restaurantId)[0];
  return row ? { offer: row.offer, redemptions: Number(row.redemptions) } : null;
}

/** Find a global (scope: "global") merchant offer by code. Used for referral
 * rewards and other marketplace-wide promotions that are not tied to a listing.
 * Reward codes carry the `REF-` prefix and are never listed publicly. */
export async function findGlobalMerchantOfferByCode(code: string) {
  const rows = await db
    .select({
      offer: merchantOffers,
      redemptions: sql<number>`count(${orders.id})::int`,
    })
    .from(merchantOffers)
    .leftJoin(
      orders,
      and(
        eq(orders.offerCode, merchantOffers.code),
      ),
    )
    .where(and(
      eq(merchantOffers.scope, "global"),
      eq(merchantOffers.code, code),
      eq(merchantOffers.active, true),
      eq(merchantOffers.archived, false),
    ))
    .groupBy(merchantOffers.id);
  const row = rows[0];
  return row ? { offer: row.offer, redemptions: Number(row.redemptions ?? 0) } : null;
}

/** Scope guard shared by public offer lookups: only "restaurant"-scoped offers
 * are visible on a listing page; global offers are resolved separately. */
export function restaurantOfferScope(restaurantId: number) {
  return eq(merchantOffers.scope, "restaurant");
}
