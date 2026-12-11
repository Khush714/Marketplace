# 11. Device-scoped customer referrals

## Context

The customer Marketplace needs an invite flow that works without accounts,
phone numbers or email capture. It reuses the existing anonymous browser inbox
identity (`crave.inbox.v1`) already used for order notifications and loyalty.
Rewards must be a discount on the inviter's next order — never cashback, wallet
credit, a payout or a guaranteed saving.

The bundled storefront in the Merchant app has an equivalent feature, but the
Marketplace is authoritative for its own orders, so this port has its own
schema, service and API rather than trusting Merchant-side state.

## Decision

- **Two separate capabilities.** The browser's inbox token proves device
  identity and is hashed before storage. A shared invite link carries only a
  fresh 64-hex invite code; only its SHA-256 is stored. No token, invite code or
  reward code is placed in a URL other than the public invite code, or emitted
  in logs/audits.
- **Per-kitchen and unpaired only.** Invites are scoped to one restaurant slug.
  A paired outlet returns `409` because its Merchant App already owns fulfilment
  and rewards; an inactive/unknown listing returns `404`.
- **POST-only device API.** `POST /api/referrals` accepts the inbox token in a
  JSON body, uses dedicated read/write abuse scopes and returns `no-store`
  responses. `GET` is refused so the token can never be forced into a query
  string. Raw codes stay in validated `localStorage` keys; rotating an invite
  revokes the previous link before creating a new one.
- **Completion is the only reward trigger.** Attribution is attached inside
  `createOrder` after hashing the invite. The inviter cannot use their own
  link, a browser cannot claim two invites for one completed order, and a
  rolling 30-day cap limits an inviter to five rewards. Verified
  `COMPLETED`/`CANCELLED`/`REJECTED` transitions in both the Merchant action
  path and POS webhook path settle pending conversions idempotently.
- **Rewards are ordinary offers with an entitlement row.** A generated
  `REF-XXXXXXXXXXXX` code resolves through the same offer engine as merchant
  promotions, with ₹100 off a ₹200+ order for 30 days. `referral_rewards` adds
  the one-use, device-owned claim. Preview never mutates; `createOrder` claims
  the reward conditionally in the order transaction. Private reward codes are
  excluded from public offer feeds and delivered only to the private inbox.
- **Checkout sends selections, not money.** The browser sends `referralCode`
  and a selected reward code; the bill and order routes re-resolve both from
  their hashes and recompute every amount from the database.

## Consequences

- The schema and forward migration add `orders.referral_invite_id`,
  `referral_invites`, `referral_conversions` and `referral_rewards`. No RLS is
  enabled: isolation is enforced by hashed-token predicates in server code and
  the runtime role is `NOBYPASSRLS`.
- `CONSENT_VERSION` moves from 3 to 4 and Essential storage now names the three
  referral keys, so returning visitors are asked again before the new claims
  are relied upon.
- Losing the browser token loses access to that device's invite and rewards.
  There is no account recovery, transfer, cash-out or cross-device restore by
  design.
- The global invite panel opens on a listing; elsewhere it explains that invites
  are per-kitchen. It never asks for contact details and never changes the cart
  total without an authoritative bill preview.
