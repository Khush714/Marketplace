-- Payout reconciliation records: authoritative reconciliation between batches,
-- payout instructions, and provider confirmations.
-- Additive only: creates a new table, no existing table changes.
CREATE TABLE IF NOT EXISTS public.payout_reconciliation (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  batch_id uuid
    REFERENCES public.merchant_payout_batches(id) ON DELETE SET NULL,
  payout_instruction_id integer
    REFERENCES public.marketplace_payout_instructions(id) ON DELETE SET NULL,
  reconciliation_date date NOT NULL,
  expected_amount_paise integer NOT NULL CHECK (expected_amount_paise >= 0),
  actual_amount_paise integer NOT NULL CHECK (actual_amount_paise >= 0),
  variance_paise integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open',
  -- 'open' | 'matched' | 'exception' | 'resolved'
  exception_kind text,
  exception_detail text,
  resolved_at timestamptz,
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payout_reconciliation_restaurant_idx
  ON public.payout_reconciliation (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS payout_reconciliation_status_idx
  ON public.payout_reconciliation (status);
CREATE INDEX IF NOT EXISTS payout_reconciliation_batch_idx
  ON public.payout_reconciliation (batch_id);
CREATE INDEX IF NOT EXISTS payout_reconciliation_instruction_idx
  ON public.payout_reconciliation (payout_instruction_id);
CREATE UNIQUE INDEX IF NOT EXISTS payout_reconciliation_batch_open_idx
  ON public.payout_reconciliation (batch_id)
  WHERE status IN ('open', 'matched', 'exception');
