/**
 * Focused tests for the independent merchant payout-request workflow.
 *
 * Business logic is exercised through a pure core and an in-memory repository
 * that simulates a single transaction, restaurant row locking, and rollback on
 * error. No real or production database is contacted.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  computeAvailablePaise,
  createMerchantPayoutRequest,
  listMerchantPayoutRequests,
  parseAmountPaise,
  parseBankReference,
  parseIdempotencyKey,
  parseOpsTransitionBody,
  parseStatusFilter,
  payoutRequestErrorResponse,
  PayoutRequestError,
  transitionMerchantPayoutRequest,
  type AuditEventInput,
  type LedgerMovementInput,
  type NewPayoutRequestRecord,
  type PayoutRequestDto,
  type PayoutRequestRecord,
  type PayoutRequestRepository,
  type PayoutRequestStatus,
  type PayoutRequestStatusPatch,
  type PayoutRequestTx,
  type RequestEventInput,
} from "../src/lib/merchant-payout-requests-core";

const read = (relative: string) => readFileSync(join(process.cwd(), relative), "utf8").replace(/\r\n/g, "\n");
const FIXED_NOW = () => new Date("2026-12-24T10:00:00.000Z");
const REQUEST_ID_1 = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID_2 = "22222222-2222-4222-8222-222222222222";

type LedgerRow = {
  id: number;
  restaurantId: number;
  amountPaise: number;
  debitAccount: string;
  creditAccount: string;
  referenceType: string;
  referenceId: string;
  idempotencyKey: string;
};
type State = {
  restaurants: Set<number>;
  ledger: LedgerRow[];
  requests: Map<string, PayoutRequestRecord>;
  events: RequestEventInput[];
  audit: AuditEventInput[];
  nextLedgerId: number;
};

class MemoryPayoutRequestRepository implements PayoutRequestRepository {
  private state: State = {
    restaurants: new Set<number>(),
    ledger: [],
    requests: new Map<string, PayoutRequestRecord>(),
    events: [],
    audit: [],
    nextLedgerId: 1,
  };
  private queues = new Map<number, Promise<void>>();

  addRestaurant(restaurantId: number, availablePaise: number): void {
    this.state.restaurants.add(restaurantId);
    if (availablePaise > 0) {
      this.state.ledger.push({
        id: this.state.nextLedgerId++,
        restaurantId,
        amountPaise: availablePaise,
        debitAccount: "pending",
        creditAccount: "available",
        referenceType: "seed",
        referenceId: String(restaurantId),
        idempotencyKey: `seed:available:${restaurantId}:${this.state.nextLedgerId}`,
      });
    }
  }

  addLedgerEntry(entry: Omit<LedgerRow, "id">): void {
    this.state.ledger.push({ ...entry, id: this.state.nextLedgerId++ });
  }

  get ledger(): readonly LedgerRow[] { return this.state.ledger; }
  get requests(): ReadonlyMap<string, PayoutRequestRecord> { return this.state.requests; }
  get events(): readonly RequestEventInput[] { return this.state.events; }
  get audit(): readonly AuditEventInput[] { return this.state.audit; }

  available(restaurantId: number): number {
    return computeAvailablePaise(
      this.state.ledger
        .filter((e) => e.restaurantId === restaurantId && e.creditAccount === "available")
        .reduce((sum, e) => sum + e.amountPaise, 0),
      this.state.ledger
        .filter((e) => e.restaurantId === restaurantId && e.debitAccount === "available")
        .reduce((sum, e) => sum + e.amountPaise, 0),
    );
  }

  async transaction<T>(fn: (tx: PayoutRequestTx) => Promise<T>): Promise<T> {
    const ctx = { held: [] as { restaurantId: number; release: () => void }[], undo: [] as (() => void)[] };
    try {
      return await fn(this.createTx(ctx));
    } catch (error) {
      for (const revert of ctx.undo.reverse()) revert();
      throw error;
    } finally {
      for (const { release } of ctx.held.reverse()) release();
    }
  }

  private async lockRestaurantRow(restaurantId: number, ctx: { held: { restaurantId: number; release: () => void }[] }): Promise<void> {
    const previous = this.queues.get(restaurantId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    this.queues.set(restaurantId, previous.then(() => gate));
    await previous;
    ctx.held.push({ restaurantId, release });
  }

  private createTx(ctx: { held: { restaurantId: number; release: () => void }[]; undo: (() => void)[] }): PayoutRequestTx {
    const state = () => this.state;
    return {
      lockRestaurant: async (restaurantId) => {
        await this.lockRestaurantRow(restaurantId, ctx);
        return state().restaurants.has(restaurantId);
      },
      sumAvailable: async (restaurantId) => ({
        credits: state().ledger
          .filter((e) => e.restaurantId === restaurantId && e.creditAccount === "available")
          .reduce((sum, e) => sum + e.amountPaise, 0),
        debits: state().ledger
          .filter((e) => e.restaurantId === restaurantId && e.debitAccount === "available")
          .reduce((sum, e) => sum + e.amountPaise, 0),
      }),
      findRequestByIdempotencyKey: async (restaurantId, idempotencyKey) => {
        const found = [...state().requests.values()].find(
          (r) => r.restaurantId === restaurantId && r.idempotencyKey === idempotencyKey,
        );
        return found ? { ...found } : null;
      },
      findRequestById: async (requestId) => {
        const found = state().requests.get(requestId);
        return found ? { ...found } : null;
      },
      lockRequest: async (requestId, restaurantId) => {
        const found = state().requests.get(requestId);
        return found && found.restaurantId === restaurantId ? { ...found } : null;
      },
      insertRequest: async (input: NewPayoutRequestRecord) => {
        if ([...state().requests.values()].some(
          (r) => r.restaurantId === input.restaurantId && r.idempotencyKey === input.idempotencyKey,
        )) {
          throw Object.assign(new Error("duplicate idempotency key"), { code: "23505" });
        }
        const row: PayoutRequestRecord = {
          ...input,
          bankUtr: null,
          approvedAt: null,
          rejectedAt: null,
          processingAt: null,
          paidAt: null,
        };
        state().requests.set(row.id, { ...row });
        ctx.undo.push(() => state().requests.delete(row.id));
        return { ...row };
      },
      updateRequestStatus: async (
        requestId,
        restaurantId,
        currentStatus,
        patch: PayoutRequestStatusPatch,
      ) => {
        const current = state().requests.get(requestId);
        if (!current || current.restaurantId !== restaurantId || current.status !== currentStatus) {
          return null;
        }
        const updated = { ...current, ...patch };
        state().requests.set(requestId, { ...updated });
        ctx.undo.push(() => state().requests.set(requestId, { ...current }));
        return { ...updated };
      },
      insertLedgerMovement: async (input: LedgerMovementInput) => {
        if (state().ledger.some((e) => e.idempotencyKey === input.idempotencyKey)) {
          throw Object.assign(new Error("duplicate ledger key"), { code: "23505" });
        }
        const entry: LedgerRow = {
          id: state().nextLedgerId++,
          restaurantId: input.restaurantId,
          amountPaise: input.amountPaise,
          debitAccount: input.debitAccount,
          creditAccount: input.creditAccount,
          referenceType: input.referenceType,
          referenceId: input.referenceId,
          idempotencyKey: input.idempotencyKey,
        };
        state().ledger.push(entry);
        ctx.undo.push(() => {
          const index = state().ledger.indexOf(entry);
          if (index >= 0) state().ledger.splice(index, 1);
        });
      },
      insertRequestEvent: async (input: RequestEventInput) => {
        if (state().events.some((e) => e.requestId === input.requestId && e.eventType === input.eventType)) {
          throw Object.assign(new Error("duplicate event"), { code: "23505" });
        }
        const event = { ...input, detail: { ...input.detail } };
        state().events.push(event);
        ctx.undo.push(() => {
          const index = state().events.indexOf(event);
          if (index >= 0) state().events.splice(index, 1);
        });
      },
      insertAuditEvent: async (input: AuditEventInput) => {
        const audit = { ...input, newValues: { ...input.newValues }, previousValues: { ...input.previousValues } };
        state().audit.push(audit);
        ctx.undo.push(() => {
          const index = state().audit.indexOf(audit);
          if (index >= 0) state().audit.splice(index, 1);
        });
      },
    };
  }

  async listRequests(
    restaurantId: number | null,
    limit: number,
    status?: PayoutRequestStatus | null,
  ): Promise<PayoutRequestRecord[]> {
    return [...this.state.requests.values()]
      .filter((r) =>
        (restaurantId === null || r.restaurantId === restaurantId) &&
        (!status || r.status === status)
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((row) => ({ ...row }));
  }
}

function setup(availablePaise = 10_000, restaurantId = 7): MemoryPayoutRequestRepository {
  const repo = new MemoryPayoutRequestRepository();
  repo.addRestaurant(restaurantId, availablePaise);
  return repo;
}

function createRequest(repo: MemoryPayoutRequestRepository, overrides: Partial<{
  restaurantId: number;
  amountPaise: number;
  idempotencyKey: string;
  actor: string;
  now: () => Date;
}> = {}) {
  return createMerchantPayoutRequest(repo, {
    restaurantId: overrides.restaurantId ?? 7,
    amountPaise: overrides.amountPaise ?? 2_500,
    idempotencyKey: overrides.idempotencyKey ?? "merchant-req-1",
    actor: overrides.actor ?? "business-abc",
    now: overrides.now ?? FIXED_NOW,
  });
}

function transition(repo: MemoryPayoutRequestRepository, requestId: string, action: "APPROVE" | "REJECT" | "PROCESS" | "PAY", overrides: Partial<{
  actor: string;
  reason: string;
  bankUtr: string;
  expectedRestaurantId: number;
  now: () => Date;
}> = {}) {
  return transitionMerchantPayoutRequest(repo, {
    requestId,
    action,
    actor: overrides.actor ?? "ops-user",
    reason: overrides.reason,
    bankUtr: overrides.bankUtr,
    expectedRestaurantId: overrides.expectedRestaurantId,
    now: overrides.now ?? FIXED_NOW,
  });
}

function movements(repo: MemoryPayoutRequestRepository) {
  return repo.ledger.filter((e) => e.idempotencyKey.startsWith("ledger:merchant_payout_request_"));
}

test("Available is ledger credits to available minus debits from available, scoped per restaurant", async () => {
  assert.equal(computeAvailablePaise("5000", "1200"), 3800);
  assert.equal(computeAvailablePaise(null, null), 0);
  assert.throws(() => computeAvailablePaise("100", "200"), (e: unknown) =>
    e instanceof PayoutRequestError && e.code === "INVALID_LEDGER_BALANCE");
  assert.throws(() => computeAvailablePaise("NaN", 0), (e: unknown) =>
    e instanceof PayoutRequestError && e.code === "INVALID_LEDGER_BALANCE");

  const repo = setup(9_000, 7);
  repo.addRestaurant(8, 400);
  assert.equal(repo.available(7), 9_000);
  assert.equal(repo.available(8), 400);

  // Restaurant 8 cannot spend restaurant 7's balance.
  await assert.rejects(
    createRequest(repo, { restaurantId: 8, amountPaise: 500, idempotencyKey: "other-restaurant" }),
    (e: unknown) => e instanceof PayoutRequestError && e.code === "INSUFFICIENT_AVAILABLE_BALANCE",
  );
});

test("successful reservation creates one available -> reserved movement plus event and audit", async () => {
  const repo = setup(10_000);
  const result = await createRequest(repo, { amountPaise: 100 });

  assert.equal(result.replayed, false);
  assert.equal(result.request.status, "PENDING");
  assert.equal(result.request.amountPaise, 100);
  assert.equal(result.request.currency, "INR");
  assert.equal("bankUtr" in result.request, false);
  assert.equal(repo.available(7), 9_900);

  const moves = movements(repo);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].debitAccount, "available");
  assert.equal(moves[0].creditAccount, "reserved");
  assert.equal(moves[0].amountPaise, 100);
  assert.equal(moves[0].referenceType, "merchant_payout_request");
  assert.equal(moves[0].referenceId, result.request.id);
  assert.equal(repo.events.length, 1);
  assert.equal(repo.events[0].eventType, "MERCHANT_PAYOUT_REQUEST_CREATED");
  assert.equal(repo.audit.length, 1);
  assert.equal(repo.audit[0].eventType, "MERCHANT_PAYOUT_REQUEST_CREATED");
  assert.equal(repo.audit[0].actor, "business-abc");
  assert.equal(repo.audit[0].sourceSystem, "marketplace");
});

test("insufficient Available rejects and rolls back request, ledger, event and audit together", async () => {
  const repo = setup(2_000);
  await assert.rejects(
    createRequest(repo, { amountPaise: 2_001, idempotencyKey: "too-big" }),
    (e: unknown) => e instanceof PayoutRequestError && e.code === "INSUFFICIENT_AVAILABLE_BALANCE" && e.httpStatus === 409,
  );
  assert.equal(repo.requests.size, 0);
  assert.equal(movements(repo).length, 0);
  assert.equal(repo.events.length, 0);
  assert.equal(repo.audit.length, 0);
  assert.equal(repo.available(7), 2_000);
});

test("same idempotency key and amount replays without another ledger movement", async () => {
  const repo = setup();
  const first = await createRequest(repo, { idempotencyKey: "idem-1", amountPaise: 2_500 });
  const replay = await createRequest(repo, { idempotencyKey: "idem-1", amountPaise: 2_500 });

  assert.equal(replay.replayed, true);
  assert.equal(replay.request.id, first.request.id);
  assert.equal(movements(repo).length, 1);
  assert.equal(repo.events.length, 1);
  assert.equal(repo.audit.length, 1);
  assert.equal(repo.available(7), 7_500);
});

test("same idempotency key with a different amount is a conflict with no writes", async () => {
  const repo = setup();
  await createRequest(repo, { idempotencyKey: "idem-2", amountPaise: 2_500 });
  await assert.rejects(
    createRequest(repo, { idempotencyKey: "idem-2", amountPaise: 2_600 }),
    (e: unknown) => e instanceof PayoutRequestError && e.code === "IDEMPOTENCY_CONFLICT" && e.httpStatus === 409,
  );
  assert.equal(repo.requests.size, 1);
  assert.equal(movements(repo).length, 1);
  assert.equal(repo.events.length, 1);
});

test("concurrent requests for a restaurant serialize on the restaurant lock", async () => {
  const repo = setup(6_000);
  const results = await Promise.allSettled([
    createRequest(repo, { amountPaise: 4_000, idempotencyKey: "concurrent-a" }),
    createRequest(repo, { amountPaise: 3_000, idempotencyKey: "concurrent-b" }),
  ]);

  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.ok((results[1] as PromiseRejectedResult).reason instanceof PayoutRequestError);
  assert.equal((results[1] as PromiseRejectedResult).reason.code, "INSUFFICIENT_AVAILABLE_BALANCE");
  assert.equal(repo.requests.size, 1);
  assert.equal(movements(repo).length, 1);
  assert.equal(repo.available(7), 2_000);
  assert.ok(repo.available(7) >= 0);
});

test("owner restaurant scope blocks cross-restaurant actions before locks or writes", async () => {
  const repo = setup();
  const { request } = await createRequest(repo, { amountPaise: 1_200 });
  const initialLedger = repo.ledger.length;
  const initialEvents = repo.events.length;
  const initialAudit = repo.audit.length;

  await assert.rejects(
    transition(repo, request.id, "APPROVE", { expectedRestaurantId: 8 }),
    (error: unknown) =>
      error instanceof PayoutRequestError &&
      error.code === "REQUEST_NOT_FOUND" &&
      error.httpStatus === 404,
  );

  assert.equal(repo.requests.get(request.id)?.status, "PENDING");
  assert.equal(repo.ledger.length, initialLedger);
  assert.equal(repo.events.length, initialEvents);
  assert.equal(repo.audit.length, initialAudit);
  assert.equal(repo.available(7), 8_800);

  const ownRequest = await transition(repo, request.id, "APPROVE", {
    expectedRestaurantId: 7,
  });
  assert.equal(ownRequest.request.status, "APPROVED");
  assert.equal(ownRequest.replayed, false);
});

test("rejection releases reserved funds to available once", async () => {
  const repo = setup(5_000);
  const { request } = await createRequest(repo, { amountPaise: 1_200 });
  const rejected = await transition(repo, request.id, "REJECT", { reason: "duplicate transfer" });

  assert.equal(rejected.request.status, "REJECTED");
  assert.equal(rejected.replayed, false);
  assert.equal(repo.available(7), 5_000);
  const release = movements(repo).filter((e) => e.creditAccount === "available");
  assert.equal(release.length, 1);
  assert.equal(release[0].debitAccount, "reserved");
  assert.equal(release[0].amountPaise, 1_200);

  const retry = await transition(repo, request.id, "REJECT", { reason: "duplicate transfer" });
  assert.equal(retry.replayed, true);
  assert.equal(movements(repo).length, 2);
  assert.equal(repo.events.length, 2);
  assert.equal(repo.audit.length, 2);
  assert.equal(repo.available(7), 5_000);
});

test("invalid lifecycle transitions are rejected without side effects", async () => {
  const repo = setup();
  const { request } = await createRequest(repo);
  const invalidActions: ("APPROVE" | "REJECT" | "PROCESS" | "PAY")[] = ["PROCESS", "PAY"];
  for (const action of invalidActions) {
    await assert.rejects(
      transition(repo, request.id, action, { bankUtr: "UTR123456" }),
      (e: unknown) => e instanceof PayoutRequestError && e.code === "INVALID_TRANSITION",
    );
  }
  await transition(repo, request.id, "APPROVE");
  await assert.rejects(
    transition(repo, request.id, "REJECT", { reason: "too late" }),
    (e: unknown) => e instanceof PayoutRequestError && e.code === "INVALID_TRANSITION",
  );
  await transition(repo, request.id, "PROCESS");
  await transition(repo, request.id, "PAY", { bankUtr: "UTR123456" });
  await assert.rejects(
    transition(repo, request.id, "PROCESS"),
    (e: unknown) => e instanceof PayoutRequestError && e.code === "INVALID_TRANSITION",
  );
  assert.equal(movements(repo).length, 3);
  assert.equal(repo.events.length, 4);
  assert.equal(repo.audit.length, 4);
  assert.equal(repo.requests.get(request.id)?.status, "PAID");
});

test("approval does not move money and retries are idempotent", async () => {
  const repo = setup();
  const { request } = await createRequest(repo, { amountPaise: 3_300 });
  const approved = await transition(repo, request.id, "APPROVE");

  assert.equal(approved.request.status, "APPROVED");
  assert.equal(approved.replayed, false);
  assert.equal(movements(repo).length, 1);
  assert.equal(repo.events.length, 2);
  assert.equal(repo.audit.length, 2);
  assert.equal(repo.events[1].eventType, "MERCHANT_PAYOUT_REQUEST_APPROVED");

  const retry = await transition(repo, request.id, "APPROVE");
  assert.equal(retry.replayed, true);
  assert.equal(movements(repo).length, 1);
  assert.equal(repo.events.length, 2);
  assert.equal(repo.audit.length, 2);
});

test("processing and paid perform reserved -> processing -> paid movements", async () => {
  const repo = setup(10_000);
  const { request } = await createRequest(repo, { amountPaise: 4_400 });
  await transition(repo, request.id, "APPROVE");
  const processing = await transition(repo, request.id, "PROCESS");
  assert.equal(processing.request.status, "PROCESSING");
  const paid = await transition(repo, request.id, "PAY", { bankUtr: "UTR998877665544" });
  assert.equal(paid.request.status, "PAID");
  assert.equal(paid.request.paidAt, FIXED_NOW().toISOString());

  const moves = movements(repo);
  assert.deepEqual(
    moves.map((m) => `${m.debitAccount}->${m.creditAccount}`),
    ["available->reserved", "reserved->processing", "processing->paid"],
  );
  assert.ok(moves.every((m) => m.amountPaise === 4_400));
  assert.equal(repo.available(7), 5_600);

  const paidRetry = await transition(repo, request.id, "PAY", { bankUtr: "UTR998877665544" });
  assert.equal(paidRetry.replayed, true);
  assert.equal(movements(repo).length, 3);
  assert.equal(repo.events.length, 4);
  assert.equal(repo.audit.length, 4);

  const beforeMismatch = {
    movements: movements(repo).length,
    events: repo.events.length,
    audits: repo.audit.length,
  };
  await assert.rejects(
    transition(repo, request.id, "PAY", { bankUtr: "UTR998877665545" }),
    (error: unknown) =>
      error instanceof PayoutRequestError &&
      error.code === "IDEMPOTENCY_CONFLICT" &&
      error.httpStatus === 409,
  );
  assert.equal(movements(repo).length, beforeMismatch.movements);
  assert.equal(repo.events.length, beforeMismatch.events);
  assert.equal(repo.audit.length, beforeMismatch.audits);
  assert.equal(repo.requests.get(request.id)?.status, "PAID");
});

test("paid requires a valid bank UTR/reference and rejects provider ids", async () => {
  const repo = setup();
  const { request } = await createRequest(repo);
  await transition(repo, request.id, "APPROVE");
  await transition(repo, request.id, "PROCESS");

  for (const bad of [undefined, "", "   ", "pout_abc123"]) {
    await assert.rejects(
      transition(repo, request.id, "PAY", { bankUtr: bad }),
      (e: unknown) => e instanceof PayoutRequestError && e.code === "INVALID_BANK_REFERENCE" && e.httpStatus === 400,
    );
  }
  assert.equal(movements(repo).length, 2);
  assert.equal(repo.events.length, 3);
  assert.equal(repo.requests.get(request.id)?.status, "PROCESSING");

  assert.equal(parseBankReference("UTR123456789012345"), "UTR123456789012345");
});

test("append-only events and financial audits are created per transition without bank details", async () => {
  const repo = setup();
  const { request } = await createRequest(repo, { amountPaise: 1_500 });
  await transition(repo, request.id, "APPROVE");
  await transition(repo, request.id, "PROCESS");
  await transition(repo, request.id, "PAY", { bankUtr: "UTR998877665544" });

  assert.deepEqual(
    repo.events.map((e) => e.eventType),
    [
      "MERCHANT_PAYOUT_REQUEST_CREATED",
      "MERCHANT_PAYOUT_REQUEST_APPROVED",
      "MERCHANT_PAYOUT_REQUEST_PROCESSING",
      "MERCHANT_PAYOUT_REQUEST_PAID",
    ],
  );
  assert.equal(repo.events.length, repo.audit.length);
  assert.equal(repo.audit.every((a) => a.entityType === "merchant_payout_request" && a.entityId === request.id), true);
  const serialized = JSON.stringify({ events: repo.events, audit: repo.audit });
  assert.equal(serialized.includes("UTR998877665544"), false, "bank reference must never reach events or audit");
  assert.equal("updateEvent" in repo, false, "events are append-only");
  assert.equal("deleteEvent" in repo, false, "events are append-only");
});

test("Ops transition parser ignores caller-supplied actor identity", () => {
  const parsed = parseOpsTransitionBody(
    { actor: "forged-operator", reason: "reviewed" },
    "APPROVE",
  );
  assert.deepEqual(parsed, { reason: "reviewed", bankUtr: null });
  assert.equal("actor" in parsed, false);
});

test("input validation enforces positive integer paise, key shape and request UUID", async () => {
  for (const bad of [0, -1, 1.5, "100", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseAmountPaise(bad), (e: unknown) =>
      e instanceof PayoutRequestError && e.code === "INVALID_AMOUNT");
  }
  assert.equal(parseAmountPaise(1), 1);
  assert.equal(parseIdempotencyKey("req_1:a.b-c"), "req_1:a.b-c");
  assert.throws(() => parseIdempotencyKey("bad key"), (e: unknown) =>
    e instanceof PayoutRequestError && e.code === "INVALID_IDEMPOTENCY_KEY");
  await assert.rejects(transitionMerchantPayoutRequest(setup(), {
    requestId: "not-a-uuid",
    action: "APPROVE",
    actor: "ops",
  }), (e: unknown) => e instanceof PayoutRequestError && e.code === "INVALID_REQUEST_ID");
});

test("listing is restaurant scoped and sanitized", async () => {
  const repo = setup(5_000, 7);
  repo.addRestaurant(8, 5_000);
  await createRequest(repo, { restaurantId: 7, idempotencyKey: "r7" });
  await createRequest(repo, { restaurantId: 8, idempotencyKey: "r8" });

  const forSeven = await listMerchantPayoutRequests(repo, 7, undefined);
  assert.equal(forSeven.length, 1);
  assert.equal(forSeven[0].idempotencyKey, "r7");
  assert.equal("bankUtr" in forSeven[0], false);
  assert.equal((await listMerchantPayoutRequests(repo, null, undefined)).length, 2);
});

test("Merchant POST requires Idempotency-Key header and does not accept a body substitute", () => {
  const valid = new Request("https://marketplace.example/api/integration/merchant/payout-requests", {
    method: "POST",
    headers: { "Idempotency-Key": "header-key-1" },
    body: JSON.stringify({ amountPaise: 500, idempotencyKey: "body-key-2" }),
  });
  assert.equal(parseIdempotencyKey(valid.headers.get("Idempotency-Key")), "header-key-1");

  const invalidHeaders: HeadersInit[] = [{}, { "Idempotency-Key": "" }, { "Idempotency-Key": "bad key" }];
  for (const headers of invalidHeaders) {
    const request = new Request("https://marketplace.example/api/integration/merchant/payout-requests", {
      method: "POST",
      headers,
      body: JSON.stringify({ amountPaise: 500, idempotencyKey: "body-key-2" }),
    });
    assert.throws(
      () => parseIdempotencyKey(request.headers.get("Idempotency-Key")),
      (error: unknown) => error instanceof PayoutRequestError &&
        error.code === "INVALID_IDEMPOTENCY_KEY" && error.httpStatus === 400,
    );
  }

  const response = payoutRequestErrorResponse(
    new PayoutRequestError("INVALID_IDEMPOTENCY_KEY", "Idempotency-Key header is required.", 400),
  );
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("Cache-Control"), "no-store");

  const merchantRoute = read("src/app/api/integration/merchant/payout-requests/route.ts");
  assert.match(merchantRoute, /parseIdempotencyKey\(req\.headers\.get\("Idempotency-Key"\)\)/);
  assert.doesNotMatch(merchantRoute, /body\.idempotencyKey/);
});

test("status filtering is applied before the result limit", async () => {
  const repo = setup(20_000);
  const olderTime = new Date("2026-12-24T09:00:00.000Z");

  const olderApproved = await createRequest(repo, {
    amountPaise: 100,
    idempotencyKey: "older-approved",
    now: () => olderTime,
  });
  await transition(repo, olderApproved.request.id, "APPROVE", { now: () => olderTime });

  for (let i = 0; i < 4; i++) {
    await createRequest(repo, {
      amountPaise: 100,
      idempotencyKey: `newer-pending-${i}`,
      now: () => new Date(olderTime.getTime() + (i + 1) * 60_000),
    });
  }

  const approved = await listMerchantPayoutRequests(repo, 7, 2, "APPROVED");
  assert.equal(approved.length, 1);
  assert.equal(approved[0].id, olderApproved.request.id);
  assert.equal(approved[0].status, "APPROVED");

  const pending = await listMerchantPayoutRequests(repo, 7, 2, "PENDING");
  assert.equal(pending.length, 2);
  assert.ok(pending.every((request) => request.status === "PENDING"));

  assert.throws(
    () => parseStatusFilter("INVALID"),
    (error: unknown) => error instanceof PayoutRequestError &&
      error.code === "INVALID_STATUS" && error.httpStatus === 400,
  );
});
test("schema, migration and transaction wiring preserve atomicity and tenancy", () => {
  const schema = read("src/db/schema.ts");
  assert.match(schema, /export const merchantPayoutRequests = pgTable\(\s*"merchant_payout_requests"/);
  assert.match(schema, /export const merchantPayoutRequestEvents = pgTable\(\s*"merchant_payout_request_events"/);
  assert.match(schema, /uniqueIndex\("merchant_payout_requests_restaurant_idem_unique"\)\.on\(t\.restaurantId, t\.idempotencyKey\)/);
  assert.match(schema, /uniqueIndex\("merchant_payout_request_events_request_type_unique"\)\.on\(t\.requestId, t\.eventType\)/);

  const migration = read("src/db/migrations/20261224_merchant_payout_requests.sql");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.merchant_payout_requests/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.merchant_payout_request_events/);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.merchant_payout_request_events/);

  const opsAuth = read("src/lib/ops-auth.ts");
  assert.match(opsAuth, /export function merchantPayoutOpsActor/);
  assert.match(opsAuth, /owner-key:\$\{principal\.restaurantId\}/);
  assert.match(opsAuth, /: "ops-token"/);

  const abuse = read("src/lib/abuse-core.ts");
  assert.match(abuse, /opsMerchantPayoutRead: \{ limit: 120, windowMs: 10 \* MINUTE_MS \}/);
  assert.match(abuse, /opsMerchantPayoutWrite: \{ limit: 30, windowMs: 10 \* MINUTE_MS \}/);

  assert.match(opsAuth, /export async function requireOpsToken/);
  assert.match(opsAuth, /export async function authenticateMerchantPayoutOps/);
  assert.match(opsAuth, /return \{ kind: "ops-token" \}/);
  assert.match(opsAuth, /return \{ kind: "owner-key", restaurantId \}/);
  assert.match(opsAuth, /opsTokenOptional\(\)/);

  const service = read("src/db/merchant-payout-requests.ts");
  assert.equal(service.split("db.transaction(").length - 1, 1, "one transaction runner");
  assert.match(service, /\.from\(restaurants\)\s*\.where\(eq\(restaurants\.id, restaurantId\)\)\s*\.limit\(1\)\s*\.for\("update"\)/);
  assert.match(service, /eq\(settlementLedgerEntries\.creditAccount, "available"\)/);
  assert.match(service, /eq\(settlementLedgerEntries\.debitAccount, "available"\)/);
  assert.doesNotMatch(service, /razorpay|payout-dispatcher|createPayoutInstruction|fetch\(/);
});

test("merchant and ops routes enforce guards, no-store and input validation", () => {
  const merchant = read("src/app/api/integration/merchant/payout-requests/route.ts");
  assert.match(merchant, /guardBudget\(req, "merchantServiceRead"\)/);
  assert.match(merchant, /guardBudget\(req, "merchantServiceWrite"\)/);
  assert.match(merchant, /authenticateMerchantApp\(req\)/);
  assert.match(merchant, /readJsonBody\(req\)/);
  assert.match(merchant, /restaurantId: auth\.restaurantId/);
  assert.match(merchant, /actor: auth\.businessId/);
  assert.match(merchant, /"Cache-Control": "no-store"/);
  assert.doesNotMatch(merchant, /body\.restaurantId/);
  assert.match(merchant, /parseIdempotencyKey\(req\.headers\.get\("Idempotency-Key"\)\)/);
  assert.match(merchant, /idempotencyKey,\s*actor: auth\.businessId/);
  assert.doesNotMatch(merchant, /body\.idempotencyKey/);
  assert.match(merchant, /parseStatusFilter\(req\.nextUrl\.searchParams\.get\("status"\)\)/);
  assert.doesNotMatch(merchant, /requests\.filter\(/);

  const opsList = read("src/app/api/admin/merchant-payout-requests/route.ts");
  assert.match(opsList, /guardBudget\(req, "opsMerchantPayoutRead"\)/);
  assert.match(opsList, /authenticateMerchantPayoutOps\(req\)/);
  assert.match(opsList, /principal\.kind === "owner-key"/);
  assert.match(opsList, /requestedRestaurantId !== principal\.restaurantId/);
  assert.match(opsList, /\?\s*principal\.restaurantId/);
  assert.match(opsList, /"Cache-Control": "no-store"/);
  assert.match(opsList, /parseStatusFilter\(params\.get\("status"\)\)/);
  assert.match(opsList, /listMerchantPayoutRequests\(restaurantId, params\.get\("limit"\) \?\? undefined, status\)/);
  assert.doesNotMatch(opsList, /requests\.filter\(/);

  const opsAuth = read("src/lib/ops-auth.ts");
  assert.match(opsAuth, /export async function requireOpsToken/);
  assert.match(opsAuth, /export async function authenticateMerchantPayoutOps/);
  assert.match(opsAuth, /return \{ kind: "ops-token" \}/);
  assert.match(opsAuth, /return \{ kind: "owner-key", restaurantId \}/);
  assert.match(opsAuth, /opsTokenOptional\(\)/);

  const service = read("src/db/merchant-payout-requests.ts");
  assert.match(service, /status \? eq\(merchantPayoutRequests\.status, status\) : undefined/);
  assert.ok(
    service.indexOf(".where(and(") < service.indexOf(".orderBy(") &&
    service.indexOf(".orderBy(") < service.indexOf(".limit(limit)"),
    "database status filtering must happen before ordering and pagination",
  );

  for (const action of ["approve", "reject", "processing", "paid"]) {
    const route = read(`src/app/api/admin/merchant-payout-requests/[id]/${action}/route.ts`);
    assert.match(route, /guardBudget\(req, "opsMerchantPayoutWrite"\)/);
    assert.match(route, /authenticateMerchantPayoutOps\(req\)/);
    assert.match(route, /merchantPayoutOpsActor\(principal\)/);
    assert.match(route, /expectedRestaurantId: principal\.restaurantId/);
    assert.match(route, /readJsonBody\(req\)/);
    assert.match(route, /parseRequestId\(id\)/);
    assert.match(route, /parseOpsTransitionBody\(parsed\.body,/);
    assert.match(route, /"Cache-Control": "no-store"/);
  }
});

test("requireOpsToken accepts only POS_DELIVERY_OPS_TOKEN bearer token", () => {
  const opsAuth = read("src/lib/ops-auth.ts");
  // requireOpsToken reads the x-ops-token header and compares against POS_DELIVERY_OPS_TOKEN
  assert.match(opsAuth, /OPS_TOKEN_HEADER/);
  assert.match(opsAuth, /POS_DELIVERY_OPS_TOKEN/);
  assert.match(opsAuth, /x-ops-token/);
  // It does NOT accept x-owner-key / x-restaurant-id (that's authenticateMerchantPayoutOps)
  assert.match(opsAuth, /export async function requireOpsToken/);
  const requireOpsTokenBody = opsAuth.match(
    /export async function requireOpsToken[\s\S]*?\n\}/m,
  );
  assert.ok(requireOpsTokenBody, "requireOpsToken function body found");
  assert.doesNotMatch(requireOpsTokenBody[0], /OWNER_KEY_HEADER/);
  assert.doesNotMatch(requireOpsTokenBody[0], /RESTAURANT_ID_HEADER/);
  assert.doesNotMatch(requireOpsTokenBody[0], /owner-key/);
  assert.doesNotMatch(requireOpsTokenBody[0], /restaurant-id/);
});

test("requireOpsToken is fail-closed: rejects when token missing and NODE_ENV=production", () => {
  const opsAuth = read("src/lib/ops-auth.ts");
  assert.match(opsAuth, /NODE_ENV.*production|production.*NODE_ENV/);
  assert.match(opsAuth, /503/);
  assert.match(opsAuth, /Ops access is not configured/);
});

test("requireOpsToken is open by default when token not configured and not production", () => {
  const opsAuth = read("src/lib/ops-auth.ts");
  assert.match(opsAuth, /opsTokenOptional\(\)/);
});

test("authenticateMerchantPayoutOps accepts owner key + restaurant ID for payout routes", () => {
  const opsAuth = read("src/lib/ops-auth.ts");
  assert.match(opsAuth, /export async function authenticateMerchantPayoutOps/);
  assert.match(opsAuth, /x-owner-key/);
  assert.match(opsAuth, /x-restaurant-id/);
  assert.match(opsAuth, /verifyOwnerKey/);
  assert.match(opsAuth, /\{ kind: "owner-key", restaurantId \}/);
});

test("authenticateMerchantPayoutOps falls back to ops token for payout routes", () => {
  const opsAuth = read("src/lib/ops-auth.ts");
  assert.match(opsAuth, /configuredOpsToken\(\)/);
  assert.match(opsAuth, /\{ kind: "ops-token" \}/);
});
