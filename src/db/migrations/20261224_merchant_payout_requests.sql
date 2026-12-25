-- Additive: independent merchant-initiated payout requests backed solely by the
-- existing settlement ledger. No scheduled payout tables or rows are changed.
-- Every balance movement is a double-entry row in settlement_ledger_entries.

CREATE TABLE IF NOT EXISTS public.merchant_payout_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  reference text NOT NULL UNIQUE,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED')),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  requested_by text NOT NULL CHECK (length(trim(requested_by)) > 0),
  reason text,
  bank_utr text,
  approved_at timestamptz,
  rejected_at timestamptz,
  processing_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT merchant_payout_requests_restaurant_idem_unique
    UNIQUE (restaurant_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS merchant_payout_requests_restaurant_created_idx
  ON public.merchant_payout_requests (restaurant_id, created_at);

CREATE INDEX IF NOT EXISTS merchant_payout_requests_status_idx
  ON public.merchant_payout_requests (status);

CREATE TABLE IF NOT EXISTS public.merchant_payout_request_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL REFERENCES public.merchant_payout_requests(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (length(trim(event_type)) > 0),
  previous_status text,
  status text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text NOT NULL CHECK (length(trim(actor)) > 0),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT merchant_payout_request_events_request_type_unique
    UNIQUE (request_id, event_type)
);

CREATE INDEX IF NOT EXISTS merchant_payout_request_events_restaurant_created_idx
  ON public.merchant_payout_request_events (restaurant_id, created_at);

-- The event history is append-only; retries must never rewrite or erase it.
CREATE OR REPLACE FUNCTION prevent_merchant_payout_request_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Merchant payout request events are append-only.';
END;
$$;

DROP TRIGGER IF EXISTS merchant_payout_request_events_append_only
  ON public.merchant_payout_request_events;

CREATE TRIGGER merchant_payout_request_events_append_only
  BEFORE UPDATE OR DELETE ON public.merchant_payout_request_events
  FOR EACH ROW
  EXECUTE FUNCTION prevent_merchant_payout_request_event_mutation();
