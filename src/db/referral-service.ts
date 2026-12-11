import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  customerNotifications,
  merchantAppLinks,
  merchantOffers,
  orders,
  referralConversions,
  referralInvites,
  referralRewards,
  restaurants,
  type ReferralRewardRow,
} from "@/db/schema";
import { notificationCopy } from "@/lib/customer-notification-copy";
import { isInboxHash } from "@/lib/customer-notifications";
import {
  GLOBAL_SCOPE,
  INVITE_TTL_DAYS,
  RESTAURANT_SCOPE,
  REWARD_CENTS,
  REWARD_LIMIT,
  REWARD_MIN_ORDER_CENTS,
  REWARD_TTL_DAYS,
  isReferralCode,
  isReferralRewardCode,
  newReferralCode,
  normalizeReferralRewardCode,
  referralEligible,
  referralLink,
  referralNotificationDedupeKey,
  type ReferralInviteDto,
  type ReferralRewardDto,
  type ReferralScope,
  type ReferralSummary,
} from "@/lib/referral-core";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type InviteRow = typeof referralInvites.$inferSelect;
type ConversionRow = typeof referralConversions.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Expected, user-facing referral failures. Never carries a raw code or token. */
export class ReferralError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = "REFERRAL_ERROR",
  ) {
    super(message);
  }
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  const row = (error && typeof error === "object" ? error : {}) as { code?: unknown };
  return row.code === "23505";
}

function inviteDto(row: InviteRow, code: string): ReferralInviteDto {
  const scope = (row.scope ?? RESTAURANT_SCOPE) as ReferralScope;
  return {
    code,
    scope,
    link: referralLink(scope === GLOBAL_SCOPE ? "" : row.restaurantSlug ?? "", code),
    expiresAt: row.expiresAt.toISOString(),
  };
}

function rewardDto(row: ReferralRewardRow, now = new Date()): ReferralRewardDto {
  const expired = row.status === "active" && row.expiresAt.getTime() <= now.getTime();
  return {
    code: row.code,
    scope: (row.scope ?? RESTAURANT_SCOPE) as ReferralScope,
    amountCents: row.amountCents,
    minOrderCents: row.minOrderCents,
    expiresAt: row.expiresAt.toISOString(),
    status: expired ? "expired" : row.status as ReferralRewardDto["status"],
    redeemedOrderId: row.redeemedOrderId,
  };
}

/**
 * Legacy per-kitchen invites belonged to listed, unpaired kitchens only. New
 * global invites skip this entirely: a customer can refer from any page, and
 * the reward is minted when the friend's first completed order is settled.
 */
async function resolveRestaurant(executor: Tx, slug: string) {
  const normalized = String(slug ?? "").trim().slice(0, 120);
  if (!normalized) throw new ReferralError("Restaurant not found.", 404, "RESTAURANT_NOT_FOUND");
  const [row] = await executor
    .select({ id: restaurants.id, slug: restaurants.slug, name: restaurants.name, isActive: restaurants.isActive })
    .from(restaurants)
    .where(eq(restaurants.slug, normalized))
    .limit(1);
  if (!row || !row.isActive) throw new ReferralError("Restaurant not found.", 404, "RESTAURANT_NOT_FOUND");
  const [link] = await executor
    .select({ id: merchantAppLinks.id })
    .from(merchantAppLinks)
    .where(eq(merchantAppLinks.restaurantId, row.id))
    .limit(1);
  if (link) throw new ReferralError("Invites aren’t available for paired kitchens.", 409, "PAIRED_RESTAURANT");
  return row;
}

export async function assertReferralRestaurant(slug: string): Promise<void> {
  await resolveRestaurant(db as unknown as Tx, slug);
}

/**
 * A listing slug widens a summary with legacy per-kitchen rewards. It must not
 * block the global panel: paired or stale listings simply have no legacy scope.
 */
