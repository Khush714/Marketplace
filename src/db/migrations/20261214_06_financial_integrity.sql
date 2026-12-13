-- Financial integrity constraints. Additive: only adds checks and indexes.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'merchant_payout_batches_non_negative'
      AND conrelid = 'public.merchant_payout_batches'::regclass
  ) THEN
    ALTER TABLE public.merchant_payout_batches
      ADD CONSTRAINT merchant_payout_batches_non_negative
      CHECK (gross_cents >= 0 AND commission_cents >= 0 AND refund_cents >= 0 AND net_cents >= 0);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'merchant_payout_batch_lines_non_negative'
      AND conrelid = 'public.merchant_payout_batch_lines'::regclass
  ) THEN
    ALTER TABLE public.merchant_payout_batch_lines
      ADD CONSTRAINT merchant_payout_batch_lines_non_negative
      CHECK (gross_cents >= 0 AND commission_cents >= 0 AND refund_cents >= 0 AND net_cents >= 0);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'marketplace_payout_instructions_positive_amount'
      AND conrelid = 'public.marketplace_payout_instructions'::regclass
  ) THEN
    ALTER TABLE public.marketplace_payout_instructions
      ADD CONSTRAINT marketplace_payout_instructions_positive_amount
      CHECK (amount_paise > 0);
  END IF;
END $$;

-- Fast lookup of a batch's allocations by reservation state.
CREATE INDEX IF NOT EXISTS merchant_payout_batch_lines_reserved_idx
  ON public.merchant_payout_batch_lines (batch_id, reserved_paise);