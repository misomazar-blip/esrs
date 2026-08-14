-- ============================================================================
-- Finalize B3 answer_state_policy + related guidance cleanup.
-- ============================================================================
-- Scope: disclosure_question only, framework = 'VSME', section_code = 'B3'.
-- No frontend, RPC, schema, completion, or recompute changes.
--
-- Part 1 - answer_state_policy (explicit exceptions only; all other B3 rows
-- keep the implicit default allow_na=true/allow_omit=true - unchanged):
--
--   TotalEnergyConsumption                              allow_na=false, allow_omit=true
--   GrossScope1GreenhouseGasEmissions                   allow_na=false, allow_omit=true
--   GrossLocationBasedScope2GreenhouseGasEmissions       allow_na=false, allow_omit=true
--
-- Merges only allow_na/allow_omit into the existing config_jsonb.answer_state_policy
-- object (via jsonb_set with create_missing=true over a || merge of the current
-- answer_state_policy sub-object). Any other existing answer_state_policy keys and
-- all other top-level config_jsonb keys (kind, allowed_units, unit_required,
-- allowed_values, etc.) are preserved untouched. Matched by explicit
-- vsme_datapoint_id list, so xbrl_technical rows and the energy breakdown helper
-- inputs are never touched (they are not in the list).
--
-- Part 2 - guidance_text cleanup, exactly 2 rows:
--
--   GrossScope1GreenhouseGasEmissions
--   GrossLocationBasedScope2GreenhouseGasEmissions
--
-- Both currently end with the sentence "If not available, you may mark this as
-- N/A." which becomes incorrect once allow_na=false. Removed via regexp_replace
-- anchored at end-of-string (also trims the preceding whitespace/newline), so
-- the rest of each guidance_text (the estimation guidance immediately before it)
-- is left byte-for-byte unchanged. Idempotent: a re-run finds no match and
-- updates 0 rows.
--
-- TotalEnergyConsumption guidance_text is NOT touched in this migration - its
-- live text has not been verified here, so no change is made rather than guess.
--
-- Not touched: Scope 2 market-based guidance, Scope 3 guidance, derived-total
-- guidance, intensity guidance, any config_jsonb key other than
-- answer_state_policy.allow_na/allow_omit on the 3 named rows above.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- Pre-flight assertions
-- ----------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_count INT;
BEGIN
  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME' AND section_code = 'B3' AND vsme_datapoint_id = 'TotalEnergyConsumption';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: TotalEnergyConsumption not found exactly once in B3 (% rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME' AND section_code = 'B3' AND vsme_datapoint_id = 'GrossScope1GreenhouseGasEmissions';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: GrossScope1GreenhouseGasEmissions not found exactly once in B3 (% rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM disclosure_question
    WHERE framework = 'VSME' AND section_code = 'B3' AND vsme_datapoint_id = 'GrossLocationBasedScope2GreenhouseGasEmissions';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: GrossLocationBasedScope2GreenhouseGasEmissions not found exactly once in B3 (% rows)', v_count;
  END IF;
END;
$preflight$;

-- ----------------------------------------------------------------------------
-- Part 1: answer_state_policy merge (3 explicit exceptions)
-- ----------------------------------------------------------------------------
WITH policy_values (datapoint_id, allow_na, allow_omit) AS (
  VALUES
    ('TotalEnergyConsumption', false, true),
    ('GrossScope1GreenhouseGasEmissions', false, true),
    ('GrossLocationBasedScope2GreenhouseGasEmissions', false, true)
)
UPDATE disclosure_question q
SET config_jsonb = jsonb_set(
  COALESCE(q.config_jsonb, '{}'::jsonb),
  '{answer_state_policy}',
  COALESCE(q.config_jsonb -> 'answer_state_policy', '{}'::jsonb) || jsonb_build_object(
    'allow_na', pv.allow_na,
    'allow_omit', pv.allow_omit
  ),
  true
)
FROM policy_values pv
WHERE UPPER(q.vsme_datapoint_id) = UPPER(pv.datapoint_id)
  AND q.framework = 'VSME'
  AND q.section_code = 'B3';

-- ----------------------------------------------------------------------------
-- Part 2: guidance_text cleanup (2 rows, surgical sentence removal)
-- ----------------------------------------------------------------------------
UPDATE disclosure_question
SET guidance_text = regexp_replace(
  guidance_text,
  '\s*If not available, you may mark this as N/A\.\s*$',
  '',
  'g'
)
WHERE framework = 'VSME'
  AND section_code = 'B3'
  AND vsme_datapoint_id IN ('GrossScope1GreenhouseGasEmissions', 'GrossLocationBasedScope2GreenhouseGasEmissions')
  AND guidance_text LIKE '%If not available, you may mark this as N/A.%';

COMMIT;

-- ============================================================================
-- Verification (read-only; run manually after applying)
-- ============================================================================
SELECT
  vsme_datapoint_id, section_code, framework, guidance_text,
  config_jsonb -> 'answer_state_policy' AS answer_state_policy,
  config_jsonb
FROM disclosure_question
WHERE framework = 'VSME'
  AND section_code = 'B3'
  AND vsme_datapoint_id IN (
    'TotalEnergyConsumption',
    'GrossScope1GreenhouseGasEmissions',
    'GrossLocationBasedScope2GreenhouseGasEmissions',
    'GrossMarketBasedScope2GreenhouseGasEmissions',
    'GrossScope3GreenhouseGasEmissions',
    'TotalGrossLocationBasedScope1AndScope2GHGEmissions',
    'TotalGrossMarketBasedScope1AndScope2GHGEmissions',
    'TotalGrossLocationBasedGHGEmissions',
    'TotalGrossMarketBasedGHGEmissions',
    'Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased',
    'Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased',
    'TotalLocationBasedGreenhouseGasEmissionsIntensityValue',
    'TotalMarketBasedGreenhouseGasEmissionsIntensityValue'
  )
ORDER BY vsme_datapoint_id;
-- Expect:
--   TotalEnergyConsumption, GrossScope1GreenhouseGasEmissions,
--   GrossLocationBasedScope2GreenhouseGasEmissions
--     -> answer_state_policy = {"allow_na": false, "allow_omit": true}
--   All other 10 rows listed above
--     -> answer_state_policy = NULL (no key written; implicit default true/true)
--   guidance_text for GrossScope1GreenhouseGasEmissions and
--   GrossLocationBasedScope2GreenhouseGasEmissions no longer contains
--   "If not available, you may mark this as N/A."
--   guidance_text for TotalEnergyConsumption unchanged from its current value.
