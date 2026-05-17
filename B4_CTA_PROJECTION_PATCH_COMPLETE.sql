-- ============================================================================
-- EXACT SQL PATCH: B4 TABLE CTA PROJECTION
-- ============================================================================
-- File: database/add_b4_repeatable_pollutant_persistence.sql
-- Function: get_vsme_ctas_for_report_v2 (replace lines 510–720 entirely)
--
-- Modifications:
-- 1. Add B4-specific CTEs (b4_medium_questions, b4_active_media, b4_media_all_na, b4_table_empty_projection)
-- 2. Exclude TypeOfPollutant and inactive B4 media from in_scope_questions
-- 3. Union B4 synthetic missing row into answer_states
--
-- Architecture:
-- - B4 media (Air/Water/Soil) counted only when active (rows exist) or all three N/A
-- - TypeOfPollutant excluded entirely (supporting field, not CTA item)
-- - Empty table without all-N/A: synthetic missing row added (+1 Total, +1 Missing)
-- - Public metadata behavior preserved (counted generically)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_vsme_ctas_for_report_v2(
  p_report_id UUID
)
RETURNS TABLE (
  continue_section_code TEXT,
  suggested_section_code TEXT,
  sections JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result JSONB;
BEGIN
  WITH report_cfg AS (
    SELECT
      r.id,
      LOWER(COALESCE(r.vsme_mode, 'core')) AS vsme_mode,
      COALESCE(r.vsme_pack_codes, '{}'::TEXT[]) AS vsme_pack_codes
    FROM report r
    WHERE r.id = p_report_id
  ),
  scope_3_temp_exclusions AS (
    SELECT *
    FROM (VALUES
      ('GrossScope3GreenhouseGasEmissions'::TEXT),
      ('TotalGrossLocationBasedGHGEmissions'::TEXT),
      ('TotalGrossMarketBasedGHGEmissions'::TEXT),
      ('TotalLocationBasedGreenhouseGasEmissionsIntensityValue'::TEXT),
      ('TotalMarketBasedGreenhouseGasEmissionsIntensityValue'::TEXT)
    ) AS t(datapoint_id)
  ),
  energy_breakdown_completion_exclusions AS (
    SELECT *
    FROM (VALUES
      ('EnergyConsumptionFromElectricity'::TEXT),
      ('EnergyConsumptionFromSelfGeneratedElectricity'::TEXT),
      ('EnergyConsumptionFromFuels'::TEXT)
    ) AS t(datapoint_id)
  ),

  -- ========================================================================
  -- B4 CTA PROJECTION CTEs
  -- ========================================================================
  b4_medium_questions AS (
    -- Map B4 media datapoints to question IDs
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
  b4_active_media AS (
    -- Media with at least one valid repeatable row (answered value)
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
  b4_media_all_na AS (
    -- Check if all three media are N/A (table-level N/A state)
    SELECT
      COUNT(CASE 
        WHEN EXISTS (
          SELECT 1 FROM disclosure_answer a
          WHERE a.question_id = bq.question_id
            AND a.report_id = p_report_id
            AND a.repeatable_instance_id IS NULL
            AND COALESCE(LOWER(a.value_jsonb->>'na'), 'false') = 'true'
        )
        THEN 1 
      END) = 3 AS all_three_na
    FROM b4_medium_questions bq
  ),
  b4_table_empty_projection AS (
    -- Synthetic missing row for empty table without all-N/A
    SELECT
      'B4'::TEXT AS section_code,
      'missing'::TEXT AS answer_state
    WHERE NOT (SELECT all_three_na FROM b4_media_all_na)
      AND NOT EXISTS (SELECT 1 FROM b4_active_media)
  ),

  -- ========================================================================
  -- END B4 CTA PROJECTION CTEs
  -- ========================================================================

  in_scope_questions AS (
    SELECT
      q.id AS question_id,
      q.section_code,
      q.vsme_datapoint_id,
      dp.kind AS datapoint_kind
    FROM report_cfg rc
    JOIN disclosure_question q
      ON COALESCE(q.framework, 'VSME') = 'VSME'
    LEFT JOIN vsme_datapoint dp
      ON dp.id = q.vsme_datapoint_id
    WHERE
      q.vsme_datapoint_id IS NOT NULL
      AND (
        (rc.vsme_mode = 'core' AND COALESCE(dp.level, 'core') = 'core')
        OR
        (
          rc.vsme_mode = 'core_plus'
          AND (
            COALESCE(dp.level, 'core') = 'core'
            OR EXISTS (
              SELECT 1
              FROM vsme_datapoint_pack vdp
              WHERE vdp.datapoint_id = q.vsme_datapoint_id
                AND vdp.pack_code = ANY(rc.vsme_pack_codes)
            )
          )
        )
        OR
        (
          rc.vsme_mode = 'comprehensive'
          AND COALESCE(dp.level, 'core') IN ('core', 'comprehensive')
        )
      )
      AND COALESCE(dp.kind, 'fact') = 'fact'
      AND q.vsme_datapoint_id NOT IN (
        SELECT datapoint_id FROM scope_3_temp_exclusions
      )
      AND q.vsme_datapoint_id NOT IN (
        SELECT datapoint_id FROM energy_breakdown_completion_exclusions
      )
      AND NOT q.vsme_datapoint_id = 'TypeOfPollutant'
      AND NOT (
        q.section_code = 'B4'
        AND q.vsme_datapoint_id IN (
          'AmountOfEmissionToAir',
          'AmountOfEmissionToWater',
          'AmountOfEmissionToSoil'
        )
        AND NOT EXISTS (
          SELECT 1 FROM b4_active_media WHERE vsme_datapoint_id = q.vsme_datapoint_id
        )
        AND NOT (SELECT all_three_na FROM b4_media_all_na)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM question_interaction_rule ir
        LEFT JOIN disclosure_answer pa
          ON pa.question_id = ir.parent_question_id
         AND pa.report_id = rc.id
         AND pa.repeatable_instance_id IS NULL
        WHERE
          ir.child_question_id = q.id
          AND LOWER(COALESCE(ir.rule_type, '')) = 'conditional_child'
          AND (
            pa.id IS NULL
            OR COALESCE(pa.value_boolean::TEXT, pa.value_text, '')
               NOT ILIKE COALESCE(ir.config_jsonb->>'show_when_parent_value', '')
          )
      )
      AND NOT (
        COALESCE(q.config_jsonb->'activation'->>'type', '') = 'gate_parent_boolean'
        AND NOT EXISTS (
          SELECT 1
          FROM disclosure_question parent_q
          JOIN disclosure_answer parent_a
            ON parent_a.question_id = parent_q.id
           AND parent_a.report_id = rc.id
          WHERE parent_q.code = q.config_jsonb->'activation'->>'parent_code'
            AND parent_a.value_boolean IS TRUE
            AND COALESCE((parent_a.value_jsonb->>'na')::BOOLEAN, false) IS FALSE
            AND COALESCE((parent_a.value_jsonb->>'omitted_sensitive')::BOOLEAN, false) IS FALSE
        )
      )
  ),
  answer_rollup AS (
    SELECT
      da.question_id,
      BOOL_OR(COALESCE(LOWER(da.value_jsonb->>'omitted_sensitive') = 'true', FALSE)) AS has_omitted,
      BOOL_OR(COALESCE(LOWER(da.value_jsonb->>'na') = 'true', FALSE)) AS has_na,
      BOOL_OR(
        NULLIF(BTRIM(da.value_text), '') IS NOT NULL
        OR da.value_numeric IS NOT NULL
        OR da.value_integer IS NOT NULL
        OR da.value_date IS NOT NULL
        OR da.value_boolean IS NOT NULL
        OR da.value_number IS NOT NULL
      ) AS has_answered
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
    GROUP BY da.question_id
  ),
  answer_states AS (
    SELECT
      q.question_id,
      q.section_code,
      CASE
        WHEN COALESCE(ar.has_omitted, FALSE) THEN 'omitted'
        WHEN COALESCE(ar.has_na, FALSE) THEN 'na'
        WHEN COALESCE(ar.has_answered, FALSE) THEN 'answered'
        ELSE 'missing'
      END AS answer_state
    FROM in_scope_questions q
    LEFT JOIN answer_rollup ar
      ON ar.question_id = q.question_id
    UNION ALL
    -- B4 synthetic missing row for empty table without all-N/A
    SELECT
      NULL::UUID,
      section_code,
      answer_state
    FROM b4_table_empty_projection
  ),
  section_totals AS (
    SELECT
      section_code,
      COUNT(*) AS total,
      COUNT(CASE WHEN answer_state IN ('answered', 'na', 'omitted') THEN 1 END) AS completed,
      COUNT(CASE WHEN answer_state = 'answered' THEN 1 END) AS answered_count,
      COUNT(CASE WHEN answer_state = 'na' THEN 1 END) AS na_count,
      COUNT(CASE WHEN answer_state = 'omitted' THEN 1 END) AS omitted_count,
      COUNT(CASE WHEN answer_state = 'missing' THEN 1 END) AS missing_count,
      NOW() AS last_updated_at
    FROM answer_states
    GROUP BY section_code
  ),
  sections_json AS (
    SELECT
      JSON_AGG(
        JSON_BUILD_OBJECT(
          'section_code', section_code,
          'total', total,
          'completed', completed,
          'answered_count', answered_count,
          'na_count', na_count,
          'omitted_count', omitted_count,
          'missing_count', missing_count,
          'progress_ratio', CASE WHEN total > 0 THEN ROUND((completed::NUMERIC / total), 10) ELSE 1.0 END,
          'last_updated_at', last_updated_at
        ) ORDER BY section_code
      ) AS sections_array
    FROM section_totals
  ),
  continue_suggest AS (
    SELECT
      (
        SELECT section_code
        FROM section_totals
        WHERE missing_count > 0
        ORDER BY section_code
        LIMIT 1
      ) AS continue_section,
      (
        SELECT section_code
        FROM section_totals
        WHERE completed < total
        ORDER BY missing_count DESC, section_code
        LIMIT 1
      ) AS suggested_section
  )
  SELECT
    JSON_BUILD_OBJECT(
      'continue_section_code', COALESCE(cs.continue_section, ''),
      'suggested_section_code', COALESCE(cs.suggested_section, ''),
      'sections', COALESCE(sj.sections_array, '[]'::JSON)
    )
  INTO v_result
  FROM sections_json sj, continue_suggest cs;

  RETURN QUERY
  SELECT
    (v_result->>'continue_section_code')::TEXT,
    (v_result->>'suggested_section_code')::TEXT,
    (v_result->'sections')::JSONB;
END;
$$;

COMMENT ON FUNCTION public.get_vsme_ctas_for_report_v2(UUID)
IS 'Authoritative CTA completion dataset v2. Excludes xbrl_technical, temporary Scope 3 exclusions, B3 energy breakdown completion exclusions, INACTIVE conditional_child and gate_parent_boolean children, TypeOfPollutant, and inactive B4 media; aggregates answer-state per question_id across all answers; adds B4 table synthetic missing row when empty without all-N/A.';
