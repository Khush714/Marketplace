/**
 * Pure contract for paired Merchant App order actions.
 *
 * Kitchen status transitions and delivery facts are deliberately separate:
 * `ACCEPT` also starts preparation so the kitchen never pauses at a redundant
 * status, `RECORD_BOOKING` never changes the kitchen status, and
 * `OUT_FOR_DELIVERY` means a pickup was confirmed — it never claims a rider,
 * ETA or live location. `START_PREPARING` remains only for legacy ACCEPTED rows.
 * This module has no server-only imports so the same rules can be tested
 * directly and reused by the route/DTO layer.
 */

export const MERCHANT_ORDER_STATUSES = [
  "PLACED", "ACCEPTED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "COMPLETED", "REJECTED", "CANCELLED",
] as const;
export type MerchantOrderStatus = (typeof MERCHANT_ORDER_STATUSES)[number];

export const MERCHANT_FULFILMENTS = ["pickup", "delivery"] as const;
export type MerchantFulfilment = (typeof MERCHANT_FULFILMENTS)[number];

export const MERCHANT_ORDER_ACTIONS = [
  "ACCEPT", "START_PREPARING", "MARK_READY", "RECORD_BOOKING",
  "CONFIRM_PICKUP", "CONFIRM_DELIVERY", "COMPLETE_PICKUP", "REJECT", "CANCEL",
] as const;
export type MerchantOrderAction = (typeof MERCHANT_ORDER_ACTIONS)[number];

export type MerchantDeliveryFacts = {
  deliveryBookingReference?: string | null;
  deliveryRecordedAt?: Date | string | null;
  deliveryPickupConfirmedAt?: Date | string | null;
  deliveryDeliveredAt?: Date | string | null;
};

export type MerchantOrderActionContext = MerchantDeliveryFacts & {
  status: MerchantOrderStatus;
  fulfilment: MerchantFulfilment;
  paymentMethod?: string | null;
  /**
   * True when Savour Rider owns pickup and completion. The Merchant App then
   * only controls accept/reject, prepare and ready; the final two stages arrive
   * from signed rider events instead of merchant buttons.
   */
  riderManaged?: boolean;
};

type ActionRule = {
  from: readonly MerchantOrderStatus[];
  /** `null` is an explicit fact write with no kitchen status change. */
  next: MerchantOrderStatus | null;
  /** When set, the action is invalid for the other fulfilment channel. */
  fulfilment?: MerchantFulfilment;
  requiresPrepMinutes?: boolean;
  requiresReason?: boolean;
  requiresReference?: boolean;
};

export const MERCHANT_ORDER_ACTION_RULES: Record<MerchantOrderAction, ActionRule> = {
  // One confirmation moves a new order straight into the kitchen; there is no
  // separate "start preparing" step in the current Merchant flow.
  ACCEPT: { from: ["PLACED"], next: "PREPARING", requiresPrepMinutes: true },
  // Legacy alias for rows written before ACCEPT started preparation.
  START_PREPARING: { from: ["ACCEPTED"], next: "PREPARING" },
  // An old ACCEPTED row skips the redundant preparation step in the UI, while
  // START_PREPARING remains an internal compatibility alias below.
  MARK_READY: { from: ["PREPARING", "ACCEPTED"], next: "READY" },
  // Recording a provider booking is a fact, not a dispatch or assignment.
  RECORD_BOOKING: { from: ["READY"], next: null, fulfilment: "delivery", requiresReference: true },
  CONFIRM_PICKUP: { from: ["READY"], next: "OUT_FOR_DELIVERY", fulfilment: "delivery" },
  CONFIRM_DELIVERY: { from: ["OUT_FOR_DELIVERY"], next: "COMPLETED", fulfilment: "delivery" },
  COMPLETE_PICKUP: { from: ["READY"], next: "COMPLETED", fulfilment: "pickup" },
  REJECT: { from: ["PLACED"], next: "REJECTED", requiresReason: true },
  CANCEL: { from: ["PLACED", "ACCEPTED", "PREPARING", "READY", "OUT_FOR_DELIVERY"], next: "CANCELLED", requiresReason: true },
};

