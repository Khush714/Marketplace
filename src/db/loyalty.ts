import "server-only";

import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  loyaltyLedger,
  loyaltyMembers,
  loyaltyPrograms,
  orders,
  type LoyaltyProgramRow,
} from "@/db/schema";
import {
  calculateEarnedPoints,
  DEFAULT_PROGRAM,
  estimatedValueCents,
  planRedemption,
  type LoyaltyCustomerView,
  type LoyaltyProgram,
  type RedeemPlan,
} from "@/lib/loyalty-core";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Tx = DbTx;

type LoyaltyOrder = Pick<
  typeof orders.$inferSelect,
  "id" | "restaurantId" | "customerInboxHash" | "totalCents" | "tipCents" | "loyaltyPointsEarned"
>;

const INBOX_HASH = /^[a-f0-9]{64}$/;
const ZERO_PLAN: RedeemPlan = { points: 0, discountCents: 0 };

function rowToProgram(row: LoyaltyProgramRow | undefined): LoyaltyProgram {
  if (!row) return { ...DEFAULT_PROGRAM };
  return {
    enabled: row.enabled,
    earnCentsPerPoint: row.earnCentsPerPoint,
    redeemCentsPerPoint: row.redeemCentsPerPoint,
    minRedeemPoints: row.minRedeemPoints,
    maxRedeemCents: row.maxRedeemCents,
    maxRedeemPercent: row.maxRedeemPercent,
    maxEarnPerOrder: row.maxEarnPerOrder,
    dailyEarnCap: row.dailyEarnCap,
  };
}

async function readProgram(restaurantId: number, tx: Tx = db as unknown as Tx): Promise<LoyaltyProgram> {
  const [row] = await tx
    .select()
    .from(loyaltyPrograms)
    .where(eq(loyaltyPrograms.restaurantId, restaurantId))
    .limit(1);
  return rowToProgram(row);
}

/** Ops-facing read/write. A missing row is the Marketplace default, not an error. */
export async function getLoyaltyProgram(restaurantId: number): Promise<LoyaltyProgram> {
  if (!Number.isSafeInteger(restaurantId) || restaurantId <= 0) return { ...DEFAULT_PROGRAM };
  return readProgram(restaurantId);
}

export async function saveLoyaltyProgram(
  restaurantId: number,
  patch: LoyaltyProgram,
): Promise<LoyaltyProgram> {
  await db
    .insert(loyaltyPrograms)
    .values({ restaurantId, ...patch, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: loyaltyPrograms.restaurantId,
      set: { ...patch, updatedAt: new Date() },
    });
  return readProgram(restaurantId);
}

/** The balance behind a hashed inbox token, scoped to one restaurant. */
export async function getLoyaltyBalance(restaurantId: number, inboxHash: string): Promise<number> {
  if (!INBOX_HASH.test(inboxHash)) return 0;
  const [row] = await db
    .select({ balance: loyaltyMembers.balancePoints })
    .from(loyaltyMembers)
    .where(and(eq(loyaltyMembers.restaurantId, restaurantId), eq(loyaltyMembers.inboxHash, inboxHash)))
    .limit(1);
  return row?.balance ?? 0;
}

/** Non-mutating preview used by the authoritative bill preview. */
export async function previewRedemption(input: {
  restaurantId: number;
  inboxHash: string | null;
  requestedPoints: number;
  postOfferCents: number;
}): Promise<RedeemPlan> {
  const { restaurantId, inboxHash, requestedPoints, postOfferCents } = input;
  if (!inboxHash || !INBOX_HASH.test(inboxHash)) return ZERO_PLAN;
  const [program, balance] = await Promise.all([
    readProgram(restaurantId),
    getLoyaltyBalance(restaurantId, inboxHash),
  ]);
  return planRedemption(program, balance, requestedPoints, postOfferCents);
}

