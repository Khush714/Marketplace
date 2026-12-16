-- Additive hybrid payout source and snapshot support.
-- Not executed against any database.

ALTER TABLE public.settlement_records
  ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'ONLINE_PAYMENT',
  ADD COLUMN IF NOT EXISTS eligible_at timestamptz;

UPDATE public.settlement_records
SET eligible_at = captured_at
WHERE source_type = 'ONLINE_PAYMENT'
  AND eligible_at IS NULL
  AND captured_at IS NOT NULL;

ALTER TABLE public.merchant_payout_batches
  ADD COLUMN IF NOT EXISTS restaurant_funded_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS marketplace_funded_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS commission_gst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS chargeback_cents integer NOT NULL DEFAULT 0;

ALTER TABLE public.merchant_payout_batch_lines
  ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'ONLINE_PAYMENT',
  ADD COLUMN IF NOT EXISTS eligible_at timestamptz,
  ADD COLUMN IF NOT EXISTS restaurant_funded_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS marketplace_funded_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS commission_gst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS chargeback_cents integer NOT NULL DEFAULT 0;

UPDATE public.merchant_payout_batch_lines
SET eligible_at = captured_at
WHERE source_type = 'ONLINE_PAYMENT'
  AND eligible_at IS NULL
  AND captured_at IS NOT NULL;

ALTER TABLE public.merchant_payout_batch_lines
  ALTER COLUMN captured_at DROP NOT NULL;

CREATE INDEX IF NOT EXISTS settlement_records_payout_eligibility_idx
  ON public.settlement_records (restaurant_id, eligible, eligible_at);
