-- ============================================================================
-- B7 Circular Economy Child - textarea config
-- Renders the descriptive answer field as a multiline textarea.
-- ============================================================================

-- Audit current config
SELECT
  id,
  code,
  section_code,
  vsme_datapoint_id,
  answer_type,
  config_jsonb
FROM public.disclosure_question
WHERE section_code = 'B7'
  AND lower(coalesce(vsme_datapoint_id, code, '')) = lower('DescriptionOfHowCircularEconomyPrinciplesAreApplied');

-- Apply textarea hint only for this child question
UPDATE public.disclosure_question
SET config_jsonb = coalesce(config_jsonb, '{}'::jsonb)
  || jsonb_build_object(
    'input_variant', 'textarea',
    'textarea_rows', 4
  )
WHERE section_code = 'B7'
  AND lower(coalesce(vsme_datapoint_id, code, '')) = lower('DescriptionOfHowCircularEconomyPrinciplesAreApplied');

-- Verify after update
SELECT
  id,
  code,
  section_code,
  vsme_datapoint_id,
  answer_type,
  config_jsonb
FROM public.disclosure_question
WHERE section_code = 'B7'
  AND lower(coalesce(vsme_datapoint_id, code, '')) = lower('DescriptionOfHowCircularEconomyPrinciplesAreApplied');
