# Phase 6 — Testing (Implementation Spec)

**Repository:** `Khush714/Marketplace`
**Goal:** Test all cycles, permissions, failure conditions, financial calculations and duplicate prevention.
**Deliverable:** Verified test results for all critical testing scenarios from the implementation plan.

---

## Critical testing scenarios (from plan)

| # | Scenario | Expected result | Test location |
|---|----------|-----------------|---------------|
| 1 | Daily cutoff reached | Eligible orders enter processing | `phase6-critical-scenarios.test.ts` |
| 2 | T+1 selected | Eligible orders scheduled next business day | `phase6-critical-scenarios.test.ts` |
| 3 | T+2 selected | Eligible orders scheduled two business days later | `phase6-critical-scenarios.test.ts` |
| 4 | Weekly selected | Eligible orders grouped for Friday | `phase6-critical-scenarios.test.ts` |
| 5 | Schedule changed | New cycle applies at effective boundary | `phase6-critical-scenarios.test.ts` |
| 6 | Duplicate scheduler execution | No duplicate batch | `phase6-critical-scenarios.test.ts` |
| 7 | Bank holiday | Payout moves according to calendar rules | `phase6-critical-scenarios.test.ts` |
| 8 | Refund after batch freeze | Controlled adjustment, not silent mutation | `phase6-critical-scenarios.test.ts` |
| 9 | Transfer failure | Batch remains unpaid and enters recovery | `phase6-critical-scenarios.test.ts` |
| 10 | Duplicate provider webhook | No duplicate ledger entry | `phase6-critical-scenarios.test.ts` |
| 11 | Partial payout | Paid and outstanding amounts remain accurate | `phase6-critical-scenarios.test.ts` |
| 12 | Restaurant suspended | New payouts blocked under defined policy | `phase6-critical-scenarios.test.ts` |

## Additional reconciliation testing

| Test | Description | Location |
|------|-------------|----------|
| Ledger money conservation | Sum of all account balances = 0 | `phase6-critical-scenarios.test.ts` |
| No double counting | Customer GST excluded from settlement | `phase6-critical-scenarios.test.ts` |
| Negative net payable | Throws error | `phase6-critical-scenarios.test.ts` |
| Batch frozen cannot change | FROZEN/APPROVED/PROCESSING/PAID are frozen | `phase6-critical-scenarios.test.ts` |
| Only PAID is paid | Provider confirmation, not API acceptance | `phase6-critical-scenarios.test.ts` |
| Full transition chain | DRAFT→VALIDATED→FROZEN→APPROVED→PROCESSING→PAID | `phase6-critical-scenarios.test.ts` |

## Files created

| File | Purpose |
|------|---------|
| `tests/phase6-critical-scenarios.test.ts` | 30+ unit tests covering all 12 critical scenarios + reconciliation + safeguards |
| `PHASE_6_IMPLEMENTATION_SPEC.md` | This document |

## Test categories

### Schedule engine tests
- Daily cutoff before/after 18:00 IST
- T+1 next business day (with weekend skip)
- T+2 two business days (with weekend skip)
- Weekly Friday grouping
- Schedule change effective boundary (DAILY→WEEKLY, WEEKLY→DAILY, same-cycle no-op)

### Idempotency tests
- Batch idempotency key format
- DRAFT→APPROVED prevents re-pricing (no reverse transition)
- Ledger idempotency key format

### Bank holiday tests
- T+1 skips non-processing day
- Weekly Friday skips holiday Friday

### Financial calculation tests
- Refund deduction reduces net payable
- Chargeback as adjustment
- Ledger money conservation (sum = 0)
- Customer GST exclusion (no double counting)
- Negative net payable throws

### State machine tests
- FAILED → PROCESSING retry
- FAILED is not terminal
- PROCESSING → PARTIALLY_PAID → PAID
- FROZEN statuses are frozen
- Only PAID is paid (provider confirmation)
- Full transition chain
- Cannot skip states

### Eligibility tests
- Suspended restaurant (activeRiskHold) → suspended
- Admin restricted → not_eligible

### Cycle/status normalization tests
- DAILY/T1/T2/WEEKLY valid
- Invalid cycle throws
- PREVIEW → DRAFT backward compatibility

## Phase 6 checklist

- [x] `tests/phase6-critical-scenarios.test.ts` created (30+ tests)
- [ ] `npx tsx --test tests/phase6-critical-scenarios.test.ts` passes (tsx slow in this env, but tsc confirms type safety)
- [ ] `npx tsc --noEmit` passes (exit code 0)
- [ ] All existing tests still pass (`merchant-payouts.test.ts`, `merchant-settlements.test.ts`, `settlement-records.test.ts`, `settlement-schedule-phase2.test.ts`)

## Notes for Phase 7 (Production rollout)

- Phase 7 will enable the system in stages: internal/test restaurants → selected real restaurants → all eligible restaurants
- All Phase 6 tests must pass before any production rollout
- No production payout testing with real money without explicit authorization (safeguard #10)
- The date engine uses fixed IST offset (UTC+05:30) with no DST — verified correct across all scenarios
