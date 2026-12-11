-- Global customer referrals. Legacy rows keep scope='restaurant' and their
-- original restaurant_id; new global rows use scope='global' with NULL restaurant_id.
-- The reward is still a single-use offer row, so the existing pricing engine
-- stays authoritative and the private code never enters a public offer feed.

ALTER TABLE public.merchant_offers
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'restaurant',
  ALTER COLUMN restaurant_id DROP NOT NULL;

-- NULL restaurant ids are distinct in Postgres, so the legacy (restaurant_id,
-- code) index cannot protect a global code. This partial index does.
CREATE UNIQUE INDEX IF NOT EXISTS merchant_offers_global_code_idx
  ON public.merchant_offers (code) WHERE scope = 'global';

ALTER TABLE public.referral_invites
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'restaurant',
  ALTER COLUMN restaurant_id DROP NOT NULL,
  ALTER COLUMN restaurant_slug DROP NOT NULL;

-- The legacy partial index still covers per-kitchen invites. This one bounds a
-- browser to one live global link.
CREATE UNIQUE INDEX IF NOT EXISTS referral_invites_global_active_inviter_idx
  ON public.referral_invites (inviter_inbox_hash)
  WHERE revoked_at IS NULL AND scope = 'global';

ALTER TABLE public.referral_conversions
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'restaurant';

-- restaurant_id remains NOT NULL: it records where the friend's order completed.
-- Global dedupe is per browser across all kitchens.
CREATE UNIQUE INDEX IF NOT EXISTS referral_conversions_global_friend_active_idx
  ON public.referral_conversions (referred_inbox_hash)
  WHERE status <> 'void' AND scope = 'global';

ALTER TABLE public.referral_rewards
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'restaurant',
  ALTER COLUMN restaurant_id DROP NOT NULL;

-- A merchant editor must not be able to shadow a private referral reward code.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'merchant_offers_global_ref_code_chk') THEN
    ALTER TABLE public.merchant_offers
      ADD CONSTRAINT merchant_offers_global_ref_code_chk
      CHECK (scope <> 'global' OR code ~ '^REF-[A-F0-9]{12}$');
  END IF;
END $$;
