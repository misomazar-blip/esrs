-- ============================================================================
-- Waste type lookup seed for B7
-- - seeds lookup_source / lookup_version / lookup_option / translations
-- - derives option_code + label from existing B7 config_jsonb.waste_type_options
-- - preserves compatibility with existing disclosure_answer.value_text / report rows
-- - keeps current config_jsonb fallback intact for phase 1 rollout
-- ============================================================================

INSERT INTO public.lookup_source (code, name, description, source_authority)
VALUES
  ('waste_type', 'Waste types', 'Waste code dataset used for B7 waste repeatable selection.', 'European Waste Catalogue (EWC)')
ON CONFLICT (code) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      source_authority = EXCLUDED.source_authority,
      is_active = TRUE;

INSERT INTO public.lookup_version (
  source_code,
  version_code,
  name,
  description,
  taxonomy_version,
  source_version,
  is_default,
  is_active,
  metadata_jsonb
)
VALUES (
  'waste_type',
  'EFRAG_VSME_2025',
  'EFRAG VSME 2025 Waste Types',
  'Waste type option dataset for B7 waste repeatable selection.',
  'EFRAG_VSME_2025',
  'EFRAG_VSME_2025',
  TRUE,
  TRUE,
  jsonb_build_object(
    'seed_source', 'disclosure_question.config_jsonb.waste_type_options',
    'source_section_code', 'B7',
    'source_datapoint_id', 'WasteDivertedToRecycleOrReuseMass',
    'source_question_code', 'WasteDivertedToRecycleOrReuseMass',
    'source_order', 'Existing B7 config_jsonb order'
  )
)
ON CONFLICT (source_code, version_code) DO UPDATE
  SET name = EXCLUDED.name,
      description = EXCLUDED.description,
      taxonomy_version = EXCLUDED.taxonomy_version,
      source_version = EXCLUDED.source_version,
      is_default = TRUE,
      is_active = TRUE,
      metadata_jsonb = EXCLUDED.metadata_jsonb;

WITH waste_type_version AS (
  SELECT id
  FROM public.lookup_version
  WHERE source_code = 'waste_type'
    AND version_code = 'EFRAG_VSME_2025'
),
preferred_question AS (
  SELECT dq.id
  FROM public.disclosure_question dq
  WHERE dq.section_code = 'B7'
    AND COALESCE(dq.framework, 'VSME') = 'VSME'
    AND (
      UPPER(COALESCE(trim(dq.code), '')) = 'WASTEDIVERTEDTORECYCLEORREUSEMASS'
      OR UPPER(COALESCE(trim(dq.vsme_datapoint_id), '')) = 'WASTEDIVERTEDTORECYCLEORREUSEMASS'
    )
    AND jsonb_typeof(dq.config_jsonb -> 'waste_type_options') = 'array'
  ORDER BY
    jsonb_array_length(dq.config_jsonb -> 'waste_type_options') DESC,
    dq.order_index NULLS LAST,
    dq.id
  LIMIT 1
),
source_options AS (
  SELECT DISTINCT
    trim(raw.raw_value) AS raw_value,
    raw.ordinality AS source_ordinality
  FROM public.disclosure_question dq
  CROSS JOIN LATERAL jsonb_array_elements_text(dq.config_jsonb -> 'waste_type_options') WITH ORDINALITY AS raw(raw_value, ordinality)
  WHERE dq.id = (SELECT id FROM preferred_question)
    AND COALESCE(trim(raw.raw_value), '') <> ''
),
parsed_options AS (
  SELECT
    trim(
      COALESCE(
        NULLIF(split_part(raw_value, ' - ', 1), ''),
        raw_value
      )
    ) AS option_code,
    raw_value AS label,
    source_ordinality
  FROM source_options
),
dedup_parsed_options AS (
  SELECT DISTINCT ON (option_code)
    option_code,
    label,
    source_ordinality
  FROM parsed_options
  ORDER BY option_code, source_ordinality, label
),
ordered_options AS (
  SELECT
    dop.option_code,
    COALESCE(NULLIF(trim(dop.label), ''), dop.option_code) AS label,
    dop.source_ordinality AS sort_order
  FROM dedup_parsed_options dop
)
INSERT INTO public.lookup_option (
  version_id,
  option_code,
  parent_option_id,
  level,
  sort_order,
  is_active,
  metadata_jsonb
)
SELECT
  wtv.id,
  oo.option_code,
  NULL,
  NULL,
  oo.sort_order,
  TRUE,
  jsonb_build_object(
    'seed_source', 'disclosure_question.config_jsonb.waste_type_options',
    'source_order', 'Existing B7 config_jsonb order'
  )
FROM waste_type_version wtv
CROSS JOIN ordered_options oo
ON CONFLICT (version_id, option_code) DO UPDATE
  SET sort_order = EXCLUDED.sort_order,
      is_active = TRUE,
      metadata_jsonb = EXCLUDED.metadata_jsonb;

