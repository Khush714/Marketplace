CREATE TABLE IF NOT EXISTS rider_delivery_outbox (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  restaurant_id integer NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  event_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'PENDING',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  locked_at timestamptz,
  last_error text,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rider_delivery_outbox_attempts_nonnegative CHECK (attempts >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS rider_delivery_outbox_order_unique
  ON rider_delivery_outbox(order_id);

CREATE INDEX IF NOT EXISTS rider_delivery_outbox_status_attempt_idx
  ON rider_delivery_outbox(status, next_attempt_at);
