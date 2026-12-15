# Phase 1 — Marketplace Database Foundation (Implementation Spec)

**Repository:** `Khush714/Marketplace` (`C:\Users\hp\Downloads\Marketplace`)
**Goal:** Add or extend configuration, schedule history, ledger, batch and reconciliation structures.
**Deliverable:** Safe migrations and indexes. No production DB changes, commits, pushes, or deployments during this phase.

---

## What already exists (audit findings)

No new tables are needed for these — they already exist and are additive-safe:

| Plan table | Existing Marketplace table | Notes |
|---|---|---|
| `restaurant_payout_settings` | `settlement_schedules` | Versioned active schedule per restaurant (cycle DAILY/T1/T2/WEEKLY, weekly_day, cutoff, effective_from/to, status, version) |
| `payout_schedule_history` | `settlement_schedule_events` + `settlement_schedule_requests` | Append-only schedule history + change requests with decisions |
| `payout_batches` | `merchant_payout_batches` | Batch records (PREVIEW/APPROVED/PROCESSING/PAID/FAILED/CANCELLED, checksum, lineCount, schedule refs) |
| `payout_batch_items` | `merchant_payout_batch_lines` | Order-level lines inside batches |
| `payout_transactions` | `marketplace_payout_instructions` | Authoritative transfer intent (payout_reference, idempotency_key, bank_utr, status) |
| `bank_holidays` | `settlement_calendar` | Processing calendar (region IN, rail upi_imps, isProcessingDay, holidayName) |
| `payout_audit_logs` | `financial_audit_events` | Immutable financial audit events |

**Already-implemented library code:**
- `src/lib/settlement-schedule.ts` — pure date engine (DAILY/T1/T2/WEEKLY, Asia/Kolkata, cutoff, business days)
- `src/lib/settlement-eligibility.ts` — pure eligibility engine
- `src/lib/payout-core.ts` — payout preview, checksum, batch state transitions
- `src/lib/payout-dispatcher.ts` — payout instruction creation, status recording, reversal
- `src/lib/settlement-batch-generator.ts` — batch generation orchestrator (feature-flagged)
- `src/db/settlement-batches.ts`, `settlement-schedules.ts`, `merchant-payouts.ts` — batch/schedule CRUD

---

## What Phase 1 creates (3 new tables)

### 1. `settlement_records` — order-level settlement calculations

**File:** `src/db/migrations/20261216_settlement_records.sql`

Immutable, one row per order per calculation version. Integer paise. This is the authoritative order-level breakdown that feeds payout batches (replaces calculating inline from `marketplace_payments` + `orders`).

Columns:
- `id` serial PK
- `restaurant_id` → restaurants (cascade)
- `marketplace_order_id` → orders (cascade)
- `external_id` text (e.g. `payment:pay_xxx`)
- `calculation_version` int (default 1) — versioned calculation rules
- `gross_paise` int >= 0 — eligible food value (credit)
- `restaurant_funded_discount_paise` int >= 0
- `marketplace_funded_discount_paise` int >= 0
- `commission_paise` int >= 0 — deduction
- `commission_gst_paise` int >= 0 — deduction where applicable
- `refund_paise` int >= 0 — deduction
- `chargeback_paise` int >= 0 — adjustment
- `adjustment_paise` int — positive = credit, negative = debit
- `net_payable_paise` int >= 0 — final settlement amount
- `currency` text default 'INR'
- `eligible` boolean default true
- `eligibility_reason` text
- `captured_at`, `settled_at` timestamptz
- `created_at`, `updated_at`

Indexes:
- `settlement_records_restaurant_order_version_idx` — UNIQUE (restaurant_id, marketplace_order_id, calculation_version) WHERE eligible = true — prevents duplicate eligible calculations
- `settlement_records_restaurant_created_idx`
- `settlement_records_external_idx`
- `settlement_records_eligible_idx`

**Schema.ts addition:** `settlementRecords` pgTable + `SettlementRecordRow` export type.

---

### 2. `settlement_ledger_entries` — double-entry financial ledger

**File:** `src/db/migrations/20261216_settlement_ledger_entries.sql`

Proper double-entry ledger. Every balance movement has a debit account and credit account. Append-only, immutable. All amounts integer paise.

Accounts: `pending` | `available` | `reserved` | `processing` | `paid`

Entry types:
- `order_eligible` — pending → available (order becomes eligible)
- `batch_reserve` — available → reserved (order assigned to frozen batch)
- `batch_process` — reserved → processing (transfer initiated)
- `batch_paid` — processing → paid (provider confirmed)
- `refund_deduction` — available/reserved → refund adjustment
- `chargeback` — available → chargeback
- `manual_adjustment` — varies

