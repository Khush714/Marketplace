import type {
  CategoryMappingEcho,
  ItemMappingEcho,
  ModifierGroupMappingEcho,
  ModifierMappingEcho,
} from "@/db/menu-mapping-echo";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  boolean,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export interface ModifierSelectionSnapshot {
  optionId: number;
  name: string;
  priceCents: number;
  quantity: number;
}

export interface OrderItemSnapshot {
  menuItemId: number;
  name: string;
  priceCents: number;
  quantity: number;
  imageUrl: string;
  isVeg: boolean;
  /** Selected modifiers (POS-synced), priced at serve time in computeBill. */
  modifiers?: ModifierSelectionSnapshot[];
}

/**
 * What a snapshot line actually costs: base Ã— qty plus its modifier selection.
 * computeBill charges modifiers once per line (not per unit), so every renderer
 * and the POS bridge must use this same shape or the item list stops summing to
 * the order subtotal.
 */
export function orderItemLineTotalCents(item: OrderItemSnapshot): number {
  const modifiers = (item.modifiers ?? []).reduce((s, m) => s + m.priceCents * m.quantity, 0);
  return item.priceCents * item.quantity + modifiers;
}

export const restaurants = pgTable("restaurants", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  tagline: text("tagline").notNull().default(""),
  cuisines: text("cuisines").array().notNull(),
  rating: real("rating").notNull().default(4.2),
  ratingsCount: integer("ratings_count").notNull().default(1000),
  priceLevel: integer("price_level").notNull().default(2),
  /**
   * Average cost for one person (paise), measured from real order snapshots.
   * `low` / `high` form a range so customers see a band (e.g. â‚¹200â€“400) rather
   * than a single odd-looking number (e.g. â‚¹219). Null when not measured.
   */
  costPerPersonLowCents: integer("cost_per_person_low_cents"),
  costPerPersonHighCents: integer("cost_per_person_high_cents"),
  deliveryMinutes: integer("delivery_minutes").notNull().default(30),
  /**
   * Distance from the customer's locality, when the platform actually knows it.
   *
   * NULL is the honest "we have not measured this" â€” it is what a newly
   * onboarded restaurant gets, because onboarding never measured it. The schema
   * default of 2 existed so seeded demo rows sort; inheriting it at redemption
   * (as `rating` used to) printed an invented "2.0 km" on every new listing and
   * made `sort=near` rank by a constant. Customer surfaces render "Nearby"
   * instead while this is null â€” see `hasDistance` in lib/domain.ts.
   */
  distanceKm: real("distance_km"),
  offer: text("offer"),
  offerPercent: integer("offer_percent").notNull().default(0),
  offerMaxCents: integer("offer_max_cents").notNull().default(0),
  imageUrl: text("image_url").notNull(),
  heroUrl: text("hero_url").notNull(),
  featured: boolean("featured").notNull().default(false),
  pureVeg: boolean("pure_veg").notNull().default(false),
  locality: text("locality").notNull().default("Old City"),
  isActive: boolean("is_active").notNull().default(true),
  externalId: text("external_id").unique(),
  /**
   * Server-generated canonical public ID (rst_â€¦) the POS ecosystem treats as
   * the stable "Marketplace External Restaurant ID". Assigned on first login
   * when absent; partners may never choose or collide on it.
   */
  marketplaceId: text("marketplace_id").unique(),
  ownerKeyHash: text("owner_key_hash"),
  /**
   * The POS passkey, hashed. Deliberately a SEPARATE credential from
   * `ownerKeyHash`: passkey rotation writes only this column, so rotating the
   * integration secret can never invalidate the key the restaurant holds for
   * /partner, /partner/menu and /partner/integrations.
   *
   * NULL means "never separated" â€” rows onboarded before this column existed
   * (and listings ops provisioned for the POS) fall back to `ownerKeyHash` at
   * authentication time. A non-null value here SHADOWS the owner key: after the
   * first rotation the old shared key stops being a valid passkey, which is the
   * entire point of rotating.
   */
  integrationPasskeyHash: text("integration_passkey_hash"),
  /** Merchant App store availability and fulfilment settings; independent of POS connection state. */
  merchantHoursEnabled: boolean("merchant_hours_enabled").notNull().default(false),
  merchantOpensAt: text("merchant_opens_at").notNull().default("09:00"),
  merchantClosesAt: text("merchant_closes_at").notNull().default("22:00"),
  merchantPickupEnabled: boolean("merchant_pickup_enabled").notNull().default(true),
  merchantDeliveryEnabled: boolean("merchant_delivery_enabled").notNull().default(true),
  /** Paired Merchant App overlays: a timed closure and IST leave days stop new orders. */
  closureReason: text("closure_reason").notNull().default(""),
  closureUntil: timestamp("closure_until", { withTimezone: true }),
  scheduledLeaves: jsonb("scheduled_leaves").$type<{ date: string; reason: string }[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // GST fields (Phase 11)
  gstin: text("gstin"),
  gstStateCode: text("gst_state_code"),
  gstRegistered: boolean("gst_registered").notNull().default(false),
  gstRateBps: integer("gst_rate_bps").notNull().default(500),
  gstInclusive: boolean("gst_inclusive").notNull().default(true),
  hsnSacCode: text("hsn_sac_code").notNull().default("996331"),
  /** Geocoded restaurant coordinates for live order tracking. NULL = not geocoded yet. */
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
}, (t) => [
  // Phase 10 (10.3): `restaurantIdForOwnerKey` resolves identity with
  // `WHERE owner_key_hash = ?` on an authentication path â€” without this the
  // owner-key exchange is a sequential scan of restaurants on every login.
  index("restaurants_owner_key_hash_idx").on(t.ownerKeyHash),
  index("restaurants_gstin_idx").on(t.gstin),
]);

/**
 * A live partner console session â€” the replacement for "the owner key is the
 * session".
 *
 * Before this, `owner_key_hash` was asked to do three jobs at once: prove
 * ownership, authenticate every `/api/partner/*` request, and act as the session
 * the browser replayed on each one. The third role is the problem. A bearer
 * secret that authenticates every call is not a session â€” it is a password with
 * no expiry, no revocation and no server-side record, so it cannot be ended
 * short of rotating it (which locks the restaurant out of its own console), and
 * it has to be handed to the server on every single request.
 *
 * So the owner key keeps the job it is actually good at â€” being the long-lived
 * recovery credential, exchanged exactly once for one of these rows â€” and the
 * row carries everything a session needs:
 *
 *   - `token_hash`     the session token, hashed at rest like every other token
 *                      in this schema, so a database read does not yield a
 *                      usable credential.
 *   - `csrf_hash`      the paired CSRF secret. Cookie auth removes the implicit
 *                      CSRF protection the `x-owner-key` header used to give for
 *                      free (a custom header forces a preflight a cross-site form
 *                      cannot pass), so the defence has to be rebuilt explicitly.
 *   - `delete_confirm_*` a single-use, short-lived confirmation for the one
 *                      irreversible operation in the console. See
 *                      `issueDeleteConfirmation`.
 *
 * `expires_at` and `revoked_at` are what a session actually has and a bare owner
 * key does not: a bounded lifetime and a kill switch that leaves the owner key
 * itself valid for recovery.
 */
