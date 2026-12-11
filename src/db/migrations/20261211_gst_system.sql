-- GST System Implementation
-- Adds GST fields to restaurants, orders, and merchant payout batch lines
-- Enables GST-compliant tax invoices and TCS (u/s 52) for e-commerce operator

-- 1. Restaurants: GST registration and configuration
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS gst_state_code text,
  ADD COLUMN IF NOT EXISTS gst_registered boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gst_rate_bps integer NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS gst_inclusive boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS hsn_sac_code text NOT NULL DEFAULT '996331';

-- Index for GSTIN lookups (admin/partner verification)
CREATE INDEX IF NOT EXISTS restaurants_gstin_idx ON restaurants(gstin) WHERE gstin IS NOT NULL;

-- 2. Orders: GST breakdown snapshot at order time
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS taxable_value_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cgst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sgst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS igst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_gst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gst_rate_bps integer NOT NULL DEFAULT 500,
  ADD COLUMN IF NOT EXISTS place_of_supply_state text,
  ADD COLUMN IF NOT EXISTS restaurant_gstin text,
  ADD COLUMN IF NOT EXISTS hsn_sac_code text NOT NULL DEFAULT '996331';

-- 3. Merchant Payout Batch Lines: TCS (Tax Collected at Source) u/s 52
-- 1% TCS on net taxable value paid to restaurant (0.5% CGST + 0.5% SGST intra-state, 1% IGST inter-state)
ALTER TABLE merchant_payout_batch_lines
  ADD COLUMN IF NOT EXISTS tcs_cgst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tcs_sgst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tcs_igst_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tcs_deducted_at timestamptz,
  ADD COLUMN IF NOT EXISTS tcs_certificate_id text; -- GSTR-8A reference

-- 4. Helper: derive gst_state_code from gstin on insert/update
-- GSTIN format: 2-char state code + 10-char PAN + 1-char entity + 1-char blank + 1-char check
-- Example: 24AAAAA0000A1Z5 -> state code "24" (Gujarat)
CREATE OR REPLACE FUNCTION derive_gst_state_code()
RETURNS trigger AS $$
BEGIN
  IF NEW.gstin IS NOT NULL AND NEW.gstin <> '' THEN
    NEW.gst_state_code := substring(NEW.gstin FROM 1 FOR 2);
  ELSE
    NEW.gst_state_code := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_derive_gst_state_code ON restaurants;
CREATE TRIGGER trigger_derive_gst_state_code
  BEFORE INSERT OR UPDATE ON restaurants
  FOR EACH ROW EXECUTE FUNCTION derive_gst_state_code();

-- Backfill gst_state_code for existing rows with gstin
UPDATE restaurants
SET gst_state_code = substring(gstin FROM 1 FOR 2)
WHERE gstin IS NOT NULL AND gstin <> '' AND gst_state_code IS NULL;