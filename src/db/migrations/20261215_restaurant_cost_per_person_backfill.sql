-- Backfill average cost for one person from menu item prices
-- Computed as the average price of available, non-archived dishes per kitchen,
-- rounded to the nearest rupee so it reads as a clean "₹X per person".
UPDATE restaurants r
SET average_cost_for_one_cents = sub.avg_cost_cents
FROM (
  SELECT
    restaurant_id,
    round(avg(price_cents)::numeric, -2)::int AS avg_cost_cents
  FROM menu_items
  WHERE available = true
    AND archived = false
  GROUP BY restaurant_id
) sub
WHERE r.id = sub.restaurant_id;
