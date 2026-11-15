-- update_b1_detailed_guidance_text.sql
--
-- Phase 5E.3B -- content-only migration.
--
-- Populates disclosure_question.detailed_guidance_text (Layer 2, added in
-- Phase 5E.1 and already returned by get_vsme_questions_for_report_v2) for
-- the 27 approved B1 user-facing questions.
--
-- This file does NOT:
--   - touch guidance_text (Layer 1, inline, untouched)
--   - touch question_text, order_index, config_jsonb, answer_state_policy
--   - touch any RPC, schema, or non-VSME/non-B1 row
--   - create the detailed_guidance_text column (already exists, Phase 5E.1)
--
-- Matching convention: by code (not id/UUID), case-insensitive, scoped to
-- framework = 'VSME' AND section_code = 'B1' on every statement -- same
-- scope-column pattern already used by
-- update_b8_country_and_turnover_guidance_text.sql. Each UPDATE is
-- idempotent (re-running produces the same final text) and self-contained,
-- so a partial run (e.g. interrupted mid-file) only ever leaves already-
-- applied rows updated and never touches a row outside this exact scope.
--
-- Left deliberately NULL (xbrl_technical structural/axis records, not
-- independent user-facing questions):
--   ListOfSitesTable
--   IdentifierOfSiteTypedAxis
--   ListOfSubsidiaryTable
--   IdentifierOfSubsidiaryTypedAxis
-- No UPDATE statement targets these four codes in this file.
--
-- FINDING (recorded, not fixed in this migration -- content-only phase):
-- GPSLocationOfSite's existing guidance_text tells the user they may mark
-- the question N/A if coordinates are unavailable, while its
-- answer_state_policy currently has allow_na = false (allow_omit = true).
-- The new detailed_guidance_text below intentionally does not mention N/A,
-- to avoid repeating/amplifying that inconsistency. Neither guidance_text
-- nor answer_state_policy is modified here; this is a product/content
-- decision for a future phase.

BEGIN;

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the official legal name of the company covered by this report. Use the name registered with the relevant national company register. If you normally use a trading or brand name, do not use it here unless it is also your registered legal name.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('template_reporting_entity_name');

UPDATE disclosure_question
SET detailed_guidance_text = 'Choose the type of official company identifier you want to provide. This could be your national company registration number, VAT number, LEI, EUID or another official identifier. Select the option that matches the identifier entered in the next field.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('template_reporting_entity_identifier_scheme');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the official identifier corresponding to the type you selected. You can usually find it in your company registration documents, invoices, tax documents or other official company records.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('template_reporting_entity_identifier');

UPDATE disclosure_question
SET detailed_guidance_text = 'Select the currency you will use for monetary amounts in this report, such as turnover and total assets. Use the same currency consistently throughout the report.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('template_currency');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the geographic coordinates of this site. You can usually find the latitude and longitude by locating the site in an online mapping tool.

Include relevant sites that your company owns, leases or manages. For a normal office, shop or other single location, a geographic point is sufficient.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('GPSLocationOfSite');

UPDATE disclosure_question
SET detailed_guidance_text = 'Select the legal structure under which your company is registered. Examples include a private limited liability company, sole proprietorship, partnership or cooperative. If none of the available options describes your legal form, select "Other" and specify it in the next field.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('UndertakingsLegalForm');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter your company''s legal form as recognised under the national law of the country where it is registered. Complete this field only if you selected "Other" above.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('OtherUndertakingsLegalForm');

UPDATE disclosure_question
SET detailed_guidance_text = 'NACE is the EU classification system for economic activities. Choose the code that best describes your company''s main business activity. If your company has several significant activities, you can add additional NACE codes.

NACE codes become more specific as more digits are used. If you are unsure which code applies, check your company registration or other official business information.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('NaceSectorClassificationCodes');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the street address of this business location. Add relevant sites separately so that the address, city, country and coordinates entered for each site describe the same location.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('AddressOfSite');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the city or town where this site is located.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('CityOfSite');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the postal or ZIP code belonging to this site''s address.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('PostalCodeOfSite');

UPDATE disclosure_question
SET detailed_guidance_text = 'Select the country where this site is located.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('CountryOfSite');

UPDATE disclosure_question
SET detailed_guidance_text = 'Report where your company''s main business activities take place and where its significant business assets are located. Focus on where the business actually operates and where important assets are situated, rather than only where the company is legally registered.

If your company operates across several relevant sites, report those locations separately in the Sites section.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('CountryOfPrimaryOperationsAndLocationOfSignificantAssets');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the legal name of a subsidiary included in this sustainability report.

Subsidiaries should be listed here when the report is prepared on a consolidated basis. Add each subsidiary covered by the report separately.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('NameOfTheSubsidiary');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the registered address of this subsidiary. Use its official registered address rather than the address of a local office or operating site.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('RegisteredAddressOfTheSubsidiary');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter your company''s turnover for the reporting period in the reporting currency selected above. Use the figure from your financial records for the same period covered by this sustainability report.

