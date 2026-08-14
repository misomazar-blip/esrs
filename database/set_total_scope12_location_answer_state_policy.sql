-- ============================================================================
-- Set answer_state_policy on TotalGrossLocationBasedScope1AndScope2GHGEmissions.
-- ============================================================================
-- Rationale: both required inputs for this derived total (Scope 1 and Scope 2
-- location-based) already have allow_na=false (set by
-- finalize_b3_answer_state_policy.sql), so the derived location-based
-- Scope 1+2 total should not be manually markable N/A either.
--
-- Sets exactly:
--   TotalGrossLocationBasedScope1AndScope2GHGEmissions
--     allow_na = false
--     allow_omit = true
--
-- Explicitly NOT touched (kept on implicit default true/true):
--   TotalGrossMarketBasedScope1AndScope2GHGEmissions - Scope 2 market-based
--     remains optional/N/A-able, so its derived total stays N/A-able too.
--   Scope 1+2+3 totals (TotalGrossLocationBasedGHGEmissions /
--     TotalGrossMarketBasedGHGEmissions) - out of scope for this change.
--   Intensity datapoints - out of scope for this change.
--
-- Merges only allow_na/allow_omit into the existing config_jsonb.answer_state_policy
-- object (via jsonb_set with create_missing=true over a || merge of the current
-- answer_state_policy sub-object). All other existing answer_state_policy keys
-- and all other top-level config_jsonb keys are preserved untouched.
--
-- No frontend, RPC, schema, completion, or recompute changes.
-- Idempotent: re-running produces the same final config_jsonb state.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- Pre-flight assertion
-- ----------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_count INT;
BEGIN
  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME'
      AND section_code = 'B3'
      AND vsme_datapoint_id = 'TotalGrossLocationBasedScope1AndScope2GHGEmissions';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: TotalGrossLocationBasedScope1AndScope2GHGEmissions not found exactly once in B3 (% rows)', v_count;
  END IF;
END;
$preflight$;

-- ----------------------------------------------------------------------------
-- Update
-- ----------------------------------------------------------------------------
UPDATE disclosure_question q
SET config_jsonb = jsonb_set(
  COALESCE(q.config_jsonb, '{}'::jsonb),
  '{answer_state_policy}',
  COALESCE(q.config_jsonb -> 'answer_state_policy', '{}'::jsonb) || jsonb_build_object(
    'allow_na', false,
    'allow_omit', true
  ),
  true
)
WHERE q.framework = 'VSME'
  AND q.section_code = 'B3'
  AND q.vsme_datapoint_id = 'TotalGrossLocationBasedScope1AndScope2GHGEmissions';

COMMIT;

-- ============================================================================
-- Verification (read-only; run manually after applying)
-- ============================================================================
SELECT
  vsme_datapoint_id, section_code, framework,
  config_jsonb -> 'answer_state_policy' AS answer_state_policy,
  config_jsonb
FROM disclosure_question
WHERE framework = 'VSME'
  AND section_code = 'B3'
  AND vsme_datapoint_id IN (
    'TotalGrossLocationBasedScope1AndScope2GHGEmissions',
    'TotalGrossMarketBasedScope1AndScope2GHGEmissions'
  )
ORDER BY vsme_datapoint_id;
-- Expect:
--   TotalGrossLocationBasedScope1AndScope2GHGEmissions
--     -> answer_state_policy = {"allow_na": false, "allow_omit": true}
--   TotalGrossMarketBasedScope1AndScope2GHGEmissions
--     -> answer_state_policy = NULL (untouched, implicit default true/true)
