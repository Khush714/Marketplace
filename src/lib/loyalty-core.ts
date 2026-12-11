/**
 * Pure loyalty rules for the Marketplace storefront. No database, Next.js or
 * alias imports so the same arithmetic runs in the browser, in route handlers
 * and in standalone tests. Money stays in integer paise; points are integers.
 *
 * Points have no cash value beyond a checkout discount on the SAME restaurant:
 * each listing keeps its own program and its own device-scoped balances.
 */

export type LoyaltyProgram = {
  enabled: boolean;
  /** Paise of qualifying order value needed to earn one point. */
  earnCentsPerPoint: number;
  /** Paise discounted by one redeemed point. Never more than earnCentsPerPoint. */
  redeemCentsPerPoint: number;
  minRedeemPoints: number;
  maxRedeemCents: number;
  maxRedeemPercent: number;
  maxEarnPerOrder: number;
  dailyEarnCap: number;
};

export type RedeemPlan = { points: number; discountCents: number };

/** Largest redemption selection a single checkout may name. */
export const MAX_LOYALTY_POINTS = 100_000;

/**
 * A redemption is a bounded integer *selection*, never a money assertion. The
 * server still caps it by balance and by the program rules before it changes a
 * bill. `null` means the client sent something malformed.
 */
export function parseLoyaltyPoints(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === "") return 0;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_LOYALTY_POINTS ? value : null;
}

/**
 * Apply an already-validated redemption to a server bill. The offer discount
 * stays in `discountCents` for receipts; loyalty is reported separately and
 * only the payable total moves. Tip is added by the caller after this step.
 */
export function billWithLoyaltyDiscount<T extends { totalCents: number }>(bill: T, discountCents: number): T {
  if (!Number.isSafeInteger(discountCents) || discountCents <= 0) return bill;
  return { ...bill, totalCents: Math.max(0, bill.totalCents - discountCents) };
}

export type LoyaltyLedgerEntry = {
  id: number;
  kind: "earn" | "redeem" | "earn_reversal";
  points: number;
  balanceAfter: number;
  createdAt: string;
};

export type LoyaltyCustomerView = {
  program: LoyaltyProgram;
  balance: number;
  estimatedValueCents: number;
  /** Points the customer can redeem right now, bounded by the program minimum. */
  redeemable: boolean;
  ledger: LoyaltyLedgerEntry[];
};

/** 1 point per ₹100 spent; 1 point redeems for ₹1, capped at ₹200 or 50% of the basket. */
export const DEFAULT_PROGRAM: LoyaltyProgram = {
  enabled: true,
  earnCentsPerPoint: 10_000,
  redeemCentsPerPoint: 100,
  minRedeemPoints: 10,
  maxRedeemCents: 20_000,
  maxRedeemPercent: 50,
  maxEarnPerOrder: 200,
  dailyEarnCap: 1_000,
};

export function isLoyaltyProgram(value: unknown): value is LoyaltyProgram {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.enabled === "boolean" &&
    Number.isSafeInteger(p.earnCentsPerPoint) &&
    (p.earnCentsPerPoint as number) >= 100 &&
    (p.earnCentsPerPoint as number) <= 1_000_000 &&
    Number.isSafeInteger(p.redeemCentsPerPoint) &&
    (p.redeemCentsPerPoint as number) >= 1 &&
    (p.redeemCentsPerPoint as number) <= (p.earnCentsPerPoint as number) &&
    Number.isSafeInteger(p.minRedeemPoints) &&
    (p.minRedeemPoints as number) >= 1 &&
    (p.minRedeemPoints as number) <= 10_000 &&
    Number.isSafeInteger(p.maxRedeemCents) &&
    (p.maxRedeemCents as number) >= 100 &&
    (p.maxRedeemCents as number) <= 10_000_000 &&
    Number.isSafeInteger(p.maxRedeemPercent) &&
    (p.maxRedeemPercent as number) >= 1 &&
    (p.maxRedeemPercent as number) <= 100 &&
    Number.isSafeInteger(p.maxEarnPerOrder) &&
    (p.maxEarnPerOrder as number) >= 1 &&
    (p.maxEarnPerOrder as number) <= 10_000 &&
    Number.isSafeInteger(p.dailyEarnCap) &&
    (p.dailyEarnCap as number) >= 1 &&
    (p.dailyEarnCap as number) <= 1_000_000
  );
}

