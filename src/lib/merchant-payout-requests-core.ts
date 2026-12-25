import { randomBytes, randomUUID } from "node:crypto";

export type PayoutRequestStatus = "PENDING" | "APPROVED" | "PROCESSING" | "PAID" | "REJECTED";
export type PayoutRequestAction = "APPROVE" | "REJECT" | "PROCESS" | "PAY";

export const PAYOUT_REQUEST_STATUSES: readonly PayoutRequestStatus[] = [
  "PENDING", "APPROVED", "PROCESSING", "PAID", "REJECTED",
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const BANK_REFERENCE_RE = /^[A-Za-z0-9-]{1,64}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

const MAX_ACTOR_LENGTH = 128;
const MAX_REASON_LENGTH = 500;
const MAX_LIST_LIMIT = 200;
const NO_STORE = { headers: { "Cache-Control": "no-store" } } as const;

export class PayoutRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly httpStatus: number = 409,
  ) {
    super(message);
    this.name = "PayoutRequestError";
  }
}

export type PayoutRequestRecord = {
  id: string;
  restaurantId: number;
  reference: string;
  amountPaise: number;
  currency: string;
  status: PayoutRequestStatus;
  idempotencyKey: string;
  requestedBy: string;
  reason: string | null;
  bankUtr: string | null;
  approvedAt: Date | null;
  rejectedAt: Date | null;
  processingAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PayoutRequestDto = {
  id: string;
  reference: string;
  amountPaise: number;
  currency: string;
  status: PayoutRequestStatus;
  idempotencyKey: string;
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
  rejectedAt: string | null;
  processingAt: string | null;
  paidAt: string | null;
};

export type NewPayoutRequestRecord = Omit<PayoutRequestRecord, "bankUtr" | "approvedAt" | "rejectedAt" | "processingAt" | "paidAt">;

export type PayoutRequestStatusPatch = {
  status: PayoutRequestStatus;
  updatedAt: Date;
  approvedAt?: Date | null;
  rejectedAt?: Date | null;
  processingAt?: Date | null;
  paidAt?: Date | null;
  bankUtr?: string | null;
};

export type LedgerMovementInput = {
  restaurantId: number;
  entryType: string;
  debitAccount: string;
  creditAccount: string;
  amountPaise: number;
  currency: string;
  referenceType: "merchant_payout_request";
  referenceId: string;
  balanceAfterPaise: null;
  description: string;
  idempotencyKey: string;
  createdBy: string;
  sourceSystem: "marketplace";
  createdAt: Date;
};

export type RequestEventInput = {
  restaurantId: number;
  requestId: string;
  eventType: string;
  previousStatus: PayoutRequestStatus | null;
  status: PayoutRequestStatus;
  detail: Record<string, unknown>;
  actor: string;
  reason: string | null;
  createdAt: Date;
};

export type AuditEventInput = {
  restaurantId: number;
  eventType: string;
  entityType: "merchant_payout_request";
  entityId: string;
  previousValues: Record<string, unknown>;
  newValues: Record<string, unknown>;
  actor: string;
  reason: string | null;
  sourceSystem: "marketplace";
  createdAt: Date;
};

/**
 * Narrow transactional port. The Drizzle adapter in `src/db/merchant-payout-requests.ts`
 * implements every method on one `DbTx`, so all reads and writes commit or roll
 * back together. Tests substitute an isolated in-memory implementation.
 */
export interface PayoutRequestTx {
  lockRestaurant(restaurantId: number): Promise<boolean>;
  sumAvailable(restaurantId: number): Promise<{ credits: string | number | null; debits: string | number | null }>;
  findRequestByIdempotencyKey(restaurantId: number, idempotencyKey: string): Promise<PayoutRequestRecord | null>;
  findRequestById(requestId: string): Promise<PayoutRequestRecord | null>;
  lockRequest(requestId: string, restaurantId: number): Promise<PayoutRequestRecord | null>;
  insertRequest(input: NewPayoutRequestRecord): Promise<PayoutRequestRecord>;
  updateRequestStatus(
    requestId: string,
    restaurantId: number,
    currentStatus: PayoutRequestStatus,
    patch: PayoutRequestStatusPatch,
  ): Promise<PayoutRequestRecord | null>;
  insertLedgerMovement(input: LedgerMovementInput): Promise<void>;
  insertRequestEvent(input: RequestEventInput): Promise<void>;
  insertAuditEvent(input: AuditEventInput): Promise<void>;
}

export interface PayoutRequestRepository {
  transaction<T>(fn: (tx: PayoutRequestTx) => Promise<T>): Promise<T>;
  listRequests(
    restaurantId: number | null,
    limit: number,
    status?: PayoutRequestStatus | null,
  ): Promise<PayoutRequestRecord[]>;
}

export type CreatePayoutRequestInput = {
  restaurantId: number;
  amountPaise: number;
  idempotencyKey: string;
  actor: string;
  reason?: string | null;
  now?: () => Date;
};

export type TransitionPayoutRequestInput = {
  requestId: string;
  action: PayoutRequestAction;
  actor: string;
  reason?: string | null;
  bankUtr?: string | null;
  expectedRestaurantId?: number;
  now?: () => Date;
};

export type PayoutRequestResult = {
  request: PayoutRequestDto;
  replayed: boolean;
};

const ALLOWED_TRANSITIONS: Record<PayoutRequestStatus, Partial<Record<PayoutRequestAction, PayoutRequestStatus>>> = {
  PENDING: { APPROVE: "APPROVED", REJECT: "REJECTED" },
  APPROVED: { PROCESS: "PROCESSING" },
  PROCESSING: { PAY: "PAID" },
  PAID: {},
  REJECTED: {},
};

const ACTION_TARGET: Record<PayoutRequestAction, PayoutRequestStatus> = {
  APPROVE: "APPROVED",
  REJECT: "REJECTED",
  PROCESS: "PROCESSING",
  PAY: "PAID",
};

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isPayoutRequestStatus(value: unknown): value is PayoutRequestStatus {
  return typeof value === "string" && (PAYOUT_REQUEST_STATUSES as readonly string[]).includes(value);
}

export function parseStatusFilter(value: unknown): PayoutRequestStatus | null {
  if (value === undefined || value === null || value === "") return null;
  if (!isPayoutRequestStatus(value)) {
    throw new PayoutRequestError("INVALID_STATUS", "Invalid status.", 400);
  }
  return value;
}

export function parseRestaurantId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new PayoutRequestError("INVALID_RESTAURANT_ID", "A valid restaurantId is required.", 400);
  }
  return value;
}

