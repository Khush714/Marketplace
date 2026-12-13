-- Immutable financial audit events across all financial mutations.
CREATE TABLE IF NOT EXISTS public.financial_audit_events (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL
    REFERENCES public.restaurants(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  previous_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text NOT NULL,
  reason text,
  source_system text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS financial_audit_events_restaurant_idx
  ON public.financial_audit_events (restaurant_id, created_at);
CREATE INDEX IF NOT EXISTS financial_audit_events_entity_idx
  ON public.financial_audit_events (entity_type, entity_id, created_at);