export type ProgramPatchResult =
  | { ok: true; patch: Partial<LoyaltyProgram> }
  | { ok: false; error: string };

const PATCH_RULES: Record<keyof LoyaltyProgram, { min: number; max: number; label: string }> = {
  enabled: { min: 0, max: 1, label: "Enabled" },
  earnCentsPerPoint: { min: 100, max: 1_000_000, label: "Points per spend" },
  redeemCentsPerPoint: { min: 1, max: 1_000_000, label: "Value per point" },
  minRedeemPoints: { min: 1, max: 10_000, label: "Minimum redemption" },
  maxRedeemCents: { min: 100, max: 10_000_000, label: "Maximum discount" },
  maxRedeemPercent: { min: 1, max: 100, label: "Maximum basket share" },
  maxEarnPerOrder: { min: 1, max: 10_000, label: "Maximum points per order" },
  dailyEarnCap: { min: 1, max: 1_000_000, label: "Rolling earn cap" },
};

/** Validate a partial admin patch without ever trusting client-supplied money. */
export function parseProgramPatch(raw: unknown, base: LoyaltyProgram = DEFAULT_PROGRAM): ProgramPatchResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Provide rewards settings to update" };
  }
  const body = raw as Record<string, unknown>;
  const next: LoyaltyProgram = { ...base };
  for (const key of Object.keys(PATCH_RULES) as (keyof LoyaltyProgram)[]) {
    if (!(key in body)) continue;
    const value = body[key];
    const rule = PATCH_RULES[key];
    if (key === "enabled") {
      if (typeof value !== "boolean") return { ok: false, error: `${rule.label} must be on or off` };
      next.enabled = value;
      continue;
    }
    if (!Number.isSafeInteger(value) || (value as number) < rule.min || (value as number) > rule.max) {
      return { ok: false, error: `${rule.label} must be a whole number between ${rule.min} and ${rule.max}` };
    }
    next[key] = value as number;
  }
  if (next.redeemCentsPerPoint > next.earnCentsPerPoint) {
    return { ok: false, error: "Value per point cannot exceed the spend needed to earn one" };
  }
  if (next.minRedeemPoints > next.dailyEarnCap) {
    return { ok: false, error: "Minimum redemption cannot exceed the rolling earn cap" };
  }
  return { ok: true, patch: next };
}

/** Points are earned on the final payable value after all discounts, rounded down. */
export function calculateEarnedPoints(program: LoyaltyProgram, payableCents: number): number {
  if (!program.enabled || !Number.isSafeInteger(payableCents) || payableCents <= 0) return 0;
  const earned = Math.floor(payableCents / program.earnCentsPerPoint);
  return Math.max(0, Math.min(earned, program.maxEarnPerOrder));
}

/**
 * Plan a redemption without mutating anything. The browser may preview this,
 * but checkout recomputes it against a row-locked balance inside the transaction.
 */
export function planRedemption(
  program: LoyaltyProgram,
  balance: number,
  requestedPoints: number,
  postOfferCents: number,
): RedeemPlan {
  const zero: RedeemPlan = { points: 0, discountCents: 0 };
  if (!program.enabled || !Number.isSafeInteger(requestedPoints) || requestedPoints <= 0) return zero;
  if (!Number.isSafeInteger(balance) || balance <= 0 || requestedPoints < program.minRedeemPoints) return zero;
  if (!Number.isSafeInteger(postOfferCents) || postOfferCents <= 0) return zero;

  const percentCap = Math.floor((postOfferCents * program.maxRedeemPercent) / 100);
  const valueCap = Math.floor(Math.min(percentCap, program.maxRedeemCents) / program.redeemCentsPerPoint);
  const subtotalCap = Math.floor(postOfferCents / program.redeemCentsPerPoint);
  const points = Math.max(0, Math.min(requestedPoints, balance, valueCap, subtotalCap));
  // The minimum applies to what the customer actually receives, not merely to
  // the number they typed — a short balance must not create a sub-minimum spend.
  if (points < program.minRedeemPoints) return zero;
  return { points, discountCents: points * program.redeemCentsPerPoint };
}

/** A rough customer-facing value of a balance; never a cash-out promise. */
export function estimatedValueCents(program: LoyaltyProgram, balance: number): number {
  if (!Number.isSafeInteger(balance) || balance <= 0) return 0;
  return Math.min(balance * program.redeemCentsPerPoint, program.maxRedeemCents);
}