async function resolveSummaryRestaurant(slug: string) {
  try {
    return await resolveRestaurant(db as unknown as Tx, slug);
  } catch (error) {
    if (error instanceof ReferralError && ["404", "409"].includes(error.code)) return null;
    throw error;
  }
}

/** The raw code is returned only by POST; the row keeps only its SHA-256. */
export async function createOrGetInvite(input: {
  restaurantSlug?: string;
  inboxHash: string;
  rotate?: boolean;
  code?: string;
}): Promise<{ invite: ReferralInviteDto; inviteId: string; created: boolean; rotated: boolean }> {
  const { inboxHash, rotate = false } = input;
  const slug = String(input.restaurantSlug ?? "").trim();
  const global = !slug;
  if (!isInboxHash(inboxHash)) throw new ReferralError("Invalid notification token.", 400, "INVALID_TOKEN");
  const code = input.code?.trim() ?? "";
  if (code && !isReferralCode(code)) throw new ReferralError("That invite link isn’t valid.", 400, "INVALID_REFERRAL");

  return db.transaction(async (tx) => {
    // A slug is accepted only to keep legacy per-kitchen invites working. All new
    // links are global, so no paired-kitchen lookup can block a customer.
    const restaurant = global ? null : await resolveRestaurant(tx, slug);
    const scope = global ? GLOBAL_SCOPE : RESTAURANT_SCOPE;
    const ownerCondition = global
      ? isNull(referralInvites.restaurantId)
      : eq(referralInvites.restaurantId, restaurant!.id);
    const now = new Date();
    if (!rotate && isReferralCode(code)) {
      const [existing] = await tx.select().from(referralInvites).where(and(
        eq(referralInvites.scope, scope),
        ownerCondition,
        eq(referralInvites.inviterInboxHash, inboxHash),
        eq(referralInvites.codeHash, hash(code)),
        isNull(referralInvites.revokedAt),
        gt(referralInvites.expiresAt, now),
      )).limit(1);
      if (existing) return {
        invite: inviteDto(existing, code),
        inviteId: existing.id,
        created: false,
        rotated: false,
      };
    }

    // One live link per browser (and per listing for legacy rows). Rotating
    // revokes the old link so a stale copy cannot keep earning.
    await tx.update(referralInvites).set({ revokedAt: now }).where(and(
      eq(referralInvites.scope, scope),
      ownerCondition,
      eq(referralInvites.inviterInboxHash, inboxHash),
      isNull(referralInvites.revokedAt),
    ));

    const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * DAY_MS);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const nextCode = newReferralCode();
      try {
        const [created] = await tx.insert(referralInvites).values({
          restaurantId: global ? null : restaurant!.id,
          restaurantSlug: global ? null : restaurant!.slug,
          scope,
          codeHash: hash(nextCode),
          inviterInboxHash: inboxHash,
          expiresAt,
        }).returning();
        return {
          invite: inviteDto(created, nextCode),
          inviteId: created.id,
          created: true,
          rotated: rotate,
        };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new ReferralError("We couldn’t create an invite link. Please try again.", 500, "INVITE_CREATE_FAILED");
  });
}

