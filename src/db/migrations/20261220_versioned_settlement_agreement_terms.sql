-- Additive migration: immutable, versioned restaurant commercial terms.
-- This file is not executed against any database.

CREATE TABLE IF NOT EXISTS restaurant_agreement_terms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id integer NOT NULL
    REFERENCES restaurant_agreements(restaurant_id) ON DELETE RESTRICT,
  agreement_version integer NOT NULL CHECK (agreement_version > 0),
  commission_rate_bps integer NOT NULL DEFAULT 0
    CHECK (commission_rate_bps BETWEEN 0 AND 100000),
  commission_gst_rate_bps integer NOT NULL DEFAULT 1800
    CHECK (commission_gst_rate_bps BETWEEN 0 AND 100000),
  effective_from timestamptz NOT NULL,
  signed_at timestamptz NOT NULL,
  signed_pdf_url text,
  esign_reference text,
  terms_hash text NOT NULL CHECK (length(trim(terms_hash)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restaurant_agreement_terms_version_unique
    UNIQUE (restaurant_id, agreement_version),
  CONSTRAINT restaurant_agreement_terms_id_restaurant_unique
    UNIQUE (id, restaurant_id),
  CONSTRAINT restaurant_agreement_terms_signed_after_effective
    CHECK (signed_at >= effective_from)
);

CREATE INDEX IF NOT EXISTS restaurant_agreement_terms_effective_idx
  ON restaurant_agreement_terms (restaurant_id, effective_from DESC);

-- Nullable fields preserve historical settlement records unchanged.
ALTER TABLE settlement_records
  ADD COLUMN IF NOT EXISTS agreement_terms_id uuid,
  ADD COLUMN IF NOT EXISTS agreement_version integer,
  ADD COLUMN IF NOT EXISTS commission_rate_bps integer,
  ADD COLUMN IF NOT EXISTS commission_gst_rate_bps integer;

ALTER TABLE settlement_records
  DROP CONSTRAINT IF EXISTS settlement_records_agreement_terms_fk;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'settlement_records_agreement_terms_restaurant_fk'
  ) THEN
    ALTER TABLE settlement_records
      ADD CONSTRAINT settlement_records_agreement_terms_restaurant_fk
      FOREIGN KEY (agreement_terms_id, restaurant_id)
      REFERENCES restaurant_agreement_terms (id, restaurant_id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION prevent_signed_agreement_terms_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'Signed restaurant agreement terms are immutable; create a new version instead.';
END;
$$;

DROP TRIGGER IF EXISTS restaurant_agreement_terms_immutable
  ON restaurant_agreement_terms;

CREATE TRIGGER restaurant_agreement_terms_immutable
  BEFORE UPDATE OR DELETE ON restaurant_agreement_terms
  FOR EACH ROW
  EXECUTE FUNCTION prevent_signed_agreement_terms_mutation();
