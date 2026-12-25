-- Durable pagination state and blocked-payment retry queue for the captured
-- payment -> settlement record drain. Prepared only; not executed as part of
-- isolated verification.
CREATE TABLE IF NOT EXISTS public.settlement_record_drain_cursors (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  lane text NOT NULL,
  window_from timestamptz NOT NULL,
  window_to timestamptz NOT NULL,
  cursor_captured_at timestamptz,
  cursor_payment_id integer,
  page_number integer NOT NULL DEFAULT 0,
  processed_count integer NOT NULL DEFAULT 0,
  lease_owner text,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlement_record_drain_cursors_cursor_pair_chk
    CHECK ((cursor_captured_at IS NULL AND cursor_payment_id IS NULL)
        OR (cursor_captured_at IS NOT NULL AND cursor_payment_id > 0)),
  CONSTRAINT settlement_record_drain_cursors_counts_chk
    CHECK (page_number >= 0 AND processed_count >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS settlement_record_drain_cursors_lane_unique
  ON public.settlement_record_drain_cursors (restaurant_id, lane);
CREATE INDEX IF NOT EXISTS settlement_record_drain_cursors_lease_idx
  ON public.settlement_record_drain_cursors (lane, lease_until);

CREATE TABLE IF NOT EXISTS public.settlement_record_drain_blocked (
  id serial PRIMARY KEY,
  lane text NOT NULL,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  payment_id integer NOT NULL REFERENCES public.marketplace_payments(id) ON DELETE CASCADE,
  reason text NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  last_checked_at timestamptz NOT NULL DEFAULT now(),
  retry_after timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlement_record_drain_blocked_attempts_chk CHECK (attempts > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS settlement_record_drain_blocked_payment_unique
  ON public.settlement_record_drain_blocked (lane, payment_id);
CREATE INDEX IF NOT EXISTS settlement_record_drain_blocked_due_idx
  ON public.settlement_record_drain_blocked (lane, restaurant_id, retry_after);
