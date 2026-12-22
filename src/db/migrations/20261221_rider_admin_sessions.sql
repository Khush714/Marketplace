-- Additive Rider admin sessions for the signed Ops bridge. No existing rows are changed.
BEGIN;

CREATE TABLE IF NOT EXISTS public.rider_admin_sessions (
  id serial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  csrf_hash text NOT NULL,
  rider_admin_id uuid NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rider_admin_sessions_token_hash_idx
  ON public.rider_admin_sessions(token_hash);

CREATE INDEX IF NOT EXISTS rider_admin_sessions_expires_at_idx
  ON public.rider_admin_sessions(expires_at);

CREATE INDEX IF NOT EXISTS rider_admin_sessions_rider_admin_id_idx
  ON public.rider_admin_sessions(rider_admin_id);

COMMIT;
