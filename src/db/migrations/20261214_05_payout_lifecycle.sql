-- Append-only payout event history. Every status change is recorded here.
CREATE TABLE IF NOT EXISTS public.marketplace_payout_events (
  id serial PRIMARY KEY,
  payout_id integer NOT NULL
    REFERENCES public.marketplace_payout_instructions(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  previous_status text,
  new_status text NOT NULL,
  source text NOT NULL,
  provider_reference text,
  actor text,
  reason text,
  event_timestamp timestamptz NOT NULL DEFAULT now(),
  idempotency_key text
);

CREATE INDEX IF NOT EXISTS marketplace_payout_events_payout_idx
  ON public.marketplace_payout_events (payout_id, event_timestamp);

-- Append-only settlement event history. Preserves every source change.
CREATE TABLE IF NOT EXISTS public.settlement_events (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  settlement_id integer,
  external_id text NOT NULL,
  event_type text NOT NULL,
  previous_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text,
  reason text,
  source_system text NOT NULL,
  event_timestamp timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS settlement_events_restaurant_idx
  ON public.settlement_events (restaurant_id, event_timestamp);
CREATE INDEX IF NOT EXISTS settlement_events_external_idx
  ON public.settlement_events (external_id, event_timestamp);
