-- ============================================================================
-- Move DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation from C1 → B1
-- ============================================================================
-- Product decision: this datapoint should render in B1 General information
-- using the standard disclosure question UX (N/A, Omit, completion semantics)
-- rather than as a standalone textarea in Report Settings.
--
-- DB facts:
--   disclosure_question.id   = 8843aef4-2d0c-4372-9daa-93634ca2a6b8
--   vsme_datapoint.id        = DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation
--   current section_code     = C1
--   answer_type              = text
--   vsme_datapoint.level     = comprehensive   (only visible in comprehensive mode)
--
-- Side effects:
--   - Question disappears from C1 render; appears in B1 render (comprehensive mode)
--   - CTA v2 completion counts it toward B1 instead of C1
--   - Existing disclosure_answer rows are unaffected (keyed by question_id)
--   - config_jsonb gets input_variant=textarea so renderQuestionCard uses <textarea>
--
-- Level note:
--   vsme_datapoint.level remains 'comprehensive'. The question will only appear
--   in B1 when vsme_mode = 'comprehensive'. If you want it visible in core/core_plus
--   mode too, run the optional UPDATE on vsme_datapoint below.
-- ============================================================================

UPDATE public.disclosure_question
SET
  section_code = 'B1',
  config_jsonb = COALESCE(config_jsonb, '{}'::jsonb) || '{"input_variant":"textarea"}'::jsonb
WHERE id = '8843aef4-2d0c-4372-9daa-93634ca2a6b8'
  AND vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation';

-- ============================================================================
-- OPTIONAL: make the question visible in core and core_plus mode as well.
-- Uncomment if the product decision is that all modes should see this field.
-- ============================================================================
-- UPDATE public.vsme_datapoint
-- SET level = 'core'
-- WHERE id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation';
