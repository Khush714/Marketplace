-- Each merchant payout batch must have at most one payout instruction.
-- Fail closed if historical duplicates exist; never delete financial records.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.marketplace_payout_instructions
    WHERE batch_id IS NOT NULL
    GROUP BY batch_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot create marketplace_payout_instructions_batch_unique: duplicate non-null batch_id values require manual financial review';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS marketplace_payout_instructions_batch_unique
  ON public.marketplace_payout_instructions (batch_id)
  WHERE batch_id IS NOT NULL;
