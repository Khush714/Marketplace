/**
 * Pure, browser-safe rules for the device-scoped referral engine.
 *
 * No database, `server-only` or Next.js imports live here: the invite panel,
 * checkout and the unit tests all use the same shape checks and terms. The
 * browser token (`crave.inbox.v1`) never appears in a link; the link carries a
 * separate high-entropy code whose SHA-256 is what the database stores.
 */

/** Two UUIDs give 64 hex characters of URL-safe invite entropy. */
export const REFERRAL_CODE_PATTERN = /^[a-f0-9]{64}$/i;
/** Rewards are generated as `REF-` plus 12 uppercase hex characters. */
export const REFERRAL_REWARD_PATTERN = /^REF-[A-F0-9]{12}$/;

export const INVITE_TTL_DAYS = 90;
export const REWARD_CENTS = 10_000;
export const REWARD_MIN_ORDER_CENTS = 20_000;
export const REWARD_TTL_DAYS = 30;
export const REWARD_LIMIT = 5;

/** New invites are global; legacy per-kitchen rows keep their original scope. */
export const GLOBAL_SCOPE = "global" as const;
export const RESTAURANT_SCOPE = "restaurant" as const;
export type ReferralScope = typeof GLOBAL_SCOPE | typeof RESTAURANT_SCOPE;
/** Storage suffix for capabilities that are not tied to a listing. */
export const GLOBAL_KEY = "global";

/** Customer-facing terms. Always a discount on a future order — never money. */
export const rewardTerms = `₹100 off your next order of ₹200 or more at any restaurant, valid for ${REWARD_TTL_DAYS} days.`;

export type ReferralInviteDto = {
  code: string;
  link: string;
  scope: ReferralScope;
  expiresAt: string;
};
export type ReferralRewardDto = {
  code: string;
  scope: ReferralScope;
  amountCents: number;
  minOrderCents: number;
  expiresAt: string;
  status: "active" | "redeemed" | "expired" | "void";
  redeemedOrderId?: number | null;
};
export type ReferralSummary = {
  /** Present only when a listing context was supplied, for legacy rewards. */
  restaurantSlug?: string;
  restaurantName?: string;
  invite: ReferralInviteDto | null;
  rewards: ReferralRewardDto[];
  pending: number;
  earned: number;
};

export function newReferralCode(): string {
  return globalThis.crypto.randomUUID().replaceAll("-", "")
    + globalThis.crypto.randomUUID().replaceAll("-", "");
}

export function isReferralCode(value: unknown): value is string {
  return typeof value === "string" && REFERRAL_CODE_PATTERN.test(value);
}