export function isMerchantOrderAction(value: unknown): value is MerchantOrderAction {
  return typeof value === "string" && (MERCHANT_ORDER_ACTIONS as readonly string[]).includes(value);
}

export function isMerchantOrderStatus(value: unknown): value is MerchantOrderStatus {
  return typeof value === "string" && (MERCHANT_ORDER_STATUSES as readonly string[]).includes(value);
}

/** Legacy `nextStatus` clients still work, but no new transition into an unverified state is invented. */
export function legacyNextStatusToAction(
  nextStatus: unknown,
  status: MerchantOrderStatus,
  fulfilment: MerchantFulfilment,
): MerchantOrderAction | null {
  switch (nextStatus) {
    // Old clients may post a destination status instead of an action. A new
    // order goes straight to PREPARING; only legacy ACCEPTED rows need the
    // separate preparation step.
    case "ACCEPTED": return status === "PLACED" ? "ACCEPT" : null;
    case "PREPARING": return status === "PLACED" ? "ACCEPT" : status === "ACCEPTED" ? "START_PREPARING" : null;
    case "READY": return "MARK_READY";
    case "OUT_FOR_DELIVERY": return status === "READY" && fulfilment === "delivery" ? "CONFIRM_PICKUP" : null;
    case "COMPLETED":
      if (status === "OUT_FOR_DELIVERY" && fulfilment === "delivery") return "CONFIRM_DELIVERY";
      return status === "READY" && fulfilment === "pickup" ? "COMPLETE_PICKUP" : null;
    case "REJECTED": return "REJECT";
    case "CANCELLED": return "CANCEL";
    default: return null;
  }
}

export function resolveMerchantOrderAction(input: {
  action?: unknown;
  nextStatus?: unknown;
  status: MerchantOrderStatus;
  fulfilment: MerchantFulfilment;
}): { action: MerchantOrderAction; nextStatus: MerchantOrderStatus | null } | null {
  const action = isMerchantOrderAction(input.action)
    ? input.action
    : legacyNextStatusToAction(input.nextStatus, input.status, input.fulfilment);
  return action ? { action, nextStatus: MERCHANT_ORDER_ACTION_RULES[action].next } : null;
}

export type MerchantActionValidationReason = "CONFLICT" | "INVALID_TRANSITION" | "INVALID_INPUT";

/** Validates one action against the caller's compare-and-set view and explicit facts. */
export function validateMerchantOrderAction(input: {
  context: MerchantOrderActionContext;
  expectedStatus?: unknown;
  action?: unknown;
  nextStatus?: unknown;
  prepMinutes?: unknown;
  reason?: unknown;
  reference?: unknown;
}): MerchantActionValidationReason | null {
  if (!isMerchantOrderStatus(input.expectedStatus)) return "INVALID_INPUT";
  if (input.expectedStatus !== input.context.status) return "CONFLICT";
  const resolved = resolveMerchantOrderAction({
    action: input.action,
    nextStatus: input.nextStatus,
    status: input.context.status,
    fulfilment: input.context.fulfilment,
  });
  if (!resolved) return "INVALID_TRANSITION";
  const rule = MERCHANT_ORDER_ACTION_RULES[resolved.action];
  if (!rule.from.includes(input.context.status)) return "INVALID_TRANSITION";
  if (rule.fulfilment && rule.fulfilment !== input.context.fulfilment) return "INVALID_TRANSITION";
  // Rider-managed deliveries are advanced by signed rider events. A stale
  // Merchant client must not claim a pickup or completion the rider owns.
  if (input.context.riderManaged && (resolved.action === "RECORD_BOOKING" || resolved.action === "CONFIRM_PICKUP" || resolved.action === "CONFIRM_DELIVERY")) {
    return "INVALID_TRANSITION";
  }
  if (rule.requiresPrepMinutes && (!Number.isInteger(input.prepMinutes) || Number(input.prepMinutes) < 5 || Number(input.prepMinutes) > 180)) return "INVALID_INPUT";
  if (rule.requiresReason && (typeof input.reason !== "string" || !input.reason.trim())) return "INVALID_INPUT";
  if (rule.requiresReference && (typeof input.reference !== "string" || !input.reference.trim())) return "INVALID_INPUT";
  return null;
}

