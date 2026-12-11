# 10. Marketplace-owned customer rewards

## Context

Customers should earn points when an order is completed and spend them as a
checkout discount. The program must live in the consumer Marketplace app — the
Merchant app's bundled storefront has its own, separate loyalty implementation
and is not the authority for Marketplace orders.

Marketplace checkout already requires a live customer account session but still
carries a high-entropy browser `inboxToken`. Only the SHA-256 hash of that token
is persisted (on orders and notifications). Reusing that hashed token as the
wallet key keeps the existing privacy model: no phone number, email, Google
subject or raw credential is ever written to a rewards table.

## Decision

- **One wallet per restaurant per hashed inbox token.** `loyalty_members` is
  keyed by `(restaurant_id, inbox_hash)`. Points are not transferable between
  kitchens, devices or balances; a customer can only redeem on the listing whose
  wallet the browser proves. No account id, PII or raw token is stored.
- **Defaults are on, but ops can tune or pause a program per listing.**
  `loyalty_programs` holds explicit overrides; a missing row resolves to the
  Marketplace default (1 point per ₹100, ₹1 per point, minimum 10 points,
  maximum ₹200 or 50% of the post-offer basket, 200 points per order and a
  rolling 24-hour 1,000-point cap). `/api/ops/loyalty` is the only writer.
- **Offer first, rewards second, tip last.** `computeBill` resolves the legacy
  listing offer or a Merchant App promo code exactly as before. It then asks for
  a non-mutating redemption plan against the post-offer amount and subtracts it
  from the payable total. The offer discount remains in `bill.discountCents`;
  the reward discount is returned separately and stored in its own order column.
- **The browser only selects.** Checkout sends `loyaltyPoints` (a bounded whole
  integer) and the existing inbox token. It never sends a balance, a discount,
  a paise value or a computed total. The bill route hashes the token before the
  preview query; `createOrder` locks the wallet row and recomputes the plan
  inside the order transaction before writing the final total. The unique
  `(restaurant_id, dedupe_key)` ledger index plus the existing `clientRequestId`
  uniqueness make retries and concurrent double-submits single-spend.
- **Earn only on authoritative completion.** The paired Merchant App's
  `COMPLETED` transition and a POS `DELIVERED`/`COMPLETED` status frame both call
  the same credit helper inside their own transaction with an `<orderId>:earn`
  ledger key. Gratuity is excluded from earn; capture alone is not completion.
- **Reverse on cancellation or full refund.** A separate `<orderId>:earn_reversal`
  key removes a previously credited payout when a Merchant/POS cancellation or a
  verified `refund.completed` event arrives. Repeated events are no-ops.
- **No RLS.** As with the notification inbox, isolation comes from server-side
  hashed-token predicates. The runtime role is `NOBYPASSRLS`, so enabling RLS
  would break the application's own writes.

## Consequences

- A new restaurant is opted in by the migration's row backfill; an operator can
  pause its program without touching code.
- Existing order DTOs and public projections gain three read-only snapshots
  (`loyaltyPointsSpent`, `loyaltyDiscountCents`, `loyaltyPointsEarned`), so
  receipts can show the saving separately from the restaurant offer.
- Points have no cash-out, transfer, tier or cross-device recovery. Losing the
  browser token loses access to that device's wallet, matching the notification
  inbox's existing trade-off.
- The authoritative bill preview and the order write deliberately share
  `computeBill`; a stale preview can change the applied points but can never
  make the charge diverge from the stored total.
