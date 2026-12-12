-- Surface the delivery-completion OTP on the customer tracking page.
--
-- The Savour Rider derives a 6-digit dropoff OTP per task; the rider must type
-- it to complete the delivery. The paired Merchant App fetches the current OTP
-- from Rider and pushes it on delivery order actions, so the customer can read
-- it on the tracking page and tell it to the rider.
--
-- NULL is the honest "no OTP yet" value (no rider assigned, or already
-- delivered). `delivery_otp_expires_at` mirrors the Rider's OTP TTL so the view
-- can stop showing a stale code.

ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_otp" text;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_otp_expires_at" timestamptz;