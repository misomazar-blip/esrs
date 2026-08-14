-- ============================================================================
-- Add missing B3 Scope 3 disclosure_question rows.
-- ============================================================================
-- Root cause (confirmed via live pg_get_functiondef introspection, not git):
--   get_vsme_questions_for_report_v2 has no activation-branch concept at all
--   (that mechanism only ever existed in unapplied git migration files). It
--   renders any disclosure_question row whose vsme_datapoint.kind = 'fact'
--   and section_code LIKE 'B%'. The 3 datapoints below already exist in
--   vsme_datapoint (confirmed live) but have NEVER had a matching
--   disclosure_question row created for them — so there was nothing to
--   activate; they simply don't exist as questions yet.
--
-- This migration only adds the missing disclosure_question rows:
--   GrossScope3GreenhouseGasEmissions        (order_index 53)
--   TotalGrossLocationBasedGHGEmissions      (order_index 54)
--   TotalGrossMarketBasedGHGEmissions        (order_index 55)
--
-- order_index 53-55 is a pre-existing gap between GrossScope1GreenhouseGas-
-- Emissions (52) and the existing Scope1+2 totals (56, 57) - it lines up
-- exactly with these 3 datapoints and requires no renumbering.
--
-- Conventions applied (per product decision):
--   - No explicit config_jsonb.answer_state_policy on any of the 3 rows.
--     Missing policy already means allow_na=true/allow_omit=true by
--     convention (see lib/vsme/answerStatePolicy.ts); B3-wide policy
--     classification is deferred to a later, separate change.
--   - answer_type = 'number' for all 3, including the two derived totals.
--     The existing Scope1+2 totals use answer_type='text' despite being
--     stored in value_numeric (confirmed via docs/04_answer_contract.md
--     "B3 Derived Storage Contract" - a documented storage/type mismatch
--     with no stated technical dependency, unlike the intensity datapoints
--     which have an explicit, separate justification). We are not
--     retrofitting the existing totals in this migration - only avoiding
--     carrying the same artifact into the 2 new rows.
--   - unit / allowed_units / unit_required on the 2 new totals mirror the
--     existing Scope1+2 totals exactly (unit=NULL, allowed_units=NULL,
--     unit_required=false) - no convention change requested for this.
--   - topic_id (NOT NULL, FK to topic) is copied from each row's nearest
--     existing sibling rather than hardcoded, so this migration does not
--     depend on knowing the live topic_id value in advance.
--
-- Idempotent: each INSERT is guarded by NOT EXISTS on vsme_datapoint_id,
-- safe to re-run. Pre-flight accepts either 0 (first run) or 3 (already
-- applied; re-run becomes a no-op) existing target rows; 1 or 2 indicates a
-- partial/inconsistent state and fails loudly instead of proceeding.
-- Pre-flight and all three inserts run inside a single transaction so the
-- catalog change is atomic.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- Pre-flight assertions
-- ----------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_count INT;
BEGIN
  -- Template siblings must exist exactly once each.
  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME' AND vsme_datapoint_id = 'GrossScope1GreenhouseGasEmissions';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: GrossScope1GreenhouseGasEmissions template not found exactly once (% rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME' AND vsme_datapoint_id = 'TotalGrossLocationBasedScope1AndScope2GHGEmissions';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: TotalGrossLocationBasedScope1AndScope2GHGEmissions template not found exactly once (% rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME' AND vsme_datapoint_id = 'TotalGrossMarketBasedScope1AndScope2GHGEmissions';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: TotalGrossMarketBasedScope1AndScope2GHGEmissions template not found exactly once (% rows)', v_count;
  END IF;

  -- Target datapoints must exist in vsme_datapoint (confirmed live already).
  SELECT COUNT(*) INTO v_count FROM vsme_datapoint
    WHERE id IN ('GrossScope3GreenhouseGasEmissions', 'TotalGrossLocationBasedGHGEmissions', 'TotalGrossMarketBasedGHGEmissions');
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'Pre-check FAILED: expected 3 vsme_datapoint rows for the Scope 3 target datapoints, found %', v_count;
  END IF;

  -- Target disclosure_question rows must be all-absent (first run) or
  -- all-present (idempotent re-run). Anything else is a partial/inconsistent
  -- state that must be investigated, not silently patched over.
  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME'
      AND vsme_datapoint_id IN ('GrossScope3GreenhouseGasEmissions', 'TotalGrossLocationBasedGHGEmissions', 'TotalGrossMarketBasedGHGEmissions');
  IF v_count NOT IN (0, 3) THEN
    RAISE EXCEPTION 'Pre-check FAILED: expected 0 (first run) or 3 (idempotent re-run) of the 3 target disclosure_question rows to exist, found % - partial/inconsistent state', v_count;
  END IF;
END;
$preflight$;

-- ----------------------------------------------------------------------------
-- 1) GrossScope3GreenhouseGasEmissions (order_index 53)
-- ----------------------------------------------------------------------------
INSERT INTO disclosure_question (
  topic_id, framework, section_code, vsme_datapoint_id, code,
  question_text, guidance_text, example_answer,
  answer_type, data_type, order_index, unit, vsme_level, config_jsonb
)
SELECT
  src.topic_id, 'VSME', 'B3', 'GrossScope3GreenhouseGasEmissions', 'GrossScope3GreenhouseGasEmissions',
  'What were your Scope 3 GHG emissions in the reporting year?',
  'If your undertaking reports Scope 3 GHG emissions, enter the total emissions for the reporting year. Otherwise, mark this disclosure as Not applicable.',
  'Example: 200',
  'number', 'narrative', 53, 'tCO2e', 'core',
  '{"kind":"fact","data_type":null,"allowed_units":["tCO2e"],"unit_required":true,"allowed_values":null}'::jsonb
