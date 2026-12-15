# Phase 7 — Production Rollout (Implementation Spec)

**Repository:** `Khush714/Marketplace` (`C:\Users\hp\Downloads\Marketplace`)
**Goal:** Enable the Hybrid Payout System in stages, initially for internal/test
restaurants, then selected real restaurants, and finally all eligible restaurants.
**Deliverable:** Monitored production rollout with feature flags, cron-driven batch
generation, health monitoring, and rollback procedures.

---

## Rollout stages

Each stage is controlled by environment variables. No code deploy is required to
move between stages — only env changes.

| Stage | Scope | Env config | When to advance |
|-------|-------|-----------|-----------------|
| **Stage 0 — Off** | No restaurants | All flags `false` (default) | Initial state; verify migration applied |
| **Stage 1 — Internal/test** | Internal/test restaurants only | `SETTLEMENT_BATCH_GENERATION_ENABLED=1`<br>`BATCH_GENERATION_RESTAURANT_IDS=<test_ids>`<br>`PAYOUT_EXECUTION_ENABLED=0`<br>`PAYOUT_WEBHOOKS_ENABLED=0` | Shadow-mode batches verified; no money moved |
| **Stage 2 — Selected real** | Allowlisted real restaurants | `BATCH_GENERATION_RESTAURANT_IDS=<real_ids>`<br>`PAYOUT_EXECUTION_ENABLED=1` (Razorpay live keys configured)<br>`PAYOUT_WEBHOOKS_ENABLED=1` | UTR confirmations match batches; reconciliation clean |
| **Stage 3 — All eligible** | Every restaurant with active schedule | `BATCH_GENERATION_RESTAURANT_IDS` unset (all)<br>`MERCHANT_SETTLEMENT_MIRROR_ENABLED=1`<br>`FINANCIAL_RECONCILIATION_V2_ENABLED=1` | Full rollout; monitor 2 weeks |

### Feature flags (existing, in `src/lib/feature-flags.ts`)

| Flag | Purpose | Default |
|------|---------|---------|
| `SETTLEMENT_SCHEDULES_ENABLED` | Settlement schedule engine | `false` |
| `SETTLEMENT_ELIGIBILITY_ENABLED` | Schedule change eligibility | `false` |
| `SETTLEMENT_BATCH_GENERATION_ENABLED` | Batch generation cron | `false` |
| `PAYOUT_EXECUTION_ENABLED` | Real provider transfers | `false` |
| `PAYOUT_WEBHOOKS_ENABLED` | Provider webhook ingestion | `false` |
| `MERCHANT_SETTLEMENT_MIRROR_ENABLED` | Merchant settlement feed | `false` |
| `FINANCIAL_RECONCILIATION_V2_ENABLED` | Reconciliation service | `false` |

### Allowlist env var

| Var | Purpose |
|-----|---------|
| `BATCH_GENERATION_RESTAURANT_IDS` | Comma-separated restaurant IDs to include. Unset = all active schedules. |

---

## Files created/changed

| File | Action | Purpose |
|------|--------|---------|
| `src/app/api/cron/settlement-batch-generate/route.ts` | Create | Daily cron: generates payout batches for due restaurants. Reads `BATCH_GENERATION_RESTAURANT_IDS` for allowlist. Uses Asia/Kolkata "today" for processing date. |
| `vercel.json` | Edit | Adds `/api/cron/settlement-batch-generate` at `30 12 * * *` UTC (18:30 IST, 30 min after the 18:00 IST daily cutoff). |
| `src/app/api/health/route.ts` | Edit | Extended health check: DB round-trip, feature flags, active schedules, recent batch activity (48h), payout instructions/settlement records table accessibility. Returns 503 when unhealthy. |
| `PHASE_7_IMPLEMENTATION_SPEC.md` | Create | This document — rollout stages, runbook, rollback procedure. |

---

## Cron timing

| Cron | Schedule (UTC) | IST equivalent | Purpose |
|------|---------------|----------------|---------|
| `/api/cron/pos-drain` | `0 3 * * *` | 08:30 IST | Push orders to POS |
| `/api/cron/payments-drain` | `30 3 * * *` | 09:00 IST | Push payments to POS + reconcile |
| `/api/cron/settlement-batch-generate` | `30 12 * * *` | 18:30 IST | Generate payout batches (30 min after 18:00 IST cutoff) |

The batch generation cron runs at 18:30 IST — 30 minutes after the 18:00 IST daily cutoff — so all orders before cutoff are captured.

---

## Runbook

### Pre-deployment checklist

