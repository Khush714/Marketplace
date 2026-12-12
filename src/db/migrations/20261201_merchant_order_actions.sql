-- Paired Merchant App delivery handoff facts.
--
-- Booking, pickup and delivery are recorded explicitly. No value here is
-- inferred from a kitchen status, and nothing in this migration claims a rider,
-- ETA or live location.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_booking_reference text,
  ADD COLUMN IF NOT EXISTS delivery_recorded_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_pickup_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_delivered_at timestamptz;

-- The action ledger gains just enough metadata to explain and dedupe paired
-- writes. Existing status-only rows keep NULLs; PostgreSQL permits duplicate
-- NULLs in the unique index, so legacy events remain valid.
ALTER TABLE public.merchant_order_events
  ADD COLUMN IF NOT EXISTS action text,
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS reference text,
  ADD COLUMN IF NOT EXISTS occurred_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS merchant_order_events_restaurant_idem_idx
  ON public.merchant_order_events USING btree (restaurant_id, order_id, idempotency_key);

-- No rider is assigned by Marketplace or by the copy-first handoff. Remove the
-- seeded demo names so the column can never be mistaken for a verified assignment.
ALTER TABLE public.orders ALTER COLUMN rider_name SET DEFAULT '';
UPDATE public.orders
   SET rider_name = ''
 WHERE rider_name IN ('Arjun Mehta', 'Ravi Kumar', 'Sana Sheikh', 'Dev Patil');
