# 12. Global customer referrals

## Status

Supersedes the per-kitchen-only invite decision in [0011](./0011-customer-referrals.md).
0011 remains as history for the original implementation; this decision governs
new invites and rewards.

## Context

The first referral port required a kitchen context: the header button on a
non-listing page explained that a kitchen had to be opened first. That was a
misread of the product requirement. Referrals belong to the anonymous browser,
not to a restaurant owner, and any customer must be able to invite a friend or
see how the programme works from any page.

The reward is still a discount on the inviter's next order — never cashback,
wallet credit, payout or guaranteed saving. Existing per-kitchen invites and
rewards already in circulation must keep working, and the production database
must not need a fan-out rewrite of one reward into every restaurant.

## Decision

- **Invites are customer-scoped.** `POST /api/referrals` works with no
  `restaurant` body field. The service creates `referral_invites` rows with
  `scope='global'`, `restaurant_id=NULL` and `restaurant_slug=NULL`, and returns
  a `/signup?ref=<code>` link that opens the sign-up form. No kitchen lookup, owner check or pairing check can
  block it. A supplied slug is accepted only for legacy per-kitchen creation and
  for listing-scoped reward summaries; paired/unknown listings no longer block a
  global summary.
- **One global offer row per reward.** `merchant_offers` gains `scope`, defaults
  legacy rows to `restaurant`, and allows `restaurant_id` to be NULL for global
  rows. A private `REF-XXXXXXXXXXXX` code is one active, single-use global row,
  not N copies across restaurants. Legacy rows are untouched. A partial unique
  index protects global codes and a check constraint reserves `REF-` codes for
  referral rewards.
- **Scopes travel with entitlements.** `referral_invites`,
  `referral_conversions` and `referral_rewards` carry the same scope. Global
  partial indexes allow one live invite and one live conversion per anonymous
  browser across the marketplace; legacy partial indexes keep their old
  per-kitchen rules. A global conversion still records the restaurant where the
  friend's order completed for notifications and settlement.
- **Resolution is explicit.** `computeBill` tries the restaurant's own offer
  first, then the global offer, and passes the matching scope to
  `assertRewardForPreview`/`claimRewardForOrder`. Entitlement checks require the
  reward and offer scopes to match. Preview is never authority; the conditional
  claim inside `createOrder` still makes the code one-use.
- **Public feeds stay clean.** Merchant editors list, edit and archive only
  `scope='restaurant'` rows. Public feeds exclude global rows and all rows backed
  by `referral_rewards`. Merchant offer input rejects `REF-` codes outright.
- **Anywhere means anywhere.** The sign-up page captures `/signup?ref=` under
  the `:global` storage keys and opens the Create account form immediately.
  The home page still honours older `/?ref=` links. Checkout prefers a global claim over a legacy
  per-kitchen claim and accepts a global reward at any active restaurant. Global
  rewards selected from the invite panel are stored under `:global`; legacy
  per-kitchen codes keep their `:slug` keys.
- **Consent is asked again.** New `:global` localStorage keys are disclosed in
  the Essential category, and `CONSENT_VERSION` moves from 4 to 5 (`crave.consent.v5`).

## Consequences

- A customer can open the invite panel from the header on any route and, on
  mobile, from the profile banner. The homepage no longer carries the invite
  card; its transient friend-attribution notice remains. The panel no longer
  says “open a kitchen first”; on a listing it
  also shows that kitchen's legacy rewards. A newly created global link replaces
  any stale saved per-kitchen invite, so re-opening the panel cannot revert to an
  old link. Signing out of a customer account clears this browser's saved invite
  codes, so a shared device no longer shows the previous person's link. A friend's
  pending claim and earned rewards stay untouched. Creating or rotating an invite
  is an account action: the API requires a live customer session (with CSRF on
  writes), and a guest who opens the panel is offered sign-in instead of a Create
  button. The claim and reward capabilities remain browser-local — signing in
  does not attach an invite to an account, and the referral flow never captures a
  phone number or email.
- A global reward can be used once, at any active restaurant, on an order of
  ₹200 or more within 30 days. Self-referrals, stale/revoked invites, duplicate
  claims and the rolling five-reward cap remain blocked.
- Legacy `/restaurants/:slug?ref=` links, per-kitchen rewards and paired-outlet
  behaviour remain valid. Unpaired listing creation still returns `409` for
  paired outlets and `404` for unknown/inactive ones.
- The forward migration `20261204_global_referrals.sql` is additive and
  idempotent: it widens nullable columns, adds scope columns with a
  `restaurant` default, and creates partial indexes. No existing row is rewritten.
- Losing the browser token still loses access to that device's invite and
  rewards. There is no account recovery, transfer, cash-out or cross-device
  restore by design.
