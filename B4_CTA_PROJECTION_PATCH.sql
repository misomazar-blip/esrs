-- ============================================================================
-- B4 TABLE CTA PROJECTION PATCH
-- ============================================================================
-- File: database/add_b4_repeatable_pollutant_persistence.sql
-- Function: get_vsme_ctas_for_report_v2 (lines 510-740)
--
-- Goal: Fix B4 counters to reflect ACTIVE-only medium semantics
-- - Exclude TypeOfPollutant from CTA counts
-- - Count media only when active (rows exist) or all three are N/A
-- - Add synthetic missing row for empty table (when not all-N/A)
-- - Preserve public metadata generic behavior
-- ============================================================================

-- NEW CTE INSERTION POINT: After energy_breakdown_completion_exclusions, before in_scope_questions
-- These CTEs prepare B4 context for filtering in in_scope_questions

-- ============================================================================
-- B4_MEDIUM_QUESTIONS: Map B4 media datapoints to question IDs
-- ============================================================================
b4_medium_questions AS (
  SELECT 
    q.id AS question_id,
    q.vsme_datapoint_id
  FROM disclosure_question q
  WHERE q.section_code = 'B4'
    AND q.vsme_datapoint_id IN (
      'AmountOfEmissionToAir',
      'AmountOfEmissionToWater',
      'AmountOfEmissionToSoil'
    )
),

-- ============================================================================
-- B4_ACTIVE_MEDIA: Media with at least one valid repeatable row
-- ============================================================================
b4_active_media AS (
  SELECT DISTINCT q.vsme_datapoint_id
  FROM disclosure_answer a
  JOIN disclosure_question q ON q.id = a.question_id
  WHERE a.report_id = p_report_id
    AND a.repeatable_instance_id IS NOT NULL
    AND q.section_code = 'B4'
    AND q.vsme_datapoint_id IN (
      'AmountOfEmissionToAir',
      'AmountOfEmissionToWater',
      'AmountOfEmissionToSoil'
    )
    AND (
      NULLIF(BTRIM(a.value_text), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    )
),

-- ============================================================================
-- B4_MEDIA_ALL_NA: Check if all three media are N/A (table-level N/A state)
-- ============================================================================
b4_media_all_na AS (
  SELECT
    COUNT(CASE 
      WHEN q.id IN (SELECT question_id FROM b4_medium_questions)
           AND EXISTS (
             SELECT 1 FROM disclosure_answer a
             WHERE a.question_id = q.id
               AND a.report_id = p_report_id
               AND a.repeatable_instance_id IS NULL
               AND COALESCE(LOWER(a.value_jsonb->>'na'), 'false') = 'true'
           )
      THEN 1 
    END) = 3 AS all_three_na
  FROM disclosure_question q
  WHERE q.section_code = 'B4'
),

-- ============================================================================
-- B4_TABLE_EMPTY_PROJECTION: Synthetic missing row for empty table without all-N/A
-- ============================================================================
b4_table_empty_projection AS (
  SELECT
    'B4'::TEXT AS section_code,
    'missing'::TEXT AS answer_state,
    TRUE AS is_synthetic_row
  WHERE NOT (SELECT all_three_na FROM b4_media_all_na)
    AND NOT EXISTS (SELECT 1 FROM b4_active_media)
),

-- ============================================================================
-- MODIFICATION TO in_scope_questions:
-- Add exclusion filter for:
--   1. TypeOfPollutant (supporting field, not CTA item)
--   2. Inactive B4 media (unless all three are N/A)
-- ============================================================================
-- ADD TO WHERE CLAUSE of in_scope_questions:
--   AND NOT q.vsme_datapoint_id = 'TypeOfPollutant'
--   AND NOT (
--     q.section_code = 'B4'
--     AND q.vsme_datapoint_id IN (
--       'AmountOfEmissionToAir',
--       'AmountOfEmissionToWater',
--       'AmountOfEmissionToSoil'
--     )
--     AND NOT EXISTS (SELECT 1 FROM b4_active_media WHERE vsme_datapoint_id = q.vsme_datapoint_id)
--     AND NOT (SELECT all_three_na FROM b4_media_all_na)
--   )

-- ============================================================================
-- MODIFICATION TO answer_states:
-- Union B4 synthetic row with generic answer states
-- ============================================================================
-- CHANGE answer_states FROM:
--   FROM in_scope_questions q
-- TO:
--   FROM (
--     SELECT q.question_id, q.section_code, q.vsme_datapoint_id, q.datapoint_kind
--     FROM in_scope_questions q
--     UNION ALL
--     SELECT 
--       NULL::UUID, 
--       section_code, 
--       NULL::TEXT, 
--       NULL::TEXT
--     FROM b4_table_empty_projection
--   ) q

-- ============================================================================
-- END PATCH
-- ============================================================================