export function normalizeReferralCode(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeReferralRewardCode(value: unknown): string {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

export function isReferralRewardCode(value: unknown): value is string {
  return typeof value === "string" && REFERRAL_REWARD_PATTERN.test(value.trim().toUpperCase());
}

/** A relative link by default so no environment value can leak into the bundle. */
export function referralLink(restaurantSlug: string, code: string, origin = ""): string {
  const base = origin.replace(/\/$/, "");
  if (!restaurantSlug) return `${base}/signup?ref=${encodeURIComponent(code)}`;
  return `${base}/restaurants/${encodeURIComponent(restaurantSlug)}?ref=${encodeURIComponent(code)}`;
}

export function referralStorageKey(restaurantSlug: string): string {
  return `crave.referral.v1:${restaurantSlug}`;
}

export function referralInviteStorageKey(restaurantSlug: string): string {
  return `crave.referral.invite.v1:${restaurantSlug}`;
}

export function referralRewardStorageKey(restaurantSlug: string): string {
  return `crave.referral.reward.v1:${restaurantSlug}`;
}

export function referralNotificationDedupeKey(conversionId: string): string {
  return `referral:${conversionId}`;
}

/* --------------------------- browser storage ---------------------------- */

/**
 * Raw invite and reward codes are capabilities, so they stay in this browser.
 * Every read validates its shape before the value reaches an API request.
 */
function readStoredCode(key: string): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredCode(key: string, value: string | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    /* private browsing or a full quota: the in-memory selection still works */
  }
}

/** The invite a friend shared with this browser, captured from `?ref=`. */
export function readReferralCode(restaurantSlug: string): string {
  const saved = readStoredCode(referralStorageKey(restaurantSlug));
  return isReferralCode(saved) ? saved.toLowerCase() : "";
}

export function saveReferralCode(restaurantSlug: string, code: string): void {
  if (isReferralCode(code)) writeStoredCode(referralStorageKey(restaurantSlug), code.toLowerCase());
}

export function clearReferralCode(restaurantSlug: string): void {
  writeStoredCode(referralStorageKey(restaurantSlug), null);
}

/** This browser's own live invite link, kept so a reload can show the same code. */
export function readSavedInviteCode(restaurantSlug: string): string {
  const saved = readStoredCode(referralInviteStorageKey(restaurantSlug));
  return isReferralCode(saved) ? saved.toLowerCase() : "";
}

export function saveInviteCode(restaurantSlug: string, code: string): void {
  if (isReferralCode(code)) writeStoredCode(referralInviteStorageKey(restaurantSlug), code.toLowerCase());
}

export function clearSavedInviteCode(restaurantSlug: string): void {
  writeStoredCode(referralInviteStorageKey(restaurantSlug), null);
}

/** A reward selected from the invite panel, re-resolved on every bill preview. */
export function readSelectedRewardCode(restaurantSlug: string): string {
  const saved = readStoredCode(referralRewardStorageKey(restaurantSlug));
  return isReferralRewardCode(saved) ? saved.trim().toUpperCase() : "";
}

export function saveSelectedRewardCode(restaurantSlug: string, code: string): void {
  if (isReferralRewardCode(code)) {
    writeStoredCode(referralRewardStorageKey(restaurantSlug), normalizeReferralRewardCode(code));
  }
}

export function clearSelectedRewardCode(restaurantSlug: string): void {
  writeStoredCode(referralRewardStorageKey(restaurantSlug), null);
}

/* ------------------------- global convenience --------------------------- */

/** The invite a friend shared through a global link. */
export function readGlobalReferralCode(): string {
  return readReferralCode(GLOBAL_KEY);
}

export function saveGlobalReferralCode(code: string): void {
  saveReferralCode(GLOBAL_KEY, code);
}

export function clearGlobalReferralCode(): void {
  clearReferralCode(GLOBAL_KEY);
}

/** This browser's live global invite code. */
export function readGlobalSavedInviteCode(): string {
  return readSavedInviteCode(GLOBAL_KEY);
}

export function saveGlobalInviteCode(code: string): void {
  saveInviteCode(GLOBAL_KEY, code);
}

export function clearGlobalSavedInviteCode(): void {
  clearSavedInviteCode(GLOBAL_KEY);
}

/**
 * Account sign-out must forget the inviter's own capabilities on a shared
 * browser. Friend claims (`crave.referral.v1:*`) and selected rewards are not
 * invite capabilities, so they are deliberately left alone.
 */
export function clearAllSavedInviteCodes(): void {
  if (typeof localStorage === "undefined") return;
  try {
    const prefix = referralInviteStorageKey("");
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch {
    /* storage may be unavailable; the signed-out UI still cannot read a code */
  }
}

/** A marketplace-wide reward selected from the invite panel. */
export function readGlobalSelectedRewardCode(): string {
  return readSelectedRewardCode(GLOBAL_KEY);
}

export function saveGlobalSelectedRewardCode(code: string): void {
  saveSelectedRewardCode(GLOBAL_KEY, code);
}

export function clearGlobalSelectedRewardCode(): void {
  clearSelectedRewardCode(GLOBAL_KEY);
}

/** One reward per friend; an inviter cannot invite themselves. */
export function referralEligible(input: {
  self: boolean;
  inviteExpired: boolean;
  inviteRevoked: boolean;
  priorCompleted: boolean;
  liveConversion: boolean;
  capReached: boolean;
}): boolean {
  return !input.self && !input.inviteExpired && !input.inviteRevoked
    && !input.priorCompleted && !input.liveConversion && !input.capReached;
}

/** Pending conversions are the only state with outgoing transitions. */
export function nextReferralStatus(current: string, event: "complete" | "void" | "cap"): string {
  if (current !== "pending") return current;
  if (event === "complete") return "rewarded";
  if (event === "void") return "void";
  return "capped";
}