Turnover is revenue generated by the business — it is not the same as profit.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('Turnover');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the total value of your company''s assets at the end of the reporting period. You can normally find this as the balance sheet total in your annual financial statements or accounting records.

Use the reporting currency selected for this report.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('Assets');

UPDATE disclosure_question
SET detailed_guidance_text = 'Enter the number of employees using the employee metric and counting method selected below.

For example, if you selected FTE and "End of reporting period", enter the total FTE at the final date of the reporting period.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('NumberOfEmployees');

UPDATE disclosure_question
SET detailed_guidance_text = 'Choose how you want to measure your employees.

Headcount counts the number of people employed by your company.

FTE (full-time equivalent) adjusts the number according to working hours. For example, an employee working 20 hours per week where full-time is 40 hours represents 0.5 FTE.

Use the selected method consistently when reporting employee numbers.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('TypeOfNumberOfEmployees');

UPDATE disclosure_question
SET detailed_guidance_text = 'Choose when the employee number is measured.

End of reporting period means the number of employees at the final date of the reporting period.

Average during the reporting period represents the average number across the reporting period.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('EmployeeCountingMethodology');

UPDATE disclosure_question
SET detailed_guidance_text = 'Describe any sustainability-related certifications or labels your company has obtained. Include the name of the certification or label and, where relevant, who issued it, the date and any rating or score.

Examples can include recognised environmental or sustainability labels relevant to your products or business activities. If your company has no such certification or label, this disclosure does not apply.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('DescriptionOfSustainabilityRelatedCertificationsOrLabels');

UPDATE disclosure_question
SET detailed_guidance_text = 'Choose the scope of this sustainability report.

Basic Module only covers the disclosures in the Basic Module.

Basic + Comprehensive Module adds the Comprehensive Module disclosures to the Basic Module.

Whichever option you choose, complete the applicable disclosures within that module.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('BasisForPreparation');

UPDATE disclosure_question
SET detailed_guidance_text = 'Choose which companies are covered by this report.

Individual means the report covers only the reporting company.

Consolidated means the report covers the reporting company together with its subsidiaries.

If you select Consolidated, make sure the subsidiaries included in the report are listed in the Subsidiaries section.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('BasisForReporting');

UPDATE disclosure_question
SET detailed_guidance_text = 'If information for a disclosure has not changed compared with the previous reporting period, you may identify that disclosure here instead of repeating the same information.

Make sure the information is genuinely unchanged and can be found in the previous report referenced below.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('ListOfDisclosuresForWhichNoChangesAreReportedComparedToThePreviousPeriodReporting');

UPDATE disclosure_question
SET detailed_guidance_text = 'Provide a link to the previous sustainability report containing the unchanged information.

The link should allow a reader of this report to find the information being referenced without having to request it separately.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('LinkToPreviousReportContainingDisclosuresThatRemainUnchanged');

UPDATE disclosure_question
SET detailed_guidance_text = 'This list is created automatically from disclosures that you have marked as omitted elsewhere in the report. You do not need to enter anything here manually.

Review the list to make sure it reflects the information you chose to omit.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation');

UPDATE disclosure_question
SET detailed_guidance_text = 'This option indicates that some information has not changed since the previous reporting period and may be referenced instead of being reported again.

Automatic reuse of information from previous reports is not yet available in this platform.'
WHERE framework = 'VSME' AND section_code = 'B1' AND UPPER(code) = UPPER('ReportContainsDisclosuresFromThePreviousReportingPeriodThatRemainUnchanged');

COMMIT;

-- ============================================================================
-- VERIFICATION (read-only -- run after applying the above)
-- ============================================================================

-- Full B1 inventory with before/after columns, ordered as rendered:
-- SELECT
--   order_index,
--   code,
--   question_text,
--   datapoint_kind,
--   guidance_text,
--   detailed_guidance_text
-- FROM disclosure_question q
-- LEFT JOIN vsme_datapoint dp ON dp.id = q.vsme_datapoint_id
-- WHERE q.framework = 'VSME' AND q.section_code = 'B1'
-- ORDER BY q.order_index NULLS LAST, q.code;

-- Compact counts -- expected: total 31, populated 27, null 4, technical-null 4:
-- SELECT
--   COUNT(*) AS total_b1_records,
--   COUNT(*) FILTER (WHERE detailed_guidance_text IS NOT NULL) AS detailed_guidance_populated,
--   COUNT(*) FILTER (WHERE detailed_guidance_text IS NULL) AS detailed_guidance_null,
--   COUNT(*) FILTER (
--     WHERE detailed_guidance_text IS NULL
--       AND UPPER(q.code) IN (
--         UPPER('ListOfSitesTable'),
--         UPPER('IdentifierOfSiteTypedAxis'),
--         UPPER('ListOfSubsidiaryTable'),
--         UPPER('IdentifierOfSubsidiaryTypedAxis')
--       )
--   ) AS technical_null
-- FROM disclosure_question q
-- WHERE q.framework = 'VSME' AND q.section_code = 'B1';
