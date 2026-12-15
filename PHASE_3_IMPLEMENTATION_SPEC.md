# Phase 3 — Batch and Ledger Engine (Implementation Spec)

**Repository:** `Khush714/Marketplace`
**Goal:** Implement batch generation, financial locking, checksums, balance calculations and idempotency.
**Deliverable:** Authoritative payout records (batches with full state machine, double-entry ledger, checksums).

---

## What already exists (audit findings)

| Component | Existing file | What it provides |
|---|---|---|
| Batch records | `merchant_payout_batches` | PREVIEW/APPROVED/PROCESSING/PAID/FAILED/CANCELLED, checksum, lineCount, schedule refs |
| Batch lines | `merchant_payout_batch_lines` | Order-level lines inside batches |
| Payout preview | `src/lib/payout-core.ts` | `buildPayoutPreview()`, `payoutChecksum()` |
| Batch state transitions | `src/lib/payout-core.ts` | `canAdvancePayoutBatch()` (old 6-status enum) |
| Payout dispatch | `src/lib/payout-dispatcher.ts` | `dispatchPayout()`, `recordPayoutStatus()` |
| Ledger table | `settlement_ledger_entries` (Phase 0) | Double-entry ledger, idempotency key |
| Settlement records | `settlement_records` (Phase 0) | Immutable order-level calculations |
| Audit events | `financial_audit_events` (Phase 0) | Immutable financial audit |

---

## What Phase 3 creates/changes

### 1. `src/lib/payout-core.ts` (EDIT)
Extended batch state machine from 6 statuses to 10:

**New statuses:** DRAFT, VALIDATED, FROZEN, APPROVED, PROCESSING, PAID, PARTIALLY_PAID, FAILED, CANCELLED, RECONCILIATION_REQUIRED

**Transitions:**
- DRAFT → VALIDATED | CANCELLED
- VALIDATED → FROZEN | CANCELLED
- FROZEN → APPROVED | CANCELLED
- APPROVED → PROCESSING | CANCELLED | RECONCILIATION_REQUIRED
- PROCESSING → PAID | PARTIALLY_PAID | FAILED | CANCELLED
- PAID → RECONCILIATION_REQUIRED
- PARTIALLY_PAID → PROCESSING | FAILED | CANCELLED | RECONCILIATION_REQUIRED
- FAILED → PROCESSING | CANCELLED
- CANCELLED → (terminal)
- RECONCILIATION_REQUIRED → PROCESSING | PAID | CANCELLED

**New functions:**
- `normalizePayoutBatchStatus(value)` — normalizes stored status strings, maps PREVIEW→DRAFT (backward compat)
- `isTerminalBatchStatus(status)` — PAID or CANCELLED
- `isFrozenBatchStatus(status)` — FROZEN, APPROVED, PROCESSING, PAID (no silent mutation)
- `isPaidBatchStatus(status)` — PAID only (provider confirmation, not request acceptance)

**Backward compatibility:** `BATCH_STATUS_ALIASES = { PREVIEW: "DRAFT" }` — existing `merchant_payout_batches` rows with "PREVIEW" status normalize to "DRAFT".

### 2. `src/db/settlement-batches.ts` (EDIT)
- Batch records created in "DRAFT" status (was "PREVIEW")
- Idempotency key: `batch:{restaurantId}:{cycle}:{date}` — re-running returns existing batch
- Ledger entries written: `batch_reserve` (available → reserved)
- Audit events written on batch creation
- Existing `listBatchSummaries`, `getBatch`, `getBatchLines`, `reserveBalances` unchanged

### 3. `src/db/merchant-payouts.ts` (EDIT)
- Batch creation status changed from "PREVIEW" to "DRAFT"
- Approval transition checks status "DRAFT" (was "PREVIEW")
- All other logic unchanged (preview, checksum revalidation, outbox intent)

### 4. `tests/merchant-payouts.test.ts` (EDIT)
- Updated "PREVIEW" → "DRAFT" in batch transition tests
- Updated feed test to use "DRAFT"

---

## Key behaviors

### Batch lifecycle (draft → validated → frozen → approved → processing → paid)
1. **DRAFT**: Batch generated from settlement records, checksum computed, ledger reserve entries written
2. **VALIDATED**: Batch revalidated against current settlement data
3. **FROZEN**: Financial records locked — no silent mutation allowed
4. **APPROVED**: Admin approval, checksum revalidated, outbox intent created
5. **PROCESSING**: Transfer initiated to provider
6. **PAID**: Provider confirmed (UTR received) — not merely API request accepted
7. **PARTIALLY_PAID**: Partial provider confirmation
8. **FAILED**: Transfer failed, enters recovery
9. **CANCELLED**: Batch cancelled before payment
10. **RECONCILIATION_REQUIRED**: Needs reconciliation review

### Controls (non-negotiable)
- No order can belong to two successful payout batches (unique index on settlement_external_id per restaurant)
- A frozen batch cannot silently change (checksum revalidation at every transition)
- Every batch gets a unique reference (`pb_<hex>`)
- Batch checksum and financial totals retained
- Retries must be idempotent (idempotency key on batches, idempotency key on ledger entries)

### Ledger movements
- `order_eligible`: pending → available (settlement record created, Phase 2)
- `batch_reserve`: available → reserved (batch created, Phase 3)
- `batch_process`: reserved → processing (Phase 4, transfer initiation)
- `batch_paid`: processing → paid (Phase 4, provider confirmation)

### Safeguards
- Integer paise throughout
- Immutable settlement records (unique index, no UPDATE surface)
- Immutable ledger entries (append-only, idempotency key)
- Batch freezing locks included financial records
- Schedule changes never rewrite historical settlements
- Provider confirmation (not request acceptance) determines successful payout
- All financial actions have audit trail (`financial_audit_events`)

---

## Files changed/created

| File | Action | Purpose |
|---|---|---|
| `src/lib/payout-core.ts` | Edit | Extended batch state machine + new helper functions |
| `src/db/settlement-batches.ts` | Edit | DRAFT status instead of PREVIEW |
| `src/db/merchant-payouts.ts` | Edit | DRAFT status instead of PREVIEW |
| `tests/merchant-payouts.test.ts` | Edit | Updated to DRAFT status |
| `PHASE_3_IMPLEMENTATION_SPEC.md` | Create | This document |

---

## Phase 3 checklist

- [x] `payout-core.ts` extended with 10-status batch state machine
- [x] `normalizePayoutBatchStatus`, `isTerminalBatchStatus`, `isFrozenBatchStatus`, `isPaidBatchStatus` added
- [x] PREVIEW→DRAFT backward compatibility alias
- [x] `settlement-batches.ts` uses DRAFT status
- [x] `merchant-payouts.ts` uses DRAFT status
- [x] `tests/merchant-payouts.test.ts` updated
- [x] `npx tsc --noEmit` passes (exit code 0)
- [ ] Existing tests pass (tsx unavailable in this environment, tsc confirms type safety)

---

## Notes for Phase 4 (Admin and execution)

- Phase 4 will implement batch review, approval (with checksum revalidation), transfer integration to Razorpay, webhook handling, UTR recording, and reconciliation.
- The `marketplace_payout_instructions` table (already exists) will store provider payout IDs and bank UTRs.
- `payout_reconciliation` table (Phase 0) will track matching between batches, instructions, and provider confirmations.
- Provider confirmation (not API request acceptance) determines paid status — per safeguard #7.
- Retries must be idempotent — use `marketplace_payout_outbox` and ledger idempotency keys.
