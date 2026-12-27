-- Additive: RazorpayX reconciliation evidence ledger for beneficiary lifecycle
-- events. Records that evidence was attached to a specific contact or
-- fund-account reservation during reconciliation. Rows are append-only:
-- UPDATE, DELETE and TRUNCATE are rejected by database triggers.
-- No existing tables or rows are changed.

CREATE TABLE IF NOT EXISTS public.merchant_payout_razorpayx_reconciliation_evidence (
  id serial PRIMARY KEY,
  restaurant_id integer NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  contact_reservation_id integer NULL,
  fund_account_reservation_id integer NULL,
  event_type text NOT NULL,
  recorded_by text NOT NULL CHECK (length(trim(recorded_by)) > 0),
  evidence_note text NOT NULL CHECK (length(trim(evidence_note)) > 0),
  evidence_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT merchant_payout_razorpayx_reconciliation_evidence_exactly_one_reservation
    CHECK (
      (contact_reservation_id IS NOT NULL) <> (fund_account_reservation_id IS NOT NULL)
    ),
  CONSTRAINT merchant_payout_razorpayx_reconciliation_evidence_event_type
    CHECK (event_type = 'evidence_added'),
  CONSTRAINT merchant_payout_razorpayx_reconciliation_evidence_contact_reservation_fk
    FOREIGN KEY (restaurant_id, contact_reservation_id)
    REFERENCES public.merchant_payout_razorpayx_contact_reservations(restaurant_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT merchant_payout_razorpayx_reconciliation_evidence_fund_account_reservation_fk
    FOREIGN KEY (restaurant_id, fund_account_reservation_id)
    REFERENCES public.merchant_payout_razorpayx_fund_account_reservations(restaurant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_reconciliation_evidence_contact_reservation_idx
  ON public.merchant_payout_razorpayx_reconciliation_evidence (contact_reservation_id);

CREATE INDEX IF NOT EXISTS merchant_payout_razorpayx_reconciliation_evidence_fund_account_reservation_idx
  ON public.merchant_payout_razorpayx_reconciliation_evidence (fund_account_reservation_id);

CREATE UNIQUE INDEX IF NOT EXISTS merchant_payout_razorpayx_fund_account_reservations_restaurant_id_id_unique
  ON public.merchant_payout_razorpayx_fund_account_reservations(restaurant_id, id);

-- Append-only: UPDATE and DELETE are not permitted.
CREATE OR REPLACE FUNCTION reject_merchant_payout_razorpayx_reconciliation_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'merchant_payout_razorpayx_reconciliation_evidence is append-only: UPDATE and DELETE are not permitted';
END;
$$;

DROP TRIGGER IF EXISTS merchant_payout_razorpayx_reconciliation_evidence_append_only
  ON public.merchant_payout_razorpayx_reconciliation_evidence;

CREATE TRIGGER merchant_payout_razorpayx_reconciliation_evidence_append_only
  BEFORE UPDATE OR DELETE ON public.merchant_payout_razorpayx_reconciliation_evidence
  FOR EACH ROW
  EXECUTE FUNCTION reject_merchant_payout_razorpayx_reconciliation_evidence_mutation();

-- Append-only: TRUNCATE is not permitted.
CREATE OR REPLACE FUNCTION reject_merchant_payout_razorpayx_reconciliation_evidence_truncate()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'merchant_payout_razorpayx_reconciliation_evidence is append-only: TRUNCATE is not permitted';
END;
$$;

DROP TRIGGER IF EXISTS merchant_payout_razorpayx_reconciliation_evidence_truncate_append_only
  ON public.merchant_payout_razorpayx_reconciliation_evidence;

CREATE TRIGGER merchant_payout_razorpayx_reconciliation_evidence_truncate_append_only
  BEFORE TRUNCATE ON public.merchant_payout_razorpayx_reconciliation_evidence
  FOR EACH STATEMENT
  EXECUTE FUNCTION reject_merchant_payout_razorpayx_reconciliation_evidence_truncate();
