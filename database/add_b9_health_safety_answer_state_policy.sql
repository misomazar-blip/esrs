-- add_b9_health_safety_answer_state_policy.sql
--
-- B9 (Workforce - Health & safety) answer_state_policy classification.
-- B9 is always to be reported, so N/A is not a valid state for its three
-- live disclosure_question rows. Omit remains allowed.
--
-- Scope (confirmed live -- only these three B9 questions currently exist):
--   - NumberOfRecordableWorkRelatedAccidentsInTheReportingPeriod
--   - NumberOfFatalitiesAsAResultOfWorkRelatedInjuriesAndWorkRelatedIllHealth
--   - RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod
--
-- NumberOfHoursWorkedByOneFullTimeEmployeeInReportingPeriod is NOT a live
-- disclosure_question (it is a calculation/helper input handled entirely in
-- the frontend draft state) -- intentionally excluded, no new question row
-- is created here.
--
-- Rules:
--   - Merges only allow_na/allow_omit into the existing config_jsonb.answer_state_policy
--     object (via jsonb_set with create_missing = true over a || merge of the current
--     answer_state_policy sub-object, which is currently null for all three rows).
--     Any other existing config_jsonb keys are preserved.
--   - Matches by vsme_datapoint_id (case-insensitive).
--   - Scoped to framework = 'VSME' AND section_code = 'B9'.
--   - Excludes xbrl_technical datapoints.
--   - Idempotent: re-running produces the same final config_jsonb state.

WITH policy_values (datapoint_id, allow_na, allow_omit) AS (
  VALUES
    ('NumberOfRecordableWorkRelatedAccidentsInTheReportingPeriod', false, true),
    ('NumberOfFatalitiesAsAResultOfWorkRelatedInjuriesAndWorkRelatedIllHealth', false, true),
    ('RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod', false, true)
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
  AND q.section_code = 'B9'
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
--   AND q.section_code = 'B9'
--   AND UPPER(q.vsme_datapoint_id) IN (
--     'NUMBEROFRECORDABLEWORKRELATEDACCIDENTSINTHEREPORTINGPERIOD',
--     'NUMBEROFFATALITIESASARESULTOFWORKRELATEDINJURIESANDWORKRELATEDILLHEALTH',
--     'RATEOFRECORDABLEWORKRELATEDACCIDENTSINTHEREPORTINGPERIOD'
--   )
-- ORDER BY q.vsme_datapoint_id;
