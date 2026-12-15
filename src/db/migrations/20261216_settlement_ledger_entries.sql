-- Settlement ledger entries: double-entry financial ledger.
-- Every balance movement has a corresponding debit and credit account entry.
-- All amounts are integer paise. Rows are immutable (append-only).
-- Additive only: creates a new table, no existing table changes.
CREATE TABLE IF NOT EXISTS public.settlement_ledger_entries (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  entry_type text NOT NULL,
  -- 'order_eligible' | 'batch_reserve' | 'batch_process' | 'batch_paid' |
  -- 'refund_deduction' | 'chargeback' | 'manual_adjustment'
  debit_account text NOT NULL,
  -- 'pending' | 'available' | 'reserved' | 'processing' | 'paid'
  credit_account text NOT NULL,
  -- 'pending' | 'available' | 'reserved' | 'processing' | 'paid'
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR',
  reference_type text NOT NULL,
  -- 'order' | 'batch' | 'payout' | 'adjustment' | 'refund' | 'chargeback'
  reference_id text NOT NULL,
  balance_after_paise integer,
  description text,
  idempotency_key text NOT NULL UNIQUE,
  created_by text,
  source_system text NOT NULL DEFAULT 'marketplace',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS settlement_ledger_entries_restaurant_idx
  ON public.settlement_ledger_entries (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS settlement_ledger_entries_reference_idx
  ON public.settlement_ledger_entries (reference_type, reference_id);
CREATE INDEX IF NOT EXISTS settlement_ledger_entries_account_idx
  ON public.settlement_ledger_entries (debit_account, credit_account, created_at);
CREATE INDEX IF NOT EXISTS settlement_ledger_entries_idempotency_idx
  ON public.settlement_ledger_entries (idempotency_key);
