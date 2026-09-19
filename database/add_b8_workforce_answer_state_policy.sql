-- add_b8_workforce_answer_state_policy.sql
--
-- B8 (Workforce - General characteristics) answer_state_policy classification.
-- Scope: contract-type and gender-breakdown datapoints (Permanent, Temporary,
-- Male, Female, Other, Not reported). N/A is not a valid state for any of
-- these six questions; Omit remains allowed. Temporary and Not reported are
-- derived/read-only in the UI (no NaToggle is rendered for them) -- this
-- migration only makes their stored policy metadata accurately reflect that,
-- it does not add any new frontend control.
--
-- Country of employment and Employee turnover rate are intentionally NOT
-- included here: both keep allow_na = true and are out of scope for this
-- migration.
--
-- Rules:
--   - Merges only allow_na/allow_omit into the existing config_jsonb.answer_state_policy
--     object (via jsonb_set with create_missing = true over a || merge of the current
--     answer_state_policy sub-object). Any other existing answer_state_policy keys
--     and all other top-level config_jsonb keys are preserved.
--   - Matches by vsme_datapoint_id (case-insensitive).
--   - Scoped to framework = 'VSME' AND section_code = 'B8'.
--   - Excludes xbrl_technical datapoints.
--   - Idempotent: re-running produces the same final config_jsonb state.

WITH policy_values (datapoint_id, allow_na, allow_omit) AS (
  VALUES
    ('NumberOfPermanentContractEmployees', false, true),
    ('NumberOfTemporaryContractEmployees', false, true),
    ('NumberOfMaleEmployees', false, true),
    ('NumberOfFemaleEmployees', false, true),
    ('NumberOfOtherGenderEmployees', false, true),
    ('NumberOfNonReportedGenderEmployees', false, true)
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
  AND q.section_code = 'B8'
  AND NOT EXISTS (
    SELECT 1
    FROM vsme_datapoint dp
    WHERE dp.id = q.vsme_datapoint_id
      AND LOWER(COALESCE(dp.kind, '')) = 'xbrl_technical'
  );

-- Verification (read-only, run after the UPDATE above):
-- SELECT
--   q.section_code,
--   q.vsme_datapoint_id,
--   q.config_jsonb -> 'answer_state_policy' AS answer_state_policy
-- FROM disclosure_question q
-- WHERE q.framework = 'VSME'
--   AND q.section_code = 'B8'
--   AND UPPER(q.vsme_datapoint_id) IN (
--     'NUMBEROFPERMANENTCONTRACTEMPLOYEES',
--     'NUMBEROFTEMPORARYCONTRACTEMPLOYEES',
--     'NUMBEROFMALEEMPLOYEES',
--     'NUMBEROFFEMALEEMPLOYEES',
--     'NUMBEROFOTHERGENDEREMPLOYEES',
--     'NUMBEROFNONREPORTEDGENDEREMPLOYEES'
--   )
-- ORDER BY q.vsme_datapoint_id;
