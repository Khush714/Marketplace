-- Eligibility evaluations: reproducible record of every eligibility check.
CREATE TABLE IF NOT EXISTS public.settlement_eligibility_evaluations (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  requested_cycle text NOT NULL,
  eligibility_status text NOT NULL CHECK (eligibility_status IN ('eligible', 'eligible_with_limits', 'pending_review', 'suspended', 'not_eligible')),
  reason_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
  policy_version text NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  next_review_at timestamptz,
  source_references jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS settlement_eligibility_evaluations_restaurant_idx
  ON public.settlement_eligibility_evaluations (restaurant_id, evaluated_at);

-- Versioned eligibility policies per cycle.
CREATE TABLE IF NOT EXISTS public.settlement_policies (
  id serial PRIMARY KEY,
  cycle text NOT NULL UNIQUE CHECK (cycle IN ('DAILY', 'T1', 'T2', 'WEEKLY')),
  cutoff_time text NOT NULL, -- HH:MM in Asia/Kolkata
  eligibility_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  minimum_amount_paise integer NOT NULL DEFAULT 0,
  maximum_amount_paise integer,
  active boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seed default policies. Idempotent: existing rows are preserved.
INSERT INTO public.settlement_policies (cycle, cutoff_time, eligibility_rules, minimum_amount_paise, maximum_amount_paise, active, version)
VALUES
  ('DAILY', '18:00', '{"minAccountAgeDays": 30, "maxRefundRateBps": 1000}', 0, NULL, true, 1),
  ('T1', '18:00', '{"minAccountAgeDays": 7, "maxRefundRateBps": 2000}', 0, NULL, true, 1),
  ('T2', '18:00', '{"minAccountAgeDays": 1, "maxRefundRateBps": 5000}', 0, NULL, true, 1),
  ('WEEKLY', '18:00', '{"minAccountAgeDays": 1, "maxRefundRateBps": 10000}', 0, NULL, true, 1)
ON CONFLICT (cycle) DO NOTHING;
