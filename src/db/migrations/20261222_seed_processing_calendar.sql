-- Processing calendar: seed 366 processing days (today + 365 days) for IN/upi_imps.
-- getCompleteProcessingCalendar requires every date in the requested range to be
-- classified; without rows it throws and blocks schedule approvals.
INSERT INTO public.settlement_calendar (calendar_date, region, processing_rail, is_processing_day, calendar_version, source)
SELECT
  d::date,
  'IN',
  'upi_imps',
  true,
  1,
  'seed'
FROM generate_series(
  (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp),
  (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date + interval '365 days'),
  interval '1 day'
) AS d
ON CONFLICT (calendar_date, region, processing_rail) DO NOTHING;
