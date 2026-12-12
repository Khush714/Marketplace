-- Marketplace-owned customer email identity and transactional order emails.
-- Only orders.customer_email stores an address; delivery audit rows keep a hash.
-- Email updates are opt-in and only possible after the address is verified.

ALTER TABLE public.customer_accounts
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_updates_opt_in boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS email_updates_opted_at timestamptz;

-- Google emails are verified by the identity provider, but opt-in still starts false.
UPDATE public.customer_accounts
SET email_verified_at = COALESCE(email_verified_at, updated_at)
WHERE google_sub IS NOT NULL
  AND email IS NOT NULL
  AND email_verified_at IS NULL;

-- One challenge table serves both channels; a row belongs to exactly one identity.
ALTER TABLE public.customer_auth_challenges
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'phone';

ALTER TABLE public.customer_auth_challenges
  ALTER COLUMN phone_e164 DROP NOT NULL;

CREATE INDEX IF NOT EXISTS customer_auth_challenges_email_purpose_expires_idx
  ON public.customer_auth_challenges (email, purpose, expires_at);

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_email text,
  ADD COLUMN IF NOT EXISTS email_updates_opt_in boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.customer_email_notifications (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  kind text NOT NULL,
  dedupe_key text NOT NULL,
  recipient_hash text NOT NULL,
  provider_message_id text,
  status text NOT NULL DEFAULT 'sent',
  error_class text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS customer_email_notifications_order_dedupe_unique
  ON public.customer_email_notifications (order_id, dedupe_key);
CREATE INDEX IF NOT EXISTS customer_email_notifications_order_id_idx
  ON public.customer_email_notifications (order_id);

-- The delivery ledger is server-only. Supabase anon/authenticated roles must
-- never read a customer's email audit trail; the Marketplace runtime role gets
-- the same bounded DML access it has on the rest of the application tables.
REVOKE ALL ON TABLE public.customer_email_notifications FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.customer_email_notifications FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.customer_email_notifications FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customer_email_notifications TO marketplace_app;
    GRANT USAGE, SELECT ON SEQUENCE public.customer_email_notifications_id_seq TO marketplace_app;
  END IF;
END $$;
