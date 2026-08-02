-- ============================================================================
-- Move DisclosureOfAnyOther* questions to dedicated section codes
-- ============================================================================
-- Supersedes: move_other_disclosures_to_b_sections.sql (which moved them
--             C1/C4/C7/C9 → B2/B6/B10/B11).
-- This migration moves them again to their own named sections:
--   BGEA  General Additional
--   BENA  Environmental Additional
--   BSOA  Social Additional
--   BGOA  Governance Additional
--
-- No changes to:
--   - question_id / vsme_datapoint_id
--   - order_index / vsme_level / answer_type / config_jsonb
--   - disclosure_answer rows (section filtering is done by question_id only)
--   - vsme_datapoint.level
--   - get_vsme_questions_for_report_v2  (LIKE 'B%' covers new codes)
--   - get_vsme_ctas_for_report_v2       (LIKE 'B%' covers new codes)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PRE-FLIGHT ASSERTIONS
-- Confirm exactly one row exists for each datapoint and its current
-- section_code is one of: C1/B2/BGEA, C4/B6/BENA, C7/B10/BSOA, C9/B11/BGOA
-- ----------------------------------------------------------------------------
DO $preflight$
DECLARE
  v_total INT;
  v_state INT;
BEGIN

  -- BGEA: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation not found';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation duplicated (% rows)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation'
      AND section_code IN ('C1', 'B2', 'BGEA');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation has unexpected section_code (not C1, B2, or BGEA)';
  END IF;

  -- BENA: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures not found';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures duplicated (% rows)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures'
      AND section_code IN ('C4', 'B6', 'BENA');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures has unexpected section_code (not C4, B6, or BENA)';
  END IF;

  -- BSOA: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures not found';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures duplicated (% rows)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures'
      AND section_code IN ('C7', 'B10', 'BSOA');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures has unexpected section_code (not C7, B10, or BSOA)';
  END IF;

  -- BGOA: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures not found';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures duplicated (% rows)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures'
      AND section_code IN ('C9', 'B11', 'BGOA');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures has unexpected section_code (not C9, B11, or BGOA)';
  END IF;

END; $preflight$;

-- ----------------------------------------------------------------------------
-- UPDATES — section_code only; all other columns preserved
-- ----------------------------------------------------------------------------

UPDATE public.disclosure_question
SET section_code = 'BGEA'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation'
  AND section_code IN ('C1', 'B2', 'BGEA');

UPDATE public.disclosure_question
SET section_code = 'BENA'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures'
  AND section_code IN ('C4', 'B6', 'BENA');

UPDATE public.disclosure_question
SET section_code = 'BSOA'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures'
  AND section_code IN ('C7', 'B10', 'BSOA');

UPDATE public.disclosure_question
SET section_code = 'BGOA'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures'
  AND section_code IN ('C9', 'B11', 'BGOA');

-- ----------------------------------------------------------------------------
-- POST-FLIGHT ASSERTIONS
-- Confirm exactly one row exists in each target section
-- ----------------------------------------------------------------------------
DO $postflight$
DECLARE
  v_count INT;
BEGIN

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation'
      AND section_code = 'BGEA';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: expected 1 row with section_code=BGEA, found %', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures'
      AND section_code = 'BENA';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: expected 1 row with section_code=BENA, found %', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures'
      AND section_code = 'BSOA';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: expected 1 row with section_code=BSOA, found %', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures'
      AND section_code = 'BGOA';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: expected 1 row with section_code=BGOA, found %', v_count;
  END IF;

END; $postflight$;