function hasValue(value: Date | string | null | undefined): boolean {
  return value instanceof Date ? !Number.isNaN(value.getTime()) : typeof value === "string" && value.trim().length > 0;
}

/**
 * Derives display state only from recorded facts. A kitchen `COMPLETED` status
 * without delivery proof stays UNVERIFIED; no rider or ETA state is invented.
 */
export function merchantDeliveryState(context: MerchantOrderActionContext) {
  if (context.fulfilment === "pickup") return "NOT_APPLICABLE";
  if (hasValue(context.deliveryDeliveredAt)) return "DELIVERED" as const;
  if (hasValue(context.deliveryPickupConfirmedAt) || context.status === "OUT_FOR_DELIVERY") return "PICKED_UP" as const;
  if (hasValue(context.deliveryBookingReference) || hasValue(context.deliveryRecordedAt)) return "BOOKING_RECORDED" as const;
  if (context.status === "COMPLETED") return "UNVERIFIED" as const;
  return "NOT_STARTED" as const;
}

export function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Top-level facts plus the nested object older Merchant deployments still read. */
export function merchantOrderActionDto(context: MerchantOrderActionContext) {
  const deliveryBookingReference = typeof context.deliveryBookingReference === "string" && context.deliveryBookingReference.trim()
    ? context.deliveryBookingReference.trim()
    : null;
  const deliveryRecordedAt = isoOrNull(context.deliveryRecordedAt);
  const deliveryPickupConfirmedAt = isoOrNull(context.deliveryPickupConfirmedAt);
  const deliveryDeliveredAt = isoOrNull(context.deliveryDeliveredAt);
  return {
    deliveryBookingReference,
    deliveryRecordedAt,
    deliveryPickupConfirmedAt,
    deliveryDeliveredAt,
    /** True when Savour Rider owns the remaining delivery stages. */
    riderManaged: Boolean(context.riderManaged && context.fulfilment === "delivery"),
    delivery: {
      state: merchantDeliveryState(context),
      reference: deliveryBookingReference,
      recordedAt: deliveryRecordedAt,
      pickupConfirmedAt: deliveryPickupConfirmedAt,
      deliveredAt: deliveryDeliveredAt,
      events: [] as const,
    },
    allowedActions: merchantAllowedActions(context),
    fulfilmentChannel: "MERCHANT_APP" as const,
  };
}

/** UI-advertised actions. CANCEL is published while Marketplace can still accept it. */
export function merchantAllowedActions(context: MerchantOrderActionContext): MerchantOrderAction[] {
  const bookingRecorded = hasValue(context.deliveryBookingReference) || hasValue(context.deliveryRecordedAt);
  switch (context.status) {
    case "PLACED": return ["ACCEPT", "REJECT", "CANCEL"];
    // Legacy ACCEPTED rows continue straight to ready; no start step is advertised.
    case "ACCEPTED": return ["MARK_READY", "CANCEL"];
    case "PREPARING": return ["MARK_READY"];
    case "READY":
      if (context.fulfilment === "pickup") return ["COMPLETE_PICKUP", "CANCEL"];
      // A rider-managed delivery is picked up by the assigned rider; the
      // Merchant never confirms or records that handoff itself.
      if (context.riderManaged) return ["CANCEL"];
      // A pickup is an explicit action and may be confirmed for legacy rows that
      // never published a booking reference. Recording a duplicate booking is not offered.
      return [
        ...(bookingRecorded ? [] : ["RECORD_BOOKING" as const]),
        "CONFIRM_PICKUP",
        "CANCEL",
      ];
    case "OUT_FOR_DELIVERY":
      if (context.fulfilment !== "delivery") return ["CANCEL"];
      // Delivery completion belongs to the rider when it owns the task.
      return context.riderManaged || context.paymentMethod?.toLowerCase() === "cod"
        ? ["CANCEL"]
        : ["CONFIRM_DELIVERY", "CANCEL"];
    case "COMPLETED":
    case "REJECTED":
    case "CANCELLED":
      return [];
  }
}
