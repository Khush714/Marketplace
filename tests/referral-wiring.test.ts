/**
 * Referral integration contract. The pure rules are tested separately; these
 * assertions keep the browser/server boundary honest after future refactors.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("the referral endpoint keeps both capabilities out of URLs", () => {
  const route = source("src/app/api/referrals/route.ts");
  assert.match(route, /export async function POST/);
  assert.match(route, /guardWrite\(req, "referralWrite"\)/);
  assert.match(route, /guardRead\(req, "referralRead"\)/);
  assert.match(route, /readJsonBody\(req\)/);
  assert.match(route, /isInboxToken\(token\)/);
  assert.match(route, /hashInboxToken\(token\)/);
  assert.match(route, /isReferralCode\(code\)/);
  assert.match(route, /const restaurant = typeof body\.restaurant === "string"/);
  assert.match(route, /createOrGetInvite\(\{ restaurantSlug: restaurant/);
  assert.match(route, /"Cache-Control": "no-store"/);
  assert.match(route, /export async function GET/);
  assert.match(route, /405/);
  for (const forbidden of [
    /req\.nextUrl\.searchParams/,
    /url\.searchParams\.set/,
    /token=\$\{/,
    /console\.log/,
  ]) {
    assert.doesNotMatch(route, forbidden, String(forbidden));
  }
});

test("minting or rotating an invite requires a signed-in customer", () => {
  const route = source("src/app/api/referrals/route.ts");
  const post = route.slice(route.indexOf("export async function POST"));
  assert.match(post, /requireAccountSession\(req, \{ mutating: true \}\)/);
  assert.ok(
    post.indexOf("requireAccountSession") < post.indexOf("createOrGetInvite("),
    "the session must be checked before the service mints an invite",
  );
  assert.match(post, /if \(writing\) \{[\s\S]{0,220}requireAccountSession/);
  assert.match(post, /auth\.response\.headers\.set\("Cache-Control", "no-store"\)/);
  // Summary reads stay device-token scoped: guests can still claim a friend's
  // invite and use their browser-local rewards without an account.
  assert.doesNotMatch(post, /requireAccountSession[\s\S]{0,180}if \(!writing\)/);
});

test("only hashes are stored; raw invite and reward codes stay with the browser", () => {
  const service = source("src/db/referral-service.ts");
  assert.match(service, /createHash\("sha256"\)/);
  assert.match(service, /codeHash: hash\(nextCode\)/);
  assert.match(service, /eq\(referralInvites\.codeHash, hash\(rawCode\)\)/);
  assert.match(service, /notificationCopy\("referral_reward", reward\.code\)/);
  assert.match(service, /dedupeKey: referralNotificationDedupeKey\(conversion\.id\)/);
  assert.match(service, /GLOBAL_SCOPE/);
  assert.match(service, /const restaurant = global \? null/);
  assert.match(service, /scope: isGlobal \? GLOBAL_SCOPE : RESTAURANT_SCOPE/);
  assert.match(service, /eq\(referralRewards\.scope, scope\)/);
  assert.match(service, /eq\(merchantOffers\.scope, scope\)/);
  assert.doesNotMatch(service, /console\.[a-zA-Z]+\([^)]*code/);
});

test("reward offers never enter the public promotion feed", () => {
  const offers = source("src/db/merchant-offers.ts");
  assert.match(offers, /referralRewards/);
  assert.match(offers, /notExists/);
  assert.match(offers, /referral_reward|REF-/);
  assert.match(offers, /eq\(merchantOffers\.scope, "restaurant"\)/);
  assert.match(offers, /export async function findGlobalMerchantOfferByCode/);
  assert.match(offers, /eq\(merchantOffers\.scope, "global"\)/);
});

test("checkout prices and writes the same server-resolved entitlement", () => {
  const bill = source("src/app/api/orders/bill/route.ts");
  assert.match(bill, /isReferralRewardCode\(promoCode\)/);
  assert.match(bill, /hashInboxToken\(String\(body\.inboxToken\)\)/);
  assert.match(bill, /referralCode\s*[},]/);

  const input = source("src/lib/order-input-core.ts");
  assert.match(input, /referralCode\?: string/);
  assert.match(input, /isReferralCode\(referralClaim\)/);

  const queries = source("src/db/queries.ts");
  assert.match(queries, /attachReferralToOrder\(tx, \{/);
  assert.match(queries, /claimRewardForOrder\(tx, \{/);
  assert.match(queries, /computed\.promoCode && computed\.promo\?\.id/);
  assert.match(queries, /findGlobalMerchantOfferByCode\(/);
  assert.match(queries, /offersAvailableToRestaurant\(/);
  assert.match(queries, /scope: found\.offer\.scope === "global" \? "global" : "restaurant"/);
  assert.match(queries, /scope: computed\.promo\.scope \?\? "restaurant"/);

  const checkout = source("src/app/checkout/page.tsx");
  assert.match(checkout, /referralCode,/);
  assert.match(checkout, /readGlobalReferralCode\(\)/);
  assert.match(checkout, /clearGlobalReferralCode\(\)/);
  assert.match(checkout, /clearReferralCode\(cart\.restaurantSlug\)/);
  assert.match(checkout, /clearReward\(cart\.restaurantSlug\)/);
  assert.match(checkout, /isFriendReward=/);
  assert.match(checkout, /Friend reward/);
});

test("account sign-out forgets the browser's own invite links", () => {
  const account = source("src/lib/customer-account.tsx");
  const logout = account.slice(account.indexOf("const logout"));
  assert.match(logout, /clearAllSavedInviteCodes\(\)/);
  assert.ok(
    logout.indexOf("clearAllSavedInviteCodes()") < logout.indexOf("try {"),
    "the invite capability must be dropped before the logout request",
  );

  const core = source("src/lib/referral-core.ts");
  assert.match(core, /export function clearAllSavedInviteCodes/);
  assert.match(core, /const prefix = referralInviteStorageKey\(""\)/);
  assert.match(core, /key\?\.startsWith\(prefix\)/);
  // Friend claims and earned rewards are different capabilities and must stay.
  assert.doesNotMatch(
    core.slice(core.indexOf("export function clearAllSavedInviteCodes"), core.indexOf("/** A reward selected")),
    /referralRewardStorageKey|referralStorageKey/,
  );
});

test("the invite panel prompts sign-in instead of minting links for guests", () => {
  const ui = source("src/components/referral-ui.tsx");
  const provider = ui.slice(ui.indexOf("export function ReferralProvider"), ui.indexOf("async function requestSummary"));
  assert.match(provider, /const \{ status, accountFetch \} = useCustomerAccount\(\)/);
  assert.match(provider, /const signedIn = status === "signedIn"/);
  assert.match(provider, /signedIn=\{signedIn\}/);
  assert.match(provider, /accountFetch=\{accountFetch\}/);
  assert.match(provider, /<CustomerAuthDialog[\s\S]*?initialIntent="signin"/);
  assert.match(provider, /title="Sign in to invite"/);

  const summary = ui.slice(ui.indexOf("async function requestSummary"), ui.indexOf("function formatDate"));
  assert.match(summary, /mutating: Boolean\(options\.create\)/);

  const panel = ui.slice(ui.indexOf("function ReferralPanel("));
  assert.match(panel, /Sign in to invite/);
  assert.match(panel, /onClick=\{onSignIn\}/);
  assert.match(panel, /if \(!signedIn\) \{\s*onSignIn\(\);\s*return;\s*\}/);
  assert.match(panel, /!signedIn \? null : invite && confirmRotate/);
  assert.match(panel, /if \(signedIn && result\.data\.invite\)/);
  assert.match(panel, /const savedCode = signedIn\s*\?/);
});

test("the invite surfaces are mounted and strip the invite claim from the URL", () => {
  const providers = source("src/components/providers.tsx");
  assert.match(providers, /ReferralProvider/);

  const header = source("src/components/site-header.tsx");
  assert.match(header, /ReferralHeaderButton/);
  assert.equal((header.match(/<NotificationBell \/>/g) ?? []).length, 2);

  const home = source("src/app/page.tsx");
  assert.doesNotMatch(home, /ReferralHomeCard/);
  assert.match(home, /<ReferralLandingBanner \/>/);

  const profile = source("src/app/profile/page.tsx");
  assert.match(profile, /<ReferralProfileBanner \/>/);

  const signup = source("src/app/signup/page.tsx");
  assert.match(signup, /<ReferralLandingBanner \/>/);
  assert.match(signup, /initialIntent="signup"/);
  assert.match(signup, /setAuthOpen\(true\)/);
  const signupLayout = source("src/app/signup/layout.tsx");
  assert.match(signupLayout, /NOINDEX/);
  const seo = source("src/lib/seo.ts");
  assert.match(seo, /"\/signup"/);

  const listing = source("src/app/restaurants/[slug]/page.tsx");
  assert.match(listing, /ReferralLandingBanner/);

  const ui = source("src/components/referral-ui.tsx");
  assert.match(ui, /export function ReferralProfileBanner\(\)/);
  assert.match(ui, /className="mt-5 md:hidden"/);
  assert.doesNotMatch(ui, /ReferralHomeCard/);
  assert.match(ui, /searchParams\.delete\("ref"\)/);
  assert.match(ui, /history\.replaceState/);
  assert.match(ui, /saveGlobalReferralCode/);
  assert.match(ui, /readGlobalSavedInviteCode/);
  assert.match(ui, /function inviteSummary\(link: string\)/);
  assert.match(ui, /<strong dir="ltr">\{inviteSummary\(invite\.link\)\}<\/strong>/);
  assert.match(ui, /withRestaurant: false/);
  assert.match(ui, /if \(slug\) clearSavedInviteCode\(slug\)/);
  assert.match(ui, /One link to share anywhere/);
  assert.doesNotMatch(ui, /Open a kitchen first/);
  assert.doesNotMatch(ui, /One link for this kitchen/);
  assert.match(ui, /Sign in to create your link/);
  assert.match(ui, /Sign in required to create one/);
  assert.match(ui, /X-Referral-Intent/);
  // The icon tile is a dedicated class; ordinary text must not become a 40px box.
  assert.match(ui, /<span className="referral-empty-icon">/);
  assert.match(ui, /<span>Create one link, then share it with a friend\.<\/span>/);

  const css = source("src/app/globals.css");
  assert.match(css, /\.referral-empty-icon\{[^}]*width:40px[^}]*display:grid/);
  assert.doesNotMatch(css, /\.referral-empty>span\{[^}]*width:40px/);
  assert.match(css, /\.referral-link-value strong\{[^}]*text-overflow:ellipsis/);
  assert.match(css, /\.referral-copy\{[^}]*min-height:38px/);
  assert.match(css, /max-height:calc\(100dvh - 20px\)/);
  assert.match(css, /\.referral-copy\{width:100%;min-height:42px\}/);
});

test("consent names every referral storage key before asking again", () => {
  const consent = source("src/lib/consent.tsx");
  assert.equal(source("src/lib/referral-core.ts").includes("crave.referral.v1:"), true);
  assert.match(consent, /crave\.referral\.v1:<slug>/);
  assert.match(consent, /crave\.referral\.invite\.v1:<slug>/);
  assert.match(consent, /crave\.referral\.reward\.v1:<slug>/);
  assert.match(consent, /the same three with :global/);
  assert.match(consent, /invite, claim and reward codes for this browser/);
  assert.match(consent, /crave\.consent\.v5/);
  assert.match(consent, /CONSENT_VERSION = 5/);
});

test("only verified terminal transitions settle conversions", () => {
  const merchant = source("src/db/merchant-orders.ts");
  assert.match(merchant, /settleReferralForOrder\(tx, current\.id, input\.nextStatus\)/);
  assert.match(merchant, /settleReferralForOrder\(tx, current\.id, "CANCELLED"\)/);

  const pos = source("src/db/pos-delivery.ts");
  assert.match(pos, /settleReferralForOrder\(tx, order\.id, mapped\)/);
  assert.match(pos, /settleReferralForOrder\(tx, customerOrder\.id, mapped\)/);
  assert.match(pos, /reverseLoyaltyEarn\(customerOrder\.id\)/);

  const service = source("src/db/referral-service.ts");
  assert.match(service, /status === "COMPLETED"/);
  assert.match(service, /status === "CANCELLED" \|\| status === "REJECTED"/);
});

test("schema and migration keep referral entitlements private and idempotent", () => {
  const schema = source("src/db/schema.ts");
  assert.match(schema, /referralInvites = pgTable/);
  assert.match(schema, /referralConversions = pgTable/);
  assert.match(schema, /referralRewards = pgTable/);
  assert.match(schema, /referralInviteId: uuid\("referral_invite_id"\)/);
  assert.match(schema, /scope: text\("scope", \{ enum: \["restaurant", "global"\] \}\)/);
  assert.match(schema, /merchant_offers_global_code_idx/);

  const migration = source("src/db/migrations/20261203_referrals.sql");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS referral_invite_id uuid/);
  assert.match(migration, /code_hash text NOT NULL/);
  assert.match(migration, /inviter_inbox_hash text NOT NULL/);
  assert.match(migration, /referral_conversions_order_idx/);
  assert.match(migration, /referral_rewards_conversion_idx/);
  assert.doesNotMatch(migration, /ENABLE ROW LEVEL SECURITY/);

  const global = source("src/db/migrations/20261204_global_referrals.sql");
  assert.match(global, /ALTER COLUMN restaurant_id DROP NOT NULL/);
  assert.match(global, /merchant_offers_global_code_idx/);
  assert.match(global, /referral_invites_global_active_inviter_idx/);
  assert.match(global, /referral_conversions_global_friend_active_idx/);
  assert.match(global, /scope = 'global'/);
  assert.doesNotMatch(global, /ENABLE ROW LEVEL SECURITY/);
});
