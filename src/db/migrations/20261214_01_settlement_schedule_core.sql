-- Settlement schedules: one active schedule per restaurant, versioned.
-- Additive migration: creates new tables only, no existing table changes.
CREATE TABLE IF NOT EXISTS public.settlement_schedules (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL UNIQUE
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  cycle text NOT NULL CHECK (cycle IN ('DAILY', 'T1', 'T2', 'WEEKLY')),
  weekly_day text NOT NULL DEFAULT 'FRIDAY' CHECK (weekly_day IN ('MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY','SUNDAY')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'superseded')),
  version integer NOT NULL DEFAULT 1,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  cutoff_policy_id integer,
  approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS settlement_schedules_restaurant_idx
  ON public.settlement_schedules (restaurant_id);

-- Schedule change requests from restaurants.
CREATE TABLE IF NOT EXISTS public.settlement_schedule_requests (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  current_schedule_id integer
    REFERENCES public.settlement_schedules(id),
  requested_cycle text NOT NULL CHECK (requested_cycle IN ('DAILY', 'T1', 'T2', 'WEEKLY')),
  requested_weekly_day text,
  requested_effective_at timestamptz,
  requested_by text NOT NULL,
  reason text,
  idempotency_key text NOT NULL UNIQUE,
  decision text CHECK (decision IN ('APPROVED', 'REJECTED', 'PENDING')),
  decision_reason text,
  eligibility_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  policy_version text,
  reviewed_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS settlement_schedule_requests_restaurant_idx
  ON public.settlement_schedule_requests (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS settlement_schedule_requests_decision_idx
  ON public.settlement_schedule_requests (decision, created_at);

-- Append-only schedule event history. Never updated, only inserted.
CREATE TABLE IF NOT EXISTS public.settlement_schedule_events (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  schedule_id integer
    REFERENCES public.settlement_schedules(id),
  event_type text NOT NULL,
  previous_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS settlement_schedule_events_restaurant_idx
  ON public.settlement_schedule_events (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS settlement_schedule_events_schedule_idx
  ON public.settlement_schedule_events (schedule_id, created_at);
