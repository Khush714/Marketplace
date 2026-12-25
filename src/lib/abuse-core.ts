/**
 * Request-abuse policy, as pure functions.
 *
 * Split from `abuse.ts` for the same reason `cron-auth-core.ts` exists: the
 * decision logic is what is worth testing, and `server-only` modules cannot be
 * imported by `node --test`. Nothing here touches the network, the database, or
 * a clock.
 *
 * What this file defends against is *unauthenticated volume*, not
 * unauthenticated access. Every route below is either public by design or gated
 * by a capability the caller already holds (a connection code, an HMAC order
 * token, an owner key, an ops token, an integration session). The job is to
 * make the capability expensive to grind and to stop a single request from
 * being large enough to hurt on its own.
 *
 * For the credential-grade scopes the guard is charged *before* the capability
 * is checked, so a caller presenting the wrong credential is counted rather
 * than answered for free — a limiter that runs after a 401 bounds nothing.
 */

/** One minute, in ms. Windows below are expressed in these. */
export const MINUTE_MS = 60_000;

export interface AbuseBudget {
  /** Requests permitted per window, per client bucket. */
  limit: number;
  windowMs: number;
}

/**
 * Per-route budgets.
 *
 * These are deliberately far above what a real customer does in the window. The
 * customer-facing routes key on client IP, and on mobile that IP is shared: an
 * apartment behind one carrier NAT, or a college campus, orders as one bucket.
 * A budget tight enough to stop a script running at hundreds of requests per
 * second would also throttle those households, and a customer who cannot order
 * is a worse failure than a scraper getting a few extra pages. So every limit is
 * set where it still costs an attacker the thing they want — sustained volume —
 * and nowhere near where it costs a legitimate user their session.
 */
