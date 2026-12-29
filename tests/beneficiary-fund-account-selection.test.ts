/**
 * Execution-based tests for selectRazorpayXFundAccount.
 *
 * Uses an isolated in-memory Drizzle mock passed through the service's
 * optional database parameter. No external providers, no real database.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Short-circuit server-only so the service module can load outside Next.js
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;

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
]) {
  savedEnv[key] = process.env[key];
}

process.env.DATABASE_URL = "postgresql://localhost:5432/test";
process.env.RAZORPAYX_KEY_ID = "rk_test_1234567890";
process.env.RAZORPAYX_KEY_SECRET = "sk_test_1234567890abcdef";
process.env.RAZORPAYX_ACCOUNT_NUMBER = "test_account_123456";
process.env.PAYOUT_ENVELOPE_KEY_V1 = "0123456789abcdef0123456789abcdef";

// ---------------------------------------------------------------------------
// Dynamic service import
// ---------------------------------------------------------------------------

let selectRazorpayXFundAccount: any;

test("setup: imports selectRazorpayXFundAccount from service module", async () => {
  // Patch the CJS module loader so "server-only" short-circuits during import.
  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === "server-only") {
      return { __esModule: true, default: {} };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const mod = await import("../src/lib/razorpayx-payouts-service.ts");
    selectRazorpayXFundAccount = mod.selectRazorpayXFundAccount;
    assert.ok(
      typeof selectRazorpayXFundAccount === "function",
      "selectRazorpayXFundAccount must be exported as a function",
    );
  } finally {
    // Restore the original loader so later imports behave normally.
    Module._load = originalLoad;
  }
});

// ---------------------------------------------------------------------------
// PgDialect for compiling Drizzle conditions
// ---------------------------------------------------------------------------

const dialect = new PgDialect();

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
 * Evaluate a compiled condition SQL string against a single mock row.
 */
function evaluateCondition(sql: string, params: any[], row: any): boolean {
  let trimmed = sql.trim();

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

  let depth = 0;
  for (let i = 0; i <= trimmed.length - 5; i++) {
    if (trimmed[i] === "(") depth++;
    if (trimmed[i] === ")") depth--;
    if (depth === 0 && trimmed.slice(i, i + 5).toLowerCase() === " and ") {
      return (
        evaluateCondition(trimmed.slice(0, i), params, row) &&
        evaluateCondition(trimmed.slice(i + 5), params, row)
      );
    }
  }

  const inMatch = trimmed.match(
    /^"([^"]+)"\."([^"]+)"\s+IN\s*\(([^)]*)\)$/i,
  );
  if (inMatch) {
    const col = snakeToCamel(inMatch[2]);
    const values = inMatch[3].split(",").map((ref) => {
      const n = Number(ref.trim().replace("$", "")) - 1;
      return params[n];
    });
    return values.includes(row[col]);
  }

  const eqMatch = trimmed.match(
    /^"([^"]+)"\."([^"]+)"\s*=\s*\$(\d+)$/i,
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
  db.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
  db.seedContact({
    id: 1,
    restaurantId: 1,
    payoutAccountId: 1,
    providerContactId: "cont_r1_pa1",
    status: "current",
  });
  return db;
}

async function schemaTables(): Promise<{
  restaurants: any;
  fundAccounts: any;
  audit: any;
}> {
  const mod = await import("../src/db/schema");
  return {
    restaurants: mod.restaurants,
    fundAccounts: mod.merchantPayoutRazorpayxFundAccounts,
    audit: mod.merchantPayoutRazorpayxContactAudit,
  };
}

async function freshDbWithTables(): Promise<{ db: MockDatabase; tables: any }> {
  const db = freshDb();
  const tables = await schemaTables();
  return { db, tables };
}

function seedFundAccount(
  db: MockDatabase,
  overrides: Record<string, any> = {},
): any {
  const row: any = {
    id: overrides.id ?? db["nextFundAccountId"] ?? 1,
    restaurantId: 1,
    payoutAccountId: 1,
    contactRowId: 1,
    provider: "razorpayx",
    providerContactId: "cont_r1_pa1",
    payoutAccountReference: "ref_test",
    destinationVersion: 1,
    destinationFingerprint: "fp_test",
    destinationFingerprintKeyVersion: 1,
    accountType: "vpa",
    bankPayoutMode: null,
    fundAccountId: `fa_${overrides.id ?? "x"}`,
    localRequestId: `lr_${overrides.id ?? "x"}`,
    encryptedDestination: "enc_test",
    destinationEncryptionKeyVersion: 1,
    selectionStatus: "pending",
    providerBindingStatus: "bound",
    createdAt: new Date(),
    updatedAt: new Date(),
    madeCurrentAt: null,
    replacedAt: null,
    boundAt: null,
    ...overrides,
  };
  db.fundAccounts.push(row);
  return row;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test(
  "1. Initial pending beneficiary becomes current",
  async () => {
    const { db, tables } = await freshDbWithTables();

    seedFundAccount(db, {
      id: 10,
      selectionStatus: "pending",
      providerBindingStatus: "bound",
      fundAccountId: "fa_pending_1",
      localRequestId: "lr_pending_1",
    });

    const result = await selectRazorpayXFundAccount(
      { restaurantId: 1, fundAccountRowId: 10, actor: "actor-1", reason: "initial selection" },
      db,
    );

    assert.equal(result.fundAccountRowId, 10);
    assert.equal(result.providerFundAccountId, "fa_pending_1");

    const fa = await db.select({}).from(tables.fundAccounts);
    assert.equal(fa.length, 1);
    assert.equal(fa[0].selectionStatus, "current");
    assert.ok(fa[0].madeCurrentAt, "madeCurrentAt must be set");
    assert.equal(fa[0].providerBindingStatus, "bound");

    const audit = await db.select({}).from(tables.audit);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].newStatus, "current");
    assert.equal(audit[0].contactId, 1);
    assert.equal(audit[0].restaurantId, 1);
    assert.equal(audit[0].changedBy, "actor-1");
    assert.equal(audit[0].reason, "initial selection");
    assert.equal(audit[0].previousValues.selectionStatus, "pending");
    assert.equal(audit[0].newValues.selectionStatus, "current");
  },
);

