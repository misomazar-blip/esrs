-- update_b8_country_and_turnover_guidance_text.sql
--
-- B8 (Workforce - General characteristics) guidance_text update for the two
-- disclosures that keep allow_na = true: Country of employment and Employee
-- turnover rate. Companion to the equivalent hardcoded-string update already
-- made in VsmeSectionClient.tsx (the current B8 custom render block does not
-- read disclosure_question.guidance_text for these two blocks -- this update
-- keeps the stored metadata accurate/in-sync for any future render path that
-- does, and does not itself change what is displayed today).
--
-- Target question for Country:
--   NumberOfEmployeesForCountryOfEmploymentContract -- confirmed live as the
--   user-facing fact datapoint for this disclosure. CountryOfEmploymentContractAxis
--   and NumberOfEmployeesForCountryOfEmploymentContractTable are both confirmed
--   live as datapoint_kind = xbrl_technical (axis / table-structure carriers),
--   not user-facing disclosures, and must not receive this guidance_text.
--
-- Target question for Turnover:
--   EmployeeTurnoverRate -- the single user-facing turnover question (helper
--   inputs and the computed rate are both stored on this one question row).
--
-- Rules:
--   - Only guidance_text is written; config_jsonb / answer_state_policy for
--     both questions is untouched (both remain allow_na = true, unchanged).
--   - Matches by vsme_datapoint_id (case-insensitive).
--   - Scoped to framework = 'VSME' AND section_code = 'B8'.
--   - Idempotent: re-running produces the same final guidance_text.

UPDATE disclosure_question q
SET guidance_text = 'Provide the breakdown if your undertaking operates in more than one country. If all employees are employed in a single country, you may mark this disclosure as Not applicable.'
WHERE q.framework = 'VSME'
  AND q.section_code = 'B8'
  AND UPPER(q.vsme_datapoint_id) = UPPER('NumberOfEmployeesForCountryOfEmploymentContract');

UPDATE disclosure_question q
SET guidance_text = 'Employee turnover rate is required if your undertaking employs 50 or more employees, based on the employee basis and counting method selected in Section B1. If you employ fewer than 50 employees on that basis, you may mark this disclosure as Not applicable.'
WHERE q.framework = 'VSME'
  AND q.section_code = 'B8'
  AND UPPER(q.vsme_datapoint_id) = UPPER('EmployeeTurnoverRate');

-- Verification (read-only, run after the UPDATEs above):
-- SELECT
--   q.section_code,
--   q.vsme_datapoint_id,
--   q.guidance_text,
--   q.config_jsonb -> 'answer_state_policy' AS answer_state_policy
-- FROM disclosure_question q
-- WHERE q.framework = 'VSME'
--   AND q.section_code = 'B8'
--   AND UPPER(q.vsme_datapoint_id) IN (
--     'NUMBEROFEMPLOYEESFORCOUNTRYOFEMPLOYMENTCONTRACT',
--     'EMPLOYEETURNOVERRATE'
--   )
-- ORDER BY q.vsme_datapoint_id;