export const ABUSE_BUDGETS = {
  /**
   * Checkout. The most expensive route in the app by an order of magnitude: one
   * request writes a row, calls the payment provider to allocate a real order,
   * and enqueues a delivery event. It is also completely unauthenticated, which
   * makes it both a spam sink (junk orders delivered to real kitchens) and a way
   * to burn provider API quota. Real customers order a handful of times an hour;
   * 20 per ten minutes covers a large shared address ordering together.
   */
  checkout: { limit: 20, windowMs: 10 * MINUTE_MS },

  /**
   * Bill preview. Recomputes totals from the DB on every cart change, so a loop
   * over it is cheap to send and expensive to serve. It writes nothing, so the
   * budget is generous and its window short.
   */
  billPreview: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Order history lookup. Each code carries its own HMAC token and unverified
   * codes are dropped silently, so this cannot enumerate orders — but it does
   * verify up to 30 signatures and run a query per survivor, which is enough
   * work to matter in bulk.
   */
  orderLookup: { limit: 60, windowMs: MINUTE_MS },

  /**
   * Session-backed order history. One cookie-authenticated read returns up to
   * 30 public order DTOs — the same payload as the token-based lookup, without
   * asking the client to replay credentials from storage. It cannot enumerate
   * orders (the codes come from the bound session row), but it is still the
   * read a history page runs on every visit and while live orders poll, so it
   * gets its own tier rather than riding on `orderLookup`'s token-verification
   * budget.
   */
  orderHistory: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Search. Every request runs an ILIKE across restaurants plus a dish scan.
   * A scrape loop is the reason this is budgeted at all; 60/min still lets a
   * person search continuously.
   */
  search: { limit: 60, windowMs: MINUTE_MS },

  /**
   * Restaurant browse. Refetched on every filter change and on back-navigation,
   * so this is the highest budget here. The unbounded parts of this route
   * (slug count, query length) are capped separately — a scraper sends one huge
   * request, not many small ones.
   */
  restaurants: { limit: 240, windowMs: MINUTE_MS },

  /**
   * Public popularity. One bounded aggregate over the rolling order window,
   * fetched when the search overlay opens and once per home render. Same shape
   * as browse traffic — generous for shared mobile addresses, but still
   * budgeted so a loop cannot keep the order aggregation warm.
   */
  popularity: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Merchant-created offers for one listing. Fetched on the restaurant page and
   * again at checkout, so it is a genuine per-customer read — but each call runs
   * a redemption COUNT and returns only a handful of rows. Generous enough for
   * back-navigation and cart edits, bounded against a scrape of every listing's
   * promotion library.
   */
  merchantOffers: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Public restaurant reviews. Loaded with the listing and again for each
   * "show more" page, so it has to survive the same shared-address traffic as
   * the listing itself. Each call returns one bounded page of already-reviewed
   * rows; the budget stops a script walking every listing's feedback library.
   */
  publicReviews: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Owner-key verification. The key is 18 random bytes, so guessing is not the
   * risk; *submitting* guesses is. This is the credential-check endpoint an
   * attacker scripts against to test a leaked or harvested key, and it returns a
   * distinct 404 that confirms when a key is live. Ten per ten minutes is what
   * a real partner who cannot find their saved key needs.
   */
  ownerVerify: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * POS login. The passkey is a capability, but the endpoint answers with a
   * distinct success, so a script can grind it for a live tenant and burn a
   * query — plus an audit row — per guess. A POS recovering a lost session
   * needs a handful of attempts; 10 per ten minutes is what that looks like,
   * and far below sustained script rates.
   */
  integrationLogin: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Provider checkout start. Token-gated, but each accepted call can allocate
   * a REAL provider order — spending the tenant's API quota and writing an
   * audit row — so a leaked or shoulder-surfed order token must not buy a
   * grinding loop. A customer resuming a dropped payment does this a handful
   * of times; a script doing it hundreds of times per minute is the case this
   * budget exists for.
   */
  paymentStart: { limit: 30, windowMs: 10 * MINUTE_MS },

  /**
   * Payment confirmation. Also token-gated, and each call runs an HMAC
   * verification plus a live read of the payment from the provider — the most
   * expensive per-request work on a customer route, and quota that competes
   * with real captures. Polling for a late capture deliberately does NOT use
   * this endpoint (it reads GET /api/orders/[code], budgeted under
   * orderLookup), so 30 per ten minutes covers every checkout attempt a person
   * can realistically make in that window, retries included.
   */
  paymentVerify: { limit: 30, windowMs: 10 * MINUTE_MS },

  /**
   * Switch a failed/pending online payment to cash-on-delivery. Token-gated,
   * but it mutates payment state and enqueues POS delivery. Bounded to prevent
   * a leaked order token from churning state; real customers do this rarely.
   */
  paymentSwitch: { limit: 20, windowMs: 10 * MINUTE_MS },

  /**
   * Attach order codes to this browser's anonymous session
   * (`POST /api/orders/attach`). Cheap per call — a few HMAC verifications and
   * one jsonb merge — but it is the credential-creation endpoint: unverified
   * pairs are rejected, yet every accepted call grows the session's bound
   * history, and a loop presenting one valid token would otherwise rewrite the
   * row as fast as it can. Charged before verification for the usual reason:
   * a wrong token is counted, not answered for free. 60 per ten minutes clears
   * a whole order history being flushed from an old browser in one go (the
   * boot-time claim retry does exactly that) while staying a per-hour
   * rounding error next to scripted volume.
   */
  customerSession: { limit: 60, windowMs: 10 * MINUTE_MS },

  /**
   * Cancel an order. Previously unguarded entirely — it was bearer-token-only
   * and nothing else — but the same credential now rides a cookie, so the
   * route needs the origin check `guardWrite` pairs with this budget. Each
   * accepted call writes the order to CANCELLED and can roll back a payment
   * intent, so a holder of one session token grinding it is the threat: 30 per
   * ten minutes is every retry a real cancellation flow produces, and the
   * guard runs before `orderAuthorized` so a wrong credential is charged too.
   */
  orderCancel: { limit: 30, windowMs: 10 * MINUTE_MS },

  /**
   * Submit a delivered-order review. Token-gated and single-use per order, but
   * the guard is charged first so a holder of one leaked token cannot grind a
   * write that appends an audit event. A customer rates an order once; 20 per
   * ten minutes clears every retry of a slow submission, stays looser than the
   * credential-check tier, and still bounds audit-event spam.
   */
  orderReview: { limit: 20, windowMs: 10 * MINUTE_MS },

  /**
   * POS passkey rotation. Not a guessing endpoint — it is bearer-gated by a
   * live integration session — but every call mints a replacement passkey AND
   * revokes every session the restaurant holds, so a stolen session grinding
   * it locks the POS terminals out once per call and writes an audit row each
   * time. The budget is charged before the session check, so an
   * unauthenticated flood is counted too. Same grade as `integrationLogin`
   * because both are keyed on the client address, and a POS backend's address
   * is shared across every tenant it serves.
   */
  passkeyRotate: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Enumerate every onboarding code. This is the ops console's working set —
   * refetched after every mint and revoke — so it gets the headroom the
   * single-code lookup does not: 120 per ten minutes clears any real console
   * session and still stops a scripted walk of the list in development, where
   * the token is optional. Volume-class on purpose; the rows it returns are
   * exactly the rows the caller is entitled to see once past the token.
   */
  opsCodeList: { limit: 120, windowMs: 10 * MINUTE_MS },

  /**
   * Mint an onboarding code. Ops-token gated, but the guard runs before
   * `requireOpsToken`, so a wrong token is charged instead of answered for
   * free — this budget is part of the credential defence, not decoration
   * beside it. Ten per ten minutes covers an operator onboarding a batch and
   * is far below a scripted run against the 401.
   */
  opsCodeMint: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Look up one onboarding code. Charged before the token check for the same
   * reason as minting. It also covers the development surface, where the ops
   * token is optional and this route answers for a 5-symbol code with no
   * credential in front of it: a state oracle over a 30^5 space that ten per
   * ten minutes from one address takes decades to walk.
   */
  opsCodeRead: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Withdraw an onboarding code. Same charge-before-token reasoning, plus the
   * one denial of service this route can perform while the ops token is
   * optional in development: burning an operator's codes faster than they can
   * mint replacements.
   */
  opsCodeRevoke: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Merchant App order inbox. The Merchant App polls every 30 seconds (backing
   * off to two minutes after failures) and loads orders + overview together,
   * so a busy workspace sends a steady trickle from its server, not a browser.
   * The budget is generous because a deployment's outbound IP is shared across
   * every connected workspace, then bounded because the route still runs a
   * tenant-scoped query per request.
   */
  merchantServiceRead: { limit: 300, windowMs: MINUTE_MS },

  /**
   * Cheap Merchant App change signal. A connected workspace checks this about
   * once every 1.5 seconds while open; it is two indexed aggregates and no order
   * payload. Its own scope keeps the 40/min trickle from consuming the budget of
   * the much heavier inbox reads, which now happen only when a token moves.
   */
  merchantServiceSignal: { limit: 900, windowMs: MINUTE_MS },

  /**
   * Merchant App status transitions. Every accepted call performs a
   * compare-and-set plus an event insert, and a person can only tap a button so
   * often; the generous ceiling covers retries and double-submits without
   * letting a leaked bearer token grind the order table.
   */
  merchantServiceWrite: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Partner-side order writes (accept, prepare, ready, dispatch, complete,
   * reject, cancel). Session-gated, but every accepted call performs a
   * compare-and-set plus an event insert plus the POS mirror, so a leaked
   * session must not buy an unbounded write loop. A human working one inbox
   * tops out far below this; the headroom covers retries and double-taps.
   */
  partnerOrderWrite: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Merchant App authorization-code exchange. The code is a single-use,
   * ten-minute capability that mints a full partner session, so this is a
   * credential endpoint: the budget is charged before the code is consumed,
   * meaning a wrong guess costs the same as a right one. A real link flow does
   * this once; 20 per ten minutes leaves room for a few restarts while staying
   * far below a scripted grind against the code space.
   */
  merchantOAuthExchange: { limit: 20, windowMs: 10 * MINUTE_MS },

  /**
   * Start a customer account OTP challenge. Credential-adjacent: even with a dev
   * stub (no external SMS wired), accepting unlimited requests would create
   * unbounded challenge rows and enable enumeration pressure. Charged before any
   * work; responses stay generic.
   */
  customerAuthStart: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Verify a customer account OTP. A short numeric code is a guessing target, so
   * this is credential-grade: charged before verification and bounded tightly,
   * with per-challenge attempt limits enforced separately.
   */
  customerAuthVerify: { limit: 10, windowMs: 10 * MINUTE_MS },

  /**
   * Authenticated customer account reads (session/whoami, profile, addresses,
   * favorites, linked order history). Session-gated but bounded per client.
   */
  customerAccountRead: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Authenticated customer account mutations (profile/address/favorite updates,
   * explicit order claim/link, logout). CSRF/origin-checked and session-gated;
   * budgeted to stop scripted write loops with a leaked session/cookie.
   */
  customerAccountWrite: { limit: 60, windowMs: MINUTE_MS },

  /**
   * Order support thread read. The customer view polls for an ops reply while
   * open, so this is a short-window read budget rather than a write tier; the
   * guard is charged before the HMAC check so a leaked token still costs the
   * caller something. Two per second per address clears any real chat screen.
   */
  supportRead: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Customer support message. Token-gated and reopening a resolved thread on
   * every accepted call, so it is graded like `orderReview`: charged ahead of
   * the token check, with room for a slow customer's retries but far below a
   * scripted loop appending to one conversation.
   */
  supportWrite: { limit: 20, windowMs: 10 * MINUTE_MS },

  /**
   * Mark a support thread read. A tiny idempotent write fired once when the
   * customer opens the conversation, so it is well below the read tier — but it
   * still changes durable state and rides the same cookie as the thread read,
   * hence its own origin-check-and-budget tier.
   */
  supportMarkRead: { limit: 30, windowMs: 10 * MINUTE_MS },

  /**
   * Ops support inbox. The console refreshes the list while open and reads one
   * thread at a time; charged before `requireOpsToken` so a wrong token is
   * counted instead of answered for free. Generous because the operator works
   * several threads in one session, bounded because each read is one query.
   */
  opsSupportRead: { limit: 240, windowMs: 10 * MINUTE_MS },

  /**
   * Ops support reply / status change. Each accepted call writes a message or
   * moves a thread and re-reads it for the response. Charged before the token
   * check like the other ops credential endpoints; a human replying to tickets
   * stays far below this ceiling.
   */
  opsSupportWrite: { limit: 120, windowMs: 10 * MINUTE_MS },

  /**
   * Customer notification inbox read. The browser polls every 15s while the app
   * is foregrounded, so a single device averages four reads a minute. The query
   * is one indexed lookup keyed by a high-entropy token, but the limit is still
   * charged before validation so a guessing loop cannot probe for free.
   */
  notificationRead: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Mark notification(s) read. A durable write, so it uses `guardWrite`'s
   * same-origin check as well as a tight per-minute budget; idempotent retries
   * after a dropped response fit comfortably inside 60.
   */
  notificationWrite: { limit: 60, windowMs: MINUTE_MS },

  /** Account cart sync: one read per page load and a debounced write per cart edit. */
  cartSync: { limit: 120, windowMs: MINUTE_MS },

  /** Uploaded image bytes: two megabytes each, so the route is charged tightly. */
  mediaUpload: { limit: 20, windowMs: 10 * MINUTE_MS },
  mediaRead: { limit: 240, windowMs: MINUTE_MS },

  /** Receipt download and ops audit browsing are cheap bounded reads. */
  invoiceRead: { limit: 60, windowMs: MINUTE_MS },
  auditRead: { limit: 120, windowMs: MINUTE_MS },

  /**
   * Rider Super Admin sign-in from the Marketplace Ops console. Credential-grade:
   * charged before the Rider backend verifies the password. A real admin signs
   * in a handful of times per shift; ten per ten minutes is enough for retries.
   */
  riderAdminLogin: { limit: 10, windowMs: 10 * MINUTE_MS },

  /** Rider admin session checks, whoami, and bounded proxy reads. */
  riderAdminRead: { limit: 120, windowMs: MINUTE_MS },

  /** Rider admin proxy mutations, including maker-checker approvals. */
  riderAdminWrite: { limit: 30, windowMs: 10 * MINUTE_MS },

  /** KDS/print boards poll while a shift is active; partner bulk edits are rare writes. */
  loyaltyRead: { limit: 120, windowMs: MINUTE_MS },
  opsLoyaltyRead: { limit: 120, windowMs: 10 * MINUTE_MS },
  opsLoyaltyWrite: { limit: 30, windowMs: 10 * MINUTE_MS },
  opsMerchantPayoutRead: { limit: 120, windowMs: 10 * MINUTE_MS },
  opsMerchantPayoutWrite: { limit: 30, windowMs: 10 * MINUTE_MS },
  referralRead: { limit: 60, windowMs: MINUTE_MS },
  referralWrite: { limit: 20, windowMs: 10 * MINUTE_MS },
  kdsRead: { limit: 240, windowMs: MINUTE_MS },
  partnerBulkMenu: { limit: 30, windowMs: 10 * MINUTE_MS },
} as const satisfies Record<string, AbuseBudget>;

