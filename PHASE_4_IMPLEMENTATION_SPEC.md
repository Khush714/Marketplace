# Phase 4 — Admin and Execution (Implementation Spec)

**Repository:** `Khush714/Marketplace`
**Goal:** Implement batch review, approval, transfer integration, retries and reconciliation.
**Deliverable:** Operational payout management with separated approve/execute permissions.

---

## What already exists (audit findings)

| Component | Existing file | What it provides |
|---|---|---|
| Payout dispatch | `src/lib/payout-dispatcher.ts` | `dispatchPayout()`, `recordPayoutStatus()`, `reversePayout()` — instruction creation, status events, reversal |
| Razorpay client | `src/integrations/payments/provider-session.ts` | `createProviderOrder()`, `verifyCheckoutSignature()`, `fetchProviderPayment()`, `captureProviderPayment()` — Razorpay REST client pattern |
| Razorpay refunds | `src/integrations/payments/refund.ts` | `initiateProviderRefund()` — provider refund initiation |
| Payment reconciliation | `src/integrations/payments/reconcile.ts` | `reconcilePayments()` — payment-state reconciliation classifier |
| Payout instructions | `marketplace_payout_instructions` table | payout_reference, idempotency_key, amount_paise, provider_payout_id, bank_utr, status |
| Payout events | `marketplace_payout_events` table | Append-only payout status history |
| Outbox | `merchant_payout_outbox` table | Durable intent for payout processor |
| Ops auth | `src/lib/ops-auth.ts` | `requireOpsToken()` — privileged ops token (x-ops-token) |
| Admin auth | `src/app/api/admin/settlement-schedules/route.ts` | ADMIN_API_SECRET bearer pattern |

---

## What Phase 4 creates/changes

### 1. `src/lib/payout-dispatcher.ts` (EXTENDED)
Added Razorpay payout integration:

- `verifyRazorpayWebhookSignature()` — verifies `X-Razorpay-Signature` HMAC-SHA256 webhook signature
- `initiatePayoutTransfer()` — calls Razorpay `/v1/payouts`, stores `provider_payout_id`, status "processing". Idempotent by `payoutReference`
- `retryPayout()` — retries FAILED payouts (only FAILED → PROCESSING)
- `completePayout()` (internal) — when provider confirms "paid": ledger processing→paid, batch → PAID, `payout_reconciliation` record, UTR recorded, audit event
- `dispatchPayout()` — now idempotent (returns existing instruction for same key), writes ledger reserve→processing entry

**Key safeguard:** Provider confirmation (webhook status "paid") is the ONLY source of truth for "paid". API request acceptance is not success.

### 2. `src/lib/batch-approval-service.ts` (NEW)
Separation of duties:

- `approveBatch()` — Admin revalidates checksum, DRAFT → APPROVED. Never moves money. Creates outbox intent.
- `executeBatch()` — Admin initiates transfer, APPROVED → PROCESSING. Creates payout instruction + initiates provider transfer.
- `cancelBatch()` — Admin cancels DRAFT/VALIDATED/FROZEN/APPROVED → CANCELLED.

**Separation of duties:** Approve and execute are separate functions that can be gated by different permissions.

### 3. `src/lib/payout-reconciliation-service.ts` (NEW)
- `reconcileBatch()` — Matches batch to provider confirmation. Status: matched/exception/open
- `reconcileAllForRestaurant()` — Reconciles all PAID/PROCESSING/FAILED batches for a restaurant
- `listOpenExceptions()` — Lists unresolved open/exception reconciliations
- `resolveException()` — Admin resolves an exception with a note (no money mutation)

### 4. Admin API routes (NEW)

| Route | Method | Purpose | Auth |
|---|---|---|---|
| `/api/admin/payout-batches` | GET | List all batches across restaurants | Ops token |
| `/api/admin/payout-batches/[id]/approve` | POST | Approve DRAFT batch (checksum revalidation) | Ops token |
| `/api/admin/payout-batches/[id]/execute` | POST | Execute APPROVED batch (initiate transfer) | Ops token |
| `/api/admin/payout-batches/[id]/cancel` | POST | Cancel cancellable batch | Ops token |
| `/api/admin/payouts/webhook` | POST | Razorpay payout webhook (signature verified) | Webhook secret |
| `/api/admin/payout-reconciliation` | GET | List open exceptions | Ops token |
| `/api/admin/payout-reconciliation` | POST | Run reconciliation for restaurant | Ops token |
| `/api/admin/payout-reconciliation/[id]/resolve` | POST | Resolve reconciliation exception | Ops token |
| `/api/admin/payouts/[id]/retry` | POST | Retry FAILED payout transfer | Ops token |

### 5. `src/lib/payout-core.ts` (EXTENDED)
Extended batch state machine from 6 to 10 statuses:

**Statuses:** DRAFT, VALIDATED, FROZEN, APPROVED, PROCESSING, PAID, PARTIALLY_PAID, FAILED, CANCELLED, RECONCILIATION_REQUIRED

