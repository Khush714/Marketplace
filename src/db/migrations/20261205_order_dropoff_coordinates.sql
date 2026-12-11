-- Persist the checkout map pin as the order's dropoff coordinates.
--
-- The paired Merchant App registers the Savour Rider delivery task when it
-- accepts a delivery order. Rider requires real pickup and dropoff coordinates,
-- so the pin the customer already chose at checkout must survive the order
-- write instead of being used only for the delivery-area admission check.
--
-- NULL is the honest "no pin" value. Dispatch must not guess a location from
-- the address text; those orders surface as missing delivery data instead of
-- sending a rider to the wrong place.

ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_latitude" double precision;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_longitude" double precision;