export type AbuseScope = keyof typeof ABUSE_BUDGETS;

/**
 * Largest JSON body any unauthenticated write route will parse.
 *
 * An order is a restaurant slug, a phone number, an address and a bounded item
 * list; 16 KB is several times the real payload. Next.js parses the body before
 * the handler runs, so this is checked from `content-length` and the streamed
 * body is bounded separately — without it, a caller can post a gigabyte and make
 * the platform buffer it regardless of what the handler validates.
 */
export const MAX_JSON_BODY_BYTES = 16 * 1024;

/**
 * Longest search term accepted.
 *
 * The term is interpolated into a `%term%` ILIKE pattern, so an unbounded one
 * is a long pattern for the planner to work through on every request. Real
 * dish and restaurant names are far shorter than this.
 */
export const MAX_SEARCH_QUERY = 64;

/**
 * Longest slug list accepted by the `?slugs=` bulk lookup.
 *
 * This array is spliced straight into an `inArray(...)`. Without a cap a single
 * request can carry thousands of values and turn one indexed lookup into one
 * very large statement.
 */
export const MAX_SLUGS = 50;

/**
 * Escape the wildcards a LIKE/ILIKE pattern treats as syntax.
 *
 * `%term%` is built from user input, so a term of `%` matches every row and
 * `_` matches any single character. Row counts are capped by `.limit()` at the
 * query level, so this is a scan-cost and result-set-shape problem rather than a
 * data leak — but escaping is what makes the pattern mean what the user typed,
 * and it costs three string replacements.
 *
 * `escape` must be the first character, which is why the replacement order is
 * backslash, percent, underscore.
 */
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Cap a search term to the accepted length, collapsing surrounding whitespace. */
export function clampSearchQuery(raw: string | null | undefined): string {
  return (raw ?? "").trim().slice(0, MAX_SEARCH_QUERY);
}