- [ ] Migration `20261216_*` applied to production DB (settlement_records, settlement_ledger_entries, payout_reconciliation)
- [ ] `settlement_schedules`, `settlement_calendar`, `merchant_payout_batches`, `marketplace_payout_instructions` tables exist (from Phases 1-4)
- [ ] Razorpay live keys configured (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`) for Stage 2+
- [ ] Razorpay webhook secret configured (`RAZORPAY_WEBHOOK_SECRET`)
- [ ] `MERCHANT_APP_INTEGRATION_SECRET` configured on both Marketplace and Merchant
- [ ] `CRON_SECRET` or `POS_DELIVERY_OPS_TOKEN` configured (cron auth)
- [ ] `ADMIN_API_SECRET` configured (admin batch approve/execute)
- [ ] Bank holidays seeded in `settlement_calendar` table
- [ ] `settlementPolicies` table populated with per-cycle rules
- [ ] Test restaurants have `settlementSchedules` rows with active status

### Stage 1 — Internal/test (shadow mode)

1. Deploy code to staging/production with all flags `false`.
2. Verify health check `/api/health` returns `ok: true`.
3. Set `SETTLEMENT_BATCH_GENERATION_ENABLED=1` and `BATCH_GENERATION_RESTAURANT_IDS=<test_ids>`.
4. Trigger cron manually: `POST /api/cron/settlement-batch-generate` with ops token.
5. Verify batches created in `DRAFT` status with correct checksums.
6. Verify no `marketplace_payout_instructions` rows created (no money moved).
7. Reconcile batch totals against expected order amounts manually.

### Stage 2 — Selected real restaurants

1. Add real restaurant IDs to `BATCH_GENERATION_RESTAURANT_IDS`.
2. Set `PAYOUT_EXECUTION_ENABLED=1` and `PAYOUT_WEBHOOKS_ENABLED=1`.
3. Approve batches via admin: `POST /api/admin/payout-batches/[id]/approve`.
4. Execute via admin: `POST /api/admin/payout-batches/[id]/execute` (initiates Razorpay transfer).
5. Verify webhook confirms `paid` and UTR recorded in `marketplace_payout_instructions.bank_utr`.
6. Verify batch transitions to `PAID` and ledger moves `processing → paid`.
7. Run reconciliation: `POST /api/admin/payout-reconciliation?restaurantId=<id>`.
8. Confirm variance is 0 for all batches.

### Stage 3 — All eligible

1. Unset `BATCH_GENERATION_RESTAURANT_IDS` (processes all active schedules).
2. Set `MERCHANT_SETTLEMENT_MIRROR_ENABLED=1` and `FINANCIAL_RECONCILIATION_V2_ENABLED=1`.
3. Deploy Merchant App with the new Earnings tabs connected.
4. Monitor health check, batch generation cron results, and reconciliation exceptions daily for 2 weeks.
5. Confirm zero `RECONCILIATION_REQUIRED` or `exception` statuses before full cutover.

### Rollback procedure

If any issue is detected at any stage:

1. **Immediate**: Set `SETTLEMENT_BATCH_GENERATION_ENABLED=0` to stop new batch generation.
2. **In-flight batches**: Set `PAYOUT_EXECUTION_ENABLED=0` to prevent new transfers. Existing `PROCESSING` batches complete via webhook confirmation.
3. **Problematic batches**: Cancel via admin: `POST /api/admin/payout-batches/[id]/cancel` (only `DRAFT`/`VALIDATED`/`FROZEN`/`APPROVED`).
4. **Failed transfers**: Retry via `POST /api/admin/payouts/[id]/retry` after resolving the cause.
5. **Reconciliation exceptions**: Resolve via `POST /api/admin/payout-reconciliation/[id]/resolve` with a note.
6. **Full rollback**: Revert the deployment and set all flags `false`. No data loss — all tables are additive.

### Monitoring

| Endpoint | What to watch |
|----------|---------------|
| `GET /api/health` | `ok: true`, all checks pass, recentBatches48h > 0 on processing days |
| `POST /api/cron/settlement-batch-generate` | `generated` count matches expected restaurants; `skipped` for non-processing days |
| `GET /api/admin/payout-reconciliation?restaurantId=<id>` | `exceptions` count = 0; `status` = `matched` |
| `GET /api/admin/payout-batches` | No batches stuck in `PROCESSING` > 24h; no `FAILED` batches without retry |

### Alert conditions

- Health check returns 503 (DB down or payout tables inaccessible)
- Cron batch generation returns error or `generated: 0` on a processing day with eligible restaurants
- Batch stuck in `PROCESSING` for > 24h (provider confirmation missing)
- Reconciliation exception with non-zero variance
- Webhook endpoint returns 5xx (Razorpay callbacks failing)

### Emergency contacts

- On-call engineer: pager rotation (per org policy)
- Razorpay support: for transfer/webhook issues
- Database owner: for migration/schema issues

---

## Phase 7 checklist

- [ ] `src/app/api/cron/settlement-batch-generate/route.ts` created
- [ ] `vercel.json` updated with settlement batch cron
- [ ] `src/app/api/health/route.ts` extended with payout system checks
- [ ] `PHASE_7_IMPLEMENTATION_SPEC.md` created
- [ ] `npx tsc --noEmit` passes (exit code 0)
- [ ] Migration `20261216_*` verified applied in target environment
- [ ] Rollout stages documented with env var configuration

---

## Notes

- **No production payout testing with real money without explicit authorization** (safeguard #10).
- All cron endpoints are idempotent — overlapping fires are safe.
- The batch generation cron uses Asia/Kolkata "today" so the daily cutoff and weekly Friday logic align with restaurant-facing schedules.
- Vercel Hobby only accepts daily cron expressions; sub-daily batch generation requires an external scheduler (GitHub Actions / QStash) calling the same endpoint with `CRON_SECRET`.
