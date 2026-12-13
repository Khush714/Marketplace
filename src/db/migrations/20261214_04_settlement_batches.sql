-- Extend existing merchant_payout_batches with batch identity fields.
-- Additive only: existing rows keep their values, new columns default safely.
ALTER TABLE public.merchant_payout_batches
  ADD COLUMN IF NOT EXISTS schedule_id integer,
  ADD COLUMN IF NOT EXISTS schedule_version integer,
  ADD COLUMN IF NOT EXISTS target_processing_date timestamptz,
  ADD COLUMN IF NOT EXISTS actual_processing_date timestamptz,
  ADD COLUMN IF NOT EXISTS batch_type text NOT NULL DEFAULT 'scheduled';

-- Extend batch lines with version/reservation info.
ALTER TABLE public.merchant_payout_batch_lines
  ADD COLUMN IF NOT EXISTS settlement_version integer,
  ADD COLUMN IF NOT EXISTS reserved_paise integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS allocated_paise integer NOT NULL DEFAULT 0;

-- Unique batch per business+schedule_version+processing window to prevent duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_batches_unique_window_idx
  ON public.merchant_payout_batches (restaurant_id, schedule_version, target_processing_date)
  WHERE status IN ('PREVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'FAILED', 'CANCELLED');

-- Marketplace payout instructions: authoritative transfer intent.
-- Extends the existing payout ledger; does not create a second source of truth.
CREATE TABLE IF NOT EXISTS public.marketplace_payout_instructions (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  batch_id uuid
    REFERENCES public.merchant_payout_batches(id),
  payout_reference text NOT NULL UNIQUE,
  idempotency_key text NOT NULL UNIQUE,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR',
  destination_reference text NOT NULL,
  provider text,
  provider_payout_id text,
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'processing', 'paid', 'failed', 'reversed', 'on_hold', 'cancelled')),
  failure_reason text,
  reversal_reference text,
  bank_utr text,
  initiated_at timestamptz,
  completed_at timestamptz,
  source_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS marketplace_payout_instructions_restaurant_idx
  ON public.marketplace_payout_instructions (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS marketplace_payout_instructions_status_idx
  ON public.marketplace_payout_instructions (status);
CREATE INDEX IF NOT EXISTS marketplace_payout_instructions_batch_idx
  ON public.marketplace_payout_instructions (batch_id);
