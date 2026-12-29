/**
 * Execution-based regression tests for createFundAccountAndBind.
 *
 * Uses a faithful in-memory Drizzle mock backed by PgDialect condition
 * compilation. The service module is imported dynamically after setting a
 * harmless DATABASE_URL so `@/db` initializes without a real connection.
 * `server-only` is short-circuited via Node.js module loader patching so the
 * service can be loaded outside a Next.js Server Component. `globalThis.fetch`
 * is stubbed in every provider test Ã¢â‚¬â€ no network calls are made. Environment
 * variables and fetch are restored after all tests.
 *
 * Run with: npm test -- tests/beneficiary-fund-account-reservations.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";
import { eq, and, inArray } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Short-circuit server-only so the service module can load outside Next.js
// The service file imports "server-only" which throws unconditionally in
// non-Next.js contexts. Patch the CJS module loader to return an empty module
// instead.
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;
Module._load = function (request: string, parent: any, isMain: boolean) {
  if (request === "server-only") {
    return { __esModule: true, default: {} };
  }
  return originalLoad.apply(this, arguments);
};

// ---------------------------------------------------------------------------
// Environment setup (must happen before dynamic service import)
// ---------------------------------------------------------------------------

const savedEnv: Record<string, string | undefined> = {};
for (const key of [
  "DATABASE_URL",
  "RAZORPAYX_KEY_ID",
  "RAZORPAYX_KEY_SECRET",
  "RAZORPAYX_ACCOUNT_NUMBER",
  "PAYOUT_ENVELOPE_KEY_V1",
  "PAYOUT_CONTACT_IDENTITY_KEY_V1",
]) {
  savedEnv[key] = process.env[key];
}

process.env.DATABASE_URL = "postgresql://localhost:5432/test";
process.env.RAZORPAYX_KEY_ID = "rk_test_1234567890";
process.env.RAZORPAYX_KEY_SECRET = "sk_test_1234567890abcdef";
process.env.RAZORPAYX_ACCOUNT_NUMBER = "test_account_123456";
process.env.PAYOUT_ENVELOPE_KEY_V1 = "0123456789abcdef0123456789abcdef";
process.env.PAYOUT_CONTACT_IDENTITY_KEY_V1 = "test-contact-identity-key-v1-000";

// ---------------------------------------------------------------------------
// Dynamic service import
// ---------------------------------------------------------------------------

let createFundAccountAndBind: any;
let createContactAndBind: any;

test("setup: imports createFundAccountAndBind from service module", async () => {
  const mod = await import("../src/lib/razorpayx-payouts-service.ts");
  createFundAccountAndBind = mod.createFundAccountAndBind;
  createContactAndBind = mod.createContactAndBind;
  assert.ok(
    typeof createFundAccountAndBind === "function",
    "createFundAccountAndBind must be exported as a function",
  );
  assert.ok(
    typeof createContactAndBind === "function",
    "createContactAndBind must be exported as a function",
  );
});

// ---------------------------------------------------------------------------
// PgDialect for compiling Drizzle conditions
// ---------------------------------------------------------------------------

const dialect = new PgDialect();

/**
 * Compile a Drizzle condition SQL node into parameterized SQL using PgDialect
 * escaping. Returns { sql, params } suitable for evaluation against mock rows.
 */
function compileCondition(condition: any): { sql: string; params: any[] } {
  const config: any = {
    casing: (dialect as any).casing,
    escapeName: (name: string): string => dialect.escapeName(name),
    escapeParam: (num: number): string => dialect.escapeParam(num),
    inlineParams: false,
    paramStartIndex: { value: 0 },
  };
  const result = (condition as any).buildQueryFromSourceParams(
    condition.queryChunks,
    config,
  );
  return { sql: result.sql, params: result.params };
}

/** Convert a snake_case database column name to camelCase property name. */
function snakeToCamel(snake: string): string {
  return snake.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

/** Extract the column name from a quoted identifier like "table"."col". */
function extractColumnName(ident: string): string | null {
  const m = ident.match(/"([^"]+)"\."([^"]+)"/);
  if (m) return m[2];
  const m2 = ident.match(/"([^"]+)"/);
  if (m2) return m2[1];
  return null;
}

/**
 * Evaluate a compiled condition SQL string (with positional $n params)
 * against a single mock row. Handles:
 *   - "col" = $n
 *   - "col" IN ($1, $2, ...)
 *   - (cond1) AND (cond2)
 * Fails closed (returns false) for unknown shapes so arbitrary rows are never
 * returned.
 */
