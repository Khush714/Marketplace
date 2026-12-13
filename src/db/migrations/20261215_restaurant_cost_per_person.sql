-- Add average cost for one person to restaurants
ALTER TABLE restaurants
  ADD COLUMN average_cost_for_one_cents integer;