FROM disclosure_question src
WHERE src.framework = 'VSME' AND src.vsme_datapoint_id = 'GrossScope1GreenhouseGasEmissions'
  AND NOT EXISTS (
    SELECT 1 FROM disclosure_question dq
    WHERE dq.framework = 'VSME' AND dq.vsme_datapoint_id = 'GrossScope3GreenhouseGasEmissions'
  );

-- ----------------------------------------------------------------------------
-- 2) TotalGrossLocationBasedGHGEmissions (order_index 54)
-- ----------------------------------------------------------------------------
INSERT INTO disclosure_question (
  topic_id, framework, section_code, vsme_datapoint_id, code,
  question_text, guidance_text, example_answer,
  answer_type, data_type, order_index, unit, vsme_level, config_jsonb
)
SELECT
  src.topic_id, 'VSME', 'B3', 'TotalGrossLocationBasedGHGEmissions', 'TotalGrossLocationBasedGHGEmissions',
  'What were your total Scope 1 + Scope 2 + Scope 3 GHG emissions (location-based) in the reporting year?',
  'This value is calculated automatically.',
  '365 tCO2e',
  'number', 'narrative', 54, NULL, 'core',
  '{"kind":"fact","data_type":null,"allowed_units":null,"unit_required":false,"allowed_values":null}'::jsonb
FROM disclosure_question src
WHERE src.framework = 'VSME' AND src.vsme_datapoint_id = 'TotalGrossLocationBasedScope1AndScope2GHGEmissions'
  AND NOT EXISTS (
    SELECT 1 FROM disclosure_question dq
    WHERE dq.framework = 'VSME' AND dq.vsme_datapoint_id = 'TotalGrossLocationBasedGHGEmissions'
  );

-- ----------------------------------------------------------------------------
-- 3) TotalGrossMarketBasedGHGEmissions (order_index 55)
-- ----------------------------------------------------------------------------
INSERT INTO disclosure_question (
  topic_id, framework, section_code, vsme_datapoint_id, code,
  question_text, guidance_text, example_answer,
  answer_type, data_type, order_index, unit, vsme_level, config_jsonb
)
SELECT
  src.topic_id, 'VSME', 'B3', 'TotalGrossMarketBasedGHGEmissions', 'TotalGrossMarketBasedGHGEmissions',
  'What were your total Scope 1 + Scope 2 + Scope 3 GHG emissions (market-based) in the reporting year?',
  'This value is calculated automatically.',
  '325 tCO2e',
  'number', 'narrative', 55, NULL, 'core',
  '{"kind":"fact","data_type":null,"allowed_units":null,"unit_required":false,"allowed_values":null}'::jsonb
FROM disclosure_question src
WHERE src.framework = 'VSME' AND src.vsme_datapoint_id = 'TotalGrossMarketBasedScope1AndScope2GHGEmissions'
  AND NOT EXISTS (
    SELECT 1 FROM disclosure_question dq
    WHERE dq.framework = 'VSME' AND dq.vsme_datapoint_id = 'TotalGrossMarketBasedGHGEmissions'
  );

COMMIT;

-- ============================================================================
-- Verification (read-only; run manually after applying)
-- ============================================================================
SELECT
  vsme_datapoint_id, code, question_text, guidance_text, example_answer,
  answer_type, data_type, order_index, unit, vsme_level, section_code, framework,
  config_jsonb, topic_id
FROM disclosure_question
WHERE framework = 'VSME'
  AND vsme_datapoint_id IN (
    'GrossScope3GreenhouseGasEmissions',
    'TotalGrossLocationBasedGHGEmissions',
    'TotalGrossMarketBasedGHGEmissions'
  )
ORDER BY order_index;