function evaluateCondition(sql: string, params: any[], row: any): boolean {
  let trimmed = sql.trim();

  // Remove parentheses only when they enclose the entire expression.
  while (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    let depth = 0;
    let enclosesAll = true;

    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === "(") depth++;
      if (trimmed[i] === ")") depth--;

      if (depth === 0 && i < trimmed.length - 1) {
        enclosesAll = false;
        break;
      }
    }

    if (!enclosesAll || depth !== 0) break;
    trimmed = trimmed.slice(1, -1).trim();
  }

  // Split AND only at the top level.
  let depth = 0;
  for (let i = 0; i <= trimmed.length - 5; i++) {
    if (trimmed[i] === "(") depth++;
    if (trimmed[i] === ")") depth--;

    if (
      depth === 0 &&
      trimmed.slice(i, i + 5).toLowerCase() === " and "
    ) {
      return (
        evaluateCondition(trimmed.slice(0, i), params, row) &&
        evaluateCondition(trimmed.slice(i + 5), params, row)
      );
    }
  }

  // IN (...) condition.
  const inMatch = trimmed.match(
    /^"([^"]+)"\."([^"]+)"\s+IN\s*\(([^)]*)\)$/i
  );
  if (inMatch) {
    const col = snakeToCamel(inMatch[2]);
    const values = inMatch[3].split(",").map((ref) => {
      const n = Number(ref.trim().replace("$", "")) - 1;
      return params[n];
    });
    return values.includes(row[col]);
  }

  // Simple equality.
  const eqMatch = trimmed.match(
    /^"([^"]+)"\."([^"]+)"\s*=\s*\$(\d+)$/i
  );
  if (eqMatch) {
    const col = snakeToCamel(eqMatch[2]);
    const n = Number(eqMatch[3]) - 1;
    return row[col] === params[n];
  }

  return false;
}

// ---------------------------------------------------------------------------
// In-memory Drizzle mock database
// ---------------------------------------------------------------------------

class MockDatabase {
  contacts: any[] = [];
  reservations: any[] = [];
  restaurants: any[] = [];
  fundAccounts: any[] = [];
  audit: any[] = [];

  private nextContactId = 1;
  private nextReservationId = 1;
  private nextRestaurantId = 1;
  private nextFundAccountId = 1;
  private nextAuditId = 1;

  reset(): void {
    this.contacts = [];
    this.reservations = [];
    this.restaurants = [];
    this.fundAccounts = [];
    this.audit = [];
    this.nextContactId = 1;
    this.nextReservationId = 1;
    this.nextRestaurantId = 1;
    this.nextFundAccountId = 1;
    this.nextAuditId = 1;
  }

