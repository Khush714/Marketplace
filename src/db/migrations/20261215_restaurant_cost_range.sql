-- Replace average_cost_for_one_cents with a cost-per-person range band
-- low/high are computed from the average dish price (not min/max) so customers
-- see a band around the typical cost (e.g. ₹300–400 per person) instead of a
-- single odd-looking number (e.g. ₹219 or ₹489).
ALTER TABLE restaurants
  ADD COLUMN IF NOT EXISTS cost_per_person_low_cents integer,
  ADD COLUMN IF NOT EXISTS cost_per_person_high_cents integer;

-- Backfill from menu prices: low/high are ±15% around the average item price,
-- each rounded to the nearest 50 rupees (5000 paise) for a clean band
-- (e.g. ₹300–400, not ₹337–489).
UPDATE restaurants r
SET
  cost_per_person_low_cents = sub.low_cents,
  cost_per_person_high_cents = sub.high_cents
FROM (
  SELECT
    restaurant_id,
    (round(((avg(price_cents) * 0.85)::numeric) / 5000) * 5000)::int AS low_cents,
    (round(((avg(price_cents) * 1.15)::numeric) / 5000) * 5000)::int AS high_cents
  FROM menu_items
  WHERE available = true
    AND archived = false
  GROUP BY restaurant_id
) sub
WHERE r.id = sub.restaurant_id;

-- Drop the old single-value column; the range replaces it.
ALTER TABLE restaurants
  DROP COLUMN IF EXISTS average_cost_for_one_cents;
