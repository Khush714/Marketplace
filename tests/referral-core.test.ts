/**
 * The referral rules worth asserting stay browser-safe in `referral-core.ts`.
 * No database or server-only import is allowed in this file.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  INVITE_TTL_DAYS,
  REFERRAL_CODE_PATTERN,
  REFERRAL_REWARD_PATTERN,
  REWARD_CENTS,
  REWARD_LIMIT,
  REWARD_MIN_ORDER_CENTS,
  REWARD_TTL_DAYS,
  GLOBAL_KEY,
  clearAllSavedInviteCodes,
  clearGlobalReferralCode,
  clearGlobalSavedInviteCode,
  clearGlobalSelectedRewardCode,
  clearReferralCode,
  clearSavedInviteCode,
  clearSelectedRewardCode,
  isReferralCode,
  isReferralRewardCode,
  newReferralCode,
  nextReferralStatus,
  normalizeReferralCode,
  normalizeReferralRewardCode,
  readGlobalReferralCode,
  readGlobalSavedInviteCode,
  readGlobalSelectedRewardCode,
  referralEligible,
  referralInviteStorageKey,
  referralLink,
  referralNotificationDedupeKey,
  referralRewardStorageKey,
  referralStorageKey,
  readReferralCode,
  readSavedInviteCode,
  readSelectedRewardCode,
  rewardTerms,
  saveGlobalReferralCode,
  saveGlobalInviteCode,
  saveGlobalSelectedRewardCode,
  saveInviteCode,
  saveReferralCode,
  saveSelectedRewardCode,
} from "../src/lib/referral-core";

test("invite codes are high-entropy and normalise safely", () => {
  const first = newReferralCode();
  assert.equal(first.length, 64);
  assert.match(first, REFERRAL_CODE_PATTERN);
  assert.notEqual(first, newReferralCode());
  assert.equal(isReferralCode(first), true);
  assert.equal(isReferralCode(`  ${first.toUpperCase()}  `), false);
  assert.equal(isReferralCode("short"), false);
  assert.equal(isReferralCode("z".repeat(64)), false);
  assert.equal(normalizeReferralCode(`  ${first.toUpperCase()} `), first);
});

test("reward codes are a narrow private shape, not a public offer code", () => {
  assert.match("REF-A1B2C3D4E5F6", REFERRAL_REWARD_PATTERN);
  assert.equal(isReferralRewardCode(" ref-a1b2c3d4e5f6 "), true);
  assert.equal(normalizeReferralRewardCode(" ref-a1b2c3d4e5f6 "), "REF-A1B2C3D4E5F6");
  assert.equal(isReferralRewardCode("REF-short"), false);
  assert.equal(isReferralRewardCode("PUBLIC10"), false);
});

test("links carry only the opaque code, globally from the signup route", () => {
  const code = newReferralCode();
  assert.equal(
    referralLink("", code),
    `/signup?ref=${code}`,
  );
  assert.equal(
    referralLink("", code, "https://example.test/"),
    `https://example.test/signup?ref=${code}`,
  );
  // Legacy per-kitchen links still resolve for already-shared invites.
  assert.equal(
    referralLink("green-kitchen", code),
    `/restaurants/green-kitchen?ref=${code}`,
  );
  assert.equal(
    referralLink("green kitchen", code, "https://example.test/"),
    `https://example.test/restaurants/green%20kitchen?ref=${code}`,
  );
  assert.equal(referralStorageKey("green-kitchen"), "crave.referral.v1:green-kitchen");
  assert.equal(referralInviteStorageKey("green-kitchen"), "crave.referral.invite.v1:green-kitchen");
  assert.equal(referralRewardStorageKey("green-kitchen"), "crave.referral.reward.v1:green-kitchen");
  assert.equal(referralStorageKey(GLOBAL_KEY), "crave.referral.v1:global");
  assert.equal(referralInviteStorageKey(GLOBAL_KEY), "crave.referral.invite.v1:global");
  assert.equal(referralRewardStorageKey(GLOBAL_KEY), "crave.referral.reward.v1:global");
});

test("reward terms promise a future-order discount only", () => {
  assert.equal(REWARD_CENTS, 10_000);
  assert.equal(REWARD_MIN_ORDER_CENTS, 20_000);
  assert.equal(REWARD_TTL_DAYS, 30);
  assert.equal(INVITE_TTL_DAYS, 90);
  assert.equal(REWARD_LIMIT, 5);
  assert.match(rewardTerms, /₹100 off your next order of ₹200 or more at any restaurant/);
  for (const forbidden of ["cashback", "wallet", "credit", "payout", "guaranteed saving"]) {
    assert.equal(rewardTerms.toLowerCase().includes(forbidden), false, forbidden);
  }
});

test("eligibility blocks self, stale, duplicate and capped referrals", () => {
  const clean = {
    self: false,
    inviteExpired: false,
    inviteRevoked: false,
    priorCompleted: false,
    liveConversion: false,
    capReached: false,
  };
  assert.equal(referralEligible(clean), true);
  for (const key of Object.keys(clean) as (keyof typeof clean)[]) {
    assert.equal(referralEligible({ ...clean, [key]: true }), false, key);
  }
});

test("statuses only move out of pending and notifications dedupe by conversion", () => {
  assert.equal(nextReferralStatus("pending", "complete"), "rewarded");
  assert.equal(nextReferralStatus("pending", "void"), "void");
  assert.equal(nextReferralStatus("pending", "cap"), "capped");
  assert.equal(nextReferralStatus("rewarded", "void"), "rewarded");
  assert.equal(referralNotificationDedupeKey("42"), "referral:42");
});

test("stored codes are keyed by kitchen and validated before use", () => {
  const store = new Map<string, string>();
  const fake = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
  try {
    const invite = newReferralCode();
    saveReferralCode("green-kitchen", invite.toUpperCase());
    assert.equal(readReferralCode("green-kitchen"), invite);
    assert.equal(readReferralCode("other-kitchen"), "");
    clearReferralCode("green-kitchen");

    saveInviteCode("green-kitchen", invite);
    assert.equal(readSavedInviteCode("green-kitchen"), invite);
    clearSavedInviteCode("green-kitchen");

    saveSelectedRewardCode("green-kitchen", " ref-a1b2c3d4e5f6 ");
    assert.equal(readSelectedRewardCode("green-kitchen"), "REF-A1B2C3D4E5F6");
    clearSelectedRewardCode("green-kitchen");
    assert.equal(readSelectedRewardCode("green-kitchen"), "");
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("sign-out cleanup forgets only this browser's generated invites", () => {
  const store = new Map<string, string>();
  const fake = {
    get length() { return store.size; },
    key: (index: number) => [...store.keys()][index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
  try {
    const own = newReferralCode();
    const friend = newReferralCode();
    saveGlobalInviteCode(own);
    saveInviteCode("green-kitchen", own);
    saveGlobalReferralCode(friend);
    saveGlobalSelectedRewardCode("REF-A1B2C3D4E5F6");

    clearAllSavedInviteCodes();

    assert.equal(readGlobalSavedInviteCode(), "", "global invite disappears");
    assert.equal(readSavedInviteCode("green-kitchen"), "", "legacy invite disappears too");
    assert.equal(readGlobalReferralCode(), friend, "a friend's claim is not an invite capability");
    assert.equal(readGlobalSelectedRewardCode(), "REF-A1B2C3D4E5F6", "earned rewards are not invite links");
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("global capabilities use their own storage key and survive a cart swap", () => {
  const store = new Map<string, string>();
  const fake = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true });
  try {
    const invite = newReferralCode();
    saveGlobalReferralCode(invite.toUpperCase());
    assert.equal(readGlobalReferralCode(), invite);
    assert.equal(readReferralCode("green-kitchen"), "", "a global claim stays out of per-kitchen keys");

    saveGlobalInviteCode(invite);
    assert.equal(readGlobalSavedInviteCode(), invite);
    assert.equal(readSavedInviteCode("green-kitchen"), "");

    saveGlobalSelectedRewardCode(" ref-a1b2c3d4e5f6 ");
    assert.equal(readGlobalSelectedRewardCode(), "REF-A1B2C3D4E5F6");
    assert.equal(readSelectedRewardCode("green-kitchen"), "");

    clearGlobalReferralCode();
    clearGlobalSavedInviteCode();
    clearGlobalSelectedRewardCode();
    assert.equal(readGlobalReferralCode(), "");
    assert.equal(readGlobalSavedInviteCode(), "");
    assert.equal(readGlobalSelectedRewardCode(), "");
  } finally {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});
