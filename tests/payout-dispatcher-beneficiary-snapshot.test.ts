/**
 * Isolated tests for initiatePayoutTransfer() legacy provider call disabling.
 *
 * Uses an in-memory Drizzle mock. The @/db module is intercepted via
 * Module._load so dispatchPayout uses our mock database instead of a real
 * connection. No provider calls, no network, no real database.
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

let initiatePayoutTransfer: any;
let dispatchPayout: any;
let mockDb: MockDatabase;

test("setup: imports initiatePayoutTransfer with mocked database", async () => {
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
    const mod = await import("../src/lib/payout-dispatcher.ts");
    initiatePayoutTransfer = mod.initiatePayoutTransfer;
    dispatchPayout = mod.dispatchPayout;
    assert.ok(
      typeof initiatePayoutTransfer === "function",
      "initiatePayoutTransfer must be exported",
    );
    assert.ok(
      typeof dispatchPayout === "function",
      "dispatchPayout must be exported",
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
  payoutAccounts: any[] = [];
  fundAccounts: any[] = [];
  instructions: any[] = [];
  events: any[] = [];
  ledger: any[] = [];
  audit: any[] = [];

  lockOrder: Array<{ table: string; mode: string }> = [];
  inTransaction = false;

  private nextInstructionId = 1;
  private nextEventId = 1;
  private nextLedgerId = 1;
  private nextAuditId = 1;

  reset(): void {
    this.restaurants = [];
    this.payoutAccounts = [];
    this.fundAccounts = [];
    this.instructions = [];
    this.events = [];
    this.ledger = [];
    this.audit = [];
    this.lockOrder = [];
    this.inTransaction = false;
    this.nextInstructionId = 1;
    this.nextEventId = 1;
    this.nextLedgerId = 1;
    this.nextAuditId = 1;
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

  seedPayoutAccount(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: 1,
      restaurantId: 1,
      method: "upi",
      encryptedDestination: "enc_test",
      maskedLabel: "UPI al***@okaxis",
      reference: "po_test_ref",
      status: "configured",
      destinationFingerprint: "fp_test_123",
      destinationFingerprintKeyVersion: 1,
      destinationVersion: 1,
      bankPayoutMode: null,
      ...overrides,
    };
    this.payoutAccounts.push(row);
    return row;
  }

  seedFundAccount(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: 10,
      restaurantId: 1,
      payoutAccountId: 1,
      contactRowId: 1,
      provider: "razorpayx",
      providerContactId: "cont_r1_pa1",
      payoutAccountReference: "ref_test_123",
      destinationVersion: 1,
      destinationFingerprint: "fp_test_123",
      destinationFingerprintKeyVersion: 1,
      accountType: "vpa",
      bankPayoutMode: null,
      fundAccountId: "fa_pending_1",
      localRequestId: "lr_pending_1",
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
    this.fundAccounts.push(row);
    return row;
  }

  seedInstruction(overrides: Record<string, any> = {}): any {
    const row: any = {
      id: this.nextInstructionId++,
      restaurantId: 1,
      batchId: "batch-1",
      payoutReference: "po_existing",
      idempotencyKey: "existing-key",
      amountPaise: 1000,
      currency: "INR",
      destinationReference: "existing-ref",
      provider: "razorpayx",
      status: "created",
      ...overrides,
    };
    this.instructions.push(row);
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
    const payoutAccountsSnap = JSON.parse(JSON.stringify(this.payoutAccounts));
    const fundAccountsSnap = JSON.parse(JSON.stringify(this.fundAccounts));
    const instructionsSnap = JSON.parse(JSON.stringify(this.instructions));
    const eventsSnap = JSON.parse(JSON.stringify(this.events));
    const ledgerSnap = JSON.parse(JSON.stringify(this.ledger));
    const auditSnap = JSON.parse(JSON.stringify(this.audit));

    this.inTransaction = true;
    return callback(this).then(
      (result) => {
        this.inTransaction = false;
        return result;
      },
      (error) => {
        // Rollback on failure
        this.restaurants = restaurantsSnap;
        this.payoutAccounts = payoutAccountsSnap;
        this.fundAccounts = fundAccountsSnap;
        this.instructions = instructionsSnap;
        this.events = eventsSnap;
        this.ledger = ledgerSnap;
        this.audit = auditSnap;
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
    if (table && "payoutReference" in table) nextId = this.nextInstructionId++;
    else if (table && "payoutId" in table) nextId = this.nextEventId++;
    else if (table && "entryType" in table) nextId = this.nextLedgerId++;
    else if (table && "entityType" in table) nextId = this.nextAuditId++;
    const row: any = { ...values, id: nextId };
    rows.push(row);
    return Promise.resolve([row]);
  }

  private rowsForTable(table: any): any[] {
    if (table && "payoutReference" in table) return this.instructions;
    if (table && "slug" in table) return this.restaurants;
    if (table && "maskedLabel" in table) return this.payoutAccounts;
    if (table && "fundAccountId" in table) return this.fundAccounts;
    if (table && "payoutId" in table) return this.events;
    if (table && "entryType" in table) return this.ledger;
    if (table && "entityType" in table) return this.audit;
    return [];
  }

  private tableName(table: any): string {
    if (table && "payoutReference" in table) return "marketplacePayoutInstructions";
    if (table && "slug" in table) return "restaurants";
    if (table && "maskedLabel" in table) return "merchantPayoutAccounts";
    if (table && "fundAccountId" in table) return "merchantPayoutRazorpayxFundAccounts";
    if (table && "payoutId" in table) return "marketplacePayoutEvents";
    if (table && "entryType" in table) return "settlementLedgerEntries";
    if (table && "entityType" in table) return "financialAuditEvents";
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

function baseDispatchInput(overrides: Record<string, any> = {}): any {
  return {
    payoutReference: "po_new_1",
    restaurantId: 1,
    amountPaise: 5000,
    destinationReference: "customer.upi@example.com",
    idempotencyKey: `disp_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    actor: "ops-user",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test(
  "1. Missing instruction is rejected",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });

    await assert.rejects(
      initiatePayoutTransfer(baseDispatchInput()),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "Payout instruction po_new_1 not found.",
    );
  },
);

test(
  "2. Existing providerPayoutId returns idempotently without provider calls",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedInstruction({
      idempotencyKey: "existing-key",
      payoutReference: "po_existing",
      providerPayoutId: "payout_existing_1",
      status: "processing",
    });

    const result = await initiatePayoutTransfer({
      payoutReference: "po_existing",
      restaurantId: 1,
      amountPaise: 5000,
      destinationReference: "customer.upi@example.com",
      idempotencyKey: "existing-key",
      actor: "ops-user",
    });

    assert.equal(result.payoutReference, "po_existing");
    assert.equal(result.idempotencyKey, "existing-key");
    assert.equal(result.status, "processing");
    assert.equal(mockDb.instructions.length, 1);
    assert.equal(mockDb.events.length, 0);
    assert.equal(mockDb.ledger.length, 0);
    assert.equal(mockDb.audit.length, 0);
  },
);

test(
  "3. New transfer attempt is rejected even when Razorpay credentials are configured",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedInstruction({
      idempotencyKey: "new-key",
      payoutReference: "po_new_1",
      providerPayoutId: null,
      status: "created",
    });

    await assert.rejects(
      initiatePayoutTransfer(baseDispatchInput()),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Legacy Razorpay Payouts transfers are disabled pending RazorpayX beneficiary-bound integration.",
    );
  },
);

test(
  "4. No fetch call occurs",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedInstruction({
      idempotencyKey: "new-key",
      payoutReference: "po_new_1",
      providerPayoutId: null,
      status: "created",
    });

    let fetchCalled = false;
    const originalFetch = global.fetch;
    (global as any).fetch = async () => {
      fetchCalled = true;
      throw new Error("should not be called");
    };

    try {
      await assert.rejects(
        initiatePayoutTransfer(baseDispatchInput()),
        (error: unknown) =>
          error instanceof Error &&
          error.message ===
            "Legacy Razorpay Payouts transfers are disabled pending RazorpayX beneficiary-bound integration.",
      );
    } finally {
      (global as any).fetch = originalFetch;
    }

    assert.equal(fetchCalled, false, "fetch should never be called");
  },
);

test(
  "5. No payout instruction updates occur on rejection",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedInstruction({
      idempotencyKey: "new-key",
      payoutReference: "po_new_1",
      providerPayoutId: null,
      status: "created",
    });

    await assert.rejects(
      initiatePayoutTransfer(baseDispatchInput()),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Legacy Razorpay Payouts transfers are disabled pending RazorpayX beneficiary-bound integration.",
    );

    // Instruction should be unchanged
    const inst = mockDb.instructions[0];
    assert.equal(inst.status, "created");
    assert.equal(inst.providerPayoutId, null);
    assert.equal(mockDb.events.length, 0);
    assert.equal(mockDb.ledger.length, 0);
    assert.equal(mockDb.audit.length, 0);
  },
);

test(
  "6. No raw destinationReference is sent anywhere",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedInstruction({
      idempotencyKey: "new-key",
      payoutReference: "po_new_1",
      providerPayoutId: null,
      destinationReference: "customer.upi@example.com",
      status: "created",
    });

    await assert.rejects(
      initiatePayoutTransfer(baseDispatchInput()),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Legacy Razorpay Payouts transfers are disabled pending RazorpayX beneficiary-bound integration.",
    );

    // Instruction destinationReference should be unchanged (raw value preserved in DB, not sent anywhere)
    const inst = mockDb.instructions[0];
    assert.equal(inst.destinationReference, "customer.upi@example.com");
    assert.equal(mockDb.events.length, 0);
  },
);

test(
  "7. Retry cannot trigger a legacy provider transfer",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedInstruction({
      idempotencyKey: "retry-key",
      payoutReference: "po_retry_1",
      providerPayoutId: null,
      status: "failed",
    });

    await assert.rejects(
      initiatePayoutTransfer({
        payoutReference: "po_retry_1",
        restaurantId: 1,
        amountPaise: 5000,
        destinationReference: "customer.upi@example.com",
        idempotencyKey: "retry-key",
        actor: "ops-user",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Legacy Razorpay Payouts transfers are disabled pending RazorpayX beneficiary-bound integration.",
    );
  },
);

test(
  "8. Existing retry validation remains intact",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });

    // Missing instruction should still be rejected with proper message
    await assert.rejects(
      initiatePayoutTransfer({
        payoutReference: "po_nonexistent",
        restaurantId: 1,
        amountPaise: 5000,
        destinationReference: "customer.upi@example.com",
        idempotencyKey: "new-key",
        actor: "ops-user",
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "Payout instruction po_nonexistent not found.",
    );
  },
);

test(
  "9. Stale destination version is rejected without inserting instructions or events",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedPayoutAccount({ destinationVersion: 2 });
    mockDb.seedFundAccount({
      selectionStatus: "current",
      fundAccountId: "fa_current_1",
      destinationVersion: 1,
    });

    await assert.rejects(
      dispatchPayout(baseDispatchInput({ batchId: "batch-1" })),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Current beneficiary for restaurant 1 does not match the saved payout account.",
    );

    assert.equal(mockDb.instructions.length, 0);
    assert.equal(mockDb.events.length, 0);
    assert.equal(mockDb.ledger.length, 0);
    assert.equal(mockDb.audit.length, 0);
  },
);

test(
  "10. Destination fingerprint mismatch is rejected without inserting instructions or events",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedPayoutAccount({ destinationFingerprint: "fp_saved_new" });
    mockDb.seedFundAccount({
      selectionStatus: "current",
      fundAccountId: "fa_current_1",
      destinationFingerprint: "fp_test_123",
    });

    await assert.rejects(
      dispatchPayout(baseDispatchInput({ batchId: "batch-1" })),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Current beneficiary for restaurant 1 does not match the saved payout account.",
    );

    assert.equal(mockDb.instructions.length, 0);
    assert.equal(mockDb.events.length, 0);
    assert.equal(mockDb.ledger.length, 0);
    assert.equal(mockDb.audit.length, 0);
  },
);

test(
  "11. Matching current destination is accepted and creates the instruction",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedPayoutAccount();
    mockDb.seedFundAccount({ selectionStatus: "current", fundAccountId: "fa_current_1" });

    const result = await dispatchPayout(baseDispatchInput({ batchId: "batch-1" }));
    assert.equal(result.status, "created");
    assert.match(result.payoutReference, /^po_/);
    assert.equal(mockDb.instructions.length, 1);
    assert.equal(mockDb.instructions[0].destinationVersion, 1);
    assert.equal(mockDb.instructions[0].destinationFingerprint, "fp_test_123");
    assert.equal(mockDb.events.length, 1);
    assert.equal(mockDb.ledger.length, 1);
    assert.equal(mockDb.audit.length, 1);
    assert.deepEqual(mockDb.lockOrder, [
      { table: "restaurants", mode: "update" },
      { table: "merchantPayoutAccounts", mode: "update" },
      { table: "merchantPayoutRazorpayxFundAccounts", mode: "update" },
    ]);
  },
);

test(
  "12. Missing payout account or fingerprint key version is rejected",
  async () => {
    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedFundAccount({ selectionStatus: "current", fundAccountId: "fa_current_1" });

    await assert.rejects(
      dispatchPayout(baseDispatchInput({ batchId: "batch-1" })),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "Payout account for restaurant 1 not found.",
    );
    assert.equal(mockDb.instructions.length, 0);
    assert.equal(mockDb.events.length, 0);

    mockDb.reset();
    mockDb.seedRestaurant({ id: 1, slug: "restaurant-1", name: "Test Restaurant" });
    mockDb.seedPayoutAccount({ destinationFingerprintKeyVersion: null });
    mockDb.seedFundAccount({ selectionStatus: "current", fundAccountId: "fa_current_1" });

    await assert.rejects(
      dispatchPayout(baseDispatchInput({ batchId: "batch-1" })),
      (error: unknown) =>
        error instanceof Error &&
        error.message ===
          "Current beneficiary for restaurant 1 does not match the saved payout account.",
    );
    assert.equal(mockDb.instructions.length, 0);
    assert.equal(mockDb.events.length, 0);
  },
);
