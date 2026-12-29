/**
 * Dynamic and static contract tests for the RazorpayX restaurant-scoped
 * reconciliation GET route.
 *
 * Two restaurants with distinct owner keys are seeded in an in-memory
 * database. Each restaurant has fund-account reservations, contact
 * reservations, and reconciliation evidence with status
 * `reconciliation_required`. Asserts that Restaurant A can only retrieve
 * its own records and never Restaurant B's.
 *
 * Follows conventions from:
 *   tests/razorpayx-reconciliation-route.test.ts
 *   tests/razorpayx-reconciliation-evidence-route.test.ts
 *   tests/razorpayx-fund-account-selection-route.test.ts
 *   tests/beneficiary-fund-account-reservations.test.ts
 *
 * Uses an in-memory mocked database only. No PostgreSQL, no external API
 * calls, no real database access.
 *
 * Run with: npm test -- tests/razorpayx-reconciliation-restaurant-route.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";
import { eq, and } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ---------------------------------------------------------------------------
// Short-circuit server-only so modules can load outside Next.js
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const Module = require("module").Module;
const originalLoad = Module._load;

// ---------------------------------------------------------------------------
// Environment setup (must happen before dynamic imports)
// ---------------------------------------------------------------------------

const savedEnv: Record<string, string | undefined> = {};
for (const key of ["DATABASE_URL"]) {
  savedEnv[key] = process.env[key];
}
process.env.DATABASE_URL = "postgresql://localhost:5432/test";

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

function snakeToCamel(snake: string): string {
  return snake.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

function extractColumnName(ident: string): string | null {
  const m = ident.match(/"([^"]+)"\."([^"]+)"/);
  if (m) return m[2];
  const m2 = ident.match(/"([^"]+)"/);
  if (m2) return m2[1];
  return null;
}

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
// hashOwnerKey equivalent (matches src/lib/owner-key.ts)
// ---------------------------------------------------------------------------

function hashOwnerKey(ownerKey: string): string {
  return createHash("sha256").update(ownerKey).digest("hex");
}

// ---------------------------------------------------------------------------
// In-memory Drizzle mock database (with reconciliation evidence support)
// ---------------------------------------------------------------------------

class MockDatabase {
  contacts: any[] = [];
  reservations: any[] = [];
  restaurants: any[] = [];
  fundAccounts: any[] = [];
  audit: any[] = [];
  reconciliationEvidence: any[] = [];

  private nextContactId = 1;
  private nextReservationId = 1;
  private nextRestaurantId = 1;
  private nextFundAccountId = 1;
  private nextAuditId = 1;
  private nextEvidenceId = 1;

  reset(): void {
    this.contacts = [];
    this.reservations = [];
    this.restaurants = [];
    this.fundAccounts = [];
    this.audit = [];
    this.reconciliationEvidence = [];
    this.nextContactId = 1;
    this.nextReservationId = 1;
    this.nextRestaurantId = 1;
    this.nextFundAccountId = 1;
    this.nextAuditId = 1;
    this.nextEvidenceId = 1;
  }

  seedRestaurant(overrides: Record<string, any> = {}): any {
    const { id: overrideId, ...rest } = overrides;
    let id: number;
    if (typeof overrideId === "number" && Number.isInteger(overrideId)) {
      id = overrideId;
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
      ownerKeyHash: null,
      ...rest,
    };
    if (this.restaurants.some((r) => r.id === id)) {
      throw new Error(`Duplicate restaurant ID: ${id}`);
    }
    this.restaurants.push(row);
    return row;
  }

  seedFundAccountReservation(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: this.nextReservationId++,
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      localRequestId: `lr_${this.nextReservationId}`,
      requestBodyHash: "hash_" + this.nextReservationId,
      providerContactId: "cont_" + this.nextReservationId,
      payoutAccountReference: "ref_" + this.nextReservationId,
      destinationVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      errorCode: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reconciliationRequiredAt: new Date(),
      ...overrides,
    };
    this.reservations.push(row);
    return row;
  }

  seedContactReservation(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: this.nextReservationId++,
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "razorpayx",
      localRequestId: `lr_${this.nextReservationId}`,
      requestBodyHash: "hash_" + this.nextReservationId,
      providerContactId: "cont_" + this.nextReservationId,
      providerContactReference: "cont_ref_" + this.nextReservationId,
      errorCode: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      reconciliationRequiredAt: new Date(),
      ...overrides,
    };
    this.reservations.push(row);
    return row;
  }

  seedReconciliationEvidence(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: this.nextEvidenceId++,
      restaurantId: 1,
      contactReservationId: null,
      fundAccountReservationId: null,
      eventType: "evidence_added",
      recordedBy: "owner-key:1",
      evidenceNote: "Test evidence",
      evidenceReference: null,
      createdAt: new Date(),
      ...overrides,
    };
    this.reconciliationEvidence.push(row);
    return row;
  }

  // ------------------------------------------------------------------
  // Query builder entry points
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
    const evidenceSnap = JSON.parse(JSON.stringify(this.reconciliationEvidence));
    const nextIds = {
      contact: this.nextContactId,
      reservation: this.nextReservationId,
      restaurant: this.nextRestaurantId,
      fundAccount: this.nextFundAccountId,
      audit: this.nextAuditId,
      evidence: this.nextEvidenceId,
    };

    return callback(this).then(
      (result) => result,
      (error) => {
        this.contacts = contactsSnap;
        this.reservations = reservationsSnap;
        this.restaurants = restaurantsSnap;
        this.fundAccounts = fundAccountsSnap;
        this.audit = auditSnap;
        this.reconciliationEvidence = evidenceSnap;
        this.nextContactId = nextIds.contact;
        this.nextReservationId = nextIds.reservation;
        this.nextRestaurantId = nextIds.restaurant;
        this.nextFundAccountId = nextIds.fundAccount;
        this.nextAuditId = nextIds.audit;
        this.nextEvidenceId = nextIds.evidence;
        throw error;
      },
    );
  }

  // ------------------------------------------------------------------
  // Public execution methods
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

  private rowsForTable(table: any): any[] {
    if (table && "contactReferenceId" in table) return this.contacts;
    if (table && "requestBodyHash" in table) return this.reservations;
    if (table && "slug" in table) return this.restaurants;
    if (table && "fundAccountId" in table) return this.fundAccounts;
    if (table && "newStatus" in table) return this.audit;
    if (table && "evidenceNote" in table) return this.reconciliationEvidence;
    return [];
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

  orderBy(_descriptor: any): MockQueryBuilder {
    // Ordering is not evaluated by the mock; static tests verify desc() usage.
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
// Test fixtures
// ---------------------------------------------------------------------------

function freshDb(): MockDatabase {
  const db = new MockDatabase();
  db.reset();
  return db;
}

function makeGetRequest(restaurantId: number, ownerKey?: string): Request {
  const headers: Record<string, string> = {
    "x-restaurant-id": String(restaurantId),
  };
  if (ownerKey !== undefined) {
    headers["x-owner-key"] = ownerKey;
  }
  return new Request(
    "http://localhost/api/ops/razorpayx/reconciliation/restaurant",
    {
      method: "GET",
      headers,
    },
  ) as unknown as Request;
}

// ---------------------------------------------------------------------------
// Dynamic route import with mocked @/db
// ---------------------------------------------------------------------------

let mockDb: MockDatabase;
let getHandler: any;
let keyA: string;
let keyB: string;

test("setup: mock database, seed restaurants and records, import route handler", async () => {
  mockDb = freshDb();

  keyA = "key_a_test_1234567890abcdef";
  keyB = "key_b_test_0987654321fedcba";

  // Restaurant A (id: 1) with owner key A
  mockDb.seedRestaurant({
    id: 1,
    slug: "restaurant-a",
    name: "Restaurant A",
    ownerKeyHash: hashOwnerKey(keyA),
  });
  // Restaurant B (id: 2) with owner key B
  mockDb.seedRestaurant({
    id: 2,
    slug: "restaurant-b",
    name: "Restaurant B",
    ownerKeyHash: hashOwnerKey(keyB),
  });

  // Restaurant A: fund-account reservation requiring reconciliation
  mockDb.seedFundAccountReservation({
    id: 101,
    restaurantId: 1,
    payoutAccountId: 1,
    contactRowId: 1,
    provider: "razorpayx",
    localRequestId: "lr_a_fa_1",
    requestBodyHash: "hash_a_fa_1",
    providerContactId: "cont_a_fa_1",
    payoutAccountReference: "ref_a_fa_1",
    destinationVersion: 1,
    accountType: "vpa",
    bankPayoutMode: null,
    errorCode: null,
    status: "reconciliation_required",
    createdAt: new Date("2026-12-28T10:00:00Z"),
    updatedAt: new Date("2026-12-28T10:00:00Z"),
    reconciliationRequiredAt: new Date("2026-12-28T10:00:00Z"),
  });
  // Restaurant A: contact reservation requiring reconciliation
  mockDb.seedContactReservation({
    id: 102,
    restaurantId: 1,
    payoutAccountId: 1,
    provider: "razorpayx",
    localRequestId: "lr_a_cr_1",
    requestBodyHash: "hash_a_cr_1",
    providerContactId: "cont_a_cr_1",
    providerContactReference: "cont_ref_a_cr_1",
    errorCode: null,
    status: "reconciliation_required",
    createdAt: new Date("2026-12-28T11:00:00Z"),
    updatedAt: new Date("2026-12-28T11:00:00Z"),
    reconciliationRequiredAt: new Date("2026-12-28T11:00:00Z"),
  });
  // Restaurant A: reconciliation evidence
  mockDb.seedReconciliationEvidence({
    id: 201,
    restaurantId: 1,
    contactReservationId: null,
    fundAccountReservationId: 101,
    eventType: "evidence_added",
    recordedBy: "owner-key:1",
    evidenceNote: "Restaurant A evidence note",
    evidenceReference: null,
    createdAt: new Date("2026-12-28T10:30:00Z"),
  });

  // Restaurant B: fund-account reservation requiring reconciliation
  mockDb.seedFundAccountReservation({
    id: 103,
    restaurantId: 2,
    payoutAccountId: 2,
    contactRowId: 2,
    provider: "razorpayx",
    localRequestId: "lr_b_fa_1",
    requestBodyHash: "hash_b_fa_1",
    providerContactId: "cont_b_fa_1",
    payoutAccountReference: "ref_b_fa_1",
    destinationVersion: 1,
    accountType: "bank_account",
    bankPayoutMode: "IMPS",
    errorCode: null,
    status: "reconciliation_required",
    createdAt: new Date("2026-12-28T12:00:00Z"),
    updatedAt: new Date("2026-12-28T12:00:00Z"),
    reconciliationRequiredAt: new Date("2026-12-28T12:00:00Z"),
  });
  // Restaurant B: contact reservation requiring reconciliation
  mockDb.seedContactReservation({
    id: 104,
    restaurantId: 2,
    payoutAccountId: 2,
    provider: "razorpayx",
    localRequestId: "lr_b_cr_1",
    requestBodyHash: "hash_b_cr_1",
    providerContactId: "cont_b_cr_1",
    providerContactReference: "cont_ref_b_cr_1",
    errorCode: null,
    status: "reconciliation_required",
    createdAt: new Date("2026-12-28T13:00:00Z"),
    updatedAt: new Date("2026-12-28T13:00:00Z"),
    reconciliationRequiredAt: new Date("2026-12-28T13:00:00Z"),
  });
  // Restaurant B: reconciliation evidence
  mockDb.seedReconciliationEvidence({
    id: 202,
    restaurantId: 2,
    contactReservationId: 104,
    fundAccountReservationId: null,
    eventType: "evidence_added",
    recordedBy: "owner-key:2",
    evidenceNote: "Restaurant B evidence note",
    evidenceReference: null,
    createdAt: new Date("2026-12-28T13:30:00Z"),
  });

  Module._load = function (request: string, parent: any, isMain: boolean) {
    if (request === "server-only") {
      return { __esModule: true, default: {} };
    }
    if (request === "@/db" || request.includes("src/db/index")) {
      return { db: mockDb };
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    const mod = await import(
      "../src/app/api/ops/razorpayx/reconciliation/restaurant/route.ts"
    );
    getHandler = mod.GET;
    assert.ok(typeof getHandler === "function", "GET handler must be exported");
  } finally {
    Module._load = originalLoad;
  }
});

// ---------------------------------------------------------------------------
// Static contract tests (read route source)
// ---------------------------------------------------------------------------

const ROUTE_SOURCE = readFileSync(
  join(process.cwd(), "src/app/api/ops/razorpayx/reconciliation/restaurant/route.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

test("route exports only GET", () => {
  const functionExports = ROUTE_SOURCE.match(/^export async function (\w+)\(/gm);
  assert.ok(functionExports, "route must export at least one handler");
  const handlerNames = functionExports.map(
    (m) => m.match(/^export async function (\w+)\(/)?.[1],
  );
  assert.deepEqual(handlerNames, ["GET"], "GET must be the only exported handler");
});

test("requireOwnerKeyForRestaurant runs before database queries", () => {
  const authIndex = ROUTE_SOURCE.indexOf("requireOwnerKeyForRestaurant(req, restaurantId)");
  const firstDbIndex = ROUTE_SOURCE.indexOf(".select({");
  assert.ok(authIndex !== -1, "requireOwnerKeyForRestaurant must be called");
  assert.ok(firstDbIndex !== -1, "database query must be present");
  assert.ok(
    authIndex < firstDbIndex,
    "authentication must run before the first database query",
  );
});

test("auth denial is returned before any database query", () => {
  const authIndex = ROUTE_SOURCE.indexOf("if (!auth.ok)");
  const firstDbIndex = ROUTE_SOURCE.indexOf(".select({");
  assert.ok(authIndex !== -1, "auth denial check must be present");
  assert.ok(
    authIndex < firstDbIndex,
    "auth denial must be returned before the first database query",
  );
});

test("all three queries filter using auth.restaurantId", () => {
  const faFilter = ROUTE_SOURCE.includes(
    'eq(merchantPayoutRazorpayxFundAccountReservations.restaurantId, auth.restaurantId)',
  );
  const crFilter = ROUTE_SOURCE.includes(
    'eq(merchantPayoutRazorpayxContactReservations.restaurantId, auth.restaurantId)',
  );
  const evFilter = ROUTE_SOURCE.includes(
    'eq(merchantPayoutRazorpayxReconciliationEvidence.restaurantId, auth.restaurantId)',
  );
  assert.ok(faFilter, "fund-account query must filter by auth.restaurantId");
  assert.ok(crFilter, "contact query must filter by auth.restaurantId");
  assert.ok(evFilter, "evidence query must filter by auth.restaurantId");
});

test("no ops-token authentication fallback exists", () => {
  assert.ok(
    !ROUTE_SOURCE.includes("requireOpsToken"),
    "route must not use requireOpsToken (ops-token fallback)",
  );
  assert.ok(
    !ROUTE_SOURCE.includes("authenticateMerchantPayoutOps"),
    "route must not use authenticateMerchantPayoutOps",
  );
});

test("sensitive fields are not selected", () => {
  const forbiddenFields = [
    "encryptedDestination",
    "contactIdentityHash",
    "contactIdentityHashKeyVersion",
    "requestBodyHash",
    "errorDetail",
    "destinationFingerprint",
    "destinationFingerprintKeyVersion",
    "destinationEncryptionKeyVersion",
    "resolutionEvidence",
  ];
  for (const field of forbiddenFields) {
    assert.ok(
      !ROUTE_SOURCE.includes(field),
      `field ${field} must not be selected or returned`,
    );
  }
});

test("all three queries use newest-first ordering", () => {
  assert.match(
    ROUTE_SOURCE,
    /desc\(merchantPayoutRazorpayxFundAccountReservations\.createdAt\)/,
    "fund-account results must be ordered by createdAt descending",
  );
  assert.match(
    ROUTE_SOURCE,
    /desc\(merchantPayoutRazorpayxContactReservations\.createdAt\)/,
    "contact results must be ordered by createdAt descending",
  );
  assert.match(
    ROUTE_SOURCE,
    /desc\(merchantPayoutRazorpayxReconciliationEvidence\.createdAt\)/,
    "evidence results must be ordered by createdAt descending",
  );
});

test("all three queries have a 100-record limit", () => {
  const limitMatches = ROUTE_SOURCE.match(/\.limit\(100\)/g);
  assert.ok(limitMatches, "all queries must have a limit");
  assert.equal(
    limitMatches.length,
    3,
    "all three queries must be limited to 100",
  );
});

test("success and failure responses use Cache-Control no-store", () => {
  const noStoreCount = (ROUTE_SOURCE.match(/Cache-Control":\s*"no-store"/g) ?? []).length;
  assert.ok(
    noStoreCount >= 2,
    "success and error responses must set Cache-Control: no-store",
  );
});

test("route contains no provider HTTP calls or database mutations", () => {
  assert.ok(
    !ROUTE_SOURCE.includes("fetch("),
    "route must not call fetch (no provider HTTP calls)",
  );
  assert.ok(
    !ROUTE_SOURCE.includes(".insert("),
    "route must not insert records",
  );
  assert.ok(
    !ROUTE_SOURCE.includes(".update("),
    "route must not update records",
  );
  assert.ok(
    !ROUTE_SOURCE.includes(".delete("),
    "route must not delete records",
  );
});

// ---------------------------------------------------------------------------
// Dynamic tests: authentication and tenant isolation
// ---------------------------------------------------------------------------

test("valid owner key returns HTTP 200", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);
  assert.ok(Array.isArray(json.reservations));
  assert.ok(Array.isArray(json.contactReservations));
  assert.ok(Array.isArray(json.evidence));
});

test("wrong owner key returns HTTP 401", async () => {
  const result = await getHandler(makeGetRequest(1, "wrong_key_that_does_not_match"));
  assert.equal(result.status, 401);
  const json = await result.json();
  assert.equal(json.ok, false);
});

test("missing owner key returns HTTP 401", async () => {
  const result = await getHandler(makeGetRequest(1));
  assert.equal(result.status, 401);
  const json = await result.json();
  assert.equal(json.ok, false);
});

test("Restaurant A key requesting Restaurant B returns HTTP 401", async () => {
  const result = await getHandler(makeGetRequest(2, keyA));
  assert.equal(result.status, 401);
  const json = await result.json();
  assert.equal(json.ok, false);
});

test("invalid restaurant ID returns HTTP 400", async () => {
  const result = await getHandler(makeGetRequest(0, keyA));
  assert.equal(result.status, 400);
  const json = await result.json();
  assert.equal(json.ok, false);
});

test("invalid restaurant ID string returns HTTP 400", async () => {
  const rejectionIndex = ROUTE_SOURCE.indexOf('{ ok: false, error: "Invalid restaurant ID" }');
  const firstDbIndex = ROUTE_SOURCE.indexOf(".select({");
  assert.ok(
    rejectionIndex !== -1 && firstDbIndex !== -1 && rejectionIndex < firstDbIndex,
    "invalid ID rejection must occur before any database query",
  );

  for (const invalidId of ["abc", "1.5", String(Number.MAX_SAFE_INTEGER + 1)]) {
    const result = await new Promise<Response>((resolve) => {
      const req = new Request(
        "http://localhost/api/ops/razorpayx/reconciliation/restaurant",
        {
          method: "GET",
          headers: {
            "x-restaurant-id": invalidId,
            "x-owner-key": keyA,
          },
        },
      ) as unknown as Request;
      resolve(getHandler(req));
    });
    assert.equal(result.status, 400);
    const json = await result.json();
    assert.deepEqual(json, { ok: false, error: "Invalid restaurant ID" });
    assert.equal(result.headers.get("cache-control"), "no-store");
  }
});

test("unknown restaurant returns HTTP 404", async () => {
  const result = await getHandler(makeGetRequest(999, keyA));
  assert.equal(result.status, 404);
  const json = await result.json();
  assert.equal(json.ok, false);
});

test("successful response includes Cache-Control: no-store", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("error response includes Cache-Control: no-store", async () => {
  const result = await getHandler(makeGetRequest(1, "wrong_key"));
  assert.equal(result.status, 401);
  assert.equal(result.headers.get("cache-control"), "no-store");
});

test("Restaurant A receives only its own fund-account reservations", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);

  // All returned reservations must belong to Restaurant A
  for (const r of json.reservations) {
    assert.equal(r.restaurantId, 1, `reservation id ${r.id} belongs to wrong restaurant`);
  }

  // Restaurant B's reservation IDs must not appear
  const bReservationIds = json.reservations.map((r: any) => r.id);
  assert.ok(!bReservationIds.includes(103), "Restaurant B fund-account reservation must not appear");
});

test("Restaurant A receives only its own contact reservations", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);

  for (const r of json.contactReservations) {
    assert.equal(r.restaurantId, 1, `contact reservation id ${r.id} belongs to wrong restaurant`);
  }

  assert.ok(
    !json.contactReservations.some((r: any) => r.id === 104),
    "Restaurant B contact reservation must not appear",
  );
});

test("Restaurant A receives only its own reconciliation evidence", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);

  for (const e of json.evidence) {
    assert.equal(e.restaurantId, 1, `evidence id ${e.id} belongs to wrong restaurant`);
  }

  assert.ok(
    !json.evidence.some((e: any) => e.id === 202),
    "Restaurant B evidence must not appear",
  );
});

test("Restaurant B records never appear in Restaurant A response", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  const json = await result.json();

  const allIds = [
    ...json.reservations.map((r: any) => r.id),
    ...json.contactReservations.map((r: any) => r.id),
    ...json.evidence.map((e: any) => e.id),
  ];

  // Restaurant B's record IDs
  assert.ok(!allIds.includes(103), "Restaurant B fund-account reservation must not appear");
  assert.ok(!allIds.includes(104), "Restaurant B contact reservation must not appear");
  assert.ok(!allIds.includes(202), "Restaurant B evidence must not appear");
});

test("all three response arrays verified independently for tenant isolation", async () => {
  const result = await getHandler(makeGetRequest(1, keyA));
  assert.equal(result.status, 200);
  const json = await result.json();

  // Verify each array independently
  for (const r of json.reservations) {
    assert.equal(r.restaurantId, 1);
  }
  for (const r of json.contactReservations) {
    assert.equal(r.restaurantId, 1);
  }
  for (const e of json.evidence) {
    assert.equal(e.restaurantId, 1);
  }

  // Restaurant A should have its own records
  assert.ok(json.reservations.length > 0, "Restaurant A should have fund-account reservations");
  assert.ok(json.contactReservations.length > 0, "Restaurant A should have contact reservations");
  assert.ok(json.evidence.length > 0, "Restaurant A should have reconciliation evidence");
});

test("Restaurant B can retrieve its own records with its own key", async () => {
  const result = await getHandler(makeGetRequest(2, keyB));
  assert.equal(result.status, 200);
  const json = await result.json();
  assert.equal(json.ok, true);

  for (const r of json.reservations) {
    assert.equal(r.restaurantId, 2);
  }
  for (const r of json.contactReservations) {
    assert.equal(r.restaurantId, 2);
  }
  for (const e of json.evidence) {
    assert.equal(e.restaurantId, 2);
  }
});
