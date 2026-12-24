-- Payout status events carry stable provider idempotency keys. Without a unique
-- index, duplicate webhook deliveries can append duplicate PAYOUT_STATUS_CHANGED
-- rows. Fails closed if historical duplicates exist so they are reviewed rather
-- than silently deleted.
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_events_idempotency_unique
  ON public.marketplace_payout_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
