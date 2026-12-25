-- Durable global discovery checkpoint for the captured-payment settlement drain.
-- Keyed by processing lane (mode + window), persisting restaurant discovery
-- state across independent cron invocations so a second invocation resumes
-- from persisted state even when no continuation token is supplied.
-- Prepared only; not executed as part of isolated verification.

CREATE TABLE IF NOT EXISTS public.settlement_record_discovery_checkpoints (
  id serial PRIMARY KEY,
  lane text NOT NULL UNIQUE,
  mode text NOT NULL,
  window_from timestamptz NOT NULL,
  window_to timestamptz NOT NULL,
  last_restaurant_id integer NOT NULL DEFAULT 0,
  discovery_has_more boolean NOT NULL DEFAULT true,
  pending_restaurants jsonb NOT NULL DEFAULT '[]'::jsonb,
  retry_restaurant_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  lease_owner text,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlement_record_discovery_checkpoints_mode_chk
    CHECK (mode IN ('scheduled', 'backfill'))
);

CREATE INDEX IF NOT EXISTS settlement_record_discovery_checkpoints_lease_idx
  ON public.settlement_record_discovery_checkpoints (lane, lease_until);
