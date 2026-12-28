-- Phase C2 (revised): RazorpayX beneficiary mapping for merchant payouts.
-- Includes contact reservations, immutable contact identity versions,
-- append-only contact audit, encrypted destination snapshots, and
-- immutable payout instruction beneficiary snapshots.
-- No destructive changes. Beneficiary tables do not exist in the live database.

-- =====================================================================
-- 1. merchant_payout_accounts: add beneficiary linkage columns
-- =====================================================================

ALTER TABLE public.merchant_payout_accounts
  ADD COLUMN IF NOT EXISTS destination_fingerprint text NULL,
  ADD COLUMN IF NOT EXISTS destination_fingerprint_key_version integer NULL,
  ADD COLUMN IF NOT EXISTS destination_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS bank_payout_mode text NULL,
  ADD COLUMN IF NOT EXISTS provider_link_status text NOT NULL DEFAULT 'not_linked',
  ADD COLUMN IF NOT EXISTS provider_contact_id text NULL,
  ADD COLUMN IF NOT EXISTS provider_fund_account_id text NULL,
  ADD COLUMN IF NOT EXISTS provider_link_error_code text NULL,
  ADD COLUMN IF NOT EXISTS provider_link_updated_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS contact_reference_id text NULL,
  ADD COLUMN IF NOT EXISTS encrypted_destination_key_version integer NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchant_payout_accounts_contact_reference_format_check'
  ) THEN
    ALTER TABLE public.merchant_payout_accounts
      ADD CONSTRAINT merchant_payout_accounts_contact_reference_format_check
      CHECK (contact_reference_id IS NULL OR contact_reference_id ~ '^svrxr_[0-9a-z]+$');
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchant_payout_accounts_contact_reference_len_check'
  ) THEN
    ALTER TABLE public.merchant_payout_accounts
      ADD CONSTRAINT merchant_payout_accounts_contact_reference_len_check
      CHECK (contact_reference_id IS NULL OR char_length(contact_reference_id) <= 40);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchant_payout_accounts_encrypted_destination_key_version_check'
  ) THEN
    ALTER TABLE public.merchant_payout_accounts
      ADD CONSTRAINT merchant_payout_accounts_encrypted_destination_key_version_check
      CHECK (encrypted_destination_key_version IS NULL OR encrypted_destination_key_version >= 1);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchant_payout_accounts_destination_version_check'
  ) THEN
    ALTER TABLE public.merchant_payout_accounts
      ADD CONSTRAINT merchant_payout_accounts_destination_version_check
      CHECK (destination_version >= 1);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchant_payout_accounts_bank_payout_mode_check'
  ) THEN
    ALTER TABLE public.merchant_payout_accounts
      ADD CONSTRAINT merchant_payout_accounts_bank_payout_mode_check
      CHECK (bank_payout_mode IS NULL OR bank_payout_mode IN ('IMPS', 'NEFT', 'RTGS'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchant_payout_accounts_provider_link_status_check'
  ) THEN
    ALTER TABLE public.merchant_payout_accounts
      ADD CONSTRAINT merchant_payout_accounts_provider_link_status_check
      CHECK (provider_link_status IN ('not_linked', 'pending', 'linked', 'invalid', 'reconciliation_required'));
  END IF;
END $$;

-- Composite unique key for FK targeting: (restaurant_id, id) on merchant_payout_accounts
CREATE UNIQUE INDEX IF NOT EXISTS mpx_accounts_restaurant_id_id_unique
  ON public.merchant_payout_accounts (restaurant_id, id);

CREATE INDEX IF NOT EXISTS merchant_payout_accounts_provider_link_status_idx
  ON public.merchant_payout_accounts (provider_link_status, updated_at);

-- =====================================================================
-- 2. merchant_payout_razorpayx_contact_reservations: durable pre-provider request record
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.merchant_payout_razorpayx_contact_reservations (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  payout_account_id integer NOT NULL REFERENCES public.merchant_payout_accounts(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'razorpayx',
  local_request_id text NOT NULL,
  request_body_hash text NOT NULL,
  contact_identity_hash text NULL,
  contact_identity_hash_key_version integer NULL,
  provider_contact_id text NULL,
  provider_contact_reference text NULL,
  status text NOT NULL DEFAULT 'pending',
  error_code text NULL,
  error_detail text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  bound_at timestamptz NULL,
  reconciliation_required_at timestamptz NULL,
  resolved_at timestamptz NULL,
  resolved_by text NULL,
  resolution_evidence text NULL,
  CONSTRAINT merchant_payout_razorpayx_contact_reservations_provider_check
    CHECK (provider = 'razorpayx'),
  CONSTRAINT merchant_payout_razorpayx_contact_reservations_status_check
    CHECK (status IN ('pending', 'bound', 'failed', 'reconciliation_required')),
  CONSTRAINT merchant_payout_razorpayx_contact_reservations_contact_identity_hash_key_version_check
    CHECK (contact_identity_hash_key_version IS NULL OR contact_identity_hash_key_version >= 1),
  CONSTRAINT mpx_contact_reservations_payout_account_restaurant_fk
    FOREIGN KEY (restaurant_id, payout_account_id)
    REFERENCES public.merchant_payout_accounts (restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_contact_reservations_restaurant_id_id_unique
  ON public.merchant_payout_razorpayx_contact_reservations (restaurant_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_contact_reservations_local_request_unique
  ON public.merchant_payout_razorpayx_contact_reservations (provider, local_request_id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_contact_reservations_active_unique
  ON public.merchant_payout_razorpayx_contact_reservations (provider, restaurant_id)
  WHERE status IN ('pending', 'reconciliation_required');

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_contact_reservations_restaurant_status_idx
  ON public.merchant_payout_razorpayx_contact_reservations (restaurant_id, provider, status);

-- =====================================================================
-- 3. merchant_payout_razorpayx_contacts: immutable provider contact identity versions
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.merchant_payout_razorpayx_contacts (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  payout_account_id integer NOT NULL REFERENCES public.merchant_payout_accounts(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'razorpayx',
  local_request_id text NOT NULL,
  contact_reference_id text NOT NULL,
  contact_identity_hash text NULL,
  contact_identity_hash_key_version integer NULL,
  contact_id text NULL,
  reservation_id integer NULL,
  status text NOT NULL DEFAULT 'pending',
  error_code text NULL,
  error_detail text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  made_current_at timestamptz NULL,
  superseded_at timestamptz NULL,
  CONSTRAINT merchant_payout_razorpayx_contacts_provider_check
    CHECK (provider = 'razorpayx'),
  CONSTRAINT merchant_payout_razorpayx_contacts_status_check
    CHECK (status IN ('pending', 'current', 'superseded', 'failed', 'reconciliation_required')),
  CONSTRAINT merchant_payout_razorpayx_contacts_contact_identity_hash_key_version_check
    CHECK (contact_identity_hash_key_version IS NULL OR contact_identity_hash_key_version >= 1),
  CONSTRAINT merchant_payout_razorpayx_contacts_reference_len_check
    CHECK (char_length(contact_reference_id) <= 40),
  CONSTRAINT merchant_payout_razorpayx_contacts_reference_format_check
    CHECK (contact_reference_id ~ '^svrxr_[0-9a-z]+$'),
  CONSTRAINT merchant_payout_razorpayx_contacts_current_has_id_check
    CHECK (status <> 'current' OR contact_id IS NOT NULL),
  CONSTRAINT mpx_contacts_payout_account_restaurant_fk
    FOREIGN KEY (restaurant_id, payout_account_id)
    REFERENCES public.merchant_payout_accounts (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT mpx_contacts_reservation_fk
    FOREIGN KEY (restaurant_id, reservation_id)
    REFERENCES public.merchant_payout_razorpayx_contact_reservations (restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS mpx_contacts_restaurant_id_id_unique
  ON public.merchant_payout_razorpayx_contacts (restaurant_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_contacts_local_request_unique
  ON public.merchant_payout_razorpayx_contacts (provider, local_request_id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_contacts_contact_id_unique
  ON public.merchant_payout_razorpayx_contacts (provider, contact_id)
  WHERE contact_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_contacts_current_unique
  ON public.merchant_payout_razorpayx_contacts (provider, restaurant_id)
  WHERE status = 'current';

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_contacts_restaurant_status_idx
  ON public.merchant_payout_razorpayx_contacts (restaurant_id, provider, status);

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_contacts_payout_account_idx
  ON public.merchant_payout_razorpayx_contacts (payout_account_id);

-- =====================================================================
-- 4. merchant_payout_razorpayx_contact_audit: append-only audit events
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.merchant_payout_razorpayx_contact_audit (
  id serial PRIMARY KEY,
  contact_id integer NOT NULL,
  restaurant_id integer NOT NULL,
  previous_status text NULL,
  new_status text NOT NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  reason text NULL,
  previous_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT merchant_payout_razorpayx_contact_audit_new_status_check
    CHECK (new_status IN ('pending', 'current', 'superseded', 'failed', 'reconciliation_required')),
  CONSTRAINT mpx_contact_audit_contact_restaurant_fk
    FOREIGN KEY (restaurant_id, contact_id)
    REFERENCES public.merchant_payout_razorpayx_contacts (restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_contact_audit_contact_idx
  ON public.merchant_payout_razorpayx_contact_audit (contact_id, changed_at);

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_contact_audit_restaurant_idx
  ON public.merchant_payout_razorpayx_contact_audit (restaurant_id, changed_at);

-- =====================================================================
-- 5. merchant_payout_razorpayx_fund_accounts: encrypted destination snapshot
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.merchant_payout_razorpayx_fund_accounts (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  payout_account_id integer NOT NULL REFERENCES public.merchant_payout_accounts(id) ON DELETE RESTRICT,
  contact_row_id integer NOT NULL REFERENCES public.merchant_payout_razorpayx_contacts(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'razorpayx',
  provider_contact_id text NOT NULL,
  payout_account_reference text NOT NULL,
  destination_version integer NOT NULL,
  destination_fingerprint text NOT NULL,
  destination_fingerprint_key_version integer NOT NULL,
  account_type text NOT NULL,
  bank_payout_mode text NULL,
  fund_account_id text NULL,
  local_request_id text NOT NULL,
  encrypted_destination text NOT NULL,
  destination_encryption_key_version integer NOT NULL,
  selection_status text NOT NULL DEFAULT 'pending',
  provider_binding_status text NOT NULL DEFAULT 'unbound',
  error_code text NULL,
  error_detail text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  made_current_at timestamptz NULL,
  replaced_at timestamptz NULL,
  bound_at timestamptz NULL,
  CONSTRAINT merchant_payout_razorpayx_fund_accounts_provider_check
    CHECK (provider = 'razorpayx'),
  CONSTRAINT merchant_payout_razorpayx_fund_accounts_selection_status_check
    CHECK (selection_status IN ('pending', 'current', 'replaced', 'failed', 'reconciliation_required')),
  CONSTRAINT merchant_payout_razorpayx_fund_accounts_binding_status_check
    CHECK (provider_binding_status IN ('unbound', 'bound', 'provider_invalid', 'unknown')),
  CONSTRAINT merchant_payout_razorpayx_fund_accounts_mode_consistency_check
    CHECK (
      (account_type = 'bank_account' AND bank_payout_mode IN ('IMPS', 'NEFT', 'RTGS'))
      OR (account_type = 'vpa' AND bank_payout_mode IS NULL)
    ),
  CONSTRAINT mpx_fund_accounts_destination_version_check
    CHECK (destination_version >= 1),
  CONSTRAINT mpx_fund_accounts_destination_fingerprint_key_version_check
    CHECK (destination_fingerprint_key_version >= 1),
  CONSTRAINT mpx_fund_accounts_destination_encryption_key_version_check
    CHECK (destination_encryption_key_version >= 1),
  CONSTRAINT merchant_payout_razorpayx_fund_accounts_current_bound_check
    CHECK (
      selection_status <> 'current'
      OR (
        fund_account_id IS NOT NULL
        AND provider_binding_status = 'bound'
        AND provider_contact_id IS NOT NULL
        AND contact_row_id IS NOT NULL
      )
    ),
  CONSTRAINT mpx_fund_accounts_payout_account_restaurant_fk
    FOREIGN KEY (restaurant_id, payout_account_id)
    REFERENCES public.merchant_payout_accounts (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT mpx_fund_accounts_contact_restaurant_fk
    FOREIGN KEY (restaurant_id, contact_row_id)
    REFERENCES public.merchant_payout_razorpayx_contacts (restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS mpx_fund_accounts_restaurant_id_id_contact_row_id_unique
  ON public.merchant_payout_razorpayx_fund_accounts (restaurant_id, id, contact_row_id);

CREATE UNIQUE INDEX IF NOT EXISTS mpx_fund_accounts_destination_contact_unique
  ON public.merchant_payout_razorpayx_fund_accounts (
    provider, restaurant_id, payout_account_reference, destination_version, contact_row_id
  );

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_accounts_local_request_unique
  ON public.merchant_payout_razorpayx_fund_accounts (provider, local_request_id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_accounts_fund_account_id_unique
  ON public.merchant_payout_razorpayx_fund_accounts (provider, fund_account_id)
  WHERE fund_account_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_accounts_current_unique
  ON public.merchant_payout_razorpayx_fund_accounts (provider, restaurant_id)
  WHERE selection_status = 'current';

CREATE UNIQUE INDEX IF NOT EXISTS mpx_fund_accounts_pending_current_dedupe_unique
  ON public.merchant_payout_razorpayx_fund_accounts (
    provider, restaurant_id, destination_fingerprint, account_type, contact_row_id
  )
  WHERE selection_status IN ('pending', 'current');

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_accounts_restaurant_status_idx
  ON public.merchant_payout_razorpayx_fund_accounts (restaurant_id, provider, selection_status);

CREATE INDEX IF NOT EXISTS mpx_fund_accounts_payout_account_version_idx
  ON public.merchant_payout_razorpayx_fund_accounts (payout_account_id, destination_version);

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_accounts_contact_row_idx
  ON public.merchant_payout_razorpayx_fund_accounts (contact_row_id);

-- =====================================================================
-- 6. merchant_payout_razorpayx_fund_account_reservations: durable pre-provider request record for fund accounts
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.merchant_payout_razorpayx_fund_account_reservations (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  payout_account_id integer NOT NULL REFERENCES public.merchant_payout_accounts(id) ON DELETE RESTRICT,
  contact_row_id integer NOT NULL REFERENCES public.merchant_payout_razorpayx_contacts(id) ON DELETE RESTRICT,
  provider text NOT NULL DEFAULT 'razorpayx',
  local_request_id text NOT NULL,
  request_body_hash text NOT NULL,
  provider_contact_id text NOT NULL,
  payout_account_reference text NOT NULL,
  destination_version integer NOT NULL,
  destination_fingerprint text NOT NULL,
  destination_fingerprint_key_version integer NOT NULL,
  account_type text NOT NULL,
  bank_payout_mode text NULL,
  encrypted_destination text NOT NULL,
  destination_encryption_key_version integer NOT NULL,
  provider_fund_account_id text NULL,
  status text NOT NULL DEFAULT 'pending',
  error_code text NULL,
  error_detail text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  bound_at timestamptz NULL,
  reconciliation_required_at timestamptz NULL,
  resolved_at timestamptz NULL,
  resolved_by text NULL,
  resolution_evidence text NULL,
  CONSTRAINT merchant_payout_razorpayx_fund_account_reservations_provider_check
    CHECK (provider = 'razorpayx'),
  CONSTRAINT merchant_payout_razorpayx_fund_account_reservations_status_check
    CHECK (status IN ('pending', 'bound', 'failed', 'reconciliation_required')),
  CONSTRAINT mpx_fund_account_reservations_destination_version_check
    CHECK (destination_version >= 1),
  CONSTRAINT mpx_fund_account_reservations_destination_fingerprint_key_version_check
    CHECK (destination_fingerprint_key_version >= 1),
  CONSTRAINT mpx_fund_account_reservations_destination_encryption_key_version_check
    CHECK (destination_encryption_key_version >= 1),
  CONSTRAINT merchant_payout_razorpayx_fund_account_reservations_mode_consistency_check
    CHECK (
      (account_type = 'bank_account' AND bank_payout_mode IN ('IMPS', 'NEFT', 'RTGS'))
      OR (account_type = 'vpa' AND bank_payout_mode IS NULL)
    ),
  CONSTRAINT mpx_fund_account_reservations_payout_account_restaurant_fk
    FOREIGN KEY (restaurant_id, payout_account_id)
    REFERENCES public.merchant_payout_accounts (restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT mpx_fund_account_reservations_contact_restaurant_fk
    FOREIGN KEY (restaurant_id, contact_row_id)
    REFERENCES public.merchant_payout_razorpayx_contacts (restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_account_reservations_local_request_unique
  ON public.merchant_payout_razorpayx_fund_account_reservations (provider, local_request_id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_account_reservations_active_unique
  ON public.merchant_payout_razorpayx_fund_account_reservations (provider, restaurant_id, payout_account_id)
  WHERE status IN ('pending', 'reconciliation_required');

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_account_reservations_restaurant_status_idx
  ON public.merchant_payout_razorpayx_fund_account_reservations (restaurant_id, provider, status);

-- =====================================================================
-- 7. marketplace_payout_instructions: immutable beneficiary snapshot linkage
-- =====================================================================

ALTER TABLE public.marketplace_payout_instructions
  ADD COLUMN IF NOT EXISTS contact_row_id integer NULL,
  ADD COLUMN IF NOT EXISTS fund_account_row_id integer NULL,
  ADD COLUMN IF NOT EXISTS destination_fingerprint_key_version integer NULL,
  ADD COLUMN IF NOT EXISTS destination_encryption_key_version integer NULL,
  ADD COLUMN IF NOT EXISTS payout_account_reference text NULL,
  ADD COLUMN IF NOT EXISTS destination_version integer NULL,
  ADD COLUMN IF NOT EXISTS destination_fingerprint text NULL,
  ADD COLUMN IF NOT EXISTS provider_contact_id text NULL,
  ADD COLUMN IF NOT EXISTS provider_fund_account_id text NULL,
  ADD COLUMN IF NOT EXISTS provider_account_type text NULL,
  ADD COLUMN IF NOT EXISTS payout_mode text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'marketplace_payout_instructions_destination_fingerprint_key_version_check'
  ) THEN
    ALTER TABLE public.marketplace_payout_instructions
      ADD CONSTRAINT marketplace_payout_instructions_destination_fingerprint_key_version_check
      CHECK (destination_fingerprint_key_version IS NULL OR destination_fingerprint_key_version >= 1);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'marketplace_payout_instructions_destination_encryption_key_version_check'
  ) THEN
    ALTER TABLE public.marketplace_payout_instructions
      ADD CONSTRAINT marketplace_payout_instructions_destination_encryption_key_version_check
      CHECK (destination_encryption_key_version IS NULL OR destination_encryption_key_version >= 1);
  END IF;
END $$;

-- All-or-none beneficiary linkage: either all NULL (legacy) or all NOT NULL (new beneficiary path)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'marketplace_payout_instructions_beneficiary_linkage_all_or_none_check'
  ) THEN
    ALTER TABLE public.marketplace_payout_instructions
      ADD CONSTRAINT marketplace_payout_instructions_beneficiary_linkage_all_or_none_check
      CHECK (
        (contact_row_id IS NULL AND fund_account_row_id IS NULL AND
         payout_account_reference IS NULL AND destination_version IS NULL AND
         destination_fingerprint IS NULL AND destination_fingerprint_key_version IS NULL AND
         destination_encryption_key_version IS NULL AND provider_contact_id IS NULL AND
         provider_fund_account_id IS NULL AND provider_account_type IS NULL AND payout_mode IS NULL)
        OR
        (contact_row_id IS NOT NULL AND fund_account_row_id IS NOT NULL AND
         payout_account_reference IS NOT NULL AND destination_version IS NOT NULL AND
         destination_fingerprint IS NOT NULL AND destination_fingerprint_key_version IS NOT NULL AND
         destination_encryption_key_version IS NOT NULL AND provider_contact_id IS NOT NULL AND
         provider_fund_account_id IS NOT NULL AND provider_account_type IS NOT NULL AND payout_mode IS NOT NULL)
      );
  END IF;
END $$;

-- Full unique key for FK targeting: (restaurant_id, id) on instructions
CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_instructions_restaurant_id_id_unique
  ON public.marketplace_payout_instructions (restaurant_id, id);

-- Composite FK: instruction(restaurant_id, fund_account_row_id, contact_row_id) -> fund_accounts(restaurant_id, id, contact_row_id)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mpx_instructions_fund_account_contact_fk'
      AND conrelid = 'public.marketplace_payout_instructions'::regclass
  ) THEN
    ALTER TABLE public.marketplace_payout_instructions
      ADD CONSTRAINT mpx_instructions_fund_account_contact_fk
      FOREIGN KEY (restaurant_id, fund_account_row_id, contact_row_id)
      REFERENCES public.merchant_payout_razorpayx_fund_accounts (restaurant_id, id, contact_row_id)
      ON DELETE RESTRICT;
  END IF;
END $$;

-- Same-restaurant contact validation FK
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mpx_instructions_contact_restaurant_fk'
      AND conrelid = 'public.marketplace_payout_instructions'::regclass
  ) THEN
    ALTER TABLE public.marketplace_payout_instructions
      ADD CONSTRAINT mpx_instructions_contact_restaurant_fk
      FOREIGN KEY (restaurant_id, contact_row_id)
      REFERENCES public.merchant_payout_razorpayx_contacts (restaurant_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

-- =====================================================================
-- 7. Trigger functions and triggers
-- =====================================================================

CREATE OR REPLACE FUNCTION validate_immutable_contact()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id THEN
    RAISE EXCEPTION 'restaurant_id is immutable';
  END IF;
  IF NEW.payout_account_id IS DISTINCT FROM OLD.payout_account_id THEN
    RAISE EXCEPTION 'payout_account_id is immutable';
  END IF;
  IF NEW.provider IS DISTINCT FROM OLD.provider THEN
    RAISE EXCEPTION 'provider is immutable';
  END IF;
  IF NEW.local_request_id IS DISTINCT FROM OLD.local_request_id THEN
    RAISE EXCEPTION 'local_request_id is immutable';
  END IF;
  IF NEW.contact_reference_id IS DISTINCT FROM OLD.contact_reference_id THEN
    RAISE EXCEPTION 'contact_reference_id is immutable';
  END IF;
  IF NEW.contact_identity_hash IS DISTINCT FROM OLD.contact_identity_hash THEN
    RAISE EXCEPTION 'contact_identity_hash is immutable';
  END IF;
  IF NEW.contact_identity_hash_key_version IS DISTINCT FROM OLD.contact_identity_hash_key_version THEN
    RAISE EXCEPTION 'contact_identity_hash_key_version is immutable';
  END IF;

  IF OLD.contact_id IS NULL AND NEW.contact_id IS NOT NULL THEN
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'contact_id binding is only permitted from pending status';
    END IF;
    IF NEW.status <> 'current' THEN
      RAISE EXCEPTION 'contact_id binding requires simultaneous transition to current status';
    END IF;
  ELSIF OLD.contact_id IS NOT NULL THEN
    IF NEW.contact_id IS DISTINCT FROM OLD.contact_id THEN
      RAISE EXCEPTION 'contact_id is immutable after initial binding';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trigger_validate_immutable_contact
  BEFORE UPDATE ON public.merchant_payout_razorpayx_contacts
  FOR EACH ROW EXECUTE FUNCTION validate_immutable_contact();

CREATE OR REPLACE FUNCTION validate_immutable_fund_account()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.provider_binding_status = 'unbound' AND NEW.provider_binding_status = 'bound' THEN
    IF NEW.provider_contact_id IS NULL THEN
      RAISE EXCEPTION 'provider_contact_id is required for initial binding';
    END IF;
    IF NEW.fund_account_id IS NULL THEN
      RAISE EXCEPTION 'fund_account_id is required for initial binding';
    END IF;
    IF NEW.selection_status IS DISTINCT FROM OLD.selection_status THEN
      RAISE EXCEPTION 'selection_status may not change during initial binding';
    END IF;
    IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id THEN
      RAISE EXCEPTION 'restaurant_id may not change during initial binding';
    END IF;
    IF NEW.payout_account_id IS DISTINCT FROM OLD.payout_account_id THEN
      RAISE EXCEPTION 'payout_account_id may not change during initial binding';
    END IF;
    IF NEW.contact_row_id IS DISTINCT FROM OLD.contact_row_id THEN
      RAISE EXCEPTION 'contact_row_id may not change during initial binding';
    END IF;
    IF NEW.provider IS DISTINCT FROM OLD.provider THEN
      RAISE EXCEPTION 'provider may not change during initial binding';
    END IF;
    IF NEW.local_request_id IS DISTINCT FROM OLD.local_request_id THEN
      RAISE EXCEPTION 'local_request_id may not change during initial binding';
    END IF;
    IF NEW.payout_account_reference IS DISTINCT FROM OLD.payout_account_reference THEN
      RAISE EXCEPTION 'payout_account_reference may not change during initial binding';
    END IF;
    IF NEW.destination_version IS DISTINCT FROM OLD.destination_version THEN
      RAISE EXCEPTION 'destination_version may not change during initial binding';
    END IF;
    IF NEW.destination_fingerprint IS DISTINCT FROM OLD.destination_fingerprint THEN
      RAISE EXCEPTION 'destination_fingerprint may not change during initial binding';
    END IF;
    IF NEW.destination_fingerprint_key_version IS DISTINCT FROM OLD.destination_fingerprint_key_version THEN
      RAISE EXCEPTION 'destination_fingerprint_key_version may not change during initial binding';
    END IF;
    IF NEW.account_type IS DISTINCT FROM OLD.account_type THEN
      RAISE EXCEPTION 'account_type may not change during initial binding';
    END IF;
    IF NEW.bank_payout_mode IS DISTINCT FROM OLD.bank_payout_mode THEN
      RAISE EXCEPTION 'bank_payout_mode may not change during initial binding';
    END IF;
    IF NEW.encrypted_destination IS DISTINCT FROM OLD.encrypted_destination THEN
      RAISE EXCEPTION 'encrypted_destination may not change during initial binding';
    END IF;
    IF NEW.destination_encryption_key_version IS DISTINCT FROM OLD.destination_encryption_key_version THEN
      RAISE EXCEPTION 'destination_encryption_key_version may not change during initial binding';
    END IF;
  ELSIF OLD.provider_binding_status = 'bound' OR OLD.selection_status = 'replaced' THEN
    IF NEW.provider_contact_id IS DISTINCT FROM OLD.provider_contact_id THEN
      RAISE EXCEPTION 'provider_contact_id is immutable after binding';
    END IF;
    IF NEW.fund_account_id IS DISTINCT FROM OLD.fund_account_id THEN
      RAISE EXCEPTION 'fund_account_id is immutable after binding';
    END IF;
    IF NEW.restaurant_id IS DISTINCT FROM OLD.restaurant_id THEN
      RAISE EXCEPTION 'restaurant_id is immutable after binding';
    END IF;
    IF NEW.payout_account_id IS DISTINCT FROM OLD.payout_account_id THEN
      RAISE EXCEPTION 'payout_account_id is immutable after binding';
    END IF;
    IF NEW.contact_row_id IS DISTINCT FROM OLD.contact_row_id THEN
      RAISE EXCEPTION 'contact_row_id is immutable after binding';
    END IF;
    IF NEW.provider IS DISTINCT FROM OLD.provider THEN
      RAISE EXCEPTION 'provider is immutable after binding';
    END IF;
    IF NEW.local_request_id IS DISTINCT FROM OLD.local_request_id THEN
      RAISE EXCEPTION 'local_request_id is immutable after binding';
    END IF;
    IF NEW.payout_account_reference IS DISTINCT FROM OLD.payout_account_reference THEN
      RAISE EXCEPTION 'payout_account_reference is immutable after binding';
    END IF;
    IF NEW.destination_version IS DISTINCT FROM OLD.destination_version THEN
      RAISE EXCEPTION 'destination_version is immutable after binding';
    END IF;
    IF NEW.destination_fingerprint IS DISTINCT FROM OLD.destination_fingerprint THEN
      RAISE EXCEPTION 'destination_fingerprint is immutable after binding';
    END IF;
    IF NEW.destination_fingerprint_key_version IS DISTINCT FROM OLD.destination_fingerprint_key_version THEN
      RAISE EXCEPTION 'destination_fingerprint_key_version is immutable after binding';
    END IF;
    IF NEW.account_type IS DISTINCT FROM OLD.account_type THEN
      RAISE EXCEPTION 'account_type is immutable after binding';
    END IF;
    IF NEW.bank_payout_mode IS DISTINCT FROM OLD.bank_payout_mode THEN
      RAISE EXCEPTION 'bank_payout_mode is immutable after binding';
    END IF;
    IF NEW.encrypted_destination IS DISTINCT FROM OLD.encrypted_destination THEN
      RAISE EXCEPTION 'encrypted_destination is immutable after binding';
    END IF;
    IF NEW.destination_encryption_key_version IS DISTINCT FROM OLD.destination_encryption_key_version THEN
      RAISE EXCEPTION 'destination_encryption_key_version is immutable after binding';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trigger_validate_immutable_fund_account
  BEFORE UPDATE ON public.merchant_payout_razorpayx_fund_accounts
  FOR EACH ROW EXECUTE FUNCTION validate_immutable_fund_account();

CREATE OR REPLACE FUNCTION validate_payout_instruction_snapshot()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  fa_record record;
BEGIN
  IF NEW.fund_account_row_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT *
  INTO fa_record
  FROM public.merchant_payout_razorpayx_fund_accounts
  WHERE id = NEW.fund_account_row_id
    AND restaurant_id = NEW.restaurant_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Fund-account row % does not exist for restaurant %', NEW.fund_account_row_id, NEW.restaurant_id;
  END IF;

  IF fa_record.provider_binding_status <> 'bound' THEN
    RAISE EXCEPTION 'Fund-account % is not bound', NEW.fund_account_row_id;
  END IF;
  IF fa_record.fund_account_id IS NULL THEN
    RAISE EXCEPTION 'Fund-account % has no provider fund account id', NEW.fund_account_row_id;
  END IF;

  IF (TG_OP = 'INSERT' OR OLD.fund_account_row_id IS NULL)
     AND fa_record.selection_status <> 'current' THEN
    RAISE EXCEPTION 'Fund-account % is not current; cannot link new instruction', NEW.fund_account_row_id;
  END IF;

  IF NEW.contact_row_id IS DISTINCT FROM fa_record.contact_row_id THEN
    RAISE EXCEPTION 'contact_row_id mismatch: instruction % vs fund-account %', NEW.contact_row_id, fa_record.contact_row_id;
  END IF;
  IF NEW.provider_contact_id IS DISTINCT FROM fa_record.provider_contact_id THEN
    RAISE EXCEPTION 'provider_contact_id mismatch';
  END IF;
  IF NEW.provider_fund_account_id IS DISTINCT FROM fa_record.fund_account_id THEN
    RAISE EXCEPTION 'provider_fund_account_id mismatch';
  END IF;
  IF NEW.provider_account_type IS DISTINCT FROM fa_record.account_type THEN
    RAISE EXCEPTION 'provider_account_type mismatch';
  END IF;
  IF NEW.payout_account_reference IS DISTINCT FROM fa_record.payout_account_reference THEN
    RAISE EXCEPTION 'payout_account_reference mismatch';
  END IF;
  IF NEW.destination_version IS DISTINCT FROM fa_record.destination_version THEN
    RAISE EXCEPTION 'destination_version mismatch';
  END IF;
  IF NEW.destination_fingerprint IS DISTINCT FROM fa_record.destination_fingerprint THEN
    RAISE EXCEPTION 'destination_fingerprint mismatch';
  END IF;
  IF NEW.destination_fingerprint_key_version IS DISTINCT FROM fa_record.destination_fingerprint_key_version THEN
    RAISE EXCEPTION 'destination_fingerprint_key_version mismatch';
  END IF;
  IF NEW.destination_encryption_key_version IS DISTINCT FROM fa_record.destination_encryption_key_version THEN
    RAISE EXCEPTION 'destination_encryption_key_version mismatch';
  END IF;
  IF NEW.payout_mode IS DISTINCT FROM
     CASE WHEN fa_record.account_type = 'vpa' THEN 'UPI' ELSE fa_record.bank_payout_mode END THEN
    RAISE EXCEPTION 'payout_mode mismatch';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trigger_validate_payout_instruction_snapshot
  BEFORE INSERT OR UPDATE ON public.marketplace_payout_instructions
  FOR EACH ROW EXECUTE FUNCTION validate_payout_instruction_snapshot();

CREATE OR REPLACE FUNCTION validate_immutable_instruction()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.fund_account_row_id IS NOT NULL
     AND NEW.fund_account_row_id IS NULL THEN
    RAISE EXCEPTION 'beneficiary snapshot cannot be removed after binding';
  END IF;
  IF NEW.fund_account_row_id IS NOT NULL AND OLD.fund_account_row_id IS NOT NULL THEN
    IF NEW.contact_row_id IS DISTINCT FROM OLD.contact_row_id THEN
      RAISE EXCEPTION 'contact_row_id is immutable after instruction creation';
    END IF;
    IF NEW.fund_account_row_id IS DISTINCT FROM OLD.fund_account_row_id THEN
      RAISE EXCEPTION 'fund_account_row_id is immutable after instruction creation';
    END IF;
    IF NEW.payout_account_reference IS DISTINCT FROM OLD.payout_account_reference THEN
      RAISE EXCEPTION 'payout_account_reference is immutable after instruction creation';
    END IF;
    IF NEW.destination_version IS DISTINCT FROM OLD.destination_version THEN
      RAISE EXCEPTION 'destination_version is immutable after instruction creation';
    END IF;
    IF NEW.destination_fingerprint IS DISTINCT FROM OLD.destination_fingerprint THEN
      RAISE EXCEPTION 'destination_fingerprint is immutable after instruction creation';
    END IF;
    IF NEW.provider_contact_id IS DISTINCT FROM OLD.provider_contact_id THEN
      RAISE EXCEPTION 'provider_contact_id is immutable after instruction creation';
    END IF;
    IF NEW.provider_fund_account_id IS DISTINCT FROM OLD.provider_fund_account_id THEN
      RAISE EXCEPTION 'provider_fund_account_id is immutable after instruction creation';
    END IF;
    IF NEW.provider_account_type IS DISTINCT FROM OLD.provider_account_type THEN
      RAISE EXCEPTION 'provider_account_type is immutable after instruction creation';
    END IF;
    IF NEW.payout_mode IS DISTINCT FROM OLD.payout_mode THEN
      RAISE EXCEPTION 'payout_mode is immutable after instruction creation';
    END IF;
    IF NEW.destination_fingerprint_key_version IS DISTINCT FROM OLD.destination_fingerprint_key_version THEN
      RAISE EXCEPTION 'destination_fingerprint_key_version is immutable after instruction creation';
    END IF;
    IF NEW.destination_encryption_key_version IS DISTINCT FROM OLD.destination_encryption_key_version THEN
      RAISE EXCEPTION 'destination_encryption_key_version is immutable after instruction creation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trigger_validate_immutable_instruction
  BEFORE UPDATE ON public.marketplace_payout_instructions
  FOR EACH ROW EXECUTE FUNCTION validate_immutable_instruction();

CREATE OR REPLACE FUNCTION reject_contact_audit_row_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'merchant_payout_razorpayx_contact_audit is append-only: UPDATE and DELETE are not permitted';
END;
$$;

CREATE TRIGGER trigger_reject_contact_audit_update
  BEFORE UPDATE ON public.merchant_payout_razorpayx_contact_audit
  FOR EACH ROW EXECUTE FUNCTION reject_contact_audit_row_mutation();

CREATE TRIGGER trigger_reject_contact_audit_delete
  BEFORE DELETE ON public.merchant_payout_razorpayx_contact_audit
  FOR EACH ROW EXECUTE FUNCTION reject_contact_audit_row_mutation();

CREATE OR REPLACE FUNCTION reject_contact_audit_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'merchant_payout_razorpayx_contact_audit is append-only: TRUNCATE is not permitted';
END;
$$;

CREATE TRIGGER trigger_reject_contact_audit_truncate
  BEFORE TRUNCATE ON public.merchant_payout_razorpayx_contact_audit
  FOR EACH STATEMENT EXECUTE FUNCTION reject_contact_audit_truncate();
