-- Marketplace-owned, per-listing rewards. The browser token is never stored:
-- every wallet is keyed by the SHA-256 hash already used by the notification
-- inbox. Points are integers and money is integer paise, matching the orders row.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS loyalty_points_spent integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loyalty_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS loyalty_points_earned integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.loyalty_programs (
  restaurant_id integer PRIMARY KEY
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  earn_cents_per_point integer NOT NULL DEFAULT 10000,
  redeem_cents_per_point integer NOT NULL DEFAULT 100,
  min_redeem_points integer NOT NULL DEFAULT 10,
  max_redeem_cents integer NOT NULL DEFAULT 20000,
  max_redeem_percent integer NOT NULL DEFAULT 50,
  max_earn_per_order integer NOT NULL DEFAULT 200,
  daily_earn_cap integer NOT NULL DEFAULT 1000,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Existing listings are opted in explicitly by this migration; a listing
-- created later uses the same Marketplace defaults until ops overrides them.
INSERT INTO public.loyalty_programs (restaurant_id)
SELECT id FROM public.restaurants
ON CONFLICT (restaurant_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.loyalty_members (
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  inbox_hash text NOT NULL,
  balance_points integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, inbox_hash)
);

CREATE TABLE IF NOT EXISTS public.loyalty_ledger (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  inbox_hash text NOT NULL,
  order_id integer NOT NULL
    REFERENCES public.orders(id) ON DELETE CASCADE,
  kind text NOT NULL,
  points integer NOT NULL,
  balance_after integer NOT NULL,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS loyalty_ledger_dedupe_unique
  ON public.loyalty_ledger (restaurant_id, dedupe_key);
CREATE INDEX IF NOT EXISTS loyalty_ledger_member_created_idx
  ON public.loyalty_ledger (restaurant_id, inbox_hash, created_at);
CREATE INDEX IF NOT EXISTS loyalty_ledger_order_idx
  ON public.loyalty_ledger (order_id);

-- Same isolation model as customer notifications: ownership is enforced by
-- hashed-token predicates in server code, not by PostgREST/RLS policies. The
-- runtime role is NOBYPASSRLS, so enabling RLS here would break the app.
REVOKE ALL ON TABLE public.loyalty_programs, public.loyalty_members, public.loyalty_ledger FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.loyalty_programs, public.loyalty_members, public.loyalty_ledger FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.loyalty_programs, public.loyalty_members, public.loyalty_ledger FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.loyalty_programs, public.loyalty_members, public.loyalty_ledger TO marketplace_app;
    GRANT USAGE, SELECT ON SEQUENCE public.loyalty_ledger_id_seq TO marketplace_app;
  END IF;
END $$;
