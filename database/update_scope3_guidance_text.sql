-- ============================================================================
-- Update Scope 3 disclosure guidance_text (B3).
-- ============================================================================
-- Scope: single UPDATE, single row, single column.
--   framework = 'VSME'
--   vsme_datapoint_id = 'GrossScope3GreenhouseGasEmissions'
--   column: guidance_text only
--
-- No other columns touched. No schema changes. No RPC changes.
-- No config_jsonb / answer_state_policy changes.
--
-- Pre-flight asserts exactly one matching disclosure_question row exists
-- before updating.
-- ============================================================================

BEGIN;

DO $preflight$
DECLARE
  v_count INT;
BEGIN
  SELECT COUNT(*) INTO v_count
  FROM disclosure_question
  WHERE framework = 'VSME'
    AND vsme_datapoint_id = 'GrossScope3GreenhouseGasEmissions';

  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: expected exactly 1 disclosure_question row for framework=VSME, vsme_datapoint_id=GrossScope3GreenhouseGasEmissions, found %', v_count;
  END IF;
END;
$preflight$;

UPDATE disclosure_question
SET guidance_text = 'Enter your total Scope 3 GHG emissions for the reporting year, if applicable to your undertaking. Otherwise, mark this disclosure as Not applicable.'
WHERE framework = 'VSME'
  AND vsme_datapoint_id = 'GrossScope3GreenhouseGasEmissions';

COMMIT;

-- ============================================================================
-- Verification (read-only; run manually after applying)
-- ============================================================================
SELECT
  vsme_datapoint_id, framework, section_code, code, question_text, guidance_text,
  example_answer, answer_type, data_type, order_index, unit, vsme_level, config_jsonb
FROM disclosure_question
WHERE framework = 'VSME'
  AND vsme_datapoint_id = 'GrossScope3GreenhouseGasEmissions';
-- Expect 1 row, guidance_text = 'Enter your total Scope 3 GHG emissions for the
-- reporting year, if applicable to your undertaking. Otherwise, mark this
-- disclosure as Not applicable.'; all other columns unchanged from before.
