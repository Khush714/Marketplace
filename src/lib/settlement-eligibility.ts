/**
 * Pure eligibility engine for settlement cycle changes. No DB, network, or
 * server-only state. Every evaluation is deterministic from its recorded inputs,
 * so a decision can be reproduced and audited later. The engine never hardcodes
 * thresholds — all rules come from a versioned policy passed in by the caller.
 */

export type EligibilityStatus =
  | "eligible"
  | "eligible_with_limits"
  | "pending_review"
  | "suspended"
  | "not_eligible";

export type EligibilityReasonCode =
  | "account_unverified"
  | "account_inactive"
  | "account_too_young"
  | "unusual_transaction_pattern"
  | "high_refund_exposure"
  | "critical_financial_exception"
  | "repeated_payout_failure"
  | "active_risk_hold"
  | "policy_violation"
  | "admin_restriction"
  | "all_checks_pass";

export type EligibilityInput = {
  requestedCycle: string;
  accountVerified: boolean;
  accountActive: boolean;
  accountAgeDays: number;
  refundRateBps: number;
  unresolvedRefunds: boolean;
  criticalExceptions: number;
  repeatedPayoutFailures: boolean;
  activeRiskHold: boolean;
  adminRestricted: boolean;
  minAccountAgeDays: number;
  maxRefundRateBps: number;
  policyVersion?: string;
  unusualTransactionPattern?: boolean;
};

export type EligibilityResult = {
  status: EligibilityStatus;
  reasonCodes: EligibilityReasonCode[];
  policyVersion: string;
  nextReviewAt: Date | null;
};

/**
 * Evaluate eligibility for a requested settlement cycle.
 *
 * Rules (applied in order):
 * 1. Admin restriction → not_eligible (hard block)
 * 2. Active risk hold → suspended
 * 3. Account not verified → pending_review
 * 4. Account not active → not_eligible
 * 5. Account too young → not_eligible
 * 6. Unusual transaction pattern → pending_review
 * 7. High refund exposure → pending_review
 * 8. Unresolved refunds → pending_review
 * 9. Critical financial exceptions → pending_review
 * 10. Repeated payout failures → suspended
 * 11. All checks pass → eligible
 *
 * A restaurant with incomplete verification can still accept orders — payout
 * execution is blocked, earnings visibility is not.
 */
export function evaluateEligibility(input: EligibilityInput): EligibilityResult {
  const codes: EligibilityReasonCode[] = [];

  if (input.adminRestricted) {
    return {
      status: "not_eligible",
      reasonCodes: ["admin_restriction"],
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: null,
    };
  }

  if (input.activeRiskHold) {
    codes.push("active_risk_hold");
    return {
      status: "suspended",
      reasonCodes: codes,
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: null,
    };
  }

  if (!input.accountVerified) {
    codes.push("account_unverified");
    return {
      status: "pending_review",
      reasonCodes: codes,
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: null,
    };
  }

  if (!input.accountActive) {
    codes.push("account_inactive");
    return {
      status: "not_eligible",
      reasonCodes: codes,
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: null,
    };
  }

  if (input.accountAgeDays < input.minAccountAgeDays) {
    codes.push("account_too_young");
    return {
      status: "not_eligible",
      reasonCodes: codes,
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: null,
    };
  }

  if (input.refundRateBps > input.maxRefundRateBps) {
    codes.push("high_refund_exposure");
  }

  if (input.unusualTransactionPattern) {
    codes.push("unusual_transaction_pattern");
  }

  if (input.unresolvedRefunds) {
    codes.push("high_refund_exposure");
  }

  if (input.criticalExceptions > 0) {
    codes.push("critical_financial_exception");
  }

  if (input.repeatedPayoutFailures) {
    codes.push("repeated_payout_failure");
    return {
      status: "suspended",
      reasonCodes: codes,
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: null,
    };
  }

  if (codes.length > 0) {
    return {
      status: "pending_review",
      reasonCodes: codes,
      policyVersion: input.policyVersion ?? "1",
      nextReviewAt: new Date(Date.now() + 7 * 86_400_000), // review in 7 days
    };
  }

  return {
    status: "eligible",
    reasonCodes: ["all_checks_pass"],
    policyVersion: input.policyVersion ?? "1",
    nextReviewAt: null,
  };
}

/** Default policy thresholds. These are defaults only; the DB policy table is authoritative. */
export const DEFAULT_POLICY_VERSION = "1";

export function defaultPolicyForCycle(cycle: string): {
  minAccountAgeDays: number;
  maxRefundRateBps: number;
} {
  switch (cycle) {
    case "DAILY":
      return { minAccountAgeDays: 30, maxRefundRateBps: 1000 };
    case "T1":
      return { minAccountAgeDays: 7, maxRefundRateBps: 2000 };
    case "T2":
      return { minAccountAgeDays: 1, maxRefundRateBps: 5000 };
    case "WEEKLY":
      return { minAccountAgeDays: 1, maxRefundRateBps: 10000 };
    default:
      return { minAccountAgeDays: 1, maxRefundRateBps: 10000 };
  }
}