Columns:
- `id` serial PK
- `restaurant_id` → restaurants (cascade)
- `entry_type` text
- `debit_account`, `credit_account` text
- `amount_paise` int > 0
- `currency` text default 'INR'
- `reference_type` text ('order' \| 'batch' \| 'payout' \| 'adjustment' \| 'refund' \| 'chargeback')
- `reference_id` text
- `balance_after_paise` int
- `description` text
- `idempotency_key` text UNIQUE — prevents duplicate entries on replay
- `created_by` text (actor)
- `source_system` text default 'marketplace'
- `created_at` timestamptz

Indexes:
- `settlement_ledger_entries_restaurant_idx` (restaurant_id, created_at)
- `settlement_ledger_entries_reference_idx` (reference_type, reference_id)
- `settlement_ledger_entries_account_idx` (debit_account, credit_account, created_at)
- `settlement_ledger_entries_idempotency_idx`

**Schema.ts addition:** `settlementLedgerEntries` pgTable + `SettlementLedgerEntryRow` export type.

**Balance invariant:** For any restaurant, `SUM(credits) - SUM(debits)` per account gives that account's balance. The sum across all five accounts must always equal 0 (money conservation).

---

### 3. `payout_reconciliation` — reconciliation records

**File:** `src/db/migrations/20261216_payout_reconciliation.sql`

Authoritative reconciliation between batches, payout instructions, and provider confirmations. Distinct from Merchant's local `reconciliation_runs`/`reconciliation_exceptions`.

Columns:
- `id` serial PK
- `restaurant_id` → restaurants (cascade)
- `batch_id` → merchant_payout_batches (set null)
- `payout_instruction_id` → marketplace_payout_instructions (set null)
- `reconciliation_date` date
- `expected_amount_paise` int >= 0
- `actual_amount_paise` int >= 0
- `variance_paise` int default 0 (actual - expected)
- `status` text default 'open' ('open' \| 'matched' \| 'exception' \| 'resolved')
- `exception_kind`, `exception_detail` text
- `resolved_at`, `resolved_by`
- `created_at`, `updated_at`

Indexes:
- `payout_reconciliation_restaurant_idx` (restaurant_id, created_at)
- `payout_reconciliation_status_idx`
- `payout_reconciliation_batch_idx`
- `payout_reconciliation_instruction_idx`
- `payout_reconciliation_batch_open_idx` — UNIQUE (batch_id) WHERE status IN ('open','matched','exception') — one open reconciliation per batch

**Schema.ts addition:** `payoutReconciliation` pgTable + `PayoutReconciliationRow` export type.

---

## Files changed/created

| File | Action | Purpose |
|---|---|---|
| `src/db/migrations/20261216_settlement_records.sql` | Create | settlement_records table + indexes |
| `src/db/migrations/20261216_settlement_ledger_entries.sql` | Create | settlement_ledger_entries table + indexes |
| `src/db/migrations/20261216_payout_reconciliation.sql` | Create | payout_reconciliation table + indexes |
| `src/db/schema.ts` | Edit | Add 3 pgTable definitions + type exports |
| `tests/settlement-records.test.ts` | Create | Unit tests for calculation + ledger math + reconciliation variance |

---

## Test cases (tests/settlement-records.test.ts)

Pure functions, no DB required:

1. **Net payable calculation** — gross minus all discounts/commission/GST/refunds/chargebacks plus adjustments
2. **Zero components** — net payable is zero when all components are zero
3. **Negative adjustment** — debit adjustment reduces net payable
4. **No double counting** — customer GST excluded from all components (only commission GST included)
5. **Double-entry: order eligible** — pending → available, money conserved (sum across all accounts = 0)
6. **Double-entry: batch reserve** — available → reserved, money conserved
7. **Double-entry: batch paid** — reserved → paid, money conserved
8. **Idempotency key** — unique key format prevents duplicate entries
9. **Reconciliation variance** — zero when matched, negative on short payment, positive on over payment

---

## Phase 1 checklist

- [ ] Migration `20261216_settlement_records.sql` created (additive, no existing table changes)
- [ ] Migration `20261216_settlement_ledger_entries.sql` created (additive)
- [ ] Migration `20261216_payout_reconciliation.sql` created (additive)
- [ ] `schema.ts` updated with 3 new pgTable definitions + type exports
- [ ] `tests/settlement-records.test.ts` created
- [ ] `npm run typecheck` passes
- [ ] `npm run test:unit` passes (new test file included)

---

## Notes for Phase 2 (Settlement scheduler)

- Phase 2 will implement batch generation using `settlement_records` as the source of order-level amounts (instead of calculating inline from `marketplace_payments` + `orders`).
- Phase 2 will write `settlement_ledger_entries` for every balance movement (order eligible → batch reserve → batch process → batch paid).
- Phase 2 will create `payout_reconciliation` rows when matching batches to provider confirmations.
- Cycle domain alignment: `merchant_payout_settings.cycle` currently uses `weekly/fortnightly/monthly` while `settlement_schedules.cycle` uses `DAILY/T1/T2/WEEKLY`. Phase 2 will unify these to the canonical `DAILY/T1/T2/WEEKLY` domain.