/**
 * Clamp a comma-separated slug list to a bounded, de-duplicated set.
 *
 * Order is preserved so the response still matches the caller's ordering, and
 * duplicates are dropped because repeating a slug gains nothing but inflates the
 * statement.
 */
export function clampSlugList(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const slug = part.trim();
    if (!slug || slug.length > MAX_SEARCH_QUERY) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= MAX_SLUGS) break;
  }
  return out;
}

export type OriginDecision = "same-origin" | "unknown" | "cross-site";

/**
 * Decide whether a request plausibly came from this site's own UI.
 *
 * This is CSRF defence, not authentication: a cross-site caller cannot read the
 * response and the routes here return nothing secret, but a cross-site *writer*
 * still costs real work — `POST /api/orders` creates a row and a provider order
 * on behalf of whoever the browser happens to be.
 *
 * Two signals, in order:
 *
 *   1. `Sec-Fetch-Site: cross-site`. Browsers set this header themselves and a
 *      script cannot forge it into a request the browser makes on its behalf, so
 *      it is definitive when present. This is also the one signal that works
 *      without knowing the deployment's hostname, which matters because preview
 *      URLs change on every deploy.
 *   2. `Origin`, when the browser sent one. Checked against both the request's
 *      own `Host` and the configured app origin, so a preview deployment is not
 *      rejected for not matching `NEXT_PUBLIC_APP_URL`.
 *
 * `unknown` means the caller sent no browser signal at all — curl, a server-to-
 * server call, a test. Those are allowed through: this guard exists to stop a
 * *browser* from being used as a confused deputy, and refusing them would break
 * the POS integrations and the test suite to stop an attack they are not part
 * of. Such callers are still subject to the rate budget.
 */