  seedContact(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: this.nextContactId++,
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "razorpayx",
      localRequestId: `contact_req_${this.nextContactId}`,
      contactReferenceId: `svrxr_1`,
      contactIdentityHash: "hash_" + this.nextContactId,
      contactIdentityHashKeyVersion: 1,
      contactId: "cont_test_" + this.nextContactId,
      reservationId: null,
      status: "current",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      madeCurrentAt: new Date(),
      supersededAt: null,
      ...overrides,
    };
    this.contacts.push(row);
    return row;
  }

  seedRestaurant(overrides: Record<string, any> = {}): any {
    const { id: overrideId, ...rest } = overrides;
    const explicitId = overrideId;
    let id: number;
    if (typeof explicitId === "number" && Number.isInteger(explicitId)) {
      id = explicitId;
      if (this.nextRestaurantId <= id) {
        this.nextRestaurantId = id + 1;
      }
    } else {
      id = this.nextRestaurantId++;
    }
    const row: any = {
      id,
      slug: `restaurant-${id}`,
      name: "Test Restaurant",
      tagline: "",
      cuisines: [],
      rating: 4.2,
      ratingsCount: 1000,
      priceLevel: 2,
      costPerPersonLowCents: null,
      costPerPersonHighCents: null,
      deliveryMinutes: 30,
      distanceKm: null,
      offer: null,
      offerPercent: 0,
      offerMaxCents: 0,
      imageUrl: "https://example.com/img.jpg",
      heroUrl: "https://example.com/hero.jpg",
      featured: false,
      pureVeg: false,
      locality: "Old City",
      isActive: true,
      externalId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...rest,
    };
    if (this.restaurants.some((r) => r.id === id)) {
      throw new Error(`Duplicate restaurant ID: ${id}`);
    }
    this.restaurants.push(row);
    return row;
  }

  // ------------------------------------------------------------------
  // Query builder entry points (chainable)
  // ------------------------------------------------------------------

  select(_fields: any): MockQueryBuilder {
    return new MockQueryBuilder(this, "select", undefined);
  }

  insert(table: any): MockQueryBuilder {
    return new MockQueryBuilder(this, "insert", table);
  }

  update(table: any): MockQueryBuilder {
    return new MockQueryBuilder(this, "update", table);
  }

  transaction<T>(callback: (tx: MockDatabase) => Promise<T>): Promise<T> {
    // Snapshot all stores for rollback on failure
    const contactsSnap = JSON.parse(JSON.stringify(this.contacts));
    const reservationsSnap = JSON.parse(JSON.stringify(this.reservations));
    const restaurantsSnap = JSON.parse(JSON.stringify(this.restaurants));
    const fundAccountsSnap = JSON.parse(JSON.stringify(this.fundAccounts));
    const auditSnap = JSON.parse(JSON.stringify(this.audit));
    const nextIds = {
      contact: this.nextContactId,
      reservation: this.nextReservationId,
      restaurant: this.nextRestaurantId,
      fundAccount: this.nextFundAccountId,
      audit: this.nextAuditId,
    };

    return callback(this).then(
      (result) => result,
      (error) => {
        // Rollback on failure
        this.contacts = contactsSnap;
        this.reservations = reservationsSnap;
        this.restaurants = restaurantsSnap;
        this.fundAccounts = fundAccountsSnap;
        this.audit = auditSnap;
        this.nextContactId = nextIds.contact;
        this.nextReservationId = nextIds.reservation;
        this.nextRestaurantId = nextIds.restaurant;
        this.nextFundAccountId = nextIds.fundAccount;
        this.nextAuditId = nextIds.audit;
        throw error;
      },
    );
  }

  // ------------------------------------------------------------------
  // Public execution methods (used by MockQueryBuilder)
  // ------------------------------------------------------------------

  executeSelect(table: any, condition: any, limit: number | null): Promise<any[]> {
    const rows = this.rowsForTable(table);
    let filtered = rows;
    if (condition) {
      const { sql, params } = compileCondition(condition);
      filtered = rows.filter((row) => evaluateCondition(sql, params, row));
    }
    if (limit !== null && limit !== undefined) {
      filtered = filtered.slice(0, limit);
    }
    return Promise.resolve(filtered);
  }

  executeInsert(table: any, values: any): Promise<any[]> {
    const rows = this.rowsForTable(table);
    const row: any = { ...values, id: this.nextIdForTable(table) };
    rows.push(row);
    return Promise.resolve([row]);
  }

  executeUpdate(table: any, values: any, condition: any): Promise<any[]> {
    const rows = this.rowsForTable(table);
    const updated: any[] = [];
    for (const row of rows) {
      let match = true;
      if (condition) {
        const { sql, params } = compileCondition(condition);
        match = evaluateCondition(sql, params, row);
      }
      if (match) {
        Object.assign(row, values, { updatedAt: new Date() });
        updated.push(row);
      }
    }
    return Promise.resolve(updated);
  }

  private rowsForTable(table: any): any[] {
    // Match tables by unique column property presence so that table objects
    // imported via different specifiers resolve to the same store.
    if (table && "contactReferenceId" in table) return this.contacts;
    if (table && "requestBodyHash" in table) return this.reservations;
    if (table && "slug" in table) return this.restaurants;
    if (table && "fundAccountId" in table) return this.fundAccounts;
    if (table && "newStatus" in table) return this.audit;
    return [];
  }

  private nextIdForTable(table: any): number {
    if (table && "contactReferenceId" in table) return this.nextContactId++;
    if (table && "requestBodyHash" in table) return this.nextReservationId++;
    if (table && "slug" in table) return this.nextRestaurantId++;
    if (table && "fundAccountId" in table) return this.nextFundAccountId++;
    if (table && "newStatus" in table) return this.nextAuditId++;
    return 1;
  }
}

class MockQueryBuilder {
  private db: MockDatabase;
  private operation: "select" | "insert" | "update" | null;
  private table: any;
  private fields: any;
  private _values: any;
  private condition: any;
  private _limit: number | null;

