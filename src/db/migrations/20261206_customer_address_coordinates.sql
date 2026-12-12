-- Keep the map pin with a saved delivery address.
--
-- Checkout already stores the chosen pin on the order (see
-- 20261205_order_dropoff_coordinates.sql). Account-backed addresses previously
-- stored only text, so selecting one dropped the pin and left the paired
-- Merchant App without a dropoff location when it accepted the order.

ALTER TABLE "customer_addresses" ADD COLUMN IF NOT EXISTS "latitude" double precision;
ALTER TABLE "customer_addresses" ADD COLUMN IF NOT EXISTS "longitude" double precision;
