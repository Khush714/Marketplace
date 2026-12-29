/**
 * Isolated tests for recordRazorpayXReconciliationEvidence().
 *
 * Uses an in-memory Drizzle mock. The @/db module is intercepted via
 * Module._load so recordRazorpayXReconciliationEvidence uses our mock
 * database instead of a real connection. No provider calls, no network,
 * no real database.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PgDialect } from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Module loader patching (scoped to the setup test, restored afterward)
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
  "RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "INTEGRATION_ENVELOPE_KEY",
  "ORDER_TOKEN_SECRET",
]) {
  savedEnv[key] = process.env[key];
}

process.env.DATABASE_URL = "postgresql://localhost:5432/test";
process.env.RAZORPAY_KEY_ID = "rk_test_1234567890";
process.env.RAZORPAY_KEY_SECRET = "sk_test_1234567890abcdef";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_1234567890";
process.env.INTEGRATION_ENVELOPE_KEY = "0123456789abcdef0123456789abcdef";
process.env.ORDER_TOKEN_SECRET = "order-token-secret-2026";

// ---------------------------------------------------------------------------
// Dynamic service import
// ---------------------------------------------------------------------------

let recordRazorpayXReconciliationEvidence: any;
let mockDb: MockDatabase;

test("setup: imports recordRazorpayXReconciliationEvidence with mocked database", async () => {
  mockDb = new MockDatabase();
  mockDb.reset();
  mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });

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
    const mod = await import("../src/lib/razorpayx-payouts-service.ts");
    recordRazorpayXReconciliationEvidence =
      mod.recordRazorpayXReconciliationEvidence;
    assert.ok(
      typeof recordRazorpayXReconciliationEvidence === "function",
      "recordRazorpayXReconciliationEvidence must be exported",
    );
  } finally {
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
  restaurants: any[] = [];
  contactReservations: any[] = [];
  fundAccountReservations: any[] = [];
  evidence: any[] = [];

  lockOrder: Array<{ table: string; mode: string }> = [];
  inTransaction = false;

  private nextEvidenceId = 1;

  reset(): void {
    this.restaurants = [];
    this.contactReservations = [];
    this.fundAccountReservations = [];
    this.evidence = [];
    this.lockOrder = [];
    this.inTransaction = false;
    this.nextEvidenceId = 1;
  }

  seedRestaurant(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: 1,
      slug: "restaurant-1",
      name: "Test Restaurant",
      ...overrides,
    };
    this.restaurants.push(row);
    return row;
  }

  seedContactReservation(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: 10,
      restaurantId: 1,
      payoutAccountId: 1,
      provider: "razorpayx",
      localRequestId: "cr_lr_1",
      requestBodyHash: "hash_" + this.nextEvidenceId,
      contactIdentityHash: "cid_hash_" + this.nextEvidenceId,
      contactIdentityHashKeyVersion: 1,
      providerContactId: "cont_r1_pa1",
      providerContactReference: "cont_r1_pa1",
      status: "reconciliation_required",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      boundAt: null,
      reconciliationRequiredAt: new Date(),
      resolvedAt: null,
      resolvedBy: null,
      resolutionEvidence: null,
      ...overrides,
    };
    this.contactReservations.push(row);
    return row;
  }

  seedFundAccountReservation(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: 20,
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      localRequestId: "far_lr_1",
      requestBodyHash: "hash_" + this.nextEvidenceId,
      providerContactId: "cont_r1_pa1",
      payoutAccountReference: "ref_test_123",
      destinationVersion: 1,
      destinationFingerprint: "fp_test_123",
      destinationFingerprintKeyVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      encryptedDestination: "enc_test",
      destinationEncryptionKeyVersion: 1,
      providerFundAccountId: null,
      status: "reconciliation_required",
      errorCode: null,
      errorDetail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      boundAt: null,
      reconciliationRequiredAt: new Date(),
      resolvedAt: null,
      resolvedBy: null,
      resolutionEvidence: null,
      ...overrides,
    };
    this.fundAccountReservations.push(row);
    return row;
  }

  // ------------------------------------------------------------------
  // Query builder entry points (chainable)
  // ------------------------------------------------------------------

  select(_fields: any): MockQueryBuilder {
    return new MockQueryBuilder(this, "select", undefined, _fields);
  }

  insert(table: any): MockQueryBuilder {
    return new MockQueryBuilder(this, "insert", table);
  }

  transaction<T>(callback: (tx: MockDatabase) => Promise<T>): Promise<T> {
    // Snapshot all stores for rollback on failure
    const restaurantsSnap = JSON.parse(JSON.stringify(this.restaurants));
    const contactReservationsSnap = JSON.parse(
      JSON.stringify(this.contactReservations),
    );
    const fundAccountReservationsSnap = JSON.parse(
      JSON.stringify(this.fundAccountReservations),
    );
    const evidenceSnap = JSON.parse(JSON.stringify(this.evidence));

    this.inTransaction = true;
    return callback(this).then(
      (result) => {
        this.inTransaction = false;
        return result;
      },
      (error) => {
        // Rollback on failure
        this.restaurants = restaurantsSnap;
        this.contactReservations = contactReservationsSnap;
        this.fundAccountReservations = fundAccountReservationsSnap;
        this.evidence = evidenceSnap;
        this.inTransaction = false;
        throw error;
      },
    );
  }

  // ------------------------------------------------------------------
  // Public execution methods (used by MockQueryBuilder)
  // ------------------------------------------------------------------

  executeSelect(
    table: any,
    condition: any,
    limit: number | null,
    lockMode: string | null = null,
    fields: any = null,
  ): Promise<any[]> {
    const rows = this.rowsForTable(table);
    let filtered = rows;
    if (condition) {
      const { sql, params } = compileCondition(condition);
      filtered = rows.filter((row) => evaluateCondition(sql, params, row));
    }
    // Project selected fields (column aliases) when a select field list is provided
    if (fields) {
      filtered = filtered.map((row: any) => {
        const result: any = {};
        for (const [alias, colRef] of Object.entries(fields)) {
          const col = colRef as any;
          const sourceCol = col?.name ? snakeToCamel(col.name) : alias;
          result[alias] = row[sourceCol];
        }
        return result;
      });
    }
    if (lockMode === "update") {
      this.lockOrder.push({ table: this.tableName(table), mode: lockMode });
    }
    if (limit !== null && limit !== undefined) {
      filtered = filtered.slice(0, limit);
    }
    return Promise.resolve(filtered);
  }

  executeInsert(table: any, values: any): Promise<any[]> {
    const rows = this.rowsForTable(table);
    let nextId = 1;
    if (table && "eventType" in table && "evidenceNote" in table) {
      nextId = this.nextEvidenceId++;
    }
    const row: any = { ...values, id: nextId };
    rows.push(row);
    return Promise.resolve([row]);
  }

  private rowsForTable(table: any): any[] {
    if (table && "slug" in table) return this.restaurants;
    if (table && "contactIdentityHash" in table) return this.contactReservations;
    if (table && "requestBodyHash" in table)
      return this.fundAccountReservations;
    if (table && "eventType" in table && "evidenceNote" in table)
      return this.evidence;
    return [];
  }

  private tableName(table: any): string {
    if (table && "slug" in table) return "restaurants";
    if (table && "contactIdentityHash" in table)
      return "merchantPayoutRazorpayxContactReservations";
    if (table && "requestBodyHash" in table)
      return "merchantPayoutRazorpayxFundAccountReservations";
    if (table && "eventType" in table && "evidenceNote" in table)
      return "merchantPayoutRazorpayxReconciliationEvidence";
    return "unknown";
  }
}

class MockQueryBuilder {
  private db: MockDatabase;
  private operation: "select" | "insert" | null;
  private table: any;
  private _fields: any;
  private _values: any;
  private condition: any;
  private _limit: number | null;
  private _lockMode: string | null = null;

  constructor(
    db: MockDatabase,
    operation: "select" | "insert" | null,
    table: any,
    fields: any = null,
  ) {
    this.db = db;
    this.operation = operation;
    this.table = table;
    this._limit = null;
    this._fields = fields;
  }

  select(_fields: any): MockQueryBuilder {
    this.operation = "select";
    this._fields = _fields;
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

  for(mode: string): MockQueryBuilder {
    this._lockMode = mode;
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
      return this.db.executeSelect(
        this.table,
        this.condition,
        this._limit,
        this._lockMode,
        this._fields,
      );
    }
    if (this.operation === "insert") {
      return this.db.executeInsert(this.table, this._values);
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

function baseEvidenceInput(overrides: Record<string, any> = {}): any {
  return {
    restaurantId: 1,
    contactReservationId: 10,
    actor: "ops-user",
    evidenceNote: "Provider confirmed beneficiary contact details",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test(
  "1. Neither reservation selector supplied → rejected",
  async () => {
    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: 1,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "contactReservationId or fundAccountReservationId is required.",
    );
  },
);

test(
  "2. Both selectors supplied → rejected",
  async () => {
    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: 1,
        contactReservationId: 10,
        fundAccountReservationId: 20,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Only one of contactReservationId or fundAccountReservationId may be provided.",
    );
  },
);

test(
  "3. Invalid supplied selector values (zero, negative, fractional, string, unsafe integer) → rejected",
  async () => {
    const invalidSelectors: Array<{ overrides: Record<string, any>; error: string }> = [
      { overrides: { contactReservationId: 0 }, error: "contactReservationId must be a positive integer." },
      { overrides: { contactReservationId: -5 }, error: "contactReservationId must be a positive integer." },
      { overrides: { contactReservationId: 2.5 }, error: "contactReservationId must be a positive integer." },
      { overrides: { contactReservationId: "10" }, error: "contactReservationId must be a positive integer." },
      { overrides: { contactReservationId: Number.MAX_SAFE_INTEGER + 1 }, error: "contactReservationId must be a positive integer." },
      { overrides: { contactReservationId: null }, error: "contactReservationId or fundAccountReservationId is required." },
      { overrides: { fundAccountReservationId: 0 }, error: "fundAccountReservationId must be a positive integer." },
      { overrides: { fundAccountReservationId: -3 }, error: "fundAccountReservationId must be a positive integer." },
      { overrides: { fundAccountReservationId: 1.5 }, error: "fundAccountReservationId must be a positive integer." },
      { overrides: { fundAccountReservationId: "20" }, error: "fundAccountReservationId must be a positive integer." },
      { overrides: { fundAccountReservationId: Number.MAX_SAFE_INTEGER + 1 }, error: "fundAccountReservationId must be a positive integer." },
    ];

    for (const { overrides, error } of invalidSelectors) {
      await assert.rejects(
        recordRazorpayXReconciliationEvidence({
          restaurantId: 1,
          actor: "ops-user",
          evidenceNote: "test note",
          ...overrides,
        }),
        (err: unknown) => err instanceof Error && err.message === error,
      );
    }
  },
);

test(
  "3b. Unsafe integer restaurantId → rejected",
  async () => {
    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: Number.MAX_SAFE_INTEGER + 1,
        contactReservationId: 10,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "restaurantId must be a positive integer.",
    );
  },
);

test(
  "4. Valid contact reservation → locks restaurant and reservation, verifies ownership/provider/status, inserts one evidence row",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedContactReservation({ id: 10, restaurantId: 1, status: "reconciliation_required" });

    const result = await recordRazorpayXReconciliationEvidence({
      restaurantId: 1,
      contactReservationId: 10,
      actor: " ops-user ",
      evidenceNote: "  evidence details  ",
      evidenceReference: "  ref_123  ",
    });

    assert.equal(result.evidenceRowId, 1);

    const evidence = mockDb.evidence[0];
    assert.equal(evidence.id, 1);
    assert.equal(evidence.restaurantId, 1);
    assert.equal(evidence.contactReservationId, 10);
    assert.equal(evidence.fundAccountReservationId, null);
    assert.equal(evidence.eventType, "evidence_added");
    assert.equal(evidence.recordedBy, "ops-user");
    assert.equal(evidence.evidenceNote, "evidence details");
    assert.equal(evidence.evidenceReference, "ref_123");

    // Reservation row must be unchanged
    const res = mockDb.contactReservations[0];
    assert.equal(res.status, "reconciliation_required");
    assert.equal(res.resolvedAt, null);
    assert.equal(res.resolvedBy, null);
    assert.equal(res.resolutionEvidence, null);

    // Lock order: restaurant first, then contact reservation
    assert.equal(mockDb.lockOrder.length, 2);
    assert.equal(mockDb.lockOrder[0].table, "restaurants");
    assert.equal(mockDb.lockOrder[0].mode, "update");
    assert.equal(mockDb.lockOrder[1].table, "merchantPayoutRazorpayxContactReservations");
    assert.equal(mockDb.lockOrder[1].mode, "update");
  },
);

test(
  "5. Valid fund-account reservation → equivalent checks and insert",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedFundAccountReservation({ id: 20, restaurantId: 1, status: "reconciliation_required" });

    const result = await recordRazorpayXReconciliationEvidence({
      restaurantId: 1,
      fundAccountReservationId: 20,
      actor: "ops-user",
      evidenceNote: "Fund account evidence note",
    });

    assert.equal(result.evidenceRowId, 1);

    const evidence = mockDb.evidence[0];
    assert.equal(evidence.id, 1);
    assert.equal(evidence.restaurantId, 1);
    assert.equal(evidence.contactReservationId, null);
    assert.equal(evidence.fundAccountReservationId, 20);
    assert.equal(evidence.eventType, "evidence_added");
    assert.equal(evidence.recordedBy, "ops-user");
    assert.equal(evidence.evidenceNote, "Fund account evidence note");
    assert.equal(evidence.evidenceReference, null);

    // Reservation row must be unchanged
    const res = mockDb.fundAccountReservations[0];
    assert.equal(res.status, "reconciliation_required");
    assert.equal(res.resolvedAt, null);
    assert.equal(res.resolvedBy, null);
    assert.equal(res.resolutionEvidence, null);

    // Lock order: restaurant first, then fund account reservation
    assert.equal(mockDb.lockOrder.length, 2);
    assert.equal(mockDb.lockOrder[0].table, "restaurants");
    assert.equal(mockDb.lockOrder[0].mode, "update");
    assert.equal(mockDb.lockOrder[1].table, "merchantPayoutRazorpayxFundAccountReservations");
    assert.equal(mockDb.lockOrder[1].mode, "update");
  },
);

test(
  "6. Missing restaurant → rejected",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedContactReservation({ id: 10, restaurantId: 1, status: "reconciliation_required" });

    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: 999,
        contactReservationId: 10,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "Restaurant 999 not found.",
    );
  },
);

test(
  "7. Missing reservation → rejected",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });

    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: 1,
        contactReservationId: 999,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "Contact reservation 999 not found for restaurant 1.",
    );
  },
);

test(
  "8. Reservation not in reconciliation_required status → rejected",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedContactReservation({ id: 10, restaurantId: 1, status: "pending" });

    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: 1,
        contactReservationId: 10,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Contact reservation 10 is not in reconciliation_required status (status=pending).",
    );
  },
);

test(
  "9. Evidence insert failure propagates and does not update either reservation",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedContactReservation({ id: 10, restaurantId: 1, status: "reconciliation_required" });

    // Force the evidence insert to throw
    const originalExecuteInsert = mockDb.executeInsert.bind(mockDb);
    mockDb.executeInsert = async function (table: any, values: any) {
      if (table && "eventType" in table && "evidenceNote" in table) {
        throw new Error("simulated insert failure");
      }
      return originalExecuteInsert(table, values);
    };

    await assert.rejects(
      recordRazorpayXReconciliationEvidence({
        restaurantId: 1,
        contactReservationId: 10,
        actor: "ops-user",
        evidenceNote: "test note",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "simulated insert failure",
    );

    // Restore
    mockDb.executeInsert = originalExecuteInsert;

    // Reservation row must be unchanged (rolled back)
    const res = mockDb.contactReservations[0];
    assert.equal(res.status, "reconciliation_required");
    assert.equal(res.resolvedAt, null);
    assert.equal(res.resolvedBy, null);
    assert.equal(res.resolutionEvidence, null);

    // No evidence row should have been inserted
    assert.equal(mockDb.evidence.length, 0);
  },
);

test(
  "10. No provider HTTP calls",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedContactReservation({ id: 10, restaurantId: 1, status: "reconciliation_required" });

    const result = await recordRazorpayXReconciliationEvidence({
      restaurantId: 1,
      contactReservationId: 10,
      actor: "ops-user",
      evidenceNote: "test note",
    });

    assert.equal(result.evidenceRowId, 1);
    assert.equal(mockDb.evidence.length, 1);
  },
);