export const restaurantSessions = pgTable(
  "restaurant_sessions",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    csrfHash: text("csrf_hash").notNull(),
    deleteConfirmHash: text("delete_confirm_hash"),
    deleteConfirmExpiresAt: timestamp("delete_confirm_expires_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("restaurant_sessions_token_hash_idx").on(t.tokenHash),
    index("restaurant_sessions_restaurant_id_idx").on(t.restaurantId),
    // Supports the expiry sweep. Without it, reaping dead sessions is a seq scan
    // that gets slower as the table grows, and it runs on a schedule.
    index("restaurant_sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export type RestaurantSessionRow = typeof restaurantSessions.$inferSelect;

/**
 * Anonymous customer sessions: the order credential that used to live in
 * localStorage beside the customer's phone number and addresses.
 *
 * `crave.profile.v1` used to hold everything this browser knew â€” identity,
 * addresses, favourites, and every placed order's `code` + signed token +
 * tracking token in one JSON blob. One XSS that read that blob got PII *and*
 * the bearer credentials to read or cancel every order the person ever
 * placed. Splitting the data into separate storage keys would help a naive
 * scraper; it does nothing about script already running on the page. So the
 * credential moved server-side, and the browser holds only an HttpOnly cookie
 * naming a row here: script can spend the session (same-origin fetches attach
 * the cookie automatically) but cannot read it, cannot exfiltrate a list of
 * order tokens, and cannot carry the credential away.
 *
 * - `order_codes` is jsonb rather than a join table on purpose: it is written
 *   once per checkout, always read as a whole, and never queried *by* code â€”
 *   a child table would add an FK and migration churn to get set semantics an
 *   array already has. Newest first, capped at the history limit.
 * - No PII, deliberately. A leaked row grants history access for one browser
 *   for the rest of the session's life â€” addresses and phone numbers are not
 *   in it, and the bounded `expires_at` caps the window.
 * - `token_hash` is hashed at rest like every other token in this schema, so
 *   a database read does not yield a usable cookie.
 */
export const customerSessions = pgTable(
  "customer_sessions",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    /** Order codes this browser may read/cancel. Newest first, deduplicated. */
    orderCodes: jsonb("order_codes").notNull().default(sql`'[]'::jsonb`).$type<string[]>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("customer_sessions_token_hash_idx").on(t.tokenHash),
    // Supports the expiry sweep â€” same reason as restaurant_sessions above.
    index("customer_sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export type CustomerSessionRow = typeof customerSessions.$inferSelect;

/**
 * One restaurant's synced menu mirror (server-authoritative POS source).
 * `restaurantId` + `posCategoryId` is identity: a Marketplace minted id is
 * assigned once and retried/re-synced payloads resolve to it (never re-minted
 * by name). `isActive` gates surfacing; `sortOrder` preserves POS ordering.
 */
export const menuCategories = pgTable(
  "menu_categories",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    // bigint, not integer: the POS mints menu ids as epoch milliseconds
    // (~1.79e12), which overflows int4. `mode: "number"` keeps the driver
    // mapping to a JS number so the Map<number, number> id lookups in
    // menu-sync.ts stay exact.
    posCategoryId: bigint("pos_category_id", { mode: "number" }).notNull(),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("menu_categories_restaurant_pos_idx").on(t.restaurantId, t.posCategoryId)],
);

export const menuItems = pgTable(
  "menu_items",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    /** Stable key supplied by the paired Merchant App for full-menu replacement. */
    externalId: text("external_id"),
    category: text("category").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    priceCents: integer("price_cents").notNull(),
    imageUrl: text("image_url").notNull(),
    isVeg: boolean("is_veg").notNull().default(false),
    /** Merchant CSV dietary value; null on POS/manual rows, inferred from isVeg. */
    dietary: text("dietary"),
    /** Merchant CSV soft-delete flag. Archived dishes stay available to historical orders. */
    archived: boolean("archived").notNull().default(false),
    isBestseller: boolean("is_bestseller").notNull().default(false),
    sort: integer("sort").notNull().default(0),
    available: boolean("available").notNull().default(true),
    /** Null = stock is not tracked; checkout treats zero as sold out and decrements on order. */
    stockQuantity: integer("stock_quantity"),
    posItemId: bigint("pos_item_id", { mode: "number" }),
    posCategoryId: bigint("pos_category_id", { mode: "number" }),
    categoryId: integer("category_id").references(() => menuCategories.id, {
      onDelete: "set null",
    }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  },
  (t) => [
    index("menu_restaurant_idx").on(t.restaurantId),
    unique("menu_items_restaurant_pos_item_idx").on(t.restaurantId, t.posItemId),
    uniqueIndex("menu_items_restaurant_external_id_idx").on(t.restaurantId, t.externalId),
  ],
);

export const connectionCodes = pgTable("connection_codes", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  status: text("status").notNull().default("unused"),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  usedAt: timestamp("used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  // Phase 10 (10.3): `status` splits codes into `unused` vs terminal. Every
  // redemption/revocation predicate leads with the unique `code` column and is
  // served by that index; this one is for status-partitioned scans (counts,
  // sweeps, filtered listings) that the code index cannot serve.
  index("connection_codes_status_idx").on(t.status),
]);

export const connections = pgTable("connections", {
  id: serial("id").primaryKey(),
  /**
   * NO ACTION on purpose (Phase 10, 10.2): connection codes are append-only
   * history â€” revocation flips `status`, it never deletes the row â€” so this
   * constraint is the guard that stops a redeemed code from vanishing under
   * the connection it produced. Same reasoning on `integration_sessions.code_id`.
   */
  codeId: integer("code_id")
    .notNull()
    .unique()
    .references(() => connectionCodes.id),
  /**
   * Cascade (Phase 10, 10.2): the redemption binding is meaningless without
   * its restaurant, and an orphaned row would still claim the code was
   * redeemed. `deleteRestaurantById` and `db:reset` delete connections first
   * today; the cascade is the guarantee for any future path that forgets â€”
   * it also unblocks `db:seed`, which deletes restaurants without clearing
   * connections and only worked while none existed.
   */
  restaurantId: integer("restaurant_id")
    .notNull()
    .unique()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  marketplace: text("marketplace").notNull().default("crave"),
  status: text("status").notNull().default("active"),
  connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
});

export const integrationSessions = pgTable(
  "integration_sessions",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    /**
     * Cascade (Phase 10, 10.2), mirroring `restaurant_sessions`: a live POS
     * session whose restaurant is gone is an orphaned credential. The explicit
     * delete in `deleteRestaurantById` stays, but no path can now remove a
     * restaurant while leaving usable tokens behind.
     */
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    codeId: integer("code_id")
      .notNull()
      .references(() => connectionCodes.id),
    /**
     * The absolute ceiling on the session's life, set at mint and never slid.
     * A session that keeps getting used must still die here â€” the POS is
     * pushed back through the passkey handshake â€” so this shares a column name
     * with the restaurant console's short-lived sessions: the two stores keep
     * the same vocabulary for the same idea.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /**
     * Sliding inactivity cutoff. Every authenticated request pushes it back to
     * `now + IDLE_TTL` (alongside the `lastUsedAt` touch). A session that stops
     * being used dies here long before `expiresAt`, so a stolen token cannot be
     * kept warm by anything other than activity the restaurant itself would
     * see. Policy in `src/lib/integration-session-core.ts`.
     */
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** Where the POS was when the session was minted; audit/assist only. */
    ipAddress: text("ip_address"),
    /** Client string presented at mint time; audit/assist only. */
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // `token_hash` is already UNIQUE (the keyed lookup), so these are the
    // working scans: revoke-all walks a restaurant's rows, and the future idle
    // sweep walks the idle window.
    index("integration_sessions_restaurant_id_idx").on(t.restaurantId),
    index("integration_sessions_idle_expires_at_idx").on(t.idleExpiresAt),
  ],
);

/**
 * One-to-one POS identity record for a marketplace restaurant. Traces the
 * identity chain Marketplace â†’ POS Restaurant â†’ Branch â†’ Outlet. `status`:
 * "pending" (connected, not yet claimed), "active", "disabled".
 */
export const integrationRecords = pgTable(
  "integration_records",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .unique()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("restaurant-ai"),
    posRestaurantId: text("pos_restaurant_id"),
    posBranchId: text("pos_branch_id"),
    posOutletId: text("pos_outlet_id"),
    status: text("status").notNull().default("pending"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastError: text("last_error"),
    /**
     * POS webhook secret, wrapped at-rest as an AES-256-GCM envelope encoded in
     * base64 (`v1.<iv>.<tag>.<cipher>`). Read by the menu webhook verifier only;
     * never returned to any client. Null until the POS sends its first claim.
     */
    webhookSecret: text("webhook_secret"),
    /**
     * Latest menu version we've served to the POS. Echoed back in every webhook
     * response so the POS can ack `marketplace_menu_ack_version`.
     */
    latestMenuVersion: integer("latest_menu_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("integration_records_restaurant_idx").on(t.restaurantId)],
);

/**
 * A request to move a `marketplace_id` from one listing to another.
 *
 * `restaurants.marketplace_id` is UNIQUE, so a POS that reconnects under a new
 * listing while its id is still held elsewhere cannot complete a claim. That
 * refusal arrives after the POS has burned its single-use connection code, so
 * without a queue the only recovery was hand-editing `restaurants`. Ops approves
 * or denies here; nothing moves without a decision row.
 */
export const integrationTransferRequests = pgTable(
  "integration_transfer_requests",
  {
    id: serial("id").primaryKey(),
    requestedByRestaurantId: integer("requested_by_restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    previousRestaurantId: integer("previous_restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    marketplaceId: text("marketplace_id").notNull(),
    posRestaurantId: text("pos_restaurant_id"),
    status: text("status").notNull().default("pending"),
    note: text("note"),
    requestedByIp: text("requested_by_ip"),
    decidedBy: text("decided_by"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    index("integration_transfer_requests_status_idx").on(t.status, t.requestedAt),
    // Mirrors the partial UNIQUE index in the migration: only pending rows are
    // constrained, so decided requests stay as history.
    uniqueIndex("integration_transfer_requests_pending_uniq")
      .on(t.marketplaceId, t.requestedByRestaurantId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

/** Append-only audit trail for integration actions (login, rotate, identityâ€¦). */
export const integrationAudit = pgTable(
  "integration_audit",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").references(() => restaurants.id, {
      onDelete: "set null",
    }),
    actor: text("actor").notNull(),
    event: text("event").notNull(),
    detail: jsonb("detail"),
    ipAddress: text("ip_address"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("integration_audit_restaurant_idx").on(t.restaurantId),
    index("integration_audit_created_idx").on(t.createdAt.desc(), t.id.desc()),
  ],
);

/**
 * Authenticated customer accounts.
 *
 * Separate from anonymous `customer_sessions` (cookie-bound order-code ownership
 * for guests): account sessions carry identity/profile and explicitly/proven
 * linked orders across devices. Guest checkout remains supported.
 *
 * Two sign-in paths share this table without conflating identity: the original
 * verified-phone/OTP flow (phone_e164 + phone_verified_at) and free Google
 * Sign-In (google_sub + email). A Google-only account has NULL phone columns;
 * a phone-only account has NULL google_sub/email. Neither path synthesizes the
 * other's identifier, and an existing account is only ever modified by the path
 * whose identifier it actually carries.
 */
export const customerAccounts = pgTable(
  "customer_accounts",
  {
    id: serial("id").primaryKey(),
    /** NULL for Google-only accounts; unchanged and unique for OTP accounts. */
    phoneE164: text("phone_e164"),
    phoneVerifiedAt: timestamp("phone_verified_at", { withTimezone: true }),
    /** Normalized lowercase email for Google accounts; NULL for phone-only accounts. */
    email: text("email"),
    /** Stable Google subject id ("sub"); NULL for phone-only accounts. */
    googleSub: text("google_sub"),
    name: text("name").notNull().default(""),
    /** Optional avatar key: "male" | "female" | "" (unset). */
    avatar: text("avatar").notNull().default(""),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    /** Explicit opt-in for transactional order/status emails; verified email only. */
    emailUpdatesOptIn: boolean("email_updates_opt_in").notNull().default(false),
    emailUpdatesOptedAt: timestamp("email_updates_opted_at", { withTimezone: true }),
    /** Stable Google subject id ("sub"); NULL for phone/email-only accounts. */
  },
  (t) => [
    uniqueIndex("customer_accounts_phone_e164_idx").on(t.phoneE164),
    uniqueIndex("customer_accounts_email_idx").on(t.email),
    uniqueIndex("customer_accounts_google_sub_idx").on(t.googleSub),
  ],
);

export type CustomerAccountRow = typeof customerAccounts.$inferSelect;

/**
 * One-time login/verify challenges. Codes are hashed at rest so a database read
 * never yields a usable OTP; attempts and TTL bound guessing/replay.
 */
export const customerAuthChallenges = pgTable(
  "customer_auth_challenges",
  {
    id: serial("id").primaryKey(),
    phoneE164: text("phone_e164"),
    purpose: text("purpose").notNull().default("login"),
    codeHash: text("code_hash").notNull(),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    email: text("email"),
    /** Delivery channel; keeps a phone and an email challenge from being confused. */
    channel: text("channel").notNull().default("phone"),
  },
  (t) => [
    index("customer_auth_challenges_email_purpose_expires_idx").on(t.email, t.purpose, t.expiresAt),
    index("customer_auth_challenges_phone_purpose_expires_idx").on(t.phoneE164, t.purpose, t.expiresAt),
    index("customer_auth_challenges_expires_at_idx").on(t.expiresAt),
  ],
);

export type CustomerAuthChallengeRow = typeof customerAuthChallenges.$inferSelect;

/**
 * Bounded, revocable authenticated sessions for customer accounts. Token and CSRF
 * secrets are hashed at rest (partner-session pattern) so a read yields no usable
 * credential.
 */
export const customerAccountSessions = pgTable(
  "customer_account_sessions",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => customerAccounts.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    csrfHash: text("csrf_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("customer_account_sessions_token_hash_idx").on(t.tokenHash),
    index("customer_account_sessions_account_id_idx").on(t.accountId),
    index("customer_account_sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export type CustomerAccountSessionRow = typeof customerAccountSessions.$inferSelect;

/** Saved delivery addresses for an authenticated account (MVP profile data). */
export const customerAddresses = pgTable(
  "customer_addresses",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => customerAccounts.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("Other"),
    text: text("text").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
  },
  (t) => [index("customer_addresses_account_id_idx").on(t.accountId)],
);

export type CustomerAddressRow = typeof customerAddresses.$inferSelect;

/** Account-scoped restaurant favourites. */
export const customerFavorites = pgTable(
  "customer_favorites",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => customerAccounts.id, { onDelete: "cascade" }),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("customer_favorites_account_restaurant_idx").on(t.accountId, t.restaurantId),
    index("customer_favorites_account_id_idx").on(t.accountId),
  ],
);

export type CustomerFavoriteRow = typeof customerFavorites.$inferSelect;

/**
 * Server-side cart for a signed-in account. The browser cart remains the source
 * for guests; this row is a bounded sync mirror so a cart survives a device
 * reset. Order money is never read from it â€” checkout still reprices every line.
 */
export const customerCarts = pgTable(
  "customer_carts",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => customerAccounts.id, { onDelete: "cascade" }),
    state: jsonb("state").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("customer_carts_account_unique").on(t.accountId)],
);

export type CustomerCartRow = typeof customerCarts.$inferSelect;

export const loyaltyPrograms = pgTable(
  "loyalty_programs",
  {
    restaurantId: integer("restaurant_id")
      .primaryKey()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    earnCentsPerPoint: integer("earn_cents_per_point").notNull().default(10_000),
    redeemCentsPerPoint: integer("redeem_cents_per_point").notNull().default(100),
    minRedeemPoints: integer("min_redeem_points").notNull().default(10),
    maxRedeemCents: integer("max_redeem_cents").notNull().default(20_000),
    maxRedeemPercent: integer("max_redeem_percent").notNull().default(50),
    maxEarnPerOrder: integer("max_earn_per_order").notNull().default(200),
    dailyEarnCap: integer("daily_earn_cap").notNull().default(1_000),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

export const loyaltyMembers = pgTable(
  "loyalty_members",
  {
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    inboxHash: text("inbox_hash").notNull(),
    balancePoints: integer("balance_points").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.restaurantId, t.inboxHash] })],
);

export const loyaltyLedger = pgTable(
  "loyalty_ledger",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    inboxHash: text("inbox_hash").notNull(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    points: integer("points").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("loyalty_ledger_dedupe_unique").on(t.restaurantId, t.dedupeKey),
    index("loyalty_ledger_member_created_idx").on(t.restaurantId, t.inboxHash, t.createdAt),
    index("loyalty_ledger_order_idx").on(t.orderId),
  ],
);

export type LoyaltyProgramRow = typeof loyaltyPrograms.$inferSelect;

export type LoyaltyMemberRow = typeof loyaltyMembers.$inferSelect;

export type LoyaltyLedgerRow = typeof loyaltyLedger.$inferSelect;

export const orders = pgTable(
  "orders",
  {
    id: serial("id").primaryKey(),
    code: text("code").notNull().unique(),
    /**
     * RESTRICT, not cascade (Phase 10, 10.2): orders are financial records.
     * Removing a restaurant may only remove its orders through an explicit
     * DELETE â€” `deleteRestaurantById` does exactly that, in the same
     * transaction that clears the payment/delivery journals via their
     * cascades â€” so a stray or half-implemented delete path fails loudly
     * instead of silently destroying revenue history. (ON UPDATE stays NO
     * ACTION throughout this schema: every FK target is an immutable serial,
     * there is nothing a cascade-on-update could ever move.)
     */
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    restaurantName: text("restaurant_name").notNull(),
    restaurantSlug: text("restaurant_slug").notNull(),
    items: jsonb("items").notNull().$type<OrderItemSnapshot[]>(),
    addressLabel: text("address_label").notNull().default("Home"),
    addressText: text("address_text").notNull(),
    customerName: text("customer_name").notNull(),
    phone: text("phone").notNull(),
    paymentMethod: text("payment_method").notNull().default("upi"),
    /**
     * Marketplace payment lifecycle, separate from `integrationStatus`:
     * UNPAID â†’ PAYMENT_PENDING â†’ PAID | FAILED, then REFUND_PENDING â†’
     * PARTIALLY_REFUNDED | REFUNDED on refunds, PAYMENT_CANCELLED for a
     * cancelled-but-unpaid order. Orders in the kitchen can hold PAID while
     * `integrationStatus` is PREPARING/READY (payment state is orthogonal to
     * order state). Source of truth is the linked marketplace_payments row.
     */
    paymentStatus: text("payment_status").notNull().default("UNPAID"),
    instructions: text("instructions").notNull().default(""),
    riderName: text("rider_name").notNull().default("Arjun Mehta"),
    subtotalCents: integer("subtotal_cents").notNull(),
    deliveryFeeCents: integer("delivery_fee_cents").notNull(),
    platformFeeCents: integer("platform_fee_cents").notNull(),
    discountCents: integer("discount_cents").notNull().default(0),
    totalCents: integer("total_cents").notNull(),
    /**
     * Canonical merchant-offer code applied at checkout, when one was used.
     * Stamped from the server-evaluated promotion â€” never from a client-supplied
     * discount â€” so usage limits and the Merchant App's redemptions count come
     * from real orders. NULL for the legacy restaurant offer or no discount.
     */
    offerCode: text("offer_code"),
    /**
     * Client-supplied idempotency key: the first order carrying a given key
     * wins; retries return the same order instead of creating a duplicate.
     */
    clientRequestId: text("client_request_id").unique(),
    /**
     * Stable external order id sent to the POS bridge (`mkt_ord_<id>`). Only
     * set once the order is eligible for POS delivery; NULL for demo/legacy
     * orders that never ship to the POS.
     */
    externalOrderId: text("external_order_id"),
    /**
     * The POS order id echoed back on successful delivery (marketplace_order_ingest).
     * bigint, not integer: the POS declares epoch-ms as its id convention, which
     * overflows int4. `mode: "number"` keeps the driver's JS-number mapping so the
     * equality checks in pos-delivery.ts stay exact.
     */
    posOrderId: bigint("pos_order_id", { mode: "number" }),
    /**
     * Was this order admitted while the restaurant had an ACTIVE POS
     * integration? Stamped at creation rather than re-derived, because the
     * tracking view must keep showing the lifecycle the order was actually
     * admitted into even if the integration is disabled mid-flight.
     *
     * FALSE is the honest answer for a seeded/demo restaurant, which restores
     * the elapsed-time demo timeline the tracking view was written for.
     * Deriving this from `external_order_id` does NOT work: that column is
     * stamped on every order unconditionally, so it is true for all of them.
     */
    posConnected: boolean("pos_connected").notNull().default(false),
    /** Snapshot of the delivery journal row: PENDING â†’ DELIVERED | FAILED. */
    posDeliveryStatus: text("pos_delivery_status").notNull().default("PENDING"),
    /**
     * POS branch/outlet claim for this order (Phase 7). The client's optional
     * `outletId` at checkout is validated against the integration record; the
     * authoritative branch_id/outlet_id are persisted once the POS bridge
     * acknowledges ingestion. NULL for legacy single-branch integrations.
     */
    outletId: text("outlet_id"),
    branchId: text("branch_id"),
    /**
     * Real POS lifecycle status (PLACED â†’ PREPARING â†’ READY â†’ COMPLETED, or
     * CANCELLED/REJECTED terminal). `tracking-view` renders this instead of the
     * elapsed-time demo timeline for POS-connected orders.
     */
    integrationStatus: text("integration_status").notNull().default("PLACED"),
    /** When `integrationStatus` last transitioned (status webhooks). */
    statusUpdatedAt: timestamp("status_updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * sha256 hex of the 128-bit random tracking token (Phase 6). The token is
     * the bearer credential behind `/order/<tracking-token>`; only its hash is
     * stored, so a database leak does not hand out working tracking URLs. NULL
     * for legacy rows until the backfill migration stamps them.
     */
    trackingTokenHash: text("tracking_token_hash"),
    /**
     * SHA-256 of the browser-generated anonymous inbox token. The raw token never
     * leaves the browser; this hash is the only server-side link between a device
     * and its order notifications. NULL for orders created without an inbox hash.
     */
    customerInboxHash: text("customer_inbox_hash"),
    /** Separate Marketplace â†” Merchant App lifecycle; never reuse POS integrationStatus. */
    merchantManaged: boolean("merchant_managed").notNull().default(false),
    merchantStatus: text("merchant_status").notNull().default("PLACED"),
    merchantStatusUpdatedAt: timestamp("merchant_status_updated_at", { withTimezone: true }).notNull().defaultNow(),
    merchantPrepMinutes: integer("merchant_prep_minutes"),
    /** Customer-selected gratuity in integer paise, added once to the captured total. */
    tipCents: integer("tip_cents").notNull().default(0),
    /** Optional future fulfilment slot. Checkout validates the horizon and hours. */
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    merchantRejectionReason: text("merchant_rejection_reason").notNull().default(""),
    merchantFulfilment: text("merchant_fulfilment").notNull().default("delivery"),
    /**
     * Explicit/proven link to an authenticated account (nullable, additive).
     * Guest and token/session ownership remain valid; orders stay financial
     * records if the account is later removed.
     */
    customerAccountId: integer("customer_account_id").references(() => customerAccounts.id, {
      onDelete: "set null",
    }),
    /**
     * Customer rating for a delivered order (1â€“5). One immutable review per
     * order: the first write wins, and the Merchant App may add a single public
     * reply. Stored on the order itself so the order token is also the review
     * capability and there is a second table to keep in sync.
     */
    rating: integer("rating"),
    review: text("review").notNull().default(""),
    feedbackAt: timestamp("feedback_at", { withTimezone: true }),
    merchantResponse: text("merchant_response").notNull().default(""),
    merchantRespondedAt: timestamp("merchant_responded_at", { withTimezone: true }),
    /** Ids of tenant-scoped uploaded review photos, in display order. */
    reviewPhotoIds: integer("review_photo_ids")
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    customerEmail: text("customer_email"),
    /** True only when the signed-in account opted into email order updates. */
    emailUpdatesOptIn: boolean("email_updates_opt_in").notNull().default(false),
    deliveryBookingReference: text("delivery_booking_reference"),
    deliveryRecordedAt: timestamp("delivery_recorded_at", { withTimezone: true }),
    deliveryPickupConfirmedAt: timestamp("delivery_pickup_confirmed_at", { withTimezone: true }),
    deliveryDeliveredAt: timestamp("delivery_delivered_at", { withTimezone: true }),
    deliveryOtp: text("delivery_otp"),
    deliveryOtpExpiresAt: timestamp("delivery_otp_expires_at", { withTimezone: true }),
    /**
     * Referral attribution only. The FK to `referral_invites` is declared in the
     * migration so the orders table can stay independent of the referral tables.
     * Never a discount by itself: rewards are issued only after completion.
     */
    deliveryLatitude: doublePrecision("delivery_latitude"),
    deliveryLongitude: doublePrecision("delivery_longitude"),
    loyaltyPointsSpent: integer("loyalty_points_spent").notNull().default(0),
    /** Paise discounted by those points, applied after the offer and before fees. */
    loyaltyDiscountCents: integer("loyalty_discount_cents").notNull().default(0),
    /** Points credited after verified completion; zero until the order completes. */
    loyaltyPointsEarned: integer("loyalty_points_earned").notNull().default(0),
    /**
     * Client-supplied idempotency key: the first order carrying a given key
     * wins; retries return the same order instead of creating a duplicate.
     */
    referralInviteId: uuid("referral_invite_id"),
    /** Separate Marketplace â†” Merchant App lifecycle; never reuse POS integrationStatus. */
    riderManaged: boolean("rider_managed").notNull().default(false),
    riderDeliveryTaskId: text("rider_delivery_task_id"),
    riderManagedAt: timestamp("rider_managed_at", { withTimezone: true }),
    // GST fields (Phase 11)
    taxableValueCents: integer("taxable_value_cents").notNull().default(0),
    cgstCents: integer("cgst_cents").notNull().default(0),
    sgstCents: integer("sgst_cents").notNull().default(0),
    igstCents: integer("igst_cents").notNull().default(0),
    totalGstCents: integer("total_gst_cents").notNull().default(0),
    gstRateBps: integer("gst_rate_bps").notNull().default(500),
    placeOfSupplyState: text("place_of_supply_state"),
    restaurantGstin: text("restaurant_gstin"),
    hsnSacCode: text("hsn_sac_code").notNull().default("996331"),
  },
  (t) => [
    index("orders_restaurant_referral_idx").on(t.restaurantId, t.referralInviteId),
    index("orders_phone_idx").on(t.phone),
    // Phase 10 (10.3): restaurant-scoped recency. The composite's leading
    // column serves plain "orders for this restaurant" lookups (the FK
    // included) and its suffix serves `listIntegrationOrders'`
    // ORDER BY created_at DESC â€” a separate plain (restaurant_id) index
    // would only duplicate the prefix.
    index("orders_restaurant_created_idx").on(t.restaurantId, t.createdAt),
    // Phase 10 (10.3): cross-restaurant recency/time-range scans, which the
    // composite cannot serve because created_at is not its leading column.
    index("orders_created_at_idx").on(t.createdAt),
    // Redemption counts for merchant offers are always restaurant-scoped. The
    // composite's leading column also serves plain restaurant lookups, and its
    // suffix serves the per-code COUNT at offer validation time.
    index("orders_restaurant_offer_code_idx").on(t.restaurantId, t.offerCode),
    // Merchant feedback inbox and the 30-day feedback summary are both scoped
    // to one restaurant and ordered/filtered by feedback_at.
    index("orders_restaurant_feedback_idx").on(t.restaurantId, t.feedbackAt),
    index("orders_restaurant_merchant_status_created_idx").on(t.restaurantId, t.merchantStatus, t.createdAt),
    // Explicit/proven account-linked history.
    index("orders_customer_account_id_idx").on(t.customerAccountId),
    uniqueIndex("orders_external_order_id_unique").on(t.externalOrderId),
    uniqueIndex("orders_rider_delivery_task_id_unique").on(t.riderDeliveryTaskId).where(sql`${t.riderDeliveryTaskId} IS NOT NULL`),
    uniqueIndex("orders_tracking_token_hash_unique").on(t.trackingTokenHash),
  ],
);

/** Durable retry queue for Rider delivery-task creation after merchant acceptance. */
export const riderDeliveryOutbox = pgTable(
  "rider_delivery_outbox",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    eventId: text("event_id").notNull().unique(),
    status: text("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("rider_delivery_outbox_attempts_nonnegative", sql`${t.attempts} >= 0`),
    uniqueIndex("rider_delivery_outbox_order_unique").on(t.orderId),
    index("rider_delivery_outbox_status_attempt_idx").on(t.status, t.nextAttemptAt),
  ],
);

export const customerEmailNotifications = pgTable(
  "customer_email_notifications",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    /** Stable per-order/state key so replayed webhooks cannot send twice. */
    dedupeKey: text("dedupe_key").notNull(),
    /** SHA-256 of the normalized email, never the address itself. */
    recipientHash: text("recipient_hash").notNull(),
    providerMessageId: text("provider_message_id"),
    status: text("status").notNull().default("sent"),
    /** Coarse non-secret failure class for ops; never provider error text. */
    errorClass: text("error_class"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("customer_email_notifications_order_dedupe_unique").on(t.orderId, t.dedupeKey),
    index("customer_email_notifications_order_id_idx").on(t.orderId),
  ],
);

export type CustomerEmailNotificationRow = typeof customerEmailNotifications.$inferSelect;

/**
 * Uploaded images live as private database bytes and are served through
 * `/api/media/[id]`. IDs are the only public handle, and every row carries its
 * restaurant so a route can refuse cross-tenant attachment.
 */
export const mediaAssets = pgTable(
  "media_assets",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    orderId: integer("order_id").references(() => orders.id, { onDelete: "cascade" }),
    /** `menu` rows are public once stored; `review` rows become public with the review. */
    kind: text("kind").notNull(),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    dataBase64: text("data_base64").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("media_assets_restaurant_kind_idx").on(t.restaurantId, t.kind),
    index("media_assets_order_idx").on(t.orderId),
  ],
);

export type MediaAssetRow = typeof mediaAssets.$inferSelect;

/**
 * Device-scoped customer notification inbox. No customer identity, contact
 * details or account id is stored here: the only capability is the SHA-256 hash
 * of a random browser token, and each row is deduped per order + state change.
 */
export const customerNotifications = pgTable(
  "customer_notifications",
  {
    id: serial("id").primaryKey(),
    /** Orders are financial records: deleting one requires an explicit cascade. */
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "restrict" }),
    /** SHA-256 of the browser's random inbox token, never the raw token. */
    inboxHash: text("inbox_hash").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** Stable key so replayed webhooks/status writes cannot duplicate a message. */
    dedupeKey: text("dedupe_key").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("customer_notifications_inbox_dedupe_unique").on(t.inboxHash, t.dedupeKey),
    index("customer_notifications_inbox_created_idx").on(t.inboxHash, t.createdAt),
  ],
);

/**
 * Delivery journal â€” the durable at-least-once record of every Marketplace
 * order that must reach the POS order bridge (`POST /integrations/marketplace/
 * orders`). Enqueued synchronously at checkout, drained on a retry worker:
 *   PENDING  â†’ currently owed; drain attempts it (backoff Ã—4, max 5 attempts)
 *   DELIVERED â†’ POS acknowledged (`pos_order_id` filled; a replay of the same
 *              external id returns the same POS order â€” POS-side idempotency).
 *   FAILED   â†’ terminal outcome that must NOT be retried (e.g. 401/403/422
 *              unmapped items, or all retry attempts exhausted).
 */
export const posOrderDeliveries = pgTable(
  "marketplace_pos_order_deliveries",
  {
    id: serial("id").primaryKey(),
    marketplaceOrderId: integer("marketplace_order_id").notNull(),
    externalOrderId: text("external_order_id").notNull(),
    restaurantId: integer("restaurant_id").notNull(),
    // bigint: POS order ids may be epoch-ms, which overflows int4.
    posOrderId: bigint("pos_order_id", { mode: "number" }),
    status: text("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("pos_deliveries_status_attempt_idx").on(t.status, t.nextAttemptAt),
    uniqueIndex("pos_order_deliveries_marketplace_order_id_unique").on(t.marketplaceOrderId),
    uniqueIndex("pos_order_deliveries_external_order_id_unique").on(t.externalOrderId),
    // Short FK names â€” auto-generated ones exceed Postgres's 63-char limit and
    // churn on every push (see menu_item_mod_groups_mod_group_fk note).
    foreignKey({
      name: "pos_deliveries_marketplace_order_fk",
      columns: [t.marketplaceOrderId],
      foreignColumns: [orders.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "pos_deliveries_restaurant_fk",
      columns: [t.restaurantId],
      foreignColumns: [restaurants.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Marketplace payment journal (Phase 6). Each marketplace order has at most one
 * live payment recorded per provider; `payment_reference` (PAY-â€¦) is the
 * Marketplace-owned idempotency key and `provider_payment_id` is the provider
 * (e.g. Razorpay pay_â€¦) id. UNIQUE(provider, provider_payment_id) means a
 * provider's duplicate capture event can never mint a second payment row.
 * `amount_cents` is the exact integer-paise value verified against
 * orders.total_cents; `amount` mirrors it in rupees for POS parity.
 */
export const marketplacePayments = pgTable(
  "marketplace_payments",
  {
    id: serial("id").primaryKey(),
    paymentReference: text("payment_reference").notNull().unique(),
    marketplaceOrderId: integer("marketplace_order_id").notNull(),
    externalOrderId: text("external_order_id").notNull(),
    restaurantId: integer("restaurant_id").notNull(),
    provider: text("provider").notNull().default("razorpay"),
    /** Provider payment id (e.g. pay_â€¦) â€” NULL until the first provider event. */
    providerPaymentId: text("provider_payment_id"),
    /**
     * Provider order/session id (e.g. order_â€¦) allocated at checkout. The
     * capture webhook resolves the local payment through this binding BEFORE the
     * provider payment id is ever known â€” Razorpay's payment entity carries its
     * order_id, so first-sight capture links pay_â€¦ to the recorded order.
     */
    providerOrderId: text("provider_order_id"),
    /** Exact order total in paise (verified against orders.total_cents). */
    amountCents: integer("amount_cents").notNull().default(0),
    /** Rupee mirror of amountCents (POS parity: the POS books rupees). */
    amount: real("amount").notNull().default(0),
    currency: text("currency").notNull().default("INR"),
    status: text("status").notNull().default("PAYMENT_PENDING"),
    /**
     * Phase 9 â€” did a signature this server verified with a provider secret
     * back the status now on this row? True only once a webhook HMAC or a
     * checkout signature check passed; the local `dev` stand-in and the
     * initial PAYMENT_PENDING record both leave it false, so "who told us this
     * money moved" is answerable from the row itself.
     */
    signatureVerified: boolean("signature_verified").notNull().default(false),
    method: text("method"),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    refundedAmountCents: integer("refunded_amount_cents").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketplace_payments_provider_payment_idx").on(t.provider, t.providerPaymentId),
    uniqueIndex("marketplace_payments_provider_order_idx").on(t.provider, t.providerOrderId),
    index("marketplace_payments_order_idx").on(t.marketplaceOrderId),
    index("marketplace_payments_restaurant_idx").on(t.restaurantId),
    index("marketplace_payments_status_idx").on(t.status),
    foreignKey({
      name: "marketplace_payments_order_fk",
      columns: [t.marketplaceOrderId],
      foreignColumns: [orders.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "marketplace_payments_restaurant_fk",
      columns: [t.restaurantId],
      foreignColumns: [restaurants.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Idempotent provider-webhook ledger (Phase 6). Every payment event from the
 * provider carries a stable `event_id`; the first insert wins and replays are
 * acknowledged with 200 without re-applying any state transition
 * (ON CONFLICT(event_id) DO NOTHING at write time). `payload_hash` lets the
 * reconciliation job prove the recorded payload matches what ran.
 */
export const marketplacePaymentEvents = pgTable(
  "marketplace_payment_events",
  {
    id: serial("id").primaryKey(),
    eventId: text("event_id").notNull(),
    provider: text("provider").notNull().default("razorpay"),
    eventType: text("event_type").notNull(),
    paymentReference: text("payment_reference"),
    payloadHash: text("payload_hash"),
    status: text("status").notNull().default("PROCESSED"),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketplace_payment_events_event_id_unique").on(t.eventId),
    index("marketplace_payment_events_payment_idx").on(t.paymentReference),
    foreignKey({
      name: "payment_events_restaurant_fk",
      columns: [t.paymentReference],
      foreignColumns: [marketplacePayments.paymentReference],
    }).onDelete("set null"),
  ],
);

/**
 * At-least-once delivery journal for Marketplace â†’ POS payment webhook pushes
 * (Phase 6). Mirrors the order-delivery journal: PENDING is drained with
 * backoff until DELIVERED (POS acknowledged, idempotently) or terminal
 * FAILED. `event_id` is the deterministic bridge event id
 * (PAY-â€¦:payment.captured) â€” the same value on every retry, so POS-side
 * webhook_events dedup makes racing/replayed sends safe.
 */
export const marketplacePosPaymentDeliveries = pgTable(
  "marketplace_pos_payment_deliveries",
  {
    id: serial("id").primaryKey(),
    marketplacePaymentId: integer("marketplace_payment_id").notNull(),
    externalOrderId: text("external_order_id").notNull(),
    restaurantId: integer("restaurant_id").notNull(),
    eventType: text("event_type").notNull(),
    eventId: text("event_id").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pos_payment_deliveries_event_id_unique").on(t.eventId),
    index("pos_payment_deliveries_status_attempt_idx").on(t.status, t.nextAttemptAt),
    index("pos_payment_deliveries_payment_idx").on(t.marketplacePaymentId),
    foreignKey({
      name: "pos_payment_deliveries_payment_fk",
      columns: [t.marketplacePaymentId],
      foreignColumns: [marketplacePayments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "pos_payment_deliveries_restaurant_fk",
      columns: [t.restaurantId],
      foreignColumns: [restaurants.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Deduplication ledger for POS order-status webhooks. Every event carries a
 * stable `event_id`; the first row for an event_id wins and its status
 * transition is applied exactly once (duplicate replays echo 200, no re-write).
 * `payload_hash` lets the webhook handler detect a replay whose payload differs
 * from the one that already ran (event_id replay â†’ `replay_conflict`).
 */
export const marketplaceOrderEvents = pgTable(
  "marketplace_order_events",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull(),
    eventId: text("event_id").notNull(),
    externalOrderId: text("external_order_id").notNull(),
    // bigint: POS order ids may be epoch-ms, which overflows int4.
    posOrderId: bigint("pos_order_id", { mode: "number" }),
    status: text("status").notNull(),
    payloadHash: text("payload_hash"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("marketplace_order_events_restaurant_idx").on(t.restaurantId),
    uniqueIndex("marketplace_order_events_event_id_unique").on(t.eventId),
    foreignKey({
      name: "order_events_restaurant_fk",
      columns: [t.restaurantId],
      foreignColumns: [restaurants.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Modifier group (e.g. "Extra toppings"). POS is authority on min/max selection
 * bounds and availability; the Marketplace copies these to keep checkout bill
 * validation deterministic without a reverse call.
 */
export const deliveryNetworkEvents = pgTable(
  "delivery_network_events",
  {
    id: serial("id").primaryKey(),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    eventVersion: integer("event_version").notNull().default(1),
    marketplaceOrderId: integer("marketplace_order_id"),
    marketplaceOrderCode: text("marketplace_order_code"),
    deliveryTaskId: text("delivery_task_id"),
    payloadHash: text("payload_hash").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("RECEIVED"),
    errorCode: text("error_code"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("delivery_network_events_event_id_unique").on(t.eventId),
    index("delivery_network_events_order_received_idx").on(t.marketplaceOrderId, t.receivedAt),
    index("delivery_network_events_status_received_idx").on(t.status, t.receivedAt),
  ],
);
export const codCashCollections = pgTable(
  "cod_cash_collections",
  {
    id: serial("id").primaryKey(),
    marketplaceOrderId: integer("marketplace_order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    deliveryNetworkEventId: integer("delivery_network_event_id").notNull().references(() => deliveryNetworkEvents.id, { onDelete: "restrict" }),
    deliveryTaskId: text("delivery_task_id").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    verificationMethod: text("verification_method").notNull().default("SIGNED_DELIVERY_EVENT"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cod_cash_collections_order_unique").on(t.marketplaceOrderId),
    uniqueIndex("cod_cash_collections_event_unique").on(t.deliveryNetworkEventId),
    uniqueIndex("cod_cash_collections_task_unique").on(t.deliveryTaskId),
    index("cod_cash_collections_restaurant_collected_idx").on(t.restaurantId, t.collectedAt),
    check("cod_cash_collections_amount_positive", sql`${t.amountPaise} > 0`),
  ],
);
export const codCashHandovers = pgTable(
  "cod_cash_handovers",
  {
    id: serial("id").primaryKey(),
    marketplaceOrderId: integer("marketplace_order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    deliveryTaskId: text("delivery_task_id").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    recipientType: text("recipient_type").notNull(),
    status: text("status").notNull().default("PENDING"),
    receivedBy: text("received_by").notNull(),
    receiptReference: text("receipt_reference"),
    notes: text("notes"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cod_cash_handovers_order_unique").on(t.marketplaceOrderId),
    index("cod_cash_handovers_restaurant_status_idx").on(t.restaurantId, t.status, t.confirmedAt),
    index("cod_cash_handovers_task_idx").on(t.deliveryTaskId),
    check("cod_cash_handovers_amount_positive", sql`${t.amountPaise} > 0`),
  ],
);
export type CodCashHandoverRow = typeof codCashHandovers.$inferSelect;
export const modifierGroups = pgTable(
  "modifier_groups",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    /** Stable key supplied by the paired Merchant App for full-menu replacement. */
    externalId: text("external_id"),
    posGroupId: bigint("pos_group_id", { mode: "number" }).notNull(),
    name: text("name").notNull(),
    minSelect: integer("min_select").notNull().default(0),
    maxSelect: integer("max_select").notNull().default(1),
    isActive: boolean("is_active").notNull().default(true),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("modifier_groups_restaurant_pos_idx").on(t.restaurantId, t.posGroupId),
    uniqueIndex("modifier_groups_restaurant_external_id_idx").on(t.restaurantId, t.externalId),
  ],
);

/**
 * One selectable modifier option inside a group (e.g. "Paneer â†’ +â‚¹60").
 * `posGroupId` mirrors the parent group's POS id; `priceCents` is the POS
 * increment in paise. `available` false = sold out at the POS.
 */
export const modifierOptions = pgTable(
  "modifier_options",
  {
    id: serial("id").primaryKey(),
    groupId: integer("group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    /** Stable key supplied by the paired Merchant App for full-menu replacement. */
    externalId: text("external_id"),
    posGroupId: bigint("pos_group_id", { mode: "number" }).notNull(),
    posOptionId: bigint("pos_option_id", { mode: "number" }).notNull(),
    name: text("name").notNull(),
    priceCents: integer("price_cents").notNull().default(0),
    isVeg: boolean("is_veg").notNull().default(true),
    available: boolean("available").notNull().default(true),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("modifier_options_group_pos_idx").on(t.groupId, t.posOptionId),
    uniqueIndex("modifier_options_group_external_id_idx").on(t.groupId, t.externalId),
    index("modifier_options_restaurant_idx").on(t.restaurantId),
  ],
);

/** Bridge: which modifier groups apply to a given menu item. */
export const menuItemModifierGroups = pgTable(
  "menu_item_modifier_groups",
  {
    id: serial("id").primaryKey(),
    menuItemId: integer("menu_item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    modifierGroupId: integer("modifier_group_id").notNull(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("menu_item_mod_groups_item_group_idx").on(t.menuItemId, t.modifierGroupId),
    index("menu_item_mod_groups_restaurant_idx").on(t.restaurantId),
    // Explicit short name: drizzle's auto-generated FK name exceeds Postgres's
    // 63-char limit and Postgres truncates it, which makes every `db:push`
    // drop/re-add the constraint forever. A stable â‰¤63-char name ends the churn.
    foreignKey({
      name: "menu_item_mod_groups_mod_group_fk",
      columns: [t.modifierGroupId],
      foreignColumns: [modifierGroups.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Idempotent menu-webhook ledger. Every inbound event carries a POS `event_id`;
 * the first row for that event_id wins and its minted ids are the canonical
 * ones returned on EVERY retry (Step: dedupe â†’ original ids, never re-mint).
 * Also the source of truth for the `menu_version` echo the POS acks back.
 */
export type MenuWebhookEntity =
  | "category"
  | "item"
  | "modifier_group"
  | "modifier"
  | "sync";

export type MenuWebhookAction =
  | "menu.sync"
  | "item.created"
  | "item.updated"
  | "item.deleted"
  | "category.created"
  | "category.updated"
  | "category.deleted"
  | "modifier_group.created"
  | "modifier_group.updated"
  | "modifier_group.deleted"
  | "modifier.created"
  | "modifier.updated"
  | "modifier.deleted";

/**
 * Minted-id echoes the POS captures from a `menu.sync` response.
 *
 * Each entry carries the id under TWO keys and both must always be populated:
 * `id` is the Marketplace's own numeric id (what the `menu_item_id`-style single
 * entity responses use), while `marketplace_*_id` is the entity-scoped name the
 * POS reads in `persistAssignmentsFromResponse`
 * (Backend/integrations/marketplace/menu.js). Emitting only `id` left the POS
 * writing the literal string "undefined" into its mapping tables â€” and because
 * `marketplace_category_mappings` is unique on
 * (restaurant_id, marketplace_category_id), the FIRST category won that unique
 * key and every later one failed its insert. A 6-category sync produced 1 usable
 * category mapping and 1 of 3 modifier mappings. Always emit both.
 */
export type MenuMappings = {
  categories?: CategoryMappingEcho[];
  items?: ItemMappingEcho[];
  modifier_groups?: ModifierGroupMappingEcho[];
  modifiers?: ModifierMappingEcho[];
};

export const menuWebhookEvents = pgTable(
  "menu_webhook_events",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    entityType: text("entity_type").notNull(),
    /** Minted id(s) returned for this event_id on every replay. */
    mappings: jsonb("mappings").$type<MenuMappings>(),
    /** The single-entity minted id (item/category/modifier_group/modifier). */
    mintedEntityId: integer("minted_entity_id"),
    /** Echoed menu_version the POS acks; unchanged on deduped replays. */
    menuVersion: integer("menu_version").notNull().default(1),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("menu_webhook_events_event_id_unique").on(t.eventId),
    index("menu_webhook_events_restaurant_idx").on(t.restaurantId),
  ],
);

/** Successful merchant-facing order state transitions, separate from POS webhooks/audit events. */
export const merchantOrderEvents = pgTable(
  "merchant_order_events",
  {
    id: serial("id").primaryKey(),
    orderId: integer("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
    fromStatus: text("from_status").notNull(),
    toStatus: text("to_status").notNull(),
    reason: text("reason").notNull().default(""),
    action: text("action"),
    idempotencyKey: text("idempotency_key"),
    reference: text("reference"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_order_events_order_idx").on(t.orderId),
    index("merchant_order_events_restaurant_idx").on(t.restaurantId),
    uniqueIndex("merchant_order_events_restaurant_idem_idx").on(t.restaurantId, t.orderId, t.idempotencyKey),
  ],
);

/** Short-lived one-time codes generated by the signed-in Marketplace partner to pair a Merchant App. */
export const merchantLinkCodes = pgTable(
  "merchant_app_link_codes",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("merchant_app_link_codes_restaurant_idx").on(t.restaurantId)],
);

/** A restaurant may be linked to one Merchant App business, with a separate revocable bearer token. */
export const merchantAppLinks = pgTable(
  "merchant_app_links",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().unique().references(() => restaurants.id, { onDelete: "cascade" }),
    businessId: text("business_id").notNull().unique(),
    accessTokenHash: text("access_token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [index("merchant_app_links_restaurant_idx").on(t.restaurantId)],
);

/**
 * Payout destination owned by Marketplace for a paired listing. The Merchant App
 * forwards UPI/bank details here and only ever stores the masked label itself;
 * the real destination is sealed at rest. One row per restaurant, no KYC state.
 */
export const merchantPayoutAccounts = pgTable(
  "merchant_payout_accounts",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().unique().references(() => restaurants.id, { onDelete: "cascade" }),
    method: text("method").notNull(),
    encryptedDestination: text("encrypted_destination").notNull(),
    maskedLabel: text("masked_label").notNull(),
    reference: text("reference"),
    status: text("status").notNull().default("configured"),
    // Phase C2: RazorpayX beneficiary linkage (additive). Fingerprints are HMAC digests only; raw destination stays encrypted.
    destinationFingerprint: text("destination_fingerprint"),
    destinationFingerprintKeyVersion: integer("destination_fingerprint_key_version"),
    destinationVersion: integer("destination_version").notNull().default(1),
    bankPayoutMode: text("bank_payout_mode"),
    providerLinkStatus: text("provider_link_status").notNull().default("not_linked"),
    providerContactId: text("provider_contact_id"),
    providerFundAccountId: text("provider_fund_account_id"),
    providerLinkErrorCode: text("provider_link_error_code"),
    providerLinkUpdatedAt: timestamp("provider_link_updated_at", { withTimezone: true }),
    // Phase C2: RazorpayX beneficiary linkage (additive). Fingerprints are HMAC digests only; raw destination stays encrypted.
    contactReferenceId: text("contact_reference_id"),
    encryptedDestinationKeyVersion: integer("encrypted_destination_key_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_payout_accounts_restaurant_idx").on(t.restaurantId),
    unique("mpx_accounts_restaurant_id_id_unique").on(t.restaurantId, t.id),
    index("merchant_payout_accounts_provider_link_status_idx").on(t.providerLinkStatus, t.updatedAt),
    check("merchant_payout_accounts_destination_version_check", sql`${t.destinationVersion} >= 1`),
    check("merchant_payout_accounts_bank_payout_mode_check", sql`${t.bankPayoutMode} IS NULL OR ${t.bankPayoutMode} IN ('IMPS', 'NEFT', 'RTGS')`),
    check("merchant_payout_accounts_provider_link_status_check", sql`${t.providerLinkStatus} IN ('not_linked', 'pending', 'linked', 'invalid', 'reconciliation_required')`),
    check("merchant_payout_accounts_contact_reference_format_check", sql`${t.contactReferenceId} IS NULL OR ${t.contactReferenceId} ~ '^svrxr_[0-9a-z]+$'`),
    check("merchant_payout_accounts_contact_reference_len_check", sql`char_length(${t.contactReferenceId}) <= 40`),
    check("merchant_payout_accounts_encrypted_destination_key_version_check", sql`${t.encryptedDestinationKeyVersion} IS NULL OR ${t.encryptedDestinationKeyVersion} >= 1`),
  ],
);

/**
 * Phase C2: durable contact reservation before any provider HTTP call.
 * Persists the exact intended request and local request identity before provider contact creation.
 */
export const merchantPayoutRazorpayxContactReservations = pgTable(
  "merchant_payout_razorpayx_contact_reservations",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    payoutAccountId: integer("payout_account_id").notNull().references(() => merchantPayoutAccounts.id, { onDelete: "restrict" }),
    provider: text("provider").notNull().default("razorpayx"),
    localRequestId: text("local_request_id").notNull(),
    requestBodyHash: text("request_body_hash").notNull(),
    contactIdentityHash: text("contact_identity_hash"),
    contactIdentityHashKeyVersion: integer("contact_identity_hash_key_version"),
    providerContactId: text("provider_contact_id"),
    providerContactReference: text("provider_contact_reference"),
    status: text("status").notNull().default("pending"),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    boundAt: timestamp("bound_at", { withTimezone: true }),
    reconciliationRequiredAt: timestamp("reconciliation_required_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    resolutionEvidence: text("resolution_evidence"),
  },
  (t) => [
    unique("mpx_contact_reservations_restaurant_id_id_uq").on(t.restaurantId, t.id),
    uniqueIndex("merchant_payout_razorpayx_contact_reservations_local_request_unique").on(t.provider, t.localRequestId),
    uniqueIndex("merchant_payout_razorpayx_contact_reservations_active_unique").on(t.provider, t.restaurantId).where(sql`${t.status} IN ('pending', 'reconciliation_required')`),
    index("merchant_payout_razorpayx_contact_reservations_restaurant_status_idx").on(t.restaurantId, t.provider, t.status),
    check("merchant_payout_razorpayx_contact_reservations_provider_check", sql`${t.provider} = 'razorpayx'`),
    check("merchant_payout_razorpayx_contact_reservations_status_check", sql`${t.status} IN ('pending', 'bound', 'failed', 'reconciliation_required')`),
    check("merchant_payout_razorpayx_contact_reservations_contact_identity_hash_key_version_check", sql`${t.contactIdentityHashKeyVersion} IS NULL OR ${t.contactIdentityHashKeyVersion} >= 1`),
    foreignKey({
      name: "mpx_contact_reservations_payout_account_restaurant_fk",
      columns: [t.restaurantId, t.payoutAccountId],
      foreignColumns: [merchantPayoutAccounts.restaurantId, merchantPayoutAccounts.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Phase C2: historical RazorpayX contact mappings (server-only usage in later phases).
 * Multiple rows per restaurant/provider allowed; at most one current row.
 * contact_reference_id is deterministic and key-rotation-independent: svrxr_<base36(restaurant_id)>.
 */
export const merchantPayoutRazorpayxContacts = pgTable(
  "merchant_payout_razorpayx_contacts",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    payoutAccountId: integer("payout_account_id").notNull().references(() => merchantPayoutAccounts.id, { onDelete: "restrict" }),
    provider: text("provider").notNull().default("razorpayx"),
    localRequestId: text("local_request_id").notNull(),
    contactReferenceId: text("contact_reference_id").notNull(),
    contactIdentityHash: text("contact_identity_hash"),
    contactIdentityHashKeyVersion: integer("contact_identity_hash_key_version"),
    contactId: text("contact_id"),
    reservationId: integer("reservation_id"),
    status: text("status").notNull().default("pending"),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    madeCurrentAt: timestamp("made_current_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (t) => [
    unique("mpx_contacts_restaurant_id_id_unique").on(t.restaurantId, t.id),
    uniqueIndex("merchant_payout_razorpayx_contacts_local_request_unique").on(t.provider, t.localRequestId),
    uniqueIndex("merchant_payout_razorpayx_contacts_contact_id_unique").on(t.provider, t.contactId).where(sql`${t.contactId} IS NOT NULL`),
    uniqueIndex("merchant_payout_razorpayx_contacts_current_unique").on(t.provider, t.restaurantId).where(sql`${t.status} = 'current'`),
    index("merchant_payout_razorpayx_contacts_restaurant_status_idx").on(t.restaurantId, t.provider, t.status),
    index("merchant_payout_razorpayx_contacts_payout_account_idx").on(t.payoutAccountId),
    check("merchant_payout_razorpayx_contacts_provider_check", sql`${t.provider} = 'razorpayx'`),
    check("merchant_payout_razorpayx_contacts_status_check", sql`${t.status} IN ('pending', 'current', 'superseded', 'failed', 'reconciliation_required')`),
    check("merchant_payout_razorpayx_contacts_contact_identity_hash_key_version_check", sql`${t.contactIdentityHashKeyVersion} IS NULL OR ${t.contactIdentityHashKeyVersion} >= 1`),
    check("merchant_payout_razorpayx_contacts_reference_len_check", sql`char_length(${t.contactReferenceId}) <= 40`),
    check("merchant_payout_razorpayx_contacts_reference_format_check", sql`${t.contactReferenceId} ~ '^svrxr_[0-9a-z]+$'`),
    check("merchant_payout_razorpayx_contacts_current_has_id_check", sql`${t.status} <> 'current' OR ${t.contactId} IS NOT NULL`),
    foreignKey({
      name: "mpx_contacts_payout_account_restaurant_fk",
      columns: [t.restaurantId, t.payoutAccountId],
      foreignColumns: [merchantPayoutAccounts.restaurantId, merchantPayoutAccounts.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "mpx_contacts_reservation_fk",
      columns: [t.restaurantId, t.reservationId],
      foreignColumns: [merchantPayoutRazorpayxContactReservations.restaurantId, merchantPayoutRazorpayxContactReservations.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Phase C2: append-only contact audit events.
 * Records state transitions and administrative actions on contact identity versions.
 * Not used as a beneficiary identity FK target.
 */
export const merchantPayoutRazorpayxContactAudit = pgTable(
  "merchant_payout_razorpayx_contact_audit",
  {
    id: serial("id").primaryKey(),
    contactId: integer("contact_id").notNull(),
    restaurantId: integer("restaurant_id").notNull(),
    previousStatus: text("previous_status"),
    newStatus: text("new_status").notNull(),
    changedBy: text("changed_by").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason"),
    previousValues: jsonb("previous_values").notNull().default('{}'),
    newValues: jsonb("new_values").notNull().default('{}'),
  },
  (t) => [
    index("merchant_payout_razorpayx_contact_audit_contact_idx").on(t.contactId, t.changedAt),
    index("merchant_payout_razorpayx_contact_audit_restaurant_idx").on(t.restaurantId, t.changedAt),
    check("merchant_payout_razorpayx_contact_audit_new_status_check", sql`${t.newStatus} IN ('pending', 'current', 'superseded', 'failed', 'reconciliation_required')`),
    foreignKey({
      name: "mpx_contact_audit_contact_restaurant_fk",
      columns: [t.restaurantId, t.contactId],
      foreignColumns: [merchantPayoutRazorpayxContacts.restaurantId, merchantPayoutRazorpayxContacts.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Phase C2: historical RazorpayX fund-account mappings.
 * Bound to exact contact mapping row + destination version/fingerprint.
 * Multiple rows may exist for same destination version when contact changes; only one current selection per restaurant/provider.
 */
export const merchantPayoutRazorpayxFundAccounts = pgTable(
  "merchant_payout_razorpayx_fund_accounts",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    payoutAccountId: integer("payout_account_id").notNull().references(() => merchantPayoutAccounts.id, { onDelete: "restrict" }),
    contactRowId: integer("contact_row_id").notNull().references(() => merchantPayoutRazorpayxContacts.id, { onDelete: "restrict" }),
    provider: text("provider").notNull().default("razorpayx"),
    providerContactId: text("provider_contact_id").notNull(),
    payoutAccountReference: text("payout_account_reference").notNull(),
    destinationVersion: integer("destination_version").notNull(),
    destinationFingerprint: text("destination_fingerprint").notNull(),
    destinationFingerprintKeyVersion: integer("destination_fingerprint_key_version").notNull(),
    accountType: text("account_type").notNull(),
    bankPayoutMode: text("bank_payout_mode"),
    fundAccountId: text("fund_account_id"),
    localRequestId: text("local_request_id").notNull(),
    encryptedDestination: text("encrypted_destination").notNull(),
    destinationEncryptionKeyVersion: integer("destination_encryption_key_version").notNull(),
    selectionStatus: text("selection_status").notNull().default("pending"),
    providerBindingStatus: text("provider_binding_status").notNull().default("unbound"),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    madeCurrentAt: timestamp("made_current_at", { withTimezone: true }),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
    boundAt: timestamp("bound_at", { withTimezone: true }),
  },
  (t) => [
    unique("mpx_fund_accounts_restaurant_id_id_contact_row_id_unique").on(t.restaurantId, t.id, t.contactRowId),
    uniqueIndex("mpx_fund_accounts_destination_contact_unique").on(t.provider, t.restaurantId, t.payoutAccountReference, t.destinationVersion, t.contactRowId),
    uniqueIndex("merchant_payout_razorpayx_fund_accounts_local_request_unique").on(t.provider, t.localRequestId),
    uniqueIndex("merchant_payout_razorpayx_fund_accounts_fund_account_id_unique").on(t.provider, t.fundAccountId).where(sql`${t.fundAccountId} IS NOT NULL`),
    uniqueIndex("merchant_payout_razorpayx_fund_accounts_current_unique").on(t.provider, t.restaurantId).where(sql`${t.selectionStatus} = 'current'`),
    uniqueIndex("mpx_fund_accounts_pending_current_dedupe_unique").on(t.provider, t.restaurantId, t.destinationFingerprint, t.accountType, t.contactRowId).where(sql`${t.selectionStatus} IN ('pending', 'current')`),
    index("merchant_payout_razorpayx_fund_accounts_restaurant_status_idx").on(t.restaurantId, t.provider, t.selectionStatus),
    index("mpx_fund_accounts_payout_account_version_idx").on(t.payoutAccountId, t.destinationVersion),
    index("merchant_payout_razorpayx_fund_accounts_contact_row_idx").on(t.contactRowId),
    check("merchant_payout_razorpayx_fund_accounts_provider_check", sql`${t.provider} = 'razorpayx'`),
    check("merchant_payout_razorpayx_fund_accounts_selection_status_check", sql`${t.selectionStatus} IN ('pending', 'current', 'replaced', 'failed', 'reconciliation_required')`),
    check("merchant_payout_razorpayx_fund_accounts_binding_status_check", sql`${t.providerBindingStatus} IN ('unbound', 'bound', 'provider_invalid', 'unknown')`),
    check("merchant_payout_razorpayx_fund_accounts_mode_consistency_check", sql`(${t.accountType} = 'bank_account' AND ${t.bankPayoutMode} IN ('IMPS', 'NEFT', 'RTGS')) OR (${t.accountType} = 'vpa' AND ${t.bankPayoutMode} IS NULL)`),
    check("mpx_fund_accounts_destination_version_check", sql`${t.destinationVersion} >= 1`),
    check("mpx_fund_accounts_destination_fingerprint_key_version_check", sql`${t.destinationFingerprintKeyVersion} >= 1`),
    check("mpx_fund_accounts_destination_encryption_key_version_check", sql`${t.destinationEncryptionKeyVersion} >= 1`),
    check("merchant_payout_razorpayx_fund_accounts_current_bound_check", sql`${t.selectionStatus} <> 'current' OR (${t.fundAccountId} IS NOT NULL AND ${t.providerBindingStatus} = 'bound' AND ${t.providerContactId} IS NOT NULL AND ${t.contactRowId} IS NOT NULL)`),
    foreignKey({
      name: "mpx_fund_accounts_payout_account_restaurant_fk",
      columns: [t.restaurantId, t.payoutAccountId],
      foreignColumns: [merchantPayoutAccounts.restaurantId, merchantPayoutAccounts.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "mpx_fund_accounts_contact_restaurant_fk",
      columns: [t.restaurantId, t.contactRowId],
      foreignColumns: [merchantPayoutRazorpayxContacts.restaurantId, merchantPayoutRazorpayxContacts.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Phase C2: durable fund-account reservation before any provider HTTP call.
 * Persists the exact intended request and local request identity before provider fund account creation.
 */
export const merchantPayoutRazorpayxFundAccountReservations = pgTable(
  "merchant_payout_razorpayx_fund_account_reservations",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    payoutAccountId: integer("payout_account_id").notNull().references(() => merchantPayoutAccounts.id, { onDelete: "restrict" }),
    contactRowId: integer("contact_row_id").notNull().references(() => merchantPayoutRazorpayxContacts.id, { onDelete: "restrict" }),
    provider: text("provider").notNull().default("razorpayx"),
    localRequestId: text("local_request_id").notNull(),
    requestBodyHash: text("request_body_hash").notNull(),
    providerContactId: text("provider_contact_id").notNull(),
    payoutAccountReference: text("payout_account_reference").notNull(),
    destinationVersion: integer("destination_version").notNull(),
    destinationFingerprint: text("destination_fingerprint").notNull(),
    destinationFingerprintKeyVersion: integer("destination_fingerprint_key_version").notNull(),
    accountType: text("account_type").notNull(),
    bankPayoutMode: text("bank_payout_mode"),
    encryptedDestination: text("encrypted_destination").notNull(),
    destinationEncryptionKeyVersion: integer("destination_encryption_key_version").notNull(),
    providerFundAccountId: text("provider_fund_account_id"),
    status: text("status").notNull().default("pending"),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    boundAt: timestamp("bound_at", { withTimezone: true }),
    reconciliationRequiredAt: timestamp("reconciliation_required_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    resolutionEvidence: text("resolution_evidence"),
  },
  (t) => [
    uniqueIndex("merchant_payout_razorpayx_fund_account_reservations_local_request_unique").on(t.provider, t.localRequestId),
    uniqueIndex("merchant_payout_razorpayx_fund_account_reservations_active_unique").on(t.provider, t.restaurantId, t.payoutAccountId).where(sql`${t.status} IN ('pending', 'reconciliation_required')`),
    index("merchant_payout_razorpayx_fund_account_reservations_restaurant_status_idx").on(t.restaurantId, t.provider, t.status),
    unique("mpx_fa_reservations_restaurant_id_id_uq").on(t.restaurantId, t.id),
    check("merchant_payout_razorpayx_fund_account_reservations_provider_check", sql`${t.provider} = 'razorpayx'`),
    check("merchant_payout_razorpayx_fund_account_reservations_status_check", sql`${t.status} IN ('pending', 'bound', 'failed', 'reconciliation_required')`),
    check("mpx_fund_account_reservations_destination_version_check", sql`${t.destinationVersion} >= 1`),
    check("mpx_fund_account_reservations_destination_fingerprint_key_version_check", sql`${t.destinationFingerprintKeyVersion} >= 1`),
    check("mpx_fund_account_reservations_destination_encryption_key_version_check", sql`${t.destinationEncryptionKeyVersion} >= 1`),
    check("merchant_payout_razorpayx_fund_account_reservations_mode_consistency_check", sql`(${t.accountType} = 'bank_account' AND ${t.bankPayoutMode} IN ('IMPS', 'NEFT', 'RTGS')) OR (${t.accountType} = 'vpa' AND ${t.bankPayoutMode} IS NULL)`),
    foreignKey({
      name: "mpx_fund_account_reservations_payout_account_restaurant_fk",
      columns: [t.restaurantId, t.payoutAccountId],
      foreignColumns: [merchantPayoutAccounts.restaurantId, merchantPayoutAccounts.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "mpx_fund_account_reservations_contact_restaurant_fk",
      columns: [t.restaurantId, t.contactRowId],
      foreignColumns: [merchantPayoutRazorpayxContacts.restaurantId, merchantPayoutRazorpayxContacts.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Owner-owned payout cadence for a paired listing. The cycle is policy only: it
 * never authorises a transfer, and the Merchant App can read/change it through
 * the authenticated integration API.
 */
export const merchantPayoutSettings = pgTable(
  "merchant_payout_settings",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().unique().references(() => restaurants.id, { onDelete: "cascade" }),
    cycle: text("cycle").notNull().default("weekly"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("merchant_payout_settings_restaurant_idx").on(t.restaurantId)],
);

/**
 * Immutable snapshot of one closed payout window. `checksum` fingerprints the
 * exact settlement lines that were priced; approval must revalidate it before
 * any future processor is allowed to move money.
 */
export const merchantPayoutBatches = pgTable(
  "merchant_payout_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    reference: text("reference").notNull().unique(),
    idempotencyKey: text("idempotency_key").notNull(),
    cycle: text("cycle").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("PREVIEW"),
    currency: text("currency").notNull().default("INR"),
    grossCents: integer("gross_cents").notNull().default(0),
    restaurantFundedDiscountCents: integer("restaurant_funded_discount_cents").notNull().default(0),
    marketplaceFundedDiscountCents: integer("marketplace_funded_discount_cents").notNull().default(0),
    commissionCents: integer("commission_cents").notNull().default(0),
    commissionGstCents: integer("commission_gst_cents").notNull().default(0),
    chargebackCents: integer("chargeback_cents").notNull().default(0),
    refundCents: integer("refund_cents").notNull().default(0),
    adjustmentCents: integer("adjustment_cents").notNull().default(0),
    netCents: integer("net_cents").notNull().default(0),
    lineCount: integer("line_count").notNull().default(0),
    checksum: text("checksum").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    failureCode: text("failure_code"),
    failureMessage: text("failure_message"),
    scheduleId: integer("schedule_id"),
    scheduleVersion: integer("schedule_version"),
    targetProcessingDate: timestamp("target_processing_date", { withTimezone: true }),
    actualProcessingDate: timestamp("actual_processing_date", { withTimezone: true }),
    batchType: text("batch_type").notNull().default("scheduled"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("merchant_payout_batches_restaurant_idem_idx").on(t.restaurantId, t.idempotencyKey),
    index("merchant_payout_batches_restaurant_idx").on(t.restaurantId, t.createdAt),
    index("merchant_payout_batches_status_idx").on(t.status),
  ],
);

/**
 * One payment-derived settlement inside a payout batch. Rows are snapshots:
 * no FK to `marketplace_payments` so a later provider correction can never
 * silently rewrite an already priced payout.
 */
export const merchantPayoutBatchLines = pgTable(
  "merchant_payout_batch_lines",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id").notNull().references(() => merchantPayoutBatches.id, { onDelete: "restrict" }),
    settlementExternalId: text("settlement_external_id").notNull(),
    sourceType: text("source_type").notNull().default("ONLINE_PAYMENT"),
    eligibleAt: timestamp("eligible_at", { withTimezone: true }),
    marketplaceOrderId: text("marketplace_order_id").notNull(),
    grossCents: integer("gross_cents").notNull().default(0),
    restaurantFundedDiscountCents: integer("restaurant_funded_discount_cents").notNull().default(0),
    marketplaceFundedDiscountCents: integer("marketplace_funded_discount_cents").notNull().default(0),
    commissionCents: integer("commission_cents").notNull().default(0),
    commissionGstCents: integer("commission_gst_cents").notNull().default(0),
    chargebackCents: integer("chargeback_cents").notNull().default(0),
    refundCents: integer("refund_cents").notNull().default(0),
    adjustmentCents: integer("adjustment_cents").notNull().default(0),
    netCents: integer("net_cents").notNull().default(0),
    currency: text("currency").notNull().default("INR"),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    settlementVersion: integer("settlement_version"),
    reservedPaise: integer("reserved_paise").notNull().default(0),
    allocatedPaise: integer("allocated_paise").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // TCS (Tax Collected at Source) u/s 52 â€” 1% on net taxable value
    tcsCgstCents: integer("tcs_cgst_cents").notNull().default(0),
    tcsSgstCents: integer("tcs_sgst_cents").notNull().default(0),
    tcsIgstCents: integer("tcs_igst_cents").notNull().default(0),
    tcsDeductedAt: timestamp("tcs_deducted_at", { withTimezone: true }),
    tcsCertificateId: text("tcs_certificate_id"), // GSTR-8A reference
  },
  (t) => [
    uniqueIndex("merchant_payout_lines_batch_settlement_idx").on(t.batchId, t.settlementExternalId),
    // The global uniqueness is what makes a double payout impossible, even if
    // two preview jobs race or a later batch is built for an overlapping window.
    uniqueIndex("merchant_payout_lines_restaurant_settlement_idx").on(t.restaurantId, t.settlementExternalId),
    index("merchant_payout_lines_batch_idx").on(t.batchId),
  ],
);

/** Durable intent for a future payout processor. No processor is wired yet. */
export const merchantPayoutOutbox = pgTable(
  "merchant_payout_outbox",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id").notNull().references(() => merchantPayoutBatches.id, { onDelete: "restrict" }),
    eventId: text("event_id").notNull().unique(),
    jobType: text("job_type").notNull(),
    status: text("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_payout_outbox_status_attempt_idx").on(t.status, t.nextAttemptAt),
    index("merchant_payout_outbox_batch_idx").on(t.batchId),
  ],
);

/** Append-only history for every payout state change; no UPDATE surface exists. */
export const merchantPayoutEvents = pgTable(
  "merchant_payout_events",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    batchId: uuid("batch_id").references(() => merchantPayoutBatches.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_payout_events_restaurant_idx").on(t.restaurantId, t.createdAt),
    index("merchant_payout_events_batch_idx").on(t.batchId),
  ],
);

export type MerchantOrderEventRow = typeof merchantOrderEvents.$inferSelect;
export type MerchantLinkCodeRow = typeof merchantLinkCodes.$inferSelect;
export type MerchantAppLinkRow = typeof merchantAppLinks.$inferSelect;
export type MerchantPayoutAccountRow = typeof merchantPayoutAccounts.$inferSelect;
export type MerchantPayoutSettingsRow = typeof merchantPayoutSettings.$inferSelect;
export type MerchantPayoutBatchRow = typeof merchantPayoutBatches.$inferSelect;
export type MerchantPayoutBatchLineRow = typeof merchantPayoutBatchLines.$inferSelect;

/**
 * Idempotency ledger for paired Merchant App full-menu replacements.
 *
 * `(restaurantId, importId)` is the replay key. `payloadHash` lets an exact replay
 * return the stored response while the same key with a different payload is a
 * conflict. The stored response is immutable once the import commits.
 */
export const merchantMenuImports = pgTable(
  "merchant_menu_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    importId: text("import_id").notNull(),
    businessId: text("business_id").notNull(),
    payloadHash: text("payload_hash").notNull(),
    fromRevision: integer("from_revision").notNull(),
    toRevision: integer("to_revision").notNull(),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("merchant_menu_imports_restaurant_import_idx").on(t.restaurantId, t.importId),
    index("merchant_menu_imports_restaurant_idx").on(t.restaurantId),
  ],
);
export type MerchantMenuImportRow = typeof merchantMenuImports.$inferSelect;

/**
 * Promotions owned by the Marketplace for a listed restaurant. A paired Merchant
 * App proxies its Offers screen here instead of keeping a second copy: the
 * Marketplace stays the single source of truth for promo codes and their rules.
 */
export const merchantOffers = pgTable(
  "merchant_offers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    discountType: text("discount_type").notNull(),
    value: integer("value").notNull(),
    minOrder: integer("min_order").notNull().default(0),
    maxDiscount: integer("max_discount"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    usageLimit: integer("usage_limit"),
    active: boolean("active").notNull().default(true),
    archived: boolean("archived").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    scope: text("scope", { enum: ["restaurant", "global"] }).notNull().default("restaurant"),
  },
  (t) => [
    uniqueIndex("merchant_offers_global_code_idx").on(t.code).where(sql`scope = 'global'`),
    uniqueIndex("merchant_offers_restaurant_code_idx").on(t.restaurantId, t.code),
    index("merchant_offers_restaurant_active_idx").on(t.restaurantId, t.active, t.archived),
  ],
);

export const referralInvites = pgTable(
  "referral_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "cascade" }),
    restaurantSlug: text("restaurant_slug"),
    scope: text("scope", { enum: ["restaurant", "global"] }).notNull().default("restaurant"),
    codeHash: text("code_hash").notNull(),
    inviterInboxHash: text("inviter_inbox_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("referral_invites_code_hash_idx").on(t.codeHash),
    uniqueIndex("referral_invites_active_inviter_idx")
      .on(t.restaurantId, t.inviterInboxHash)
      .where(sql`revoked_at is null`),
    uniqueIndex("referral_invites_global_active_inviter_idx")
      .on(t.inviterInboxHash)
      .where(sql`revoked_at is null and scope = 'global'`),
    index("referral_invites_restaurant_created_idx").on(t.restaurantId, t.createdAt),
  ],
);

export const referralConversions = pgTable(
  "referral_conversions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    inviteId: uuid("invite_id")
      .notNull()
      .references(() => referralInvites.id, { onDelete: "cascade" }),
    orderId: integer("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: ["restaurant", "global"] }).notNull().default("restaurant"),
    inviterInboxHash: text("inviter_inbox_hash").notNull(),
    referredInboxHash: text("referred_inbox_hash").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("referral_conversions_order_idx").on(t.orderId),
    uniqueIndex("referral_conversions_friend_active_idx")
      .on(t.restaurantId, t.referredInboxHash)
      .where(sql`status <> 'void'`),
    uniqueIndex("referral_conversions_global_friend_active_idx")
      .on(t.referredInboxHash)
      .where(sql`status <> 'void' and scope = 'global'`),
    index("referral_conversions_restaurant_status_idx").on(t.restaurantId, t.status, t.createdAt),
    index("referral_conversions_invite_idx").on(t.inviteId),
  ],
);

export const referralRewards = pgTable(
  "referral_rewards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id").references(() => restaurants.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: ["restaurant", "global"] }).notNull().default("restaurant"),
    conversionId: uuid("conversion_id")
      .notNull()
      .references(() => referralConversions.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id")
      .notNull()
      .references(() => merchantOffers.id, { onDelete: "cascade" }),
    inviterInboxHash: text("inviter_inbox_hash").notNull(),
    code: text("code").notNull(),
    amountCents: integer("amount_cents").notNull(),
    minOrderCents: integer("min_order_cents").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("active"),
    redeemedOrderId: integer("redeemed_order_id").references(() => orders.id, { onDelete: "set null" }),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("referral_rewards_conversion_idx").on(t.conversionId),
    uniqueIndex("referral_rewards_offer_idx").on(t.offerId),
    index("referral_rewards_inbox_created_idx").on(t.inviterInboxHash, t.createdAt),
    index("referral_rewards_restaurant_status_idx").on(t.restaurantId, t.status),
  ],
);

export type ReferralInviteRow = typeof referralInvites.$inferSelect;

export type ReferralConversionRow = typeof referralConversions.$inferSelect;

export type ReferralRewardRow = typeof referralRewards.$inferSelect;
export type MerchantOfferRow = typeof merchantOffers.$inferSelect;

export type MenuCategoryRow = typeof menuCategories.$inferSelect;
export type ModifierGroupRow = typeof modifierGroups.$inferSelect;
export type ModifierOptionRow = typeof modifierOptions.$inferSelect;
export type MenuItemModifierGroupRow = typeof menuItemModifierGroups.$inferSelect;
export type MenuWebhookEventRow = typeof menuWebhookEvents.$inferSelect;

export type RestaurantRow = typeof restaurants.$inferSelect;
export type MenuItemRow = typeof menuItems.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type PosOrderDeliveryRow = typeof posOrderDeliveries.$inferSelect;
export type MarketplacePaymentRow = typeof marketplacePayments.$inferSelect;
export type MarketplacePaymentEventRow = typeof marketplacePaymentEvents.$inferSelect;
export type MarketplacePosPaymentDeliveryRow = typeof marketplacePosPaymentDeliveries.$inferSelect;
export type MarketplaceOrderEventRow = typeof marketplaceOrderEvents.$inferSelect;
export type ConnectionCodeRow = typeof connectionCodes.$inferSelect;
export type ConnectionRow = typeof connections.$inferSelect;
export type IntegrationSessionRow = typeof integrationSessions.$inferSelect;
export type IntegrationRecordRow = typeof integrationRecords.$inferSelect;
export type IntegrationAuditRow = typeof integrationAudit.$inferSelect;
export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("admin_sessions_token_hash_idx").on(t.tokenHash),
    index("admin_sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export type AdminSessionRow = typeof adminSessions.$inferSelect;

/**
 * Browser sessions for Rider Super Admins using the Marketplace Ops console.
 *
 * Separate from `admin_sessions` because that table belongs to the Marketplace
 * owner-key/Ops surface. Rider credentials are verified in the Rider backend;
 * only opaque tokens are stored here.
 */
export const riderAdminSessions = pgTable(
  "rider_admin_sessions",
  {
    id: serial("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    csrfHash: text("csrf_hash").notNull(),
    riderAdminId: uuid("rider_admin_id").notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("rider_admin_sessions_token_hash_idx").on(t.tokenHash),
    index("rider_admin_sessions_expires_at_idx").on(t.expiresAt),
    index("rider_admin_sessions_rider_admin_id_idx").on(t.riderAdminId),
  ],
);

export type RiderAdminSessionRow = typeof riderAdminSessions.$inferSelect;

// --- Webhook Audit Logs ---
/**
 * Single-use authorization codes for the first-party Merchant App link flow.
 *
 * The plaintext code never lands in the database: only its SHA-256 hash is the
 * primary key, so a read of this table cannot mint a session. `consumed_at` is
 * set by the atomic exchange update, and `expires_at` bounds the window to ten
 * minutes â€” a code that is never redeemed simply ages out.
 */
export const merchantAuthorizationCodes = pgTable(
  "merchant_authorization_codes",
  {
    codeHash: text("code_hash").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
    codeChallenge: text("code_challenge").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_authorization_codes_expires_at_idx").on(t.expiresAt),
    index("merchant_authorization_codes_restaurant_idx").on(t.restaurantId),
  ],
);

export const webhookLogs = pgTable("webhook_logs", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull(),
  restaurantId: text("restaurant_id"),
  orderId: text("order_id"),
  status: text("status").notNull(), // 'SUCCESS' | 'UNAUTHORIZED' | 'INVALID_JSON' | 'ERROR'
  httpStatusCode: integer("http_status_code").notNull(),
  rawHeaders: jsonb("raw_headers"),
  payload: jsonb("payload"),
  errorMessage: text("error_message"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").defaultNow().notNull()
});

/**
 * One support conversation per order. Cascade on the order is deliberate and
 * narrow: a support thread has no meaning without the order it is about, and
 * `deleteRestaurantById` already removes that restaurant's orders explicitly.
 *
 * The last-message fields are a projection of `support_messages`, maintained in
 * the same transaction as each insert. They exist so the ops inbox is a single
 * bounded query rather than a per-thread follow-up read; the full history stays
 * authoritative in `support_messages`.
 */
export const supportThreads = pgTable(
  "support_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: integer("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("OPEN"),
    messageCount: integer("message_count").notNull().default(0),
    lastMessage: text("last_message").notNull().default(""),
    lastAuthorRole: text("last_author_role").notNull().default("CUSTOMER"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
    /** Watermark for "support replied" badges; NULL means never acknowledged. */
    customerLastReadAt: timestamp("customer_last_read_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One thread per order is the invariant the customer write path relies on:
    // it upserts on this index instead of racing two tabs into two threads.
    uniqueIndex("support_threads_order_id_unique").on(t.orderId),
    index("support_threads_restaurant_status_idx").on(t.restaurantId, t.status, t.lastMessageAt),
    index("support_threads_status_last_message_idx").on(t.status, t.lastMessageAt),
  ],
);

/** Append-only conversation. Author roles are written by routes, never by clients. */
export const supportMessages = pgTable(
  "support_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id").notNull().references(() => supportThreads.id, { onDelete: "cascade" }),
    authorRole: text("author_role").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("support_messages_thread_created_idx").on(t.threadId, t.createdAt)],
);

export type SupportThreadRow = typeof supportThreads.$inferSelect;
export type SupportMessageRow = typeof supportMessages.$inferSelect;

/** Settlement schedules: one active schedule per restaurant, versioned. */
export const settlementSchedules = pgTable("settlement_schedules", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  cycle: text("cycle").notNull(),
  weeklyDay: text("weekly_day").notNull().default("FRIDAY"),
  status: text("status").notNull().default("active"),
  version: integer("version").notNull().default(1),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull().defaultNow(),
  effectiveTo: timestamp("effective_to", { withTimezone: true }),
  cutoffPolicyId: integer("cutoff_policy_id"),
  approvedBy: text("approved_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("settlement_schedules_restaurant_idx").on(t.restaurantId),
  uniqueIndex("settlement_schedules_one_active_per_restaurant_idx")
    .on(t.restaurantId)
    .where(sql`${t.status} = 'active'`),
]);

/** Schedule change requests from restaurants. */
export const settlementScheduleRequests = pgTable("settlement_schedule_requests", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  currentScheduleId: integer("current_schedule_id"),
  requestedCycle: text("requested_cycle").notNull(),
  requestedWeeklyDay: text("requested_weekly_day"),
  requestedEffectiveAt: timestamp("requested_effective_at", { withTimezone: true }),
  requestedBy: text("requested_by").notNull(),
  reason: text("reason"),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  decision: text("decision"),
  decisionReason: text("decision_reason"),
  eligibilitySnapshot: jsonb("eligibility_snapshot").notNull().default({}),
  policyVersion: text("policy_version"),
  reviewedBy: text("reviewed_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("settlement_schedule_requests_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("settlement_schedule_requests_decision_idx").on(t.decision, t.createdAt),
]);

/** Append-only schedule event history. */
export const settlementScheduleEvents = pgTable("settlement_schedule_events", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  scheduleId: integer("schedule_id"),
  eventType: text("event_type").notNull(),
  previousValues: jsonb("previous_values").notNull().default({}),
  newValues: jsonb("new_values").notNull().default({}),
  actor: text("actor"),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("settlement_schedule_events_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("settlement_schedule_events_schedule_idx").on(t.scheduleId, t.createdAt),
]);

/** Merchant-facing notifications for ops-initiated decisions. */
export const merchantNotifications = pgTable("merchant_notifications", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  data: jsonb("data").notNull().default({}),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("merchant_notifications_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("merchant_notifications_unread_idx").on(t.restaurantId, t.read, t.createdAt.desc()),
]);

/** Eligibility evaluations. */
export const settlementEligibilityEvaluations = pgTable("settlement_eligibility_evaluations", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  requestedCycle: text("requested_cycle").notNull(),
  eligibilityStatus: text("eligibility_status").notNull(),
  reasonCodes: jsonb("reason_codes").notNull().default([]),
  policyVersion: text("policy_version").notNull(),
  evaluatedAt: timestamp("evaluated_at", { withTimezone: true }).notNull().defaultNow(),
  nextReviewAt: timestamp("next_review_at", { withTimezone: true }),
  sourceReferences: jsonb("source_references").notNull().default({}),
}, (t) => [index("settlement_eligibility_evaluations_restaurant_idx").on(t.restaurantId, t.evaluatedAt)]);

/** Versioned eligibility policies. */
export const settlementPolicies = pgTable("settlement_policies", {
  id: serial("id").primaryKey(),
  cycle: text("cycle").notNull().unique(),
  cutoffTime: text("cutoff_time").notNull(),
  eligibilityRules: jsonb("eligibility_rules").notNull().default({}),
  minimumAmountPaise: integer("minimum_amount_paise").notNull().default(0),
  maximumAmountPaise: integer("maximum_amount_paise"),
  active: boolean("active").notNull().default(true),
  version: integer("version").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Processing calendar. */
export const settlementCalendars = pgTable("settlement_calendar", {
  calendarDate: date("calendar_date").notNull(),
  region: text("region").notNull().default("IN"),
  processingRail: text("processing_rail").notNull().default("upi_imps"),
  isProcessingDay: boolean("is_processing_day").notNull().default(true),
  holidayName: text("holiday_name"),
  calendarVersion: integer("calendar_version").notNull().default(1),
  source: text("source"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.calendarDate, t.region, t.processingRail] }),
  index("settlement_calendar_date_idx").on(t.calendarDate, t.isProcessingDay),
]);

/** Marketplace payout instructions: authoritative transfer intent. */
export const marketplacePayoutInstructions = pgTable("marketplace_payout_instructions", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  batchId: uuid("batch_id"),
  payoutReference: text("payout_reference").notNull().unique(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  amountPaise: integer("amount_paise").notNull(),
  currency: text("currency").notNull().default("INR"),
  destinationReference: text("destination_reference").notNull(),
  provider: text("provider"),
  providerPayoutId: text("provider_payout_id"),
  status: text("status").notNull().default("created"),
  failureReason: text("failure_reason"),
  reversalReference: text("reversal_reference"),
  bankUtr: text("bank_utr"),
  initiatedAt: timestamp("initiated_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  sourceUpdatedAt: timestamp("source_updated_at", { withTimezone: true }),
  // Phase C2: immutable historical provider/destination linkage (additive, nullable).
  payoutAccountReference: text("payout_account_reference"),
  destinationVersion: integer("destination_version"),
  destinationFingerprint: text("destination_fingerprint"),
  providerContactId: text("provider_contact_id"),
  providerFundAccountId: text("provider_fund_account_id"),
  providerAccountType: text("provider_account_type"),
  payoutMode: text("payout_mode"),
  // Beneficiary linkage: all-or-none. Either all NULL (legacy) or all NOT NULL (new path).
  contactRowId: integer("contact_row_id"),
  fundAccountRowId: integer("fund_account_row_id"),
  destinationFingerprintKeyVersion: integer("destination_fingerprint_key_version"),
  destinationEncryptionKeyVersion: integer("destination_encryption_key_version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("marketplace_payout_instructions_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("marketplace_payout_instructions_status_idx").on(t.status),
  uniqueIndex("marketplace_payout_instructions_restaurant_id_id_unique").on(t.restaurantId, t.id),
  uniqueIndex("marketplace_payout_instructions_batch_unique").on(t.batchId).where(sql`${t.batchId} IS NOT NULL`),
  index("marketplace_payout_instructions_provider_fund_account_idx").on(t.providerFundAccountId).where(sql`${t.providerFundAccountId} IS NOT NULL`),
  check("marketplace_payout_instructions_destination_version_check", sql`${t.destinationVersion} IS NULL OR ${t.destinationVersion} >= 1`),
  check("marketplace_payout_instructions_destination_fingerprint_key_version_check", sql`${t.destinationFingerprintKeyVersion} IS NULL OR ${t.destinationFingerprintKeyVersion} >= 1`),
  check("marketplace_payout_instructions_destination_encryption_key_version_check", sql`${t.destinationEncryptionKeyVersion} IS NULL OR ${t.destinationEncryptionKeyVersion} >= 1`),
  check("marketplace_payout_instructions_provider_account_type_check", sql`${t.providerAccountType} IS NULL OR ${t.providerAccountType} IN ('bank_account', 'vpa')`),
  check("marketplace_payout_instructions_payout_mode_check", sql`${t.payoutMode} IS NULL OR ${t.payoutMode} IN ('IMPS', 'NEFT', 'RTGS', 'UPI')`),
  check("marketplace_payout_instructions_beneficiary_linkage_all_or_none_check", sql`
    (${t.contactRowId} IS NULL AND ${t.fundAccountRowId} IS NULL AND
     ${t.payoutAccountReference} IS NULL AND ${t.destinationVersion} IS NULL AND
     ${t.destinationFingerprint} IS NULL AND ${t.destinationFingerprintKeyVersion} IS NULL AND
     ${t.destinationEncryptionKeyVersion} IS NULL AND ${t.providerContactId} IS NULL AND
     ${t.providerFundAccountId} IS NULL AND ${t.providerAccountType} IS NULL AND ${t.payoutMode} IS NULL)
    OR
    (${t.contactRowId} IS NOT NULL AND ${t.fundAccountRowId} IS NOT NULL AND
     ${t.payoutAccountReference} IS NOT NULL AND ${t.destinationVersion} IS NOT NULL AND
     ${t.destinationFingerprint} IS NOT NULL AND ${t.destinationFingerprintKeyVersion} IS NOT NULL AND
     ${t.destinationEncryptionKeyVersion} IS NOT NULL AND ${t.providerContactId} IS NOT NULL AND
     ${t.providerFundAccountId} IS NOT NULL AND ${t.providerAccountType} IS NOT NULL AND ${t.payoutMode} IS NOT NULL)
  `),
  // Composite FK: (restaurant_id, fund_account_row_id, contact_row_id) → fund_accounts(restaurant_id, id, contact_row_id)
  foreignKey({
    name: "mpx_instructions_fund_account_contact_fk",
    columns: [t.restaurantId, t.fundAccountRowId, t.contactRowId],
    foreignColumns: [merchantPayoutRazorpayxFundAccounts.restaurantId, merchantPayoutRazorpayxFundAccounts.id, merchantPayoutRazorpayxFundAccounts.contactRowId],
  }).onDelete("restrict"),
  // Same-restaurant contact validation FK
  foreignKey({
    name: "mpx_instructions_contact_restaurant_fk",
    columns: [t.restaurantId, t.contactRowId],
    foreignColumns: [merchantPayoutRazorpayxContacts.restaurantId, merchantPayoutRazorpayxContacts.id],
  }).onDelete("restrict"),
]);

/** Append-only payout event history. */
export const marketplacePayoutEvents = pgTable("marketplace_payout_events", {
  id: serial("id").primaryKey(),
  payoutId: integer("payout_id").notNull().references(() => marketplacePayoutInstructions.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  previousStatus: text("previous_status"),
  newStatus: text("new_status").notNull(),
  source: text("source").notNull(),
  providerReference: text("provider_reference"),
  actor: text("actor"),
  reason: text("reason"),
  eventTimestamp: timestamp("event_timestamp", { withTimezone: true }).notNull().defaultNow(),
  idempotencyKey: text("idempotency_key"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("marketplace_payout_events_payout_idx").on(t.payoutId, t.eventTimestamp),
  uniqueIndex("marketplace_payout_events_idempotency_unique")
    .on(t.idempotencyKey)
    .where(sql`${t.idempotencyKey} IS NOT NULL`),
]);

/** Append-only settlement event history. */
export const settlementEvents = pgTable("settlement_events", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  settlementId: integer("settlement_id"),
  externalId: text("external_id").notNull(),
  eventType: text("event_type").notNull(),
  previousValues: jsonb("previous_values").notNull().default({}),
  newValues: jsonb("new_values").notNull().default({}),
  actor: text("actor"),
  reason: text("reason"),
  sourceSystem: text("source_system").notNull(),
  eventTimestamp: timestamp("event_timestamp", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("settlement_events_restaurant_idx").on(t.restaurantId, t.eventTimestamp),
  index("settlement_events_external_idx").on(t.externalId, t.eventTimestamp),
]);

/** Immutable financial audit events. */
export const financialAuditEvents = pgTable("financial_audit_events", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  previousValues: jsonb("previous_values").notNull().default({}),
  newValues: jsonb("new_values").notNull().default({}),
  actor: text("actor").notNull(),
  reason: text("reason"),
  sourceSystem: text("source_system").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("financial_audit_events_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("financial_audit_events_entity_idx").on(t.entityType, t.entityId, t.createdAt),
]);

/** Restaurant Partner Agreement: one per restaurant, tracks digital execution state. */
export const restaurantAgreements = pgTable("restaurant_agreements", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id").notNull().unique().references(() => restaurants.id, { onDelete: "cascade" }),
  /** One of: unsigned, reviewed, signed, activated */
  status: text("status").notNull().default("unsigned"),
  /** The legal contracting person / business (not an unregistered company presented as incorporated). */
  contractingParty: text("contracting_party").notNull(),
  /** PAN of the contracting party for eSign identity verification. */
  pan: text("pan").notNull(),
  /** Aadhaar-linked mobile for eSign OTP (last 4 stored only). */
  aadhaarMobileLast4: text("aadhaar_mobile_last4"),
  /** GSTIN if applicable. */
  gstin: text("gstin"),
  /** FSSAI license number if applicable. */
  fssaiLicense: text("fssai_license"),
  /** Bank account for payouts. */
  bankAccountNumber: text("bank_account_number"),
  bankIfsc: text("bank_ifsc"),
  /** Signed PDF stored in private storage. */
  signedPdfUrl: text("signed_pdf_url"),
  /** eSign provider reference (e.g. Aadhaar eSign request id). */
  esignReference: text("esign_reference"),
  /** Provider used: 'aadhaar_esign', 'cca_esign', 'stub'. */
  esignProvider: text("esign_provider").notNull().default("stub"),
  /** Audit trail: last state change actor and reason. */
  lastActor: text("last_actor"),
  lastReason: text("last_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  signedAt: timestamp("signed_at", { withTimezone: true }),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
}, (t) => [
  index("restaurant_agreements_restaurant_idx").on(t.restaurantId),
  index("restaurant_agreements_status_idx").on(t.status),
]);

export const restaurantAgreementTerms = pgTable("restaurant_agreement_terms", {
  id: uuid("id").primaryKey().defaultRandom(),
  restaurantId: integer("restaurant_id").notNull(),
  agreementVersion: integer("agreement_version").notNull(),
  commissionRateBps: integer("commission_rate_bps").notNull().default(0),
  commissionGstRateBps: integer("commission_gst_rate_bps").notNull().default(1800),
  effectiveFrom: timestamp("effective_from", { withTimezone: true }).notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull(),
  signedPdfUrl: text("signed_pdf_url"),
  esignReference: text("esign_reference"),
  termsHash: text("terms_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique("restaurant_agreement_terms_version_unique").on(t.restaurantId, t.agreementVersion),
  unique("restaurant_agreement_terms_id_restaurant_unique").on(t.id, t.restaurantId),
  foreignKey({ columns: [t.restaurantId], foreignColumns: [restaurantAgreements.restaurantId], name: "restaurant_agreement_terms_restaurant_fk" }).onDelete("restrict"),
  index("restaurant_agreement_terms_effective_idx").on(t.restaurantId, t.effectiveFrom),
  check("restaurant_agreement_terms_version_check", sql`${t.agreementVersion} > 0`),
  check("restaurant_agreement_terms_commission_check", sql`${t.commissionRateBps} BETWEEN 0 AND 100000`),
  check("restaurant_agreement_terms_commission_gst_check", sql`${t.commissionGstRateBps} BETWEEN 0 AND 100000`),
  check("restaurant_agreement_terms_signed_after_effective", sql`${t.signedAt} >= ${t.effectiveFrom}`),
]);
/** Append-only agreement execution audit trail. */
export const agreementEvents = pgTable("agreement_events", {
  id: serial("id").primaryKey(),
  agreementId: integer("agreement_id").notNull().references(() => restaurantAgreements.id, { onDelete: "cascade" }),
  eventType: text("event_type").notNull(),
  /** generated, reviewed, signed, activated, rejected */
  previousStatus: text("previous_status"),
  newStatus: text("new_status").notNull(),
  actor: text("actor").notNull(),
  /** eSign provider response or local action detail. */
  providerReference: text("provider_reference"),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("agreement_events_agreement_idx").on(t.agreementId, t.createdAt),
  index("agreement_events_event_idx").on(t.eventType, t.createdAt),
]);

/**
 * Settlement records: immutable, order-level settlement calculations.
 * One row per order per calculation version. Integer paise throughout.
 * These are the authoritative order-level amounts that feed payout batches.
 */
export const settlementRecords = pgTable("settlement_records", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id")
    .notNull()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  marketplaceOrderId: integer("marketplace_order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  externalId: text("external_id").notNull(),
  sourceType: text("source_type").notNull().default("ONLINE_PAYMENT"),
  calculationVersion: integer("calculation_version").notNull().default(1),
  agreementTermsId: uuid("agreement_terms_id"),
  agreementVersion: integer("agreement_version"),
  commissionRateBps: integer("commission_rate_bps"),
  commissionGstRateBps: integer("commission_gst_rate_bps"),
  // Gross food value (credit)
  grossPaise: integer("gross_paise").notNull().default(0),
  // Discounts by funding responsibility
  restaurantFundedDiscountPaise: integer("restaurant_funded_discount_paise").notNull().default(0),
  marketplaceFundedDiscountPaise: integer("marketplace_funded_discount_paise").notNull().default(0),
  // Deductions
  commissionPaise: integer("commission_paise").notNull().default(0),
  commissionGstPaise: integer("commission_gst_paise").notNull().default(0),
  refundPaise: integer("refund_paise").notNull().default(0),
  chargebackPaise: integer("chargeback_paise").notNull().default(0),
  // Adjustment: positive = credit to restaurant, negative = debit
  adjustmentPaise: integer("adjustment_paise").notNull().default(0),
  // Net payable final settlement amount
  netPayablePaise: integer("net_payable_paise").notNull(),
  currency: text("currency").notNull().default("INR"),
  eligible: boolean("eligible").notNull().default(true),
  eligibilityReason: text("eligibility_reason"),
  eligibleAt: timestamp("eligible_at", { withTimezone: true }),
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("settlement_records_restaurant_order_version_idx")
    .on(t.restaurantId, t.marketplaceOrderId, t.calculationVersion)
    .where(sql`${t.eligible} = true`),
  index("settlement_records_restaurant_created_idx").on(t.restaurantId, t.createdAt),
  index("settlement_records_external_idx").on(t.externalId),
  index("settlement_records_eligible_idx").on(t.restaurantId, t.eligible, t.createdAt),
  foreignKey({ columns: [t.agreementTermsId, t.restaurantId], foreignColumns: [restaurantAgreementTerms.id, restaurantAgreementTerms.restaurantId], name: "settlement_records_agreement_terms_restaurant_fk" }).onDelete("restrict"),
]);

export type SettlementRecordRow = typeof settlementRecords.$inferSelect;

/**
 * Settlement ledger entries: double-entry financial ledger.
 * Every balance movement has a corresponding debit and credit account entry.
 * All amounts are integer paise. Rows are immutable (append-only).
 * Accounts: pending | available | reserved | processing | paid
 */
export const settlementLedgerEntries = pgTable("settlement_ledger_entries", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id")
    .notNull()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  entryType: text("entry_type").notNull(),
  // 'order_eligible' | 'batch_reserve' | 'batch_process' | 'batch_paid' |
  // 'refund_deduction' | 'chargeback' | 'manual_adjustment'
  debitAccount: text("debit_account").notNull(),
  creditAccount: text("credit_account").notNull(),
  // 'pending' | 'available' | 'reserved' | 'processing' | 'paid'
  amountPaise: integer("amount_paise").notNull(),
  currency: text("currency").notNull().default("INR"),
  referenceType: text("reference_type").notNull(),
  // 'order' | 'batch' | 'payout' | 'adjustment' | 'refund' | 'chargeback'
  referenceId: text("reference_id").notNull(),
  balanceAfterPaise: integer("balance_after_paise"),
  description: text("description"),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdBy: text("created_by"),
  sourceSystem: text("source_system").notNull().default("marketplace"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("settlement_ledger_entries_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("settlement_ledger_entries_reference_idx").on(t.referenceType, t.referenceId),
  index("settlement_ledger_entries_account_idx").on(t.debitAccount, t.creditAccount, t.createdAt),
  index("settlement_ledger_entries_idempotency_idx").on(t.idempotencyKey),
]);

export type SettlementLedgerEntryRow = typeof settlementLedgerEntries.$inferSelect;

/**
 * Payout reconciliation records: authoritative reconciliation between batches,
 * payout instructions, and provider confirmations.
 */
export const payoutReconciliation = pgTable("payout_reconciliation", {
  id: serial("id").primaryKey(),
  restaurantId: integer("restaurant_id")
    .notNull()
    .references(() => restaurants.id, { onDelete: "cascade" }),
  batchId: uuid("batch_id").references(() => merchantPayoutBatches.id, { onDelete: "set null" }),
  payoutInstructionId: integer("payout_instruction_id")
    .references(() => marketplacePayoutInstructions.id, { onDelete: "set null" }),
  reconciliationDate: date("reconciliation_date").notNull(),
  expectedAmountPaise: integer("expected_amount_paise").notNull(),
  actualAmountPaise: integer("actual_amount_paise").notNull(),
  variancePaise: integer("variance_paise").notNull().default(0),
  status: text("status").notNull().default("open"),
  // 'open' | 'matched' | 'exception' | 'resolved'
  exceptionKind: text("exception_kind"),
  exceptionDetail: text("exception_detail"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolvedBy: text("resolved_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("payout_reconciliation_restaurant_idx").on(t.restaurantId, t.createdAt),
  index("payout_reconciliation_status_idx").on(t.status),
  index("payout_reconciliation_batch_idx").on(t.batchId),
  index("payout_reconciliation_instruction_idx").on(t.payoutInstructionId),
  uniqueIndex("payout_reconciliation_batch_open_idx")
    .on(t.batchId)
    .where(sql`${t.status} IN ('open', 'matched', 'exception')`),
]);

export type PayoutReconciliationRow = typeof payoutReconciliation.$inferSelect;

/**
 * Live rider GPS pings for delivery tracking.
 *
 * The rider app (or delivery network webhook) posts a location ping whenever
 * the rider moves a material distance. Only the latest ping per delivery task
 * matters -- the client polls for the current position and animates the rider
 * toward it. A ping older than the staleness threshold means the rider is
 * offline or the device lost signal.
 */
export const riderLocationPings = pgTable("rider_location_pings", {
  id: serial("id").primaryKey(),
  deliveryTaskId: text("delivery_task_id").notNull(),
  marketplaceOrderId: integer("marketplace_order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "restrict" }),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  accuracyMeters: integer("accuracy_meters"),
  speedMps: doublePrecision("speed_mps"),
  headingDegrees: doublePrecision("heading_degrees"),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("rider_location_pings_task_idx").on(t.deliveryTaskId, t.createdAt.desc()),
  index("rider_location_pings_order_idx").on(t.marketplaceOrderId, t.createdAt.desc()),
]);

export type RiderLocationPingRow = typeof riderLocationPings.$inferSelect;

/**
 * Independent merchant-initiated payout requests. Balances still come exclusively
 * from `settlement_ledger_entries`; this table only records the request state.
 */
export const merchantPayoutRequests = pgTable(
  "merchant_payout_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    reference: text("reference").notNull().unique(),
    amountPaise: integer("amount_paise").notNull(),
    currency: text("currency").notNull().default("INR"),
    status: text("status").notNull().default("PENDING"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestedBy: text("requested_by").notNull(),
    reason: text("reason"),
    bankUtr: text("bank_utr"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    processingAt: timestamp("processing_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("merchant_payout_requests_restaurant_idem_unique").on(t.restaurantId, t.idempotencyKey),
    index("merchant_payout_requests_restaurant_created_idx").on(t.restaurantId, t.createdAt),
    index("merchant_payout_requests_status_idx").on(t.status),
  ],
);

/** Append-only lifecycle history for merchant-initiated payout requests. */
export const merchantPayoutRequestEvents = pgTable(
  "merchant_payout_request_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    requestId: uuid("request_id").notNull().references(() => merchantPayoutRequests.id, { onDelete: "restrict" }),
    eventType: text("event_type").notNull(),
    previousStatus: text("previous_status"),
    status: text("status").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    actor: text("actor").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("merchant_payout_request_events_request_type_unique").on(t.requestId, t.eventType),
    index("merchant_payout_request_events_restaurant_created_idx").on(t.restaurantId, t.createdAt),
  ],
);

export type MerchantPayoutRequestRow = typeof merchantPayoutRequests.$inferSelect;
export type MerchantPayoutRequestEventRow = typeof merchantPayoutRequestEvents.$inferSelect;

/**
 * Durable continuation state for the captured-payment settlement drain. One
 * row per `(restaurant_id, lane)`; `cursor_captured_at` + `cursor_payment_id`
 * is the last examined `(captured_at, id)` in `marketplace_payments` order.
 * `lease_owner`/`lease_until` serialize overlapping cron invocations.
 */
export const settlementRecordDrainCursors = pgTable(
  "settlement_record_drain_cursors",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    lane: text("lane").notNull(),
    windowFrom: timestamp("window_from", { withTimezone: true }).notNull(),
    windowTo: timestamp("window_to", { withTimezone: true }).notNull(),
    cursorCapturedAt: timestamp("cursor_captured_at", { withTimezone: true }),
    cursorPaymentId: integer("cursor_payment_id"),
    pageNumber: integer("page_number").notNull().default(0),
    processedCount: integer("processed_count").notNull().default(0),
    leaseOwner: text("lease_owner"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("settlement_record_drain_cursors_lane_unique").on(t.restaurantId, t.lane),
    index("settlement_record_drain_cursors_lease_idx").on(t.lane, t.leaseUntil),
  ],
);

/**
 * Durable retry queue for business-blocked captured payments (e.g. missing
 * signed agreement evidence, refund or discount). A blocked payment stays here
 * until a later run resolves it, so pagination never permanently skips it.
 */
export const settlementRecordDrainBlocked = pgTable(
  "settlement_record_drain_blocked",
  {
    id: serial("id").primaryKey(),
    lane: text("lane").notNull(),
    restaurantId: integer("restaurant_id")
      .notNull()
      .references(() => restaurants.id, { onDelete: "cascade" }),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => marketplacePayments.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    attempts: integer("attempts").notNull().default(1),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }).notNull().defaultNow(),
    retryAfter: timestamp("retry_after", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("settlement_record_drain_blocked_payment_unique").on(t.lane, t.paymentId),
    index("settlement_record_drain_blocked_due_idx").on(t.lane, t.restaurantId, t.retryAfter),
  ],
);

export type SettlementRecordDrainCursorRow = typeof settlementRecordDrainCursors.$inferSelect;
export type SettlementRecordDrainBlockedRow = typeof settlementRecordDrainBlocked.$inferSelect;

/**
 * Durable global discovery checkpoint for the captured-payment settlement
 * drain. One row per processing lane (mode + window); persists restaurant
 * discovery state across independent cron invocations so a second invocation
 * resumes from persisted state even when no continuation token is supplied.
 * `lease_owner`/`lease_until` serialize overlapping workers; owner-checked
 * compare-and-set updates prevent a stale worker from overwriting a newer
 * worker's checkpoint.
 */
export const settlementRecordDiscoveryCheckpoints = pgTable(
  "settlement_record_discovery_checkpoints",
  {
    id: serial("id").primaryKey(),
    lane: text("lane").notNull().unique(),
    mode: text("mode").notNull(),
    windowFrom: timestamp("window_from", { withTimezone: true }).notNull(),
    windowTo: timestamp("window_to", { withTimezone: true }).notNull(),
    lastRestaurantId: integer("last_restaurant_id").notNull().default(0),
    discoveryHasMore: boolean("discovery_has_more").notNull().default(true),
    pendingRestaurants: jsonb("pending_restaurants").notNull().default("[]"),
    retryRestaurantIds: jsonb("retry_restaurant_ids").notNull().default("[]"),
    leaseOwner: text("lease_owner"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("settlement_record_discovery_checkpoints_lease_idx").on(t.lane, t.leaseUntil),
  ],
);

export type SettlementRecordDiscoveryCheckpointRow =
  typeof settlementRecordDiscoveryCheckpoints.$inferSelect;

/**
 * Phase C3: append-only reconciliation evidence ledger for RazorpayX payout
 * beneficiary lifecycle events. Records that evidence was attached to a
 * specific contact or fund-account reservation during reconciliation.
 * Rows are immutable (append-only): UPDATE, DELETE and TRUNCATE are rejected
 * by database triggers.
 */
export const merchantPayoutRazorpayxReconciliationEvidence = pgTable(
  "merchant_payout_razorpayx_reconciliation_evidence",
  {
    id: serial("id").primaryKey(),
    restaurantId: integer("restaurant_id").notNull().references(() => restaurants.id, { onDelete: "restrict" }),
    contactReservationId: integer("contact_reservation_id"),
    fundAccountReservationId: integer("fund_account_reservation_id"),
    eventType: text("event_type").notNull(),
    recordedBy: text("recorded_by").notNull(),
    evidenceNote: text("evidence_note").notNull(),
    evidenceReference: text("evidence_reference"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("merchant_payout_razorpayx_reconciliation_evidence_contact_reservation_idx").on(t.contactReservationId),
    index("merchant_payout_razorpayx_reconciliation_evidence_fund_account_reservation_idx").on(t.fundAccountReservationId),
    check("merchant_payout_razorpayx_reconciliation_evidence_exactly_one_reservation_check", sql`
      (${t.contactReservationId} IS NOT NULL) <> (${t.fundAccountReservationId} IS NOT NULL)
    `),
    check("merchant_payout_razorpayx_reconciliation_evidence_event_type_check", sql`${t.eventType} = 'evidence_added'`),
    check("merchant_payout_razorpayx_reconciliation_evidence_recorded_by_check", sql`length(trim(${t.recordedBy})) > 0`),
    check("merchant_payout_razorpayx_reconciliation_evidence_evidence_note_check", sql`length(trim(${t.evidenceNote})) > 0`),
    foreignKey({
      name: "mpx_reconciliation_evidence_contact_reservation_fk",
      columns: [t.restaurantId, t.contactReservationId],
      foreignColumns: [merchantPayoutRazorpayxContactReservations.restaurantId, merchantPayoutRazorpayxContactReservations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "mpx_reconciliation_evidence_fund_account_reservation_fk",
      columns: [t.restaurantId, t.fundAccountReservationId],
      foreignColumns: [merchantPayoutRazorpayxFundAccountReservations.restaurantId, merchantPayoutRazorpayxFundAccountReservations.id],
    }).onDelete("restrict"),
  ],
);

export type MerchantPayoutRazorpayxReconciliationEvidenceRow = typeof merchantPayoutRazorpayxReconciliationEvidence.$inferSelect;