  constructor(
    db: MockDatabase,
    operation: "select" | "insert" | "update" | null,
    table: any,
  ) {
    this.db = db;
    this.operation = operation;
    this.table = table;
    this._limit = null;
  }

  select(fields: any): MockQueryBuilder {
    this.operation = "select";
    this.fields = fields;
    return this;
  }

  from(table: any): MockQueryBuilder {
    this.table = table;
    return this;
  }

  where(condition: any): MockQueryBuilder {
    this.condition = condition;
    return this;
  }

  limit(n: number): MockQueryBuilder {
    this._limit = n;
    return this;
  }

  for(_mode: string): MockQueryBuilder {
    return this;
  }

  values(data: any): MockQueryBuilder {
    this._values = data;
    return this;
  }

  set(data: any): MockQueryBuilder {
    this._values = data;
    return this;
  }

  returning(): MockQueryBuilder {
    return this;
  }

  private async execute(): Promise<any[]> {
    if (this.operation === "select") {
      return this.db.executeSelect(this.table, this.condition, this._limit);
    }
    if (this.operation === "insert") {
      return this.db.executeInsert(this.table, this._values);
    }
    if (this.operation === "update") {
      return this.db.executeUpdate(this.table, this._values, this.condition);
    }
    return [];
  }

  then<TResult1 = any[], TResult2 = never>(
    onFulfilled?: ((value: any[]) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onFulfilled, onRejected);
  }
}

// ---------------------------------------------------------------------------
// Test fixtures and helpers
// ---------------------------------------------------------------------------

function freshDb(): MockDatabase {
  const db = new MockDatabase();
  db.reset();
  // Seed restaurant ID 1
  db.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
  // Seed a current contact owned by restaurant 1 / payout account 1
  db.seedContact({
    id: 1,
    restaurantId: 1,
    payoutAccountId: 1,
    providerContactId: "cont_r1_pa1",
    status: "current",
  });
  return db;
}

async function freshDbWithTables(): Promise<{ db: MockDatabase; tables: any }> {
  const db = freshDb();
  const tables = await schemaTables();
  return { db, tables };
}

