# Phase 2 — Settlement Scheduler (Implementation Spec)

**Repository:** `Khush714/Marketplace`
**Goal:** Implement Daily, T+1, T+2 and Weekly Friday scheduling, cutoff logic, holiday calendar, automatic schedule changes, settlement record generation, and persistent batch generation.
**Deliverable:** Deterministic schedule engine + batch generation that writes settlement_records, payout batches, ledger entries, and audit events.

---

## What already exists (audit findings, no new code needed)

| Component | Existing file | What it provides |
|---|---|---|
| Date engine | `src/lib/settlement-schedule.ts` | `payoutProcessingDate()`, `normalizeSettlementCycle()`, `validateCutoffTime()`, `nextWeekday`, `addBusinessDays`, `skipToProcessingDay` — all pure, Asia/Kolkata, deterministic |
| Eligibility engine | `src/lib/settlement-eligibility.ts` + `src/db/settlement-eligibility.ts` | `evaluateEligibility()`, `listProcessingCalendar()`, `getSettlementPolicy()` |
| Schedule CRUD | `src/db/settlement-schedules.ts` | `getActiveSchedule()`, `createSchedule()`, `activateScheduleVersion()`, `setScheduleStatus()`, `listScheduleRequests()`, `createScheduleRequest()`, `approveScheduleRequest()`, `rejectScheduleRequest()` |
| Batch CRUD | `src/db/settlement-batches.ts` | `listBatchSummaries()`, `getBatch()`, `getBatchLines()`, `reserveBalances()` |
| Payout preview | `src/lib/payout-core.ts` | `buildPayoutPreview()`, `payoutChecksum()`, `canAdvancePayoutBatch()` |
| Payout dispatch | `src/lib/payout-dispatcher.ts` | `dispatchPayout()`, `recordPayoutStatus()`, `reversePayout()` |
| Batch generator orchestrator | `src/lib/settlement-batch-generator.ts` | `generateBatchesForProcessingDate()` (calls `generateBatchForRestaurant`) |

**Already in schema (Phase 0):**
- `settlement_schedules`, `settlement_schedule_requests`, `settlement_schedule_events`
- `settlement_calendar` (bank holidays / processing days)
- `settlement_policies`
- `merchant_payout_batches`, `merchant_payout_batch_lines`, `merchant_payout_settings`
- `marketplace_payout_instructions`, `marketplace_payout_events`
- `settlement_records` (Phase 0), `settlement_ledger_entries` (Phase 0), `payout_reconciliation` (Phase 0)
- `financial_audit_events`

---

## What Phase 2 creates/changes

### 1. `src/lib/settlement-calculation.ts` (NEW)
Pure calculation module (Module A):
- `calculateNetPayable(components)` — gross − discounts − commission − commission_gst − refund − chargeback + adjustment
- `validateComponents(components)` — rejects negative net payable, non-safe integers
- `buildComponentsFromPaymentOrder({amountCents, platformFeeCents, refundedAmountCents, gstRateBps})` — builds components from payment + order, excludes customer GST
- All integer paise. No double counting of customer GST/restaurant GST/TCS.

### 2. `src/lib/settlement-schedule.ts` (EDIT)
Added boundary computation functions:
- `nextEligibleBoundary(now, {cycle, cutoffTime, weeklyDay, processingCalendar})` — first processing date under the NEW cycle at/after now
- `scheduleChangeEffectiveDate(now, currentCycle, requestedCycle, ...)` — effective date for a schedule change; same cycle = now (no-op), different cycle = next eligible boundary

### 3. `src/lib/schedule-change-service.ts` (NEW)
Auto-approve schedule change requests:
- `autoApproveScheduleChange(requestId)` — approves a PENDING request, computes effective date, activates new schedule version, records event. Idempotent.
- `autoApprovePendingRequests(restaurantId?)` — approves all pending requests (used by scheduler worker)
- Policy: automatic approval, applies from next eligible boundary, never touches frozen/finalized batches

### 4. `src/lib/settlement-record-generator.ts` (NEW)
- `generateSettlementRecordsForWindow({from, to, calculationVersion, restaurantId})` — converts captured signature-verified payments into immutable `settlement_records`, writes ledger entries (pending→available), writes audit events. Idempotent via unique index.
- `generateSettlementRecordsForRestaurant(restaurantId, {from, to, calculationVersion})` — single-restaurant variant