export function decideOrigin(
  headers: { get(name: string): string | null },
  allowedHosts: readonly string[],
): OriginDecision {
  const fetchSite = (headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  // The browser asserting same-origin (or "none", as a top-level navigation
  // sends) settles it outright — there is no Origin to compare and no reason to
  // make the caller wait for a second signal that will not arrive.
  if (fetchSite === "same-origin" || fetchSite === "none") return "same-origin";
  if (fetchSite === "cross-site") return "cross-site";

  const origin = (headers.get("origin") ?? "").trim();
  if (!origin || origin === "null") return "unknown";

  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    // An Origin the platform cannot parse is not a browser-sent value. Treat it
    // as untrusted rather than falling through to `unknown`.
    return "cross-site";
  }
  if (!host) return "cross-site";

  const allowed = new Set(allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
  return allowed.has(host) ? "same-origin" : "cross-site";
}

/**
 * Bucket key for a caller that arrived with no address at all.
 *
 * The obvious fallback — a single literal `unknown` — is the one case that can
 * hurt a real user. Every caller without `x-forwarded-for` shares that bucket, so
 * the first attacker who omits the header spends the budget on everybody else,
 * and a legitimate request arriving during that window is refused for something
 * it did not do.
 *
 * So distinct callers get distinct buckets, keyed on the client hints a browser
 * always sends. This is deliberately NOT a security boundary: a caller who
 * spoofs the user agent alongside the address evades only their own limiter, and
 * that is already true of `x-forwarded-for`. The goal is only to stop unrelated
 * callers from sharing a counter.
 */
export function fallbackBucketKey(headers: { get(name: string): string | null }): string {
  const hints = [headers.get("user-agent") ?? "", headers.get("accept-language") ?? ""]
    // Filtered before joining: a join alone would turn "both headers absent" into
    // the two-character string "\0\0", which is truthy, hashes to a stable key,
    // and quietly makes the no-hints branch below unreachable.
    .filter((h) => h.length > 0)
    .join("\u0000")
    .trim();
  return hints ? `unknown:${fnv1a(hints)}` : "unknown";
}

/** FNV-1a, only to keep a fallback bucket key short. Not a security primitive. */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Whether a hidden field caught a bot filling in every input it can see.
 *
 * A form bot that does not parse the DOM fills in text inputs it finds; a person
 * never sees the field, so never types into it. The caller answers with a
 * *success-shaped rejection rather than a 4xx, so the bot learns nothing about
 * why it failed — see `honeypotRejected` for the response shape.
 */
export function honeypotTripped(body: unknown, field = "company_url"): boolean {
  if (!body || typeof body !== "object") return false;
  const value = (body as Record<string, unknown>)[field];
  if (typeof value !== "string") return false;
  return value.trim().length > 0;
}