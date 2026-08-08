-- add_answer_state_policy_b1.sql
--
-- First product classification of disclosure_question.config_jsonb.answer_state_policy.
-- Scope: B1 (Company Information, Basis/Reporting metadata, always-to-be-reported
-- factual disclosures).
--
-- Rules:
--   - Merges only allow_na/allow_omit into the existing config_jsonb.answer_state_policy
--     object (via jsonb_set with create_missing = true over a || merge of the current
--     answer_state_policy sub-object). Any other existing answer_state_policy keys
--     (e.g. a future require_reason) and all other top-level config_jsonb keys
--     (allowed_values, input_variant, activation, mvp_hidden, etc.) are preserved.
--   - Matches by vsme_datapoint_id (case-insensitive).
--   - Scoped to framework = 'VSME' AND section_code = 'B1'.
--   - Excludes xbrl_technical datapoints.
--   - Idempotent: re-running produces the same final config_jsonb state.

WITH policy_values (datapoint_id, allow_na, allow_omit) AS (
  VALUES
    -- 1. Company Information
    ('template_reporting_entity_name', false, false),
    ('template_reporting_entity_identifier_scheme', false, false),
    ('template_reporting_entity_identifier', false, false),
    ('template_currency', false, false),
    ('UndertakingsLegalForm', false, false),
    ('OtherUndertakingsLegalForm', false, false),
    ('NaceSectorClassificationCodes', false, false),

    -- 2. Basis / Reporting metadata
    ('BasisForPreparation', false, false),
    ('BasisForReporting', false, false),
    ('ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation', false, false),

    -- 3. Always-to-be-reported factual disclosures
    ('Assets', false, true),
    ('Turnover', false, true),
    ('NumberOfEmployees', false, true),
    ('TypeOfNumberOfEmployees', false, true),
    ('EmployeeCountingMethodology', false, true),
    ('CountryOfPrimaryOperationsAndLocationOfSignificantAssets', false, true),
    ('AddressOfSite', false, true),
    ('CityOfSite', false, true),
    ('PostalCodeOfSite', false, true),
    ('CountryOfSite', false, true),
    ('GPSLocationOfSite', false, true)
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
  AND q.section_code = 'B1'
  AND NOT EXISTS (
    SELECT 1
    FROM vsme_datapoint dp
    WHERE dp.id = q.vsme_datapoint_id
      AND LOWER(COALESCE(dp.kind, '')) = 'xbrl_technical'
  );