export async function referralSummary(inboxHash: string, restaurantSlug = "", code = ""): Promise<ReferralSummary> {
  if (!isInboxHash(inboxHash)) throw new ReferralError("Invalid notification token.", 400, "INVALID_TOKEN");
  const slug = String(restaurantSlug ?? "").trim();
  // A listing context only widens the view with that kitchen's legacy rewards.
  const restaurant = slug ? await resolveSummaryRestaurant(slug) : null;
  const now = new Date();
  const matchingCode = isReferralCode(code) ? code : null;
  const rewardScope = restaurant
    ? or(
      eq(referralRewards.scope, GLOBAL_SCOPE),
      and(eq(referralRewards.scope, RESTAURANT_SCOPE), eq(referralRewards.restaurantId, restaurant.id)),
    )
    : eq(referralRewards.scope, GLOBAL_SCOPE);
  const conversionScope = restaurant
    ? or(
      eq(referralConversions.scope, GLOBAL_SCOPE),
      and(eq(referralConversions.scope, RESTAURANT_SCOPE), eq(referralConversions.restaurantId, restaurant.id)),
    )
    : eq(referralConversions.scope, GLOBAL_SCOPE);
  const [[globalInvite], [legacyInvite], rewardRows, [pending]] = await Promise.all([
    matchingCode ? db.select().from(referralInvites).where(and(
      eq(referralInvites.scope, GLOBAL_SCOPE),
      eq(referralInvites.inviterInboxHash, inboxHash),
      eq(referralInvites.codeHash, hash(matchingCode)),
      isNull(referralInvites.revokedAt),
      gt(referralInvites.expiresAt, now),
    )).limit(1) : Promise.resolve([] as InviteRow[]),
    matchingCode && restaurant ? db.select().from(referralInvites).where(and(
      eq(referralInvites.scope, RESTAURANT_SCOPE),
      eq(referralInvites.restaurantId, restaurant.id),
      eq(referralInvites.inviterInboxHash, inboxHash),
      eq(referralInvites.codeHash, hash(matchingCode)),
      isNull(referralInvites.revokedAt),
      gt(referralInvites.expiresAt, now),
    )).limit(1) : Promise.resolve([] as InviteRow[]),
    db.select().from(referralRewards).where(and(
      rewardScope,
      eq(referralRewards.inviterInboxHash, inboxHash),
    )).orderBy(desc(referralRewards.createdAt)).limit(50),
    db.select({ count: sql<number>`count(*)::int` }).from(referralConversions).where(and(
      conversionScope,
      eq(referralConversions.inviterInboxHash, inboxHash),
      eq(referralConversions.status, "pending"),
    )),
  ]);
  // A raw code cannot be reconstructed from its hash. The inviter's browser
  // supplies its saved copy so the same live link can be shown again.
  const invite = globalInvite ?? legacyInvite;
  return {
    ...(restaurant ? { restaurantSlug: restaurant.slug, restaurantName: restaurant.name } : {}),
    invite: invite && matchingCode ? inviteDto(invite, matchingCode) : null,
    rewards: rewardRows.map((row) => rewardDto(row, now)),
    pending: pending?.count ?? 0,
    earned: rewardRows.filter((row) => row.status === "active" || row.status === "redeemed").length,
  };
}

async function rewardCapReached(tx: Tx, inviterInboxHash: string, now = new Date()): Promise<boolean> {
  const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(referralRewards).where(and(
    eq(referralRewards.inviterInboxHash, inviterInboxHash),
    ne(referralRewards.status, "void"),
    gt(referralRewards.createdAt, new Date(now.getTime() - 30 * DAY_MS)),
  ));
  return (count ?? 0) >= REWARD_LIMIT;
}

