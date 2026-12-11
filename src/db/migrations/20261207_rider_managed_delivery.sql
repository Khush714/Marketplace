-- Mark paired delivery orders whose pickup and completion are owned by Savour Rider.
--
-- The paired Merchant App records this only after Rider has accepted the
-- delivery task. From then on the rider drives the final two stages
-- (PICKED_UP -> OUT_FOR_DELIVERY, DELIVERED -> COMPLETED), so Marketplace must
-- stop advertising the manual CONFIRM_PICKUP/CONFIRM_DELIVERY actions and reject
-- them if an old client still sends one.
--
-- The marker is an explicit fact, never inferred from a kitchen status. Existing
-- rows stay false (merchant-managed) so legacy orders keep their manual flow.

ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "rider_managed" boolean NOT NULL DEFAULT false;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "rider_delivery_task_id" text;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "rider_managed_at" timestamptz;
