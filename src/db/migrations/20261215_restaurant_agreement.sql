-- Restaurant Partner Agreement: digital onboarding and eSign tracking
CREATE TABLE IF NOT EXISTS restaurant_agreements (
  id serial primary key,
  restaurant_id integer not null unique references restaurants(id) on delete cascade,
  status text not null default 'unsigned', -- unsigned, reviewed, signed, activated
  contracting_party text not null,
  pan text not null,
  aadhaar_mobile_last4 text,
  gstin text,
  fssai_license text,
  bank_account_number text,
  bank_ifsc text,
  signed_pdf_url text,
  esign_reference text,
  esign_provider text not null default 'stub',
  last_actor text,
  last_reason text,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  signed_at timestamp with time zone,
  activated_at timestamp with time zone
);
CREATE INDEX IF NOT EXISTS restaurant_agreements_restaurant_idx ON restaurant_agreements(restaurant_id);
CREATE INDEX IF NOT EXISTS restaurant_agreements_status_idx ON restaurant_agreements(status);

-- Append-only agreement execution audit trail
CREATE TABLE IF NOT EXISTS agreement_events (
  id serial primary key,
  agreement_id integer not null references restaurant_agreements(id) on delete cascade,
  event_type text not null,
  previous_status text,
  new_status text not null,
  actor text not null,
  provider_reference text,
  ip_address text,
  user_agent text,
  reason text,
  created_at timestamp with time zone not null default now()
);
CREATE INDEX IF NOT EXISTS agreement_events_agreement_idx ON agreement_events(agreement_id, created_at);
CREATE INDEX IF NOT EXISTS agreement_events_event_idx ON agreement_events(event_type, created_at);
