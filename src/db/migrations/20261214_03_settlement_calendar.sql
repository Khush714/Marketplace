-- Processing calendar: business days and holidays per region/rail.
-- Versioned so later holiday changes do not rewrite already scheduled batches.
CREATE TABLE IF NOT EXISTS public.settlement_calendar (
  calendar_date date NOT NULL,
  region text NOT NULL DEFAULT 'IN',
  processing_rail text NOT NULL DEFAULT 'upi_imps',
  is_processing_day boolean NOT NULL DEFAULT true,
  holiday_name text,
  calendar_version integer NOT NULL DEFAULT 1,
  source text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (calendar_date, region, processing_rail)
);

CREATE INDEX IF NOT EXISTS settlement_calendar_date_idx
  ON public.settlement_calendar (calendar_date, is_processing_day);