export function parseRequestId(value: unknown): string {
  if (!isUuid(value)) {
    throw new PayoutRequestError("INVALID_REQUEST_ID", "A valid payout request UUID is required.", 400);
  }
  return value;
}

/** Positive integer paise with no artificial minimum; Available is the upper bound. */
export function parseAmountPaise(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new PayoutRequestError("INVALID_AMOUNT", "amountPaise must be a positive integer in paise.", 400);
  }
  return value;
}

export function parseIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_RE.test(value.trim())) {
    throw new PayoutRequestError("INVALID_IDEMPOTENCY_KEY", "idempotencyKey must be 1-128 alphanumeric, dot, colon, underscore or hyphen characters.", 400);
  }
  return value.trim();
}

export function parseActor(value: unknown): string {
  if (typeof value !== "string") {
    throw new PayoutRequestError("INVALID_ACTOR", "actor is required.", 400);
  }
  const actor = value.trim();
  if (!actor || actor.length > MAX_ACTOR_LENGTH || CONTROL_CHARS_RE.test(actor)) {
    throw new PayoutRequestError("INVALID_ACTOR", "actor must be a non-empty identifier.", 400);
  }
  return actor;
}

export function parseReason(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null || value === "") {
    if (required) throw new PayoutRequestError("INVALID_REASON", "reason is required.", 400);
    return null;
  }
  if (typeof value !== "string") {
    throw new PayoutRequestError("INVALID_REASON", "reason must be a string.", 400);
  }
  const reason = value.trim();
  if ((required && !reason) || reason.length > MAX_REASON_LENGTH || CONTROL_CHARS_RE.test(reason)) {
    throw new PayoutRequestError("INVALID_REASON", "reason is invalid.", 400);
  }
  return reason || null;
}

