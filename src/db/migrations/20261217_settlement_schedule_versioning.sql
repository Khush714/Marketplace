-- Allow historical schedule versions while enforcing one active version per restaurant.
-- Existing schedule rows and event history are preserved.
ALTER TABLE public.settlement_schedules
  DROP CONSTRAINT IF EXISTS settlement_schedules_restaurant_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS settlement_schedules_one_active_per_restaurant_idx
  ON public.settlement_schedules (restaurant_id)
  WHERE status = 'active';