test(
  "2. Selecting a new pending beneficiary replaces the existing current beneficiary atomically",
  async () => {
    const { db, tables } = await freshDbWithTables();

    // Existing current fund account
    seedFundAccount(db, {
      id: 10,
      selectionStatus: "current",
      providerBindingStatus: "bound",
      fundAccountId: "fa_current_1",
      localRequestId: "lr_current_1",
      madeCurrentAt: new Date(),
    });

    // Pending fund account to select
    seedFundAccount(db, {
      id: 11,
      selectionStatus: "pending",
      providerBindingStatus: "bound",
      fundAccountId: "fa_pending_1",
      localRequestId: "lr_pending_1",
    });

    const result = await selectRazorpayXFundAccount(
      { restaurantId: 1, fundAccountRowId: 11, actor: "actor-2", reason: "switch beneficiary" },
      db,
    );

    assert.equal(result.fundAccountRowId, 11);
    assert.equal(result.providerFundAccountId, "fa_pending_1");

    const fa = await db.select({}).from(tables.fundAccounts);
    assert.equal(fa.length, 2);

    const current = fa.find((r) => r.selectionStatus === "current");
    assert.ok(current, "one fund account must be current");
    assert.equal(current.id, 11);
    assert.equal(current.fundAccountId, "fa_pending_1");
    assert.ok(current.madeCurrentAt);

    const replaced = fa.find((r) => r.selectionStatus === "replaced");
    assert.ok(replaced, "previous current must be replaced");
    assert.equal(replaced.id, 10);
    assert.equal(replaced.fundAccountId, "fa_current_1");
    assert.ok(replaced.replacedAt);

    const audit = await db.select({}).from(tables.audit);
    assert.equal(audit.length, 2);

    const superseded = audit.find((a) => a.newStatus === "superseded");
    assert.ok(superseded);
    assert.equal(superseded.contactId, 1);
    assert.equal(superseded.newValues.selectionStatus, "replaced");
    assert.equal(superseded.newValues.fundAccountRowId, 10);
    assert.equal(superseded.changedBy, "actor-2");
    assert.equal(superseded.reason, "switch beneficiary");

    const promoted = audit.find((a) => a.newStatus === "current");
    assert.ok(promoted);
    assert.equal(promoted.contactId, 1);
    assert.equal(promoted.newValues.selectionStatus, "current");
    assert.equal(promoted.newValues.fundAccountRowId, 11);
    assert.equal(promoted.changedBy, "actor-2");
    assert.equal(promoted.reason, "switch beneficiary");
  },
);