### 5. `src/db/settlement-batches.ts` (REWRITE)
- `generateBatchesForDate({processingDate, dryRun, restaurantIds})` — iterates all active schedules, generates batches for each restaurant due today
- `generateBatchForRestaurant({restaurantId, processingDate, cycle, weeklyDay, processingCalendar, dryRun})` — creates batch record + batch lines + ledger reserve entries + audit events. Idempotent by `idempotencyKey = batch:{restaurantId}:{cycle}:{date}`.
- `loadUnallocatedSettlementRecords(restaurantId)` — settlement records not yet allocated to any batch

### 6. `src/lib/settlement-batch-generator.ts` (EDIT)
- Passes `cycle` and `weeklyDay` from the schedule to `generateBatchForRestaurant`

---

## Key behaviors

### Cycle semantics (business days)
- **DAILY**: eligible settlements processed at the daily cutoff. Orders before cutoff settle same day; after cutoff roll to next business day.
- **T+1**: settlement processed on the next eligible business day (after cutoff/holiday adjustment).
- **T+2**: settlement processed two eligible business days later.
- **WEEKLY (Friday)**: accumulated eligible settlements processed on Friday.
- All dates use Asia/Kolkata (UTC+05:30). Business days skip weekends and configured bank holidays from `settlement_calendar`.

### Idempotency
- Settlement records: unique index on (restaurant_id, marketplace_order_id, calculation_version) WHERE eligible=true prevents duplicates.
- Batches: idempotency key `batch:{restaurantId}:{cycle}:{date}` — re-running returns the existing batch.
- Ledger entries: unique idempotency key prevents duplicate entries on replay.

### Schedule changes
- Automatic approval (no admin review needed).
- New cycle applies from next eligible boundary under the new cycle — never retroactively.
- Frozen/finalized batches are never moved into another schedule.
- Schedule versioning: old schedule marked `superseded`, new version activated with incremented version number.

### Ledger movements
- `order_eligible`: pending → available (when settlement record created)
- `batch_reserve`: available → reserved (when batch created)
- `batch_process`: reserved → processing (Phase 4, transfer initiation)
- `batch_paid`: processing → paid (Phase 4, provider confirmation)

---

## Files changed/created

| File | Action | Purpose |
|---|---|---|
| `src/lib/settlement-calculation.ts` | Create | Pure calculation engine (Module A) |
| `src/lib/settlement-schedule.ts` | Edit | Add `nextEligibleBoundary`, `scheduleChangeEffectiveDate` |
| `src/lib/schedule-change-service.ts` | Create | Auto-approve schedule changes |
| `src/lib/settlement-record-generator.ts` | Create | Generate immutable settlement_records + ledger entries |
| `src/db/settlement-batches.ts` | Rewrite | Persistent batch generation with idempotency |
| `src/lib/settlement-batch-generator.ts` | Edit | Pass cycle/weeklyDay to batch generator |
| `tests/settlement-schedule-phase2.test.ts` | Create | Unit tests for schedule boundaries + calculations |
| `scripts/verify-schedule.mjs` | Create | Standalone verification script |
| `PHASE_2_IMPLEMENTATION_SPEC.md` | Create | This document |

---

## Phase 2 checklist

- [ ] `src/lib/settlement-calculation.ts` created
- [ ] `src/lib/settlement-schedule.ts` updated with boundary functions
- [ ] `src/lib/schedule-change-service.ts` created
- [ ] `src/lib/settlement-record-generator.ts` created
- [ ] `src/db/settlement-batches.ts` rewritten
- [ ] `src/lib/settlement-batch-generator.ts` updated
- [ ] `tests/settlement-schedule-phase2.test.ts` created
- [ ] `npx tsc --noEmit` passes
- [ ] `npx tsx scripts/verify-schedule.mjs` passes all checks
- [ ] Existing tests still pass (`merchant-payouts.test.ts`, `merchant-settlements.test.ts`)

---

## Notes for Phase 3 (Batch and ledger engine)

- Phase 3 will implement batch state transitions (PREVIEW → APPROVED → PROCESSING → PAID), checksum revalidation at approval, batch freezing (locking included financial records), and minimum payout thresholds.
- The `settlement_ledger_entries` from Phase 0 + Phase 2 will be extended with `batch_process` and `batch_paid` entry types.
- `payout_reconciliation` rows will be created when matching batches to provider confirmations (Phase 4).
- Cycle domain alignment: `merchant_payout_settings.cycle` uses `weekly/fortnightly/monthly` while `settlement_schedules.cycle` uses `DAILY/T1/T2/WEEKLY`. These should be unified in a later phase.
