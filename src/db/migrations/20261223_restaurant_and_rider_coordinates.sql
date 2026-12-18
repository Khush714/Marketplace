-- Restaurant coordinates for live order tracking.
--
-- NULL is the honest "we have not geocoded this restaurant yet" value. The
-- tracker falls back to the service-area centre when a restaurant has no
-- coordinates, rather than inventing a convincing-but-fake position.
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "latitude" double precision;
ALTER TABLE "restaurants" ADD COLUMN IF NOT EXISTS "longitude" double precision;

-- Live rider GPS pings for delivery tracking.
--
-- The rider app (or delivery network webhook) posts a location ping whenever
-- the rider moves a material distance. Each ping overwrites the previous one
-- for the same delivery task, so the client always polls the latest position.
-- A ping older than the staleness threshold means the rider is offline or the
-- device lost signal -- the tracker shows "location unavailable" rather than
-- a stale dot that pretends the rider is still moving.
CREATE TABLE IF NOT EXISTS "rider_location_pings" (
  id serial PRIMARY KEY,
  delivery_task_id text NOT NULL,
  marketplace_order_id integer NOT NULL REFERENCES "orders"(id) ON DELETE restrict,
  latitude double precision NOT NULL,
  longitude double precision NOT NULL,
  accuracy_meters integer,
  speed_mps double precision,
  heading_degrees double precision,
  recorded_at timestamp with time zone NOT NULL DEFAULT now(),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rider_location_pings_task_idx
  ON "rider_location_pings" (delivery_task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS rider_location_pings_order_idx
  ON "rider_location_pings" (marketplace_order_id, created_at DESC);