test(
  "3. Selecting an already-current beneficiary is idempotent and creates no audit entries",
  async () => {
    const { db, tables } = await freshDbWithTables();

    seedFundAccount(db, {
      id: 10,
      selectionStatus: "current",
      providerBindingStatus: "bound",
      fundAccountId: "fa_current_1",
      localRequestId: "lr_current_1",
      madeCurrentAt: new Date(),
    });

    const result = await selectRazorpayXFundAccount(
      { restaurantId: 1, fundAccountRowId: 10, actor: "actor-3", reason: "reselect current" },
      db,
    );

    assert.equal(result.fundAccountRowId, 10);
    assert.equal(result.providerFundAccountId, "fa_current_1");

    const fa = await db.select({}).from(tables.fundAccounts);
    assert.equal(fa.length, 1);
    assert.equal(fa[0].selectionStatus, "current");

    const audit = await db.select({}).from(tables.audit);
    assert.equal(audit.length, 0, "no audit entries on idempotent reselect");
  },
);

test(
  "4. Reject missing restaurant",
  async () => {
    const { db, tables } = await freshDbWithTables();

    seedFundAccount(db, {
      id: 10,
      selectionStatus: "pending",
      providerBindingStatus: "bound",
      fundAccountId: "fa_pending_1",
      localRequestId: "lr_pending_1",
    });

    await assert.rejects(
      selectRazorpayXFundAccount(
        { restaurantId: 999, fundAccountRowId: 10, actor: "actor-4", reason: "missing restaurant" },
        db,
      ),
      /Restaurant 999 not found/,
    );
  },
);

test(
  "5. Reject missing beneficiary",
  async () => {
    const { db, tables } = await freshDbWithTables();

    await assert.rejects(
      selectRazorpayXFundAccount(
        { restaurantId: 1, fundAccountRowId: 999, actor: "actor-5", reason: "missing beneficiary" },
        db,
      ),
      /Fund account 999 not found for restaurant 1/,
    );
  },
);

test(
  "6. Reject unbound beneficiary",
  async () => {
    const { db, tables } = await freshDbWithTables();

    seedFundAccount(db, {
      id: 10,
      selectionStatus: "pending",
      providerBindingStatus: "unbound",
      fundAccountId: null,
      localRequestId: "lr_unbound_1",
    });

    await assert.rejects(
      selectRazorpayXFundAccount(
        { restaurantId: 1, fundAccountRowId: 10, actor: "actor-6", reason: "unbound beneficiary" },
        db,
      ),
      /not bound to a provider fund account/,
    );
  },
);

test(
  "7. Reject failed, replaced, and reconciliation-required beneficiaries",
  async () => {
    const { db, tables } = await freshDbWithTables();

    seedFundAccount(db, {
      id: 10,
      selectionStatus: "failed",
      providerBindingStatus: "bound",
      fundAccountId: "fa_failed_1",
      localRequestId: "lr_failed_1",
    });
    seedFundAccount(db, {
      id: 11,
      selectionStatus: "replaced",
      providerBindingStatus: "bound",
      fundAccountId: "fa_replaced_1",
      localRequestId: "lr_replaced_1",
    });
    seedFundAccount(db, {
      id: 12,
      selectionStatus: "reconciliation_required",
      providerBindingStatus: "bound",
      fundAccountId: "fa_recon_1",
      localRequestId: "lr_recon_1",
    });

    for (const rowId of [10, 11, 12]) {
      await assert.rejects(
        selectRazorpayXFundAccount(
          {
            restaurantId: 1,
            fundAccountRowId: rowId,
            actor: "actor-7",
            reason: "non-selectable status",
          },
          db,
        ),
        /is not selectable/,
      );
    }

    // None should have changed
    const fa = await db.select({}).from(tables.fundAccounts);
    assert.equal(fa.length, 3);
    assert.equal(fa.find((r) => r.id === 10).selectionStatus, "failed");
    assert.equal(fa.find((r) => r.id === 11).selectionStatus, "replaced");
    assert.equal(fa.find((r) => r.id === 12).selectionStatus, "reconciliation_required");

    const audit = await db.select({}).from(tables.audit);
    assert.equal(audit.length, 0);
  },
);

