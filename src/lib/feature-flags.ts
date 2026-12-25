/**
 * Feature flags for Savour Financial V2 rollout.
 * Each flag gates a capability. Enable in order:
 *   1. SETTLEMENT_SCHEDULES_ENABLED
 *   2. SETTLEMENT_ELIGIBILITY_ENABLED
 *   2a. SETTLEMENT_RECORD_GENERATION_ENABLED (captured payments -> settlement records + ledger credit)
 *   3. SETTLEMENT_BATCH_GENERATION_ENABLED
 *   4. PAYOUT_EXECUTION_ENABLED
 *   5. PAYOUT_WEBHOOKS_ENABLED
 *   6. MERCHANT_SETTLEMENT_MIRROR_ENABLED
 *   7. FINANCIAL_RECONCILIATION_V2_ENABLED
 *
 * All default to Off. Payout execution must remain disabled until the
 * authorized transfer infrastructure is connected and tested.
 */

const DEFAULTS: Record<string, boolean> = {
  SETTLEMENT_SCHEDULES_ENABLED: false,
  SETTLEMENT_ELIGIBILITY_ENABLED: false,
  SETTLEMENT_RECORD_GENERATION_ENABLED: false,
  SETTLEMENT_BATCH_GENERATION_ENABLED: false,
  PAYOUT_EXECUTION_ENABLED: false,
  PAYOUT_WEBHOOKS_ENABLED: false,
  MERCHANT_SETTLEMENT_MIRROR_ENABLED: false,
  FINANCIAL_RECONCILIATION_V2_ENABLED: false,
};

export function isEnabled(flag: keyof typeof DEFAULTS): boolean {
  const env = process.env[flag];
  if (env === undefined) return DEFAULTS[flag];
  return env === "1" || env === "true" || env === "on";
}

export function allFlags(): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const key of Object.keys(DEFAULTS)) {
    result[key] = isEnabled(key as keyof typeof DEFAULTS);
  }
  return result;
}

export const PAYOUT_EXECUTION_ENABLED = isEnabled("PAYOUT_EXECUTION_ENABLED");
export const SETTLEMENT_SCHEDULES_ENABLED = isEnabled("SETTLEMENT_SCHEDULES_ENABLED");
export const SETTLEMENT_ELIGIBILITY_ENABLED = isEnabled("SETTLEMENT_ELIGIBILITY_ENABLED");
export const SETTLEMENT_RECORD_GENERATION_ENABLED = isEnabled("SETTLEMENT_RECORD_GENERATION_ENABLED");
export const SETTLEMENT_BATCH_GENERATION_ENABLED = isEnabled("SETTLEMENT_BATCH_GENERATION_ENABLED");
export const PAYOUT_WEBHOOKS_ENABLED = isEnabled("PAYOUT_WEBHOOKS_ENABLED");
export const MERCHANT_SETTLEMENT_MIRROR_ENABLED = isEnabled("MERCHANT_SETTLEMENT_MIRROR_ENABLED");
export const FINANCIAL_RECONCILIATION_V2_ENABLED = isEnabled("FINANCIAL_RECONCILIATION_V2_ENABLED");