/** Attach attribution after the order row exists; never change the basket total. */
export async function attachReferralToOrder(tx: Tx, input: {
  restaurantId: number;
  code?: string;
  inboxHash: string | null;
  orderId: number;
}): Promise<void> {
  const { restaurantId, orderId, inboxHash } = input;
  const rawCode = input.code?.trim() ?? "";
  if (!rawCode) return;
  if (!isReferralCode(rawCode)) throw new ReferralError("That invite link isn’t valid.", 400, "INVALID_REFERRAL");
  if (!inboxHash || !isInboxHash(inboxHash)) return;

  const now = new Date();
  const [invite] = await tx.select().from(referralInvites)
    .where(eq(referralInvites.codeHash, hash(rawCode))).limit(1);
  if (!invite) throw new ReferralError("That invite link isn’t valid.", 404, "INVALID_REFERRAL");
  const isGlobal = (invite.scope ?? RESTAURANT_SCOPE) === GLOBAL_SCOPE;
  if (!isGlobal && invite.restaurantId !== restaurantId) {
    throw new ReferralError("This invite is for a different kitchen.", 409, "WRONG_RESTAURANT");
  }

  const self = invite.inviterInboxHash === inboxHash;
  const stale = invite.expiresAt.getTime() <= now.getTime() || invite.revokedAt !== null;
  if (!referralEligible({
    self,
    inviteExpired: stale,
    inviteRevoked: stale,
    priorCompleted: false,
    liveConversion: false,
    capReached: await rewardCapReached(tx, invite.inviterInboxHash, now),
  })) {
    // Referral attribution is best-effort and must never block an order. A stale
    // browser-held code — your own invite (common on mobile), an expired link or
    // a revoked one — is simply ignored so the order still goes through.
    return;
  }

  // A global invite can only reward a friend's FIRST completed order anywhere;
  // legacy links keep their per-kitchen definition.
  const [priorCompleted] = await tx.select({ id: orders.id }).from(orders).where(and(
    ...(isGlobal ? [] : [eq(orders.restaurantId, restaurantId)]),
    eq(orders.customerInboxHash, inboxHash),
    or(
      eq(orders.integrationStatus, "COMPLETED"),
      eq(orders.merchantStatus, "COMPLETED"),
    ),
  )).limit(1);
  const [liveConversion] = await tx.select({ id: referralConversions.id }).from(referralConversions).where(and(
    ...(isGlobal
      ? [eq(referralConversions.scope, GLOBAL_SCOPE)]
      : [
        eq(referralConversions.scope, RESTAURANT_SCOPE),
        eq(referralConversions.restaurantId, restaurantId),
      ]),
    eq(referralConversions.referredInboxHash, inboxHash),
    ne(referralConversions.status, "void"),
  )).limit(1);
  const [anyLiveConversion] = isGlobal
    ? await tx.select({ id: referralConversions.id }).from(referralConversions).where(and(
      eq(referralConversions.referredInboxHash, inboxHash),
      ne(referralConversions.status, "void"),
    )).limit(1)
    : [];
  if (priorCompleted || liveConversion || anyLiveConversion) return;

  try {
    const [created] = await tx.insert(referralConversions).values({
      restaurantId,
      inviteId: invite.id,
      orderId,
      scope: isGlobal ? GLOBAL_SCOPE : RESTAURANT_SCOPE,
      inviterInboxHash: invite.inviterInboxHash,
      referredInboxHash: inboxHash,
      status: "pending",
    }).onConflictDoNothing().returning({ id: referralConversions.id });
    if (created) await tx.update(orders).set({ referralInviteId: invite.id }).where(eq(orders.id, orderId));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

async function issueReward(tx: Tx, conversion: ConversionRow): Promise<void> {
  await tx.transaction(async (savepoint) => {
    const now = new Date();
    const isGlobal = (conversion.scope ?? RESTAURANT_SCOPE) === GLOBAL_SCOPE;
    const scope = isGlobal ? GLOBAL_SCOPE : RESTAURANT_SCOPE;
    const offerRestaurantId = isGlobal ? null : conversion.restaurantId;
    let offerId = "";
    let rewardCode = "";
    for (let attempt = 0; attempt < 4 && !offerId; attempt += 1) {
      const code = `REF-${randomBytes(6).toString("hex").toUpperCase()}`;
      try {
        const [created] = await savepoint.insert(merchantOffers).values({
          restaurantId: offerRestaurantId,
          scope,
          code,
          title: "Friend reward",
          description: `Thank you for inviting a friend. ${REWARD_CENTS / 100} off orders of ${REWARD_MIN_ORDER_CENTS / 100} or more, valid for ${REWARD_TTL_DAYS} days.`,
          discountType: "flat",
          value: REWARD_CENTS,
          minOrder: REWARD_MIN_ORDER_CENTS,
          maxDiscount: REWARD_CENTS,
          startsAt: now,
          endsAt: new Date(now.getTime() + REWARD_TTL_DAYS * DAY_MS),
          usageLimit: 1,
          active: true,
          archived: false,
        }).returning({ id: merchantOffers.id, code: merchantOffers.code });
        offerId = created.id;
        rewardCode = created.code;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    if (!offerId) throw new Error("Could not generate a unique friend reward code.");

    await savepoint.insert(referralRewards).values({
      restaurantId: offerRestaurantId,
      scope,
      conversionId: conversion.id,
      offerId,
      inviterInboxHash: conversion.inviterInboxHash,
      code: rewardCode,
      amountCents: REWARD_CENTS,
      minOrderCents: REWARD_MIN_ORDER_CENTS,
      expiresAt: new Date(now.getTime() + REWARD_TTL_DAYS * DAY_MS),
      status: "active",
    }).onConflictDoNothing();

    const [reward] = await savepoint.select().from(referralRewards)
      .where(eq(referralRewards.conversionId, conversion.id)).limit(1);
    if (!reward) throw new Error("Friend reward was not recorded.");

    // The reward code reaches only this in-app notification, never a URL, log
    // or public offer feed.
    const copy = notificationCopy("referral_reward", reward.code);
    await savepoint.insert(customerNotifications).values({
      orderId: conversion.orderId,
      restaurantId: conversion.restaurantId,
      inboxHash: conversion.inviterInboxHash,
      kind: "referral_reward",
      title: copy.title,
      body: copy.body,
      dedupeKey: referralNotificationDedupeKey(conversion.id),
    }).onConflictDoNothing();
  });
}

/**
 * Called only from verified fulfilment transitions. Reward issuance sits in a
 * savepoint so a reward failure can never roll back a merchant's order action.
 */
export async function settleReferralForOrder(tx: Tx, orderId: number, nextStatus: string): Promise<void> {
  const status = nextStatus.toUpperCase();
  const [conversion] = await tx.select().from(referralConversions).where(and(
    eq(referralConversions.orderId, orderId),
    eq(referralConversions.status, "pending"),
  )).limit(1);
  if (!conversion) return;
  const now = new Date();

  if (status === "COMPLETED") {
    if (await rewardCapReached(tx, conversion.inviterInboxHash, now)) {
      await tx.update(referralConversions).set({ status: "capped", resolvedAt: now })
        .where(and(eq(referralConversions.id, conversion.id), eq(referralConversions.status, "pending")));
      return;
    }
    const [claimed] = await tx.update(referralConversions).set({ status: "rewarded", resolvedAt: now })
      .where(and(eq(referralConversions.id, conversion.id), eq(referralConversions.status, "pending")))
      .returning({ id: referralConversions.id });
    if (!claimed) return;
    try {
      await issueReward(tx, conversion);
    } catch (error) {
      await tx.update(referralConversions).set({ status: "pending", resolvedAt: null })
        .where(eq(referralConversions.id, conversion.id));
      console.error("[referrals] reward issue failed", { conversionId: conversion.id }, error);
    }
    return;
  }

  if (status === "CANCELLED" || status === "REJECTED") {
    await tx.update(referralConversions).set({ status: "void", resolvedAt: now })
      .where(and(eq(referralConversions.id, conversion.id), eq(referralConversions.status, "pending")));
  }
}

function rewardValidationError(): ReferralError {
  return new ReferralError("This friend reward is no longer available.", 409, "REWARD_UNAVAILABLE");
}

async function rewardForOffer(executor: Tx, input: {
  restaurantId: number;
  offerId: string;
  code: string;
  inboxHash: string | null;
  scope?: ReferralScope;
}): Promise<ReferralRewardRow | null> {
  if (!isReferralRewardCode(input.code)) return null;
  const code = normalizeReferralRewardCode(input.code);
  const scope = input.scope ?? RESTAURANT_SCOPE;
  const [row] = await executor
    .select({ reward: referralRewards, offer: merchantOffers })
    .from(referralRewards)
    .innerJoin(merchantOffers, eq(merchantOffers.id, referralRewards.offerId))
    .where(and(
      eq(referralRewards.scope, scope),
      eq(merchantOffers.scope, scope),
      scope === GLOBAL_SCOPE
        ? undefined
        : eq(merchantOffers.restaurantId, input.restaurantId),
      eq(merchantOffers.id, input.offerId),
      eq(merchantOffers.code, code),
    )).limit(1);
  const found = row?.reward;
  if (!found) throw rewardValidationError();
  if (!input.inboxHash || !isInboxHash(input.inboxHash) || found.inviterInboxHash !== input.inboxHash) {
    throw new ReferralError("This friend reward can only be used by the person who earned it.", 403, "REWARD_OWNER");
  }
  if (found.status !== "active" || found.expiresAt.getTime() <= Date.now()
    || !row.offer.active || row.offer.archived) {
    throw rewardValidationError();
  }
  return found;
}

/** Resolve and validate an earned reward for the authoritative bill preview. */
export async function findReferralRewardOfferForPreview(input: {
  restaurantId: number;
  code: string;
  inboxHash: string | null;
}): Promise<{ offer: typeof merchantOffers.$inferSelect; redemptions: number; scope: ReferralScope }> {
  if (!isReferralRewardCode(input.code)) throw rewardValidationError();
  const code = normalizeReferralRewardCode(input.code);

  for (const scope of [RESTAURANT_SCOPE, GLOBAL_SCOPE] as const) {
    const [row] = await db
      .select({ reward: referralRewards, offer: merchantOffers })
      .from(referralRewards)
      .innerJoin(merchantOffers, eq(merchantOffers.id, referralRewards.offerId))
      .where(and(
        eq(referralRewards.scope, scope),
        eq(merchantOffers.scope, scope),
        scope === GLOBAL_SCOPE ? undefined : eq(merchantOffers.restaurantId, input.restaurantId),
        eq(merchantOffers.code, code),
      ))
      .limit(1);

    if (!row) continue;
    if (!input.inboxHash || !isInboxHash(input.inboxHash) || row.reward.inviterInboxHash !== input.inboxHash) {
      throw new ReferralError("This friend reward can only be used by the person who earned it.", 403, "REWARD_OWNER");
    }
    if (row.reward.status !== "active" || row.reward.expiresAt.getTime() <= Date.now()
      || !row.offer.active || row.offer.archived) {
      throw rewardValidationError();
    }

    const [usage] = await db
      .select({ value: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(
        eq(orders.restaurantId, input.restaurantId),
        eq(orders.offerCode, code),
      ));

    return { offer: row.offer, redemptions: Number(usage?.value ?? 0), scope };
  }

  throw rewardValidationError();
}
/** Read-only entitlement check for the authoritative bill preview. */
export async function assertRewardForPreview(input: {
  restaurantId: number;
  offerId: string;
  code: string;
  inboxHash: string | null;
  scope?: ReferralScope;
}): Promise<void> {
  await rewardForOffer(db as unknown as Tx, input);
}

/**
 * Claim inside the order transaction. The conditional status update is the
 * one-use lock: two checkouts may both preview the same code, but only the
 * first to reach this write can mark the entitlement redeemed.
 */
export async function claimRewardForOrder(tx: Tx, input: {
  restaurantId: number;
  offerId: string;
  code: string;
  inboxHash: string | null;
  scope: ReferralScope;
  orderId: number;
}): Promise<void> {
  const reward = await rewardForOffer(tx, input);
  if (!reward) return;
  const [claimed] = await tx.update(referralRewards).set({
    status: "redeemed",
    redeemedOrderId: input.orderId,
    redeemedAt: new Date(),
  }).where(and(
    eq(referralRewards.id, reward.id),
    eq(referralRewards.status, "active"),
    gt(referralRewards.expiresAt, new Date()),
  )).returning({ id: referralRewards.id });
  if (!claimed) throw rewardValidationError();
}