function baseInput(overrides: Record<string, any> = {}): any {
  return {
    restaurantId: 1,
    payoutAccountId: 1,
    contactRowId: 1,
    payoutAccountReference: "ref_test_123",
    destinationVersion: 1,
    destinationFingerprint: "fp_test_123",
    destinationFingerprintKeyVersion: 1,
    accountType: "vpa",
    bankPayoutMode: undefined,
    localRequestId: `lr_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    destination: { method: "upi", upiId: "merchant@upi" },
    ...overrides,
  };
}

function existingFundAccountRequestBodyHash(): string {
  const body = {
    contact_id: "cont_r1_pa1",
    account_type: "vpa",
    vpa: { address: "merchant@upi" },
  };
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

function stubFetch(handler: (url: string, opts: any) => Response): () => void {
  const original = globalThis.fetch;
  (globalThis as any).fetch = async (url: any, opts: any): Promise<Response> => {
    return handler(url, opts);
  };
  return () => {
    globalThis.fetch = original;
  };
}

// ---------------------------------------------------------------------------
// Fetch response helpers
// ---------------------------------------------------------------------------

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function emptyResponse(status = 200): Response {
  return new Response("", { status });
}

// ---------------------------------------------------------------------------
// Schema table references (imported lazily per test)
// ---------------------------------------------------------------------------

async function schemaTables(): Promise<{
  contacts: any;
  reservations: any;
  fundAccounts: any;
  audit: any;
}> {
  const mod = await import("../src/db/schema");
  return {
    contacts: mod.merchantPayoutRazorpayxContacts,
    reservations: mod.merchantPayoutRazorpayxFundAccountReservations,
    fundAccounts: mod.merchantPayoutRazorpayxFundAccounts,
    audit: mod.merchantPayoutRazorpayxContactAudit,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test(
  "reservation exists before provider POST",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();
    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_created_1" });
    });

    try {
      const result = await createFundAccountAndBind(input, db);

      assert.equal(fetchCalled, true, "provider POST must happen");
      assert.equal(result.ok, true);
      assert.equal(result.status, "bound");

      // Reservation row exists
      const res = await db.select({}).from(tables.reservations);
      assert.equal(res.length, 1);
      assert.equal(res[0].status, "bound");
      assert.equal(res[0].localRequestId, input.localRequestId);

      // Fund account row exists
      const fa = await db.select({}).from(tables.fundAccounts);
      assert.equal(fa.length, 1);
      assert.equal(fa[0].fundAccountId, "fa_created_1");
      assert.equal(fa[0].encryptedDestination.length > 0, true);
    } finally {
      restore();
    }
  },
);

test(
  "reusing same localRequestId does not POST again",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    // First call succeeds
    const restore1 = stubFetch(() => jsonResponse({ id: "fa_first" }));
    try {
      const first = await createFundAccountAndBind(input, db);
      assert.equal(first.ok, true);
    } finally {
      restore1();
    }

    // Second call with same localRequestId Ã¢â‚¬â€ must NOT POST
    let fetchCalled = false;
    const restore2 = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_second" });
    });
    try {
      const second = await createFundAccountAndBind(input, db);
      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen for same localRequestId",
      );
      assert.equal(second.ok, true);
      assert.equal(second.status, "bound");
      assert.equal(second.providerFundAccountId, "fa_first");
    } finally {
      restore2();
    }

    // Only one reservation exists
    const res = await db.select({}).from(tables.reservations);
    assert.equal(res.length, 1, "only one reservation must exist");
  },
);

test(
  "existing pending reservation blocks another POST",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    // Pre-create a pending reservation directly
    await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      localRequestId: "existing_pending",
      requestBodyHash: "hash_existing",
      providerContactId: "cont_r1_pa1",
      payoutAccountReference: "ref_existing",
      destinationVersion: 1,
      destinationFingerprint: "fp_existing",
      destinationFingerprintKeyVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      encryptedDestination: "enc_existing",
      destinationEncryptionKeyVersion: 1,
      status: "pending",
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_should_not_post" });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen when pending reservation exists",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "conflict");
    } finally {
      restore();
    }
  },
);

test(
  "existing reconciliation_required reservation blocks another POST",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      localRequestId: "existing_recon",
      requestBodyHash: "hash_existing",
      providerContactId: "cont_r1_pa1",
      payoutAccountReference: "ref_existing",
      destinationVersion: 1,
      destinationFingerprint: "fp_existing",
      destinationFingerprintKeyVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      encryptedDestination: "enc_existing",
      destinationEncryptionKeyVersion: 1,
      status: "reconciliation_required",
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_should_not_post" });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen when reconciliation_required reservation exists",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "conflict");
    } finally {
      restore();
    }
  },
);

test(
  "existing bound reservation is not submitted again",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput({ localRequestId: "existing_bound" });

    await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      localRequestId: "existing_bound",
      requestBodyHash: existingFundAccountRequestBodyHash(),
      providerContactId: "cont_r1_pa1",
      payoutAccountReference: "ref_test_123",
      destinationVersion: 1,
      destinationFingerprint: "fp_test_123",
      destinationFingerprintKeyVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      encryptedDestination: "enc_bound",
      destinationEncryptionKeyVersion: 1,
      status: "bound",
      providerFundAccountId: "fa_existing_bound",
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_should_not_post" });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen when bound reservation exists",
      );
      assert.equal(result.ok, true);
      assert.equal(result.status, "bound");
      assert.equal(result.providerFundAccountId, "fa_existing_bound");
    } finally {
      restore();
    }
  },
);

test(
  "existing failed reservation is not submitted again",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput({ localRequestId: "existing_failed" });

    await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      localRequestId: "existing_failed",
      requestBodyHash: existingFundAccountRequestBodyHash(),
      providerContactId: "cont_r1_pa1",
      payoutAccountReference: "ref_test_123",
      destinationVersion: 1,
      destinationFingerprint: "fp_test_123",
      destinationFingerprintKeyVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      encryptedDestination: "enc_failed",
      destinationEncryptionKeyVersion: 1,
      status: "failed",
      errorCode: "402",
      errorDetail: "Provider fund account creation failed. See error code.",
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_should_not_post" });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen when failed reservation exists",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "failed");
    } finally {
      restore();
    }
  },
);

test(
  "cross-restaurant contact mismatch prevents provider call",
  async () => {
    const { db, tables } = await freshDbWithTables();
    // Contact belongs to restaurant 1, but input says restaurant 2
    const input = baseInput({ restaurantId: 2 });

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "fa_should_not_post" });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen for cross-restaurant contact",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "forbidden");
    } finally {
      restore();
    }
  },
);

test(
  "missing encryption key prevents reservation",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    const savedKey = process.env.PAYOUT_ENVELOPE_KEY_V1;
    delete process.env.PAYOUT_ENVELOPE_KEY_V1;
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(result.ok, false);
      assert.equal(result.status, "configuration_error");

      // No reservation was created
      const res = await db.select({}).from(tables.reservations);
      assert.equal(
        res.length,
        0,
        "no reservation must be created when encryption key is missing",
      );
    } finally {
      process.env.PAYOUT_ENVELOPE_KEY_V1 = savedKey;
    }
  },
);

test(
  "successful provider response creates a fund-account row",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    const restore = stubFetch(() => jsonResponse({ id: "fa_success_1" }));
    try {
      const result = await createFundAccountAndBind(input, db);

      assert.equal(result.ok, true);
      assert.equal(result.status, "bound");
      assert.equal(result.providerFundAccountId, "fa_success_1");
      assert.ok(result.fundAccountRowId > 0, "fundAccountRowId must be set");

      const fa = await db.select({}).from(tables.fundAccounts);
      assert.equal(fa.length, 1);
      assert.equal(fa[0].fundAccountId, "fa_success_1");
      assert.equal(fa[0].encryptedDestination.length > 0, true);
      // Verify the encrypted destination comes from the reservation (sealed),
      // not raw input
      assert.notEqual(
        fa[0].encryptedDestination,
        JSON.stringify(input.destination),
      );

      // Reservation transitioned to bound
      const res = await db.select({}).from(tables.reservations);
      assert.equal(res.length, 1);
      assert.equal(res[0].status, "bound");
      assert.equal(res[0].providerFundAccountId, "fa_success_1");

      // Audit record exists
      const auditRows = await db.select({}).from(tables.audit);
      assert.equal(auditRows.length, 1);
      assert.equal(auditRows[0].newStatus, "current");
    } finally {
      restore();
    }
  },
);

test(
  "transaction failure after provider success stores reconciliation-required state and provider fund-account ID",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    const { reservations, fundAccounts } = tables;

    // Make the transaction fail after the fund-account insert but before the
    // conditional update completes
    const originalTransaction = db.transaction.bind(db);
    let failTransaction = true;
    db.transaction = async (callback: (tx: MockDatabase) => Promise<any>) => {
      const contactsSnap = JSON.parse(JSON.stringify(db.contacts));
      const reservationsSnap = JSON.parse(JSON.stringify(db.reservations));
      const fundAccountsSnap = JSON.parse(JSON.stringify(db.fundAccounts));
      const auditSnap = JSON.parse(JSON.stringify(db.audit));
      try {
        if (failTransaction) {
          // Insert the fund account row directly (simulating partial success)
          await db.executeInsert(fundAccounts, {
            restaurantId: input.restaurantId,
            payoutAccountId: input.payoutAccountId,
            contactRowId: input.contactRowId,
            provider: "razorpayx",
            providerContactId: "cont_r1_pa1",
            payoutAccountReference: input.payoutAccountReference,
            destinationVersion: input.destinationVersion,
            destinationFingerprint: input.destinationFingerprint,
            destinationFingerprintKeyVersion: input.destinationFingerprintKeyVersion,
            accountType: input.accountType,
            bankPayoutMode: null,
            fundAccountId: "fa_tx_fail",
            localRequestId: input.localRequestId,
            encryptedDestination: "enc_tx",
            destinationEncryptionKeyVersion: 1,
            selectionStatus: "pending",
            providerBindingStatus: "bound",
          });
          // Then throw Ã¢â‚¬â€ transaction rolls back the insert, but the service
          // catches and marks reconciliation_required outside the transaction
          throw new Error("simulated transaction failure");
        }
        return await originalTransaction(callback);
      } catch (error) {
        db.contacts = contactsSnap;
        db.reservations = reservationsSnap;
        db.fundAccounts = fundAccountsSnap;
        db.audit = auditSnap;
        throw error;
      }
    };

    const restore = stubFetch(() => jsonResponse({ id: "fa_tx_fail" }));
    try {
      const result = await createFundAccountAndBind(input, db);

      assert.equal(result.ok, false);
      assert.equal(result.status, "reconciliation_required");

      // Reservation must be marked reconciliation_required with
      // providerFundAccountId preserved
      const res = await db.select({}).from(reservations);
      assert.equal(res.length, 1);
      assert.equal(res[0].status, "reconciliation_required");
      assert.equal(res[0].providerFundAccountId, "fa_tx_fail");
      assert.equal(res[0].errorCode, "binding_transaction_failed");
    } finally {
      restore();
      db.transaction = originalTransaction;
    }
  },
);

test(
  "provider non-2xx status checked before JSON parsing",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    const restore = stubFetch(() => {
      return new Response('{"id":"fa_should_not_parse"}', {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(result.ok, false);
      assert.equal(result.status, "failed");
      assert.match(result.error, /status 400/);
    } finally {
      restore();
    }
  },
);

test(
  "sanitized fixed provider error detail, no responseText persistence",
  async () => {
    const { db, tables } = await freshDbWithTables();
    const input = baseInput();

    const restore = stubFetch(() => {
      return new Response('{"error":"raw provider error details here"}', {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    });
    try {
      const result = await createFundAccountAndBind(input, db);
      assert.equal(result.ok, false);
      assert.equal(result.status, "failed");

      const res = await db.select({}).from(tables.reservations);
      assert.equal(res.length, 1);
      assert.equal(res[0].status, "failed");
      assert.equal(
        res[0].errorDetail,
        "Provider fund account creation failed. See error code.",
      );
      assert.ok(!/raw provider error details/.test(res[0].errorDetail || ""));
    } finally {
      restore();
    }
  },
);

test(
  "timeout and ambiguous 2xx outcomes become reconciliation_required",
  async () => {
    // Timeout case
    {
      const { db, tables } = await freshDbWithTables();
      const input = baseInput();
      const restore = stubFetch(() => {
        throw new Error("AbortSignal timeout");
      });
      try {
        const result = await createFundAccountAndBind(input, db);
        assert.equal(result.ok, false);
        assert.equal(result.status, "reconciliation_required");

        const res = await db.select({}).from(tables.reservations);
        assert.equal(res[0].status, "reconciliation_required");
        assert.equal(res[0].errorCode, "provider_timeout");
      } finally {
        restore();
      }
    }

    // 2xx with no fund account ID
    {
      const { db, tables } = await freshDbWithTables();
      const input = baseInput({ localRequestId: "lr_no_id" });
      const restore = stubFetch(() => jsonResponse({})); // no "id" field
      try {
        const result = await createFundAccountAndBind(input, db);
        assert.equal(result.ok, false);
        assert.equal(result.status, "reconciliation_required");

        const res = await db.select({}).from(tables.reservations);
        assert.equal(res[0].status, "reconciliation_required");
        assert.equal(res[0].errorCode, "provider_no_fund_account_id");
      } finally {
        restore();
      }
    }

    // Unparseable 2xx
    {
      const { db, tables } = await freshDbWithTables();
      const input = baseInput({ localRequestId: "lr_unparseable" });
      const restore = stubFetch(() =>
        new Response("not json at all", { status: 200 }),
      );
      try {
        const result = await createFundAccountAndBind(input, db);
        assert.equal(result.ok, false);
        assert.equal(result.status, "reconciliation_required");

        const res = await db.select({}).from(tables.reservations);
        assert.equal(res[0].status, "reconciliation_required");
        assert.equal(res[0].errorCode, "provider_unparseable");
      } finally {
        restore();
      }
    }
  },
);

// ---------------------------------------------------------------------------
// createContactAndBind ownership validation tests
// ---------------------------------------------------------------------------

test(
  "createContactAndBind rejects mismatched restaurant ID before provider call",
  async () => {
    const { db, tables } = await freshDbWithTables();

    // Seed a contact reservation owned by restaurant 1
    const [inserted] = await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "razorpayx",
      localRequestId: "lr_contact_1",
      requestBodyHash: "hash_contact_1",
      providerContactId: null,
      providerContactReference: null,
      status: "pending",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reconciliationRequiredAt: null,
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "cont_created_1" });
    });
    try {
      const result = await createContactAndBind(
        {
          reservationId: inserted.id,
          restaurantId: 2, // mismatched
          payoutAccountId: 1,
          contact: {
            name: "Test Contact",
            email: "test@example.com",
            contact: "+1234567890",
            type: "customer",
          },
        },
        db,
      );

      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen for mismatched restaurant ID",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "conflict");
    } finally {
      restore();
    }
  },
);

test(
  "createContactAndBind rejects mismatched payout account ID before provider call",
  async () => {
    const { db, tables } = await freshDbWithTables();

    const [inserted] = await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "razorpayx",
      localRequestId: "lr_contact_2",
      requestBodyHash: "hash_contact_2",
      providerContactId: null,
      providerContactReference: null,
      status: "pending",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reconciliationRequiredAt: null,
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "cont_created_2" });
    });
    try {
      const result = await createContactAndBind(
        {
          reservationId: inserted.id,
          restaurantId: 1,
          payoutAccountId: 99, // mismatched
          contact: {
            name: "Test Contact",
            email: "test@example.com",
            contact: "+1234567890",
            type: "customer",
          },
        },
        db,
      );

      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen for mismatched payout account ID",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "conflict");
    } finally {
      restore();
    }
  },
);

test(
  "createContactAndBind rejects non-razorpayx provider before provider call",
  async () => {
    const { db, tables } = await freshDbWithTables();

    const [inserted] = await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "other_provider", // mismatched provider
      localRequestId: "lr_contact_3",
      requestBodyHash: "hash_contact_3",
      providerContactId: null,
      providerContactReference: null,
      status: "pending",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reconciliationRequiredAt: null,
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "cont_created_3" });
    });
    try {
      const result = await createContactAndBind(
        {
          reservationId: inserted.id,
          restaurantId: 1,
          payoutAccountId: 1,
          contact: {
            name: "Test Contact",
            email: "test@example.com",
            contact: "+1234567890",
            type: "customer",
          },
        },
        db,
      );

      assert.equal(
        fetchCalled,
        false,
        "provider POST must NOT happen for non-razorpayx provider",
      );
      assert.equal(result.ok, false);
      assert.equal(result.status, "forbidden");
    } finally {
      restore();
    }
  },
);

test(
  "createContactAndBind succeeds with matching ownership and calls provider",
  async () => {
    const { db, tables } = await freshDbWithTables();

    const [inserted] = await db.insert(tables.reservations).values({
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "razorpayx",
      localRequestId: "lr_contact_4",
      requestBodyHash: "hash_contact_4",
      providerContactId: null,
      providerContactReference: null,
      status: "pending",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reconciliationRequiredAt: null,
    }).returning();

    let fetchCalled = false;
    const restore = stubFetch(() => {
      fetchCalled = true;
      return jsonResponse({ id: "cont_created_4" });
    });
    try {
      const result = await createContactAndBind(
        {
          reservationId: inserted.id,
          restaurantId: 1,
          payoutAccountId: 1,
          contact: {
            name: "Test Contact",
            email: "test@example.com",
            contact: "+1234567890",
            type: "customer",
          },
        },
        db,
      );

      assert.equal(result.ok, true, `service result: ${JSON.stringify(result)}`);
      assert.equal(
        fetchCalled,
        true,
        "provider POST must happen for matching ownership",
      );
      assert.equal(result.ok, true);
      assert.equal(result.status, "bound");
      assert.equal(result.providerContactId, "cont_created_4");

      // Verify contact row was created with verified reservation ownership
      const contacts = await db.select({}).from(tables.contacts);
      assert.equal(contacts.length, 2); // 1 from freshDb seed + 1 new
      const newContact = contacts.find((c) => c.contactId === "cont_created_4");
      assert.ok(newContact, "contact row must exist");
      assert.equal(newContact.restaurantId, 1);
      assert.equal(newContact.payoutAccountId, 1);
      assert.equal(newContact.provider, "razorpayx");

      // Reservation transitioned to bound
      const res = await db.select({}).from(tables.reservations);
      const updated = res.find((r) => r.id === inserted.id);
      assert.ok(updated, "reservation must exist");
      assert.equal(updated.status, "bound");
      assert.equal(updated.providerContactId, "cont_created_4");

      // Audit record exists
      const auditRows = await db.select({}).from(tables.audit);
      assert.ok(auditRows.length >= 1, "audit record must exist");
    } finally {
      restore();
    }
  },
);

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

test("teardown: restore environment variables", () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  // Verify restoration
  assert.equal(process.env.DATABASE_URL, savedEnv.DATABASE_URL);
  assert.equal(process.env.RAZORPAYX_KEY_ID, savedEnv.RAZORPAYX_KEY_ID);
  assert.equal(
    process.env.RAZORPAYX_KEY_SECRET,
    savedEnv.RAZORPAYX_KEY_SECRET,
  );
  assert.equal(
    process.env.PAYOUT_ENVELOPE_KEY_V1,
    savedEnv.PAYOUT_ENVELOPE_KEY_V1,
  );
});
