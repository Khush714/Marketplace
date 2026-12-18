-- Merchant-facing notifications for settlement schedule decisions and
-- other ops-initiated actions. Merchants poll this to learn when the
-- marketplace has acted on their requests.
CREATE TABLE IF NOT EXISTS merchant_notifications (
  id SERIAL PRIMARY KEY,
  restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, -- e.g. 'settlement_schedule_approved', 'settlement_schedule_rejected'
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}',
  read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS merchant_notifications_restaurant_idx
  ON merchant_notifications(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS merchant_notifications_unread_idx
  ON merchant_notifications(restaurant_id, read, created_at DESC);