/** Bank UTR/reference is settlement evidence; provider payout ids are not accepted. */
export function parseBankReference(value: unknown): string {
  if (typeof value !== "string") {
    throw new PayoutRequestError("INVALID_BANK_REFERENCE", "A non-empty bank UTR/reference is required.", 400);
  }
  const reference = value.trim();
  if (!BANK_REFERENCE_RE.test(reference) || reference.toLowerCase().startsWith("pout_")) {
    throw new PayoutRequestError("INVALID_BANK_REFERENCE", "A valid bank UTR/reference is required.", 400);
  }
  return reference;
}

export function parseListLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 100;
  const raw = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(raw) || raw <= 0) {
    throw new PayoutRequestError("INVALID_LIMIT", "limit must be a positive integer.", 400);
  }
  return Math.min(raw, MAX_LIST_LIMIT);
}

export function computeAvailablePaise(credits: string | number | null | undefined, debits: string | number | null | undefined): number {
  const creditTotal = Number(credits ?? 0);
  const debitTotal = Number(debits ?? 0);
  if (!Number.isFinite(creditTotal) || !Number.isFinite(debitTotal)) {
    throw new PayoutRequestError("INVALID_LEDGER_BALANCE", "Ledger balance is not finite.", 500);
  }
  const available = creditTotal - debitTotal;
  if (!Number.isSafeInteger(available) || available < 0) {
    throw new PayoutRequestError("INVALID_LEDGER_BALANCE", "Ledger balance is invalid.", 500);
  }
  return available;
}

export function assertTransition(current: PayoutRequestStatus, action: PayoutRequestAction): PayoutRequestStatus {
  const target = ALLOWED_TRANSITIONS[current][action];
  if (!target) {
    throw new PayoutRequestError(
      "INVALID_TRANSITION",
      `Cannot ${action.toLowerCase()} a payout request in ${current} status.`,
      409,
    );
  }
  return target;
}

/** Sanitized view: never exposes bank UTR, actor credentials or internal notes. */
export function toPayoutRequestDto(row: PayoutRequestRecord): PayoutRequestDto {
  return {
    id: row.id,
    reference: row.reference,
    amountPaise: row.amountPaise,
    currency: row.currency,
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    approvedAt: row.approvedAt?.toISOString() ?? null,
    rejectedAt: row.rejectedAt?.toISOString() ?? null,
    processingAt: row.processingAt?.toISOString() ?? null,
    paidAt: row.paidAt?.toISOString() ?? null,
  };
}

function eventTypeFor(status: PayoutRequestStatus): string {
  return status === "PENDING" ? "MERCHANT_PAYOUT_REQUEST_CREATED" : `MERCHANT_PAYOUT_REQUEST_${status}`;
}

/** APPROVED is an authorization record only; it never moves money. */
export function ledgerMovementFor(
  status: PayoutRequestStatus,
  request: PayoutRequestRecord,
  actor: string,
  reason: string | null,
  now: Date,
): LedgerMovementInput | null {
  const movements: Partial<Record<PayoutRequestStatus, { entryType: string; debitAccount: string; creditAccount: string; description: string }>> = {
    PENDING: {
      entryType: "merchant_payout_request_reserve",
      debitAccount: "available",
      creditAccount: "reserved",
      description: `Reserved ${request.amountPaise} paise for merchant payout request ${request.reference}`,
    },
    REJECTED: {
      entryType: "merchant_payout_request_release",
      debitAccount: "reserved",
      creditAccount: "available",
      description: `Released ${request.amountPaise} paise for rejected merchant payout request ${request.reference}`,
    },
    PROCESSING: {
      entryType: "merchant_payout_request_processing",
      debitAccount: "reserved",
      creditAccount: "processing",
      description: `Moved ${request.amountPaise} paise to processing for merchant payout request ${request.reference}`,
    },
    PAID: {
      entryType: "merchant_payout_request_paid",
      debitAccount: "processing",
      creditAccount: "paid",
      description: `Settled ${request.amountPaise} paise for merchant payout request ${request.reference}`,
    },
  };
  const spec = movements[status];
  if (!spec) return null;
  return {
    restaurantId: request.restaurantId,
    entryType: spec.entryType,
    debitAccount: spec.debitAccount,
    creditAccount: spec.creditAccount,
    amountPaise: request.amountPaise,
    currency: "INR",
    referenceType: "merchant_payout_request",
    referenceId: request.id,
    balanceAfterPaise: null,
    description: reason ? `${spec.description} (${reason})` : spec.description,
    idempotencyKey: `ledger:merchant_payout_request_${status.toLowerCase()}:${request.id}`,
    createdBy: actor,
    sourceSystem: "marketplace",
    createdAt: now,
  };
}

export function buildRequestEvent(
  status: PayoutRequestStatus,
  previousStatus: PayoutRequestStatus | null,
  request: PayoutRequestRecord,
  actor: string,
  reason: string | null,
  now: Date,
): RequestEventInput {
  return {
    restaurantId: request.restaurantId,
    requestId: request.id,
    eventType: eventTypeFor(status),
    previousStatus,
    status,
    detail: {
      reference: request.reference,
      amountPaise: request.amountPaise,
      currency: request.currency,
      previousStatus,
      status,
    },
    actor,
    reason,
    createdAt: now,
  };
}

export function buildAuditEvent(
  status: PayoutRequestStatus,
  previousStatus: PayoutRequestStatus | null,
  request: PayoutRequestRecord,
  actor: string,
  reason: string | null,
  now: Date,
): AuditEventInput {
  return {
    restaurantId: request.restaurantId,
    eventType: eventTypeFor(status),
    entityType: "merchant_payout_request",
    entityId: request.id,
    previousValues: previousStatus ? { status: previousStatus } : {},
    newValues: {
      reference: request.reference,
      amountPaise: request.amountPaise,
      currency: request.currency,
      status,
    },
    actor,
    reason,
    sourceSystem: "marketplace",
    createdAt: now,
  };
}

export async function createMerchantPayoutRequest(
  repo: PayoutRequestRepository,
  input: CreatePayoutRequestInput,
): Promise<PayoutRequestResult> {
  const restaurantId = parseRestaurantId(input.restaurantId);
  const amountPaise = parseAmountPaise(input.amountPaise);
  const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
  const actor = parseActor(input.actor);
  const reason = parseReason(input.reason, false);
  const now = input.now ?? (() => new Date());

  return repo.transaction(async (tx) => {
    // Serialize with scheduled batch generation and other requests for this restaurant.
    if (!(await tx.lockRestaurant(restaurantId))) {
      throw new PayoutRequestError("RESTAURANT_NOT_FOUND", "Restaurant not found.", 404);
    }

    const existing = await tx.findRequestByIdempotencyKey(restaurantId, idempotencyKey);
    if (existing) {
      if (existing.amountPaise !== amountPaise) {
        throw new PayoutRequestError(
          "IDEMPOTENCY_CONFLICT",
          "idempotencyKey was already used for a different amount.",
          409,
        );
      }
      return { request: toPayoutRequestDto(existing), replayed: true };
    }

    const { credits, debits } = await tx.sumAvailable(restaurantId);
    const availablePaise = computeAvailablePaise(credits, debits);
    if (availablePaise < amountPaise) {
      throw new PayoutRequestError(
        "INSUFFICIENT_AVAILABLE_BALANCE",
        "Insufficient available balance for this payout request.",
        409,
      );
    }

    const createdAt = now();
    const request = await tx.insertRequest({
      id: randomUUID(),
      restaurantId,
      reference: `mpr_${randomBytes(12).toString("hex")}`,
      amountPaise,
      currency: "INR",
      status: "PENDING",
      idempotencyKey,
      requestedBy: actor,
      reason,
      createdAt,
      updatedAt: createdAt,
    });

    const movement = ledgerMovementFor("PENDING", request, actor, reason, createdAt);
    if (movement) await tx.insertLedgerMovement(movement);
    await tx.insertRequestEvent(buildRequestEvent("PENDING", null, request, actor, reason, createdAt));
    await tx.insertAuditEvent(buildAuditEvent("PENDING", null, request, actor, reason, createdAt));

    return { request: toPayoutRequestDto(request), replayed: false };
  });
}