WITH waste_type_version AS (
  SELECT id
  FROM public.lookup_version
  WHERE source_code = 'waste_type'
    AND version_code = 'EFRAG_VSME_2025'
),
preferred_question AS (
  SELECT dq.id
  FROM public.disclosure_question dq
  WHERE dq.section_code = 'B7'
    AND COALESCE(dq.framework, 'VSME') = 'VSME'
    AND (
      UPPER(COALESCE(trim(dq.code), '')) = 'WASTEDIVERTEDTORECYCLEORREUSEMASS'
      OR UPPER(COALESCE(trim(dq.vsme_datapoint_id), '')) = 'WASTEDIVERTEDTORECYCLEORREUSEMASS'
    )
    AND jsonb_typeof(dq.config_jsonb -> 'waste_type_options') = 'array'
  ORDER BY
    jsonb_array_length(dq.config_jsonb -> 'waste_type_options') DESC,
    dq.order_index NULLS LAST,
    dq.id
  LIMIT 1
),
source_options AS (
  SELECT DISTINCT
    trim(raw.raw_value) AS raw_value,
    raw.ordinality AS source_ordinality
  FROM public.disclosure_question dq
  CROSS JOIN LATERAL jsonb_array_elements_text(dq.config_jsonb -> 'waste_type_options') WITH ORDINALITY AS raw(raw_value, ordinality)
  WHERE dq.id = (SELECT id FROM preferred_question)
    AND COALESCE(trim(raw.raw_value), '') <> ''
),
parsed_options AS (
  SELECT
    trim(
      COALESCE(
        NULLIF(split_part(raw_value, ' - ', 1), ''),
        raw_value
      )
    ) AS option_code,
    raw_value AS label,
    source_ordinality
  FROM source_options
),
dedup_parsed_options AS (
  SELECT DISTINCT ON (option_code)
    option_code,
    label,
    source_ordinality
  FROM parsed_options
  ORDER BY option_code, source_ordinality, label
),
ordered_options AS (
  SELECT
    lo.id AS option_id,
    lo.option_code,
    dop.label,
    lo.sort_order
  FROM public.lookup_option lo
  JOIN waste_type_version wtv
    ON wtv.id = lo.version_id
  JOIN dedup_parsed_options dop
    ON dop.option_code = lo.option_code
  WHERE lo.is_active = TRUE
)
INSERT INTO public.lookup_option_translation (
  option_id,
  language_code,
  label,
  description,
  metadata_jsonb
)
SELECT
  oo.option_id,
  'en',
  oo.label,
  NULL,
  jsonb_build_object('seed_source', 'disclosure_question.config_jsonb.waste_type_options')
FROM ordered_options oo
ON CONFLICT (option_id, language_code) DO UPDATE
  SET label = EXCLUDED.label,
      description = EXCLUDED.description,
      metadata_jsonb = EXCLUDED.metadata_jsonb;

-- Verification
-- 1) Lookup source/version exist
-- SELECT code, name, description, source_authority
-- FROM public.lookup_source
-- WHERE code = 'waste_type';

-- SELECT source_code, version_code, is_default, is_active, metadata_jsonb
-- FROM public.lookup_version
-- WHERE source_code = 'waste_type'
--   AND version_code = 'EFRAG_VSME_2025';

-- 2) waste_type_option_count
-- SELECT COUNT(*) AS waste_type_option_count
-- FROM public.lookup_option lo
-- JOIN public.lookup_version lv ON lv.id = lo.version_id
-- WHERE lv.source_code = 'waste_type'
--   AND lv.version_code = 'EFRAG_VSME_2025';

-- 3) first 20 options ordered by sort_order
-- SELECT lo.sort_order, lo.option_code, lot.label
-- FROM public.lookup_option lo
-- JOIN public.lookup_version lv ON lv.id = lo.version_id
-- LEFT JOIN public.lookup_option_translation lot
--   ON lot.option_id = lo.id
--  AND lot.language_code = 'en'
-- WHERE lv.source_code = 'waste_type'
--   AND lv.version_code = 'EFRAG_VSME_2025'
-- ORDER BY lo.sort_order, lo.option_code
-- LIMIT 20;

-- 4) missing saved waste codes must return 0 rows
-- SELECT DISTINCT rri.axis_identifier AS missing_saved_waste_code
-- FROM public.report_repeatable_instance rri
-- JOIN public.lookup_version lv
--   ON lv.source_code = 'waste_type'
--  AND lv.version_code = 'EFRAG_VSME_2025'
-- LEFT JOIN public.lookup_option lo
--   ON lo.version_id = lv.id
--  AND lo.option_code = rri.axis_identifier
-- WHERE rri.section_code = 'B7'
--   AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
--   AND COALESCE(trim(rri.axis_identifier), '') <> ''
--   AND lo.id IS NULL
-- ORDER BY rri.axis_identifier;
