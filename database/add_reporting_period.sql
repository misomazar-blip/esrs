-- ============================================================================
-- Add reporting_period_start / reporting_period_end to report table
-- ============================================================================
-- These DATE columns store the exact boundaries of the reporting period.
-- reporting_year remains the canonical integer year (derived from end date).
-- ============================================================================

ALTER TABLE public.report
  ADD COLUMN IF NOT EXISTS reporting_period_start DATE,
  ADD COLUMN IF NOT EXISTS reporting_period_end   DATE;

COMMENT ON COLUMN public.report.reporting_period_start IS
  'First day of the reporting period (e.g. 2025-01-01). Defaults client-side to reporting_year-01-01 when null.';

COMMENT ON COLUMN public.report.reporting_period_end IS
  'Last day of the reporting period (e.g. 2025-12-31). Displayed year is derived from this value. Synced to reporting_year on save.';