export async function transitionMerchantPayoutRequest(
  repo: PayoutRequestRepository,
  input: TransitionPayoutRequestInput,
): Promise<PayoutRequestResult> {
  const requestId = parseRequestId(input.requestId);
  const action = input.action;
  if (!(action in ACTION_TARGET)) {
    throw new PayoutRequestError("INVALID_TRANSITION", "Unknown payout request action.", 400);
  }
  const actor = parseActor(input.actor);
  const reason = parseReason(input.reason, action === "REJECT");
  const bankUtr = action === "PAY" ? parseBankReference(input.bankUtr) : null;
  const now = input.now ?? (() => new Date());

  return repo.transaction(async (tx) => {
    const initial = await tx.findRequestById(requestId);
    if (!initial) throw new PayoutRequestError("REQUEST_NOT_FOUND", "Payout request not found.", 404);
    if (
      input.expectedRestaurantId !== undefined &&
      initial.restaurantId !== input.expectedRestaurantId
    ) {
      throw new PayoutRequestError("REQUEST_NOT_FOUND", "Payout request not found.", 404);
    }
    if (!(await tx.lockRestaurant(initial.restaurantId))) {
      throw new PayoutRequestError("RESTAURANT_NOT_FOUND", "Restaurant not found.", 404);
    }
    const current = await tx.lockRequest(requestId, initial.restaurantId);
    if (!current) throw new PayoutRequestError("REQUEST_NOT_FOUND", "Payout request not found.", 404);

    const target = ACTION_TARGET[action];
    if (current.status === target) {
      if (action === "PAY" && current.bankUtr !== bankUtr) {
        throw new PayoutRequestError(
          "IDEMPOTENCY_CONFLICT",
          "Payout request is already paid with a different bank reference.",
          409,
        );
      }
      return { request: toPayoutRequestDto(current), replayed: true };
    }
    assertTransition(current.status, action);

    const at = now();
    const patch: PayoutRequestStatusPatch = { status: target, updatedAt: at };
    if (target === "APPROVED") patch.approvedAt = at;
    if (target === "REJECTED") patch.rejectedAt = at;
    if (target === "PROCESSING") patch.processingAt = at;
    if (target === "PAID") {
      patch.paidAt = at;
      patch.bankUtr = bankUtr;
    }

    const updated = await tx.updateRequestStatus(requestId, current.restaurantId, current.status, patch);
    if (!updated) {
      throw new PayoutRequestError("INVALID_TRANSITION", "Payout request changed concurrently.", 409);
    }

    const movement = ledgerMovementFor(target, updated, actor, reason, at);
    if (movement) await tx.insertLedgerMovement(movement);
    await tx.insertRequestEvent(buildRequestEvent(target, current.status, updated, actor, reason, at));
    await tx.insertAuditEvent(buildAuditEvent(target, current.status, updated, actor, reason, at));

    return { request: toPayoutRequestDto(updated), replayed: false };
  });
}

export async function listMerchantPayoutRequests(
  repo: PayoutRequestRepository,
  restaurantId: number | null,
  limit: unknown,
  status?: unknown,
): Promise<PayoutRequestDto[]> {
  const rows = await repo.listRequests(restaurantId, parseListLimit(limit), parseStatusFilter(status));
  return rows.map(toPayoutRequestDto);
}

export function parseOpsTransitionBody(
  body: unknown,
  action: PayoutRequestAction,
): { reason: string | null; bankUtr: string | null } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PayoutRequestError("INVALID_REQUEST_BODY", "Invalid request body.", 400);
  }
  const row = body as Record<string, unknown>;
  return {
    reason: parseReason(row.reason, action === "REJECT"),
    bankUtr: action === "PAY" ? parseBankReference(row.bankUtr) : null,
  };
}

export function payoutRequestErrorResponse(error: unknown): Response {
  if (error instanceof PayoutRequestError) {
    return Response.json(
      { ok: false, error: error.message, code: error.code },
      { status: error.httpStatus, ...NO_STORE },
    );
  }
  return Response.json(
    { ok: false, error: "Unable to process payout request." },
    { status: 500, ...NO_STORE },
  );
}
