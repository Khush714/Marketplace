-- Device-scoped referral engine. The browser's inbox token and the share code
-- are both secrets: only their SHA-256 hashes are stored here. Rewards are
-- ordinary single-use merchant offers plus an entitlement row, so checkout
-- reprices them from the offer rules instead of trusting a client discount.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS referral_invite_id uuid;

CREATE TABLE IF NOT EXISTS public.referral_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  restaurant_slug text NOT NULL,
  code_hash text NOT NULL,
  inviter_inbox_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS referral_invites_code_hash_idx
  ON public.referral_invites (code_hash);
CREATE UNIQUE INDEX IF NOT EXISTS referral_invites_active_inviter_idx
  ON public.referral_invites (restaurant_id, inviter_inbox_hash) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS referral_invites_restaurant_created_idx
  ON public.referral_invites (restaurant_id, created_at);

CREATE TABLE IF NOT EXISTS public.referral_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  invite_id uuid NOT NULL REFERENCES public.referral_invites(id) ON DELETE CASCADE,
  order_id integer NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  inviter_inbox_hash text NOT NULL,
  referred_inbox_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS referral_conversions_order_idx
  ON public.referral_conversions (order_id);
-- A cancelled order releases the friend; only one live conversion per listing.
CREATE UNIQUE INDEX IF NOT EXISTS referral_conversions_friend_active_idx
  ON public.referral_conversions (restaurant_id, referred_inbox_hash) WHERE status <> 'void';
CREATE INDEX IF NOT EXISTS referral_conversions_restaurant_status_idx
  ON public.referral_conversions (restaurant_id, status, created_at);
CREATE INDEX IF NOT EXISTS referral_conversions_invite_idx
  ON public.referral_conversions (invite_id);

CREATE TABLE IF NOT EXISTS public.referral_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  conversion_id uuid NOT NULL REFERENCES public.referral_conversions(id) ON DELETE CASCADE,
  offer_id uuid NOT NULL REFERENCES public.merchant_offers(id) ON DELETE CASCADE,
  inviter_inbox_hash text NOT NULL,
  code text NOT NULL,
  amount_cents integer NOT NULL,
  min_order_cents integer NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active',
  redeemed_order_id integer REFERENCES public.orders(id) ON DELETE SET NULL,
  redeemed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS referral_rewards_conversion_idx
  ON public.referral_rewards (conversion_id);
CREATE UNIQUE INDEX IF NOT EXISTS referral_rewards_offer_idx
  ON public.referral_rewards (offer_id);
CREATE INDEX IF NOT EXISTS referral_rewards_inbox_created_idx
  ON public.referral_rewards (inviter_inbox_hash, created_at);
CREATE INDEX IF NOT EXISTS referral_rewards_restaurant_status_idx
  ON public.referral_rewards (restaurant_id, status);
CREATE INDEX IF NOT EXISTS orders_restaurant_referral_idx
  ON public.orders (restaurant_id, referral_invite_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_referral_invite_id_referral_invites_id_fk'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_referral_invite_id_referral_invites_id_fk
      FOREIGN KEY (referral_invite_id) REFERENCES public.referral_invites(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Same isolation model as notifications and loyalty: ownership is enforced by
-- hashed-token predicates in server code, not by PostgREST/RLS policies. The
-- runtime role is NOBYPASSRLS, so enabling RLS would break the app.
REVOKE ALL ON TABLE public.referral_invites, public.referral_conversions, public.referral_rewards FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.referral_invites, public.referral_conversions, public.referral_rewards FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.referral_invites, public.referral_conversions, public.referral_rewards FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'marketplace_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.referral_invites, public.referral_conversions, public.referral_rewards TO marketplace_app;
  END IF;
END $$;
