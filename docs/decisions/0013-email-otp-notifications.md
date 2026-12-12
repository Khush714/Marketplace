# 0013 — Marketplace email OTP and transactional order emails

## Status

Accepted.

## Context

Marketplace sign-in originally supported a phone/SMS OTP and optional Google
Sign-In. Customer order updates were delivered only to an anonymous,
device-scoped inbox keyed by `customer_inbox_hash`; no email existed anywhere in
the standalone app. The product now needs Marketplace-owned email OTP sign-in
and opted-in customer emails for order and status changes, using the existing
Resend provider convention from the Merchant App.

## Decision

### Identity

- Email OTP is a first-class Marketplace sign-in path alongside phone OTP and
  Google, with dedicated `/api/customer/auth/email/start` and `/verify`
  endpoints. It reuses the authenticated account session, cookie and CSRF
  machinery; it does not create a separate session type.
- Creating an account through email signup collects both the display name and a
  mobile number on the first step, before the code is sent. The mobile is saved
  at verification with `phoneVerifiedAt` left NULL: no phone OTP is sent, and
  storing it does not by itself verify the number, grant phone sign-in, or grant
  order ownership. Any later phone sign-in requires a separate, delivered phone
  OTP and is unavailable where phone auth is not configured.
- An email challenge can also be used to verify an address for an already
  signed-in account via `/api/customer/email/start` and `/verify`, which enables
  order-email opt-in. Verification is explicit and code-based; the server never
  infers identity from an email string.
- Emails are normalized to lowercase and bounded to 254 characters. OTP codes
  are generated server-side, hashed with HMAC-SHA256 using
  `CUSTOMER_AUTH_OTP_SECRET`, namespaced as `email:<address>`, and stored only as
  the verifier hash. Codes are never logged or returned in production.
- `CUSTOMER_AUTH_EXPOSE_OTP_ON_SCREEN` is ignored in public production. It is
  honoured only in local development or protected Vercel previews, because a
  public on-screen code is an account-takeover primitive even when introduced as
  a temporary testing convenience.

### Email delivery

- `src/lib/email.ts` is the only Resend integration. It requires
  `RESEND_API_KEY` and `EMAIL_FROM` in production and fails closed otherwise.
  It never logs addresses, codes, subjects, bodies, or provider error text.
- Email OTP uses a 10-minute TTL, five attempts, and a 60-second resend gate
  inherited from the existing challenge policy and client UI.
- Order emails are triggered from the same durable transition points that write
  in-app notifications: order placement, merchant/POS status changes, payment
  events, customer cancellation, feedback replies, referrals and terminal POS
  delivery failure. The dispatcher is best-effort: provider or database failure
  never fails the underlying order write.

### Storage and privacy

- The only persisted email address is `orders.customer_email`, copied from a
  server-resolved verified account when the customer opted in for that order.
  The email delivery ledger stores only a SHA-256 `recipient_hash`, an order id,
  a kind and a dedupe key.
- `orders.email_updates_opt_in` is set only when all three facts hold: the
  request carried an explicit opt-in, the account session is live, and that
  account's email is verified and opted in. Guest checkout and the anonymous
  `inboxToken`/`customerInboxHash` flow are unchanged.
- Email and in-app notifications are independent channels. An order without a
  device token can still email an opted-in customer; an order without email
  opt-in still gets an in-app row.
- A unique `(order_id, dedupe_key)` index claims the send slot before Resend is
  called, so replayed webhooks cannot duplicate an email.

## Consequences

- Production Marketplace must configure `CUSTOMER_AUTH_OTP_SECRET`,
  `RESEND_API_KEY`, and `EMAIL_FROM` for email sign-in and notifications. Phone
  sign-in additionally requires the SMS webhook because on-screen production
  OTP is never accepted.
- `EMAIL_FROM=onboarding@resend.dev` is a test-only sender: Resend accepts it
  only for the account owner's address. Customer-facing delivery requires a
  verified domain; until then arbitrary recipients fail closed at send time.
- Existing Google accounts are treated as having verified email addresses by
  migration, but `email_updates_opt_in` starts false for everyone.
- No email address is available for recovery. Losing the account means relying
  on the explicit order-token claim flow, as before.
- New columns and the email delivery ledger require a forward migration before
  deploy. Runtime DB privileges are granted only to `marketplace_app`.
