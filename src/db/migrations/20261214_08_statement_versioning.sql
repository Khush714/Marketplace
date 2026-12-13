-- Statement versioning: immutable originals + adjustment versions.
CREATE TABLE IF NOT EXISTS public.statement_versions (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  statement_number text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'superseded', 'adjusted')),
  period_from text NOT NULL,
  period_to text NOT NULL,
  gross_cents integer NOT NULL DEFAULT 0,
  commission_cents integer NOT NULL DEFAULT 0,
  refund_cents integer NOT NULL DEFAULT 0,
  adjustment_cents integer NOT NULL DEFAULT 0,
  net_cents integer NOT NULL DEFAULT 0,
  line_count integer NOT NULL DEFAULT 0,
  checksum text NOT NULL,
  supersedes_id integer REFERENCES public.statement_versions(id),
  generated_by text,
  source_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS statement_versions_number_version_idx
  ON public.statement_versions (restaurant_id, statement_number, version);
CREATE INDEX IF NOT EXISTS statement_versions_supersedes_idx
  ON public.statement_versions (supersedes_id);
CREATE INDEX IF NOT EXISTS statement_versions_restaurant_idx
  ON public.statement_versions (restaurant_id, created_at);

-- Extension: merchant_payout_batches gets batch-to-bank reconciliation fields.
ALTER TABLE public.merchant_payout_batches
  ADD COLUMN IF NOT EXISTS bank_utr text,
  ADD COLUMN IF NOT EXISTS bank_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconciliation_status text NOT NULL DEFAULT 'unreconciled'
    CHECK (reconciliation_status IN ('unreconciled', 'matched', 'amount_mismatch', 'missing_bank_credit', 'duplicate_bank_credit', 'unidentified_bank_credit', 'reversed'));

-- Merchant-side reconciliation exceptions (existing table extended via Marketplace API visibility).
CREATE TABLE IF NOT EXISTS public.marketplace_reconciliation_exceptions (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  run_id integer NOT NULL,
  kind text NOT NULL,
  severity text NOT NULL DEFAULT 'warning',
  detail text NOT NULL DEFAULT '',
  expected_cents integer NOT NULL DEFAULT 0,
  actual_cents integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open',
  resolution_note text,
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS marketplace_reconciliation_exceptions_restaurant_idx
  ON public.marketplace_reconciliation_exceptions (restaurant_id, status, created_at);
CREATE INDEX IF NOT EXISTS marketplace_reconciliation_exceptions_run_idx
  ON public.marketplace_reconciliation_exceptions (run_id);
