-- ============================================================================
-- B7 Circular Economy Parent - allowed_values normalization
-- Ensures dropdown options are Yes/No only.
-- N/A is handled by the separate Not applicable toggle.
-- ============================================================================

-- Audit current configuration
SELECT
  id,
  code,
  section_code,
  vsme_datapoint_id,
  answer_type,
  config_jsonb -> 'allowed_values' AS allowed_values
FROM public.disclosure_question
WHERE section_code = 'B7'
  AND lower(coalesce(vsme_datapoint_id, code, '')) = lower('UndertakingAppliesCircularEconomyPrinciples');

-- Apply normalized options
UPDATE public.disclosure_question
SET config_jsonb = coalesce(config_jsonb, '{}'::jsonb)
  || jsonb_build_object('allowed_values', jsonb_build_array('Yes', 'No'))
WHERE section_code = 'B7'
  AND lower(coalesce(vsme_datapoint_id, code, '')) = lower('UndertakingAppliesCircularEconomyPrinciples');

-- Verify after update
SELECT
  id,
  code,
  section_code,
  vsme_datapoint_id,
  answer_type,
  config_jsonb -> 'allowed_values' AS allowed_values
FROM public.disclosure_question
WHERE section_code = 'B7'
  AND lower(coalesce(vsme_datapoint_id, code, '')) = lower('UndertakingAppliesCircularEconomyPrinciples');
