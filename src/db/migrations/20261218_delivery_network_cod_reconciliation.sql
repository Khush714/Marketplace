-- Durable, idempotent Delivery Network event receipt and COD reconciliation.
-- The rider task link is unique but nullable for legacy orders.

CREATE UNIQUE INDEX IF NOT EXISTS "orders_rider_delivery_task_id_unique"
  ON "orders" ("rider_delivery_task_id")
  WHERE "rider_delivery_task_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "delivery_network_events" (
  "id" serial PRIMARY KEY NOT NULL,
  "event_id" text NOT NULL,
  "event_type" text NOT NULL,
  "event_version" integer NOT NULL DEFAULT 1,
  "marketplace_order_id" integer,
  "marketplace_order_code" text,
  "delivery_task_id" text,
  "payload_hash" text NOT NULL,
  "payload" jsonb NOT NULL,
  "status" text NOT NULL DEFAULT 'RECEIVED',
  "error_code" text,
  "received_at" timestamptz NOT NULL DEFAULT now(),
  "processed_at" timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS "delivery_network_events_event_id_unique"
  ON "delivery_network_events" ("event_id");

CREATE INDEX IF NOT EXISTS "delivery_network_events_order_received_idx"
  ON "delivery_network_events" ("marketplace_order_id", "received_at");

CREATE INDEX IF NOT EXISTS "delivery_network_events_status_received_idx"
  ON "delivery_network_events" ("status", "received_at");

-- Physical COD custody confirmation; separate from provider captures and bank payouts.
CREATE TABLE IF NOT EXISTS "cod_cash_handovers" (
  "id" serial PRIMARY KEY NOT NULL,
  "marketplace_order_id" integer NOT NULL REFERENCES "orders"("id") ON DELETE RESTRICT,
  "restaurant_id" integer NOT NULL REFERENCES "restaurants"("id") ON DELETE RESTRICT,
  "delivery_task_id" text NOT NULL,
  "amount_paise" integer NOT NULL CONSTRAINT "cod_cash_handovers_amount_positive" CHECK ("amount_paise" > 0),
  "recipient_type" text NOT NULL,
  "status" text NOT NULL DEFAULT 'PENDING',
  "received_by" text NOT NULL,
  "receipt_reference" text,
  "notes" text,
  "confirmed_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "cod_cash_handovers_order_unique"
  ON "cod_cash_handovers" ("marketplace_order_id");
CREATE INDEX IF NOT EXISTS "cod_cash_handovers_restaurant_status_idx"
  ON "cod_cash_handovers" ("restaurant_id", "status", "confirmed_at");
CREATE INDEX IF NOT EXISTS "cod_cash_handovers_task_idx"
  ON "cod_cash_handovers" ("delivery_task_id");
-- Verified customer cash collection, kept separate from provider payment captures.
CREATE TABLE IF NOT EXISTS "cod_cash_collections" (
  "id" serial PRIMARY KEY NOT NULL,
  "marketplace_order_id" integer NOT NULL REFERENCES "orders"("id") ON DELETE RESTRICT,
  "restaurant_id" integer NOT NULL REFERENCES "restaurants"("id") ON DELETE RESTRICT,
  "delivery_network_event_id" integer NOT NULL REFERENCES "delivery_network_events"("id") ON DELETE RESTRICT,
  "delivery_task_id" text NOT NULL,
  "amount_paise" integer NOT NULL CONSTRAINT "cod_cash_collections_amount_positive" CHECK ("amount_paise" > 0),
  "collected_at" timestamptz NOT NULL,
  "verification_method" text NOT NULL DEFAULT 'SIGNED_DELIVERY_EVENT',
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "cod_cash_collections_order_unique"
  ON "cod_cash_collections" ("marketplace_order_id");
CREATE UNIQUE INDEX IF NOT EXISTS "cod_cash_collections_event_unique"
  ON "cod_cash_collections" ("delivery_network_event_id");
CREATE UNIQUE INDEX IF NOT EXISTS "cod_cash_collections_task_unique"
  ON "cod_cash_collections" ("delivery_task_id");
CREATE INDEX IF NOT EXISTS "cod_cash_collections_restaurant_collected_idx"
  ON "cod_cash_collections" ("restaurant_id", "collected_at");