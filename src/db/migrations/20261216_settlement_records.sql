-- Settlement records: immutable, order-level settlement calculations.
-- One row per order per calculation version. Integer paise throughout.
-- Additive only: creates a new table, no existing table changes.
CREATE TABLE IF NOT EXISTS public.settlement_records (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  marketplace_order_id integer NOT NULL
    REFERENCES public.orders(id) ON DELETE CASCADE,
  external_id text NOT NULL,
  calculation_version integer NOT NULL DEFAULT 1,
  -- Gross food value (credit)
  gross_paise integer NOT NULL DEFAULT 0 CHECK (gross_paise >= 0),
  -- Discounts by funding responsibility
  restaurant_funded_discount_paise integer NOT NULL DEFAULT 0 CHECK (restaurant_funded_discount_paise >= 0),
  marketplace_funded_discount_paise integer NOT NULL DEFAULT 0 CHECK (marketplace_funded_discount_paise >= 0),
  -- Deductions
  commission_paise integer NOT NULL DEFAULT 0 CHECK (commission_paise >= 0),
  commission_gst_paise integer NOT NULL DEFAULT 0 CHECK (commission_gst_paise >= 0),
  refund_paise integer NOT NULL DEFAULT 0 CHECK (refund_paise >= 0),
  chargeback_paise integer NOT NULL DEFAULT 0 CHECK (chargeback_paise >= 0),
  -- Adjustment: positive = credit to restaurant, negative = debit
  adjustment_paise integer NOT NULL DEFAULT 0,
  -- Net payable final amount
  net_payable_paise integer NOT NULL CHECK (net_payable_paise >= 0),
  currency text NOT NULL DEFAULT 'INR',
  eligible boolean NOT NULL DEFAULT true,
  eligibility_reason text,
  captured_at timestamptz,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A restaurant+order+version combination may only have one eligible record.
CREATE UNIQUE INDEX IF NOT EXISTS settlement_records_restaurant_order_version_idx
  ON public.settlement_records (restaurant_id, marketplace_order_id, calculation_version)
  WHERE eligible = true;

CREATE INDEX IF NOT EXISTS settlement_records_restaurant_created_idx
  ON public.settlement_records (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS settlement_records_external_idx
  ON public.settlement_records (external_id);
CREATE INDEX IF NOT EXISTS settlement_records_eligible_idx
  ON public.settlement_records (restaurant_id, eligible, created_at);