async function lockMember(tx: Tx, restaurantId: number, inboxHash: string): Promise<typeof loyaltyMembers.$inferSelect | undefined> {
  const [existing] = await tx
    .select()
    .from(loyaltyMembers)
    .where(and(eq(loyaltyMembers.restaurantId, restaurantId), eq(loyaltyMembers.inboxHash, inboxHash)))
    .limit(1)
    .for("update");
  if (existing) return existing;

  await tx
    .insert(loyaltyMembers)
    .values({ restaurantId, inboxHash, balancePoints: 0 })
    .onConflictDoNothing();
  const [created] = await tx
    .select()
    .from(loyaltyMembers)
    .where(and(eq(loyaltyMembers.restaurantId, restaurantId), eq(loyaltyMembers.inboxHash, inboxHash)))
    .limit(1)
    .for("update");
  return created;
}

/**
 * Spend points inside the order transaction. The row lock plus the unique
 * `(restaurant_id, dedupe_key)` ledger index make a replay or a concurrent
 * double-submit collapse to a single debit.
 */
export async function spendLoyaltyPoints(tx: Tx, input: {
  restaurantId: number;
  inboxHash: string | null;
  orderId: number;
  requestedPoints: number;
  postOfferCents: number;
}): Promise<RedeemPlan> {
  const { restaurantId, inboxHash, orderId, requestedPoints, postOfferCents } = input;
  if (!inboxHash || !INBOX_HASH.test(inboxHash)) return ZERO_PLAN;
  const program = await readProgram(restaurantId, tx);
  const member = await lockMember(tx, restaurantId, inboxHash);
  if (!member) return ZERO_PLAN;

  const plan = planRedemption(program, member.balancePoints, requestedPoints, postOfferCents);
  if (plan.points <= 0) return ZERO_PLAN;

  const [entry] = await tx
    .insert(loyaltyLedger)
    .values({
      restaurantId,
      inboxHash,
      orderId,
      kind: "redeem",
      points: -plan.points,
      balanceAfter: member.balancePoints - plan.points,
      dedupeKey: `${orderId}:redeem`,
    })
    .onConflictDoNothing()
    .returning({ id: loyaltyLedger.id });
  if (!entry) return ZERO_PLAN;

  await tx
    .update(loyaltyMembers)
    .set({ balancePoints: member.balancePoints - plan.points, updatedAt: new Date() })
    .where(and(eq(loyaltyMembers.restaurantId, restaurantId), eq(loyaltyMembers.inboxHash, inboxHash)));
  return plan;
}

/**
 * Credit points once, after a verified completion. Earn and reversal share the
 * same order-scoped ledger keys, so a POS replay and a Merchant action for the
 * same order can never pay out twice.
 */
export async function creditLoyaltyCompletion(tx: Tx, order: LoyaltyOrder): Promise<number> {
  if (!order.customerInboxHash || !INBOX_HASH.test(order.customerInboxHash)) return 0;
  if (order.loyaltyPointsEarned > 0) return order.loyaltyPointsEarned;

  const program = await readProgram(order.restaurantId, tx);
  if (!program.enabled) return 0;

  // Gratuity is a thank-you, not goods: points are earned on the payable order
  // less any tip. Discounts and fees are already reflected in totalCents.
  const payable = Math.max(0, order.totalCents - order.tipCents);
  let earned = calculateEarnedPoints(program, payable);
  if (earned <= 0) return 0;

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [recent] = await tx
    .select({
      net: sql<number>`coalesce(sum(${loyaltyLedger.points}), 0)::int`,
    })
    .from(loyaltyLedger)
    .where(
      and(
        eq(loyaltyLedger.restaurantId, order.restaurantId),
        eq(loyaltyLedger.inboxHash, order.customerInboxHash),
        inArray(loyaltyLedger.kind, ["earn", "earn_reversal"]),
        gte(loyaltyLedger.createdAt, since),
      ),
    );
  const headroom = Math.max(0, program.dailyEarnCap - Math.max(0, recent?.net ?? 0));
  earned = Math.min(earned, headroom);
  if (earned <= 0) return 0;

  const member = await lockMember(tx, order.restaurantId, order.customerInboxHash);
  if (!member) return 0;
  const balanceAfter = member.balancePoints + earned;
  const [entry] = await tx
    .insert(loyaltyLedger)
    .values({
      restaurantId: order.restaurantId,
      inboxHash: order.customerInboxHash,
      orderId: order.id,
      kind: "earn",
      points: earned,
      balanceAfter,
      dedupeKey: `${order.id}:earn`,
    })
    .onConflictDoNothing()
    .returning({ id: loyaltyLedger.id });
  if (!entry) return 0;

  await tx
    .update(loyaltyMembers)
    .set({ balancePoints: balanceAfter, updatedAt: new Date() })
    .where(and(
      eq(loyaltyMembers.restaurantId, order.restaurantId),
      eq(loyaltyMembers.inboxHash, order.customerInboxHash),
    ));
  await tx
    .update(orders)
    .set({ loyaltyPointsEarned: earned })
    .where(eq(orders.id, order.id));
  return earned;
}

/** Undo a completion payout when the order is cancelled or refunded. */
export async function reverseLoyaltyEarn(orderId: number): Promise<number> {
  if (!Number.isSafeInteger(orderId) || orderId <= 0) return 0;
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        id: orders.id,
        restaurantId: orders.restaurantId,
        inboxHash: orders.customerInboxHash,
        earned: orders.loyaltyPointsEarned,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1)
      .for("update");
    if (!order?.inboxHash || order.earned <= 0) return 0;

    const [member] = await tx
      .select()
      .from(loyaltyMembers)
      .where(and(
        eq(loyaltyMembers.restaurantId, order.restaurantId),
        eq(loyaltyMembers.inboxHash, order.inboxHash),
      ))
      .limit(1)
      .for("update");
    const balanceAfter = Math.max(0, (member?.balancePoints ?? 0) - order.earned);
    const [entry] = await tx
      .insert(loyaltyLedger)
      .values({
        restaurantId: order.restaurantId,
        inboxHash: order.inboxHash,
        orderId: order.id,
        kind: "earn_reversal",
        points: -order.earned,
        balanceAfter,
        dedupeKey: `${order.id}:earn_reversal`,
      })
      .onConflictDoNothing()
      .returning({ id: loyaltyLedger.id });
    if (!entry) return 0;

    if (member) {
      await tx
        .update(loyaltyMembers)
        .set({ balancePoints: balanceAfter, updatedAt: new Date() })
        .where(and(
          eq(loyaltyMembers.restaurantId, order.restaurantId),
          eq(loyaltyMembers.inboxHash, order.inboxHash),
        ));
    }
    await tx.update(orders).set({ loyaltyPointsEarned: 0 }).where(eq(orders.id, order.id));
    return order.earned;
  });
}

/** Token-scoped customer view: program, balance, rough value and recent history. */
export async function getLoyaltyCustomerView(
  restaurantId: number,
  inboxHash: string,
): Promise<LoyaltyCustomerView> {
  const [program, balance, rows] = await Promise.all([
    readProgram(restaurantId),
    getLoyaltyBalance(restaurantId, inboxHash),
    db
      .select({
        id: loyaltyLedger.id,
        kind: loyaltyLedger.kind,
        points: loyaltyLedger.points,
        balanceAfter: loyaltyLedger.balanceAfter,
        createdAt: loyaltyLedger.createdAt,
      })
      .from(loyaltyLedger)
      .where(and(
        eq(loyaltyLedger.restaurantId, restaurantId),
        eq(loyaltyLedger.inboxHash, inboxHash),
      ))
      .orderBy(desc(loyaltyLedger.createdAt), desc(loyaltyLedger.id))
      .limit(20),
  ]);
  return {
    program,
    balance,
    estimatedValueCents: estimatedValueCents(program, balance),
    redeemable: program.enabled && balance >= program.minRedeemPoints,
    ledger: rows.map((row) => ({
      id: row.id,
      kind: row.kind as "earn" | "redeem" | "earn_reversal",
      points: row.points,
      balanceAfter: row.balanceAfter,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