test(
  "8. Roll back both status changes and audit inserts when a transaction fails",
  async () => {
    const { db, tables } = await freshDbWithTables();

    // Existing current fund account
    seedFundAccount(db, {
      id: 10,
      selectionStatus: "current",
      providerBindingStatus: "bound",
      fundAccountId: "fa_current_1",
      localRequestId: "lr_current_1",
      madeCurrentAt: new Date(),
    });

    // Pending fund account to select
    seedFundAccount(db, {
      id: 11,
      selectionStatus: "pending",
      providerBindingStatus: "bound",
      fundAccountId: "fa_pending_1",
      localRequestId: "lr_pending_1",
    });

    const originalTransaction = db.transaction.bind(db);
    let updateCalls = 0;
    db.transaction = async (callback: (tx: MockDatabase) => Promise<any>) => {
      return originalTransaction(async (tx) => {
        updateCalls = 0;
        const originalUpdate = tx.update.bind(tx);
        tx.update = function (table: any) {
          updateCalls++;
          const result = originalUpdate(table);
          if (updateCalls === 2) {
            throw new Error("simulated transaction failure");
          }
          return result;
        };
        try {
          return await callback(tx);
        } finally {
          tx.update = originalUpdate;
        }
      });
    };

    await assert.rejects(
      selectRazorpayXFundAccount(
        { restaurantId: 1, fundAccountRowId: 11, actor: "actor-8", reason: "rollback test" },
        db,
      ),
      /simulated transaction failure/,
    );

    db.transaction = originalTransaction;

    // Verify rollback: both fund accounts unchanged
    const fa = await db.select({}).from(tables.fundAccounts);
    assert.equal(fa.length, 2);
    const current = fa.find((r) => r.id === 10);
    const pending = fa.find((r) => r.id === 11);
    assert.ok(current);
    assert.ok(pending);
    assert.equal(current.selectionStatus, "current");
    assert.equal(pending.selectionStatus, "pending");

    // No audit entries
    const audit = await db.select({}).from(tables.audit);
    assert.equal(audit.length, 0);
  },
);

test(
  "9. Reject invalid restaurantId and fundAccountRowId before any database operation",
  async () => {
    let databaseOperationCount = 0;
    const forbiddenDb: any = new Proxy({}, {
      get(_target, property) {
        databaseOperationCount++;
        throw new Error(`database operation ${String(property)} must not be called`);
      },
    });

    const cases: Array<{ restaurantId: any; fundAccountRowId: any; expectedError: string }> = [
      { restaurantId: 0, fundAccountRowId: 10, expectedError: "restaurantId must be a positive integer." },
      { restaurantId: -1, fundAccountRowId: 10, expectedError: "restaurantId must be a positive integer." },
      { restaurantId: 1.5, fundAccountRowId: 10, expectedError: "restaurantId must be a positive integer." },
      { restaurantId: Number.MAX_SAFE_INTEGER + 1, fundAccountRowId: 10, expectedError: "restaurantId must be a positive integer." },
      { restaurantId: 1, fundAccountRowId: 0, expectedError: "fundAccountRowId must be a positive integer." },
      { restaurantId: 1, fundAccountRowId: -5, expectedError: "fundAccountRowId must be a positive integer." },
      { restaurantId: 1, fundAccountRowId: 2.5, expectedError: "fundAccountRowId must be a positive integer." },
      { restaurantId: 1, fundAccountRowId: Number.MAX_SAFE_INTEGER + 1, expectedError: "fundAccountRowId must be a positive integer." },
    ];

    for (const { restaurantId, fundAccountRowId, expectedError } of cases) {
      databaseOperationCount = 0;
      await assert.rejects(
        selectRazorpayXFundAccount(
          { restaurantId, fundAccountRowId, actor: "actor-9", reason: "invalid id validation" },
          forbiddenDb,
        ),
        (error: unknown) => error instanceof Error && error.message === expectedError,
      );
      assert.equal(databaseOperationCount, 0, "invalid IDs must reject before any database operation");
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
  assert.equal(process.env.DATABASE_URL, savedEnv.DATABASE_URL);
  assert.equal(process.env.RAZORPAYX_KEY_ID, savedEnv.RAZORPAYX_KEY_ID);
  assert.equal(process.env.RAZORPAYX_KEY_SECRET, savedEnv.RAZORPAYX_KEY_SECRET);
  assert.equal(process.env.PAYOUT_ENVELOPE_KEY_V1, savedEnv.PAYOUT_ENVELOPE_KEY_V1);
});