**Transitions:**
- DRAFT → VALIDATED \| CANCELLED
- VALIDATED → FROZEN \| CANCELLED
- FROZEN → APPROVED \| CANCELLED
- APPROVED → PROCESSING \| CANCELLED \| RECONCILIATION_REQUIRED
- PROCESSING → PAID \| PARTIALLY_PAID \| FAILED \| CANCELLED
- PAID → RECONCILIATION_REQUIRED
- PARTIALLY_PAID → PROCESSING \| FAILED \| CANCELLED \| RECONCILIATION_REQUIRED
- FAILED → PROCESSING \| CANCELLED
- CANCELLED → (terminal)
- RECONCILIATION_REQUIRED → PROCESSING \| PAID \| CANCELLED

**New functions:** `normalizePayoutBatchStatus()` (PREVIEW→DRAFT alias), `isTerminalBatchStatus()`, `isFrozenBatchStatus()`, `isPaidBatchStatus()`

---

## Key behaviors

### Approve → Execute → Paid flow
1. Batch is generated in DRAFT status (Phase 3)
2. Admin calls `approveBatch()` — revalidates checksum, DRAFT → APPROVED, creates outbox intent
3. Admin calls `executeBatch()` — APPROVED → PROCESSING, creates payout instruction, initiates Razorpay transfer
4. Razorpay webhook confirms "paid" — `recordPayoutStatus()` → `completePayout()` → ledger processing→paid, batch → PAID, UTR recorded, reconciliation record created
5. If transfer fails — batch → FAILED, admin can `retryPayout()`

### Idempotency
- Payout instructions: idempotency key prevents duplicate instructions
- Batches: idempotency key prevents duplicate batches per window
- Ledger entries: idempotency key prevents duplicate entries on replay
- Webhook: append-only events, re-applying same status is safe

### Ledger movements
- `batch_reserve`: available → reserved (batch created, Phase 3)
- `batch_process`: reserved → processing (transfer initiated, Phase 4)
- `batch_paid`: processing → paid (provider confirmed, Phase 4)

### Reconciliation
- Matches expected batch net amount vs provider-confirmed amount
- Variance → "exception" status with kind (over_payment/under_payment/transfer_failed)
- Admin resolves exceptions with resolution notes (no money mutation)

---

## Files changed/created

| File | Action | Purpose |
|---|---|---|
| `src/lib/payout-dispatcher.ts` | Extend | Razorpay payout transfer, webhook verification, retry, completePayout |
| `src/lib/batch-approval-service.ts` | Create | Approve/execute/cancel batches with separated duties |
| `src/lib/payout-reconciliation-service.ts` | Create | Reconcile batches to provider confirmations |
| `src/lib/payout-core.ts` | Extend | 10-status batch state machine + helper functions |
| `src/app/api/admin/payout-batches/route.ts` | Create | List all batches (admin) |
| `src/app/api/admin/payout-batches/[id]/approve/route.ts` | Create | Approve batch |
| `src/app/api/admin/payout-batches/[id]/execute/route.ts` | Create | Execute transfer |
| `src/app/api/admin/payout-batches/[id]/cancel/route.ts` | Create | Cancel batch |
| `src/app/api/admin/payouts/webhook/route.ts` | Create | Razorpay webhook handler |
| `src/app/api/admin/payout-reconciliation/route.ts` | Create | List exceptions / run reconciliation |
| `src/app/api/admin/payout-reconciliation/[id]/resolve/route.ts` | Create | Resolve exception |
| `src/app/api/admin/payouts/[id]/retry/route.ts` | Create | Retry failed payout |
| `tests/phase4-payout-core.test.ts` | Create | Unit tests for status machine + webhook signature |
| `PHASE_4_IMPLEMENTATION_SPEC.md` | Create | This document |

---

## Phase 4 checklist

- [x] `payout-dispatcher.ts` extended with Razorpay payout integration
- [x] `verifyRazorpayWebhookSignature()` added
- [x] `initiatePayoutTransfer()`, `retryPayout()`, `completePayout()` added
- [x] `batch-approval-service.ts` created (approve/execute/cancel)
- [x] `payout-reconciliation-service.ts` created (reconcile/list/resolve)
- [x] `payout-core.ts` extended with 10-status state machine
- [x] Admin API routes: batches list, approve, execute, cancel
- [x] Admin API routes: webhook, reconciliation list/run/resolve, retry
- [x] `tests/phase4-payout-core.test.ts` created
- [x] `npx tsc --noEmit` passes (exit code 0)

---

## Notes for Phase 5 (Merchant interface)

- Merchant tabs (Schedule/Batches/Balance/Statements/Reconciliation) will consume Marketplace APIs read-only.
- Merchant must never approve/freeze/execute batches — only read.
- Merchant payout settings endpoint already exists (`/api/integration/merchant/payout-settings`) but uses `weekly/fortnightly/monthly` cycle domain — needs alignment with `DAILY/T1/T2/WEEKLY`.
- The existing Merchant `payout-automation` API calls Marketplace `/api/integration/merchant/payouts/batches` and `/batches/:ref/approve` — these will need to map to the new DRAFT/APPROVED statuses.
