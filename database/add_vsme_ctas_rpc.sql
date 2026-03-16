-- ============================================================================
-- VSME CTAs RPC Function
-- ============================================================================
-- Returns call-to-action recommendations for VSME report navigation
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_vsme_ctas_for_report(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_sections JSONB;
  v_continue_section TEXT;
  v_suggested_section TEXT;
  v_result JSONB;
BEGIN
  -- Get all sections from the same effective dataset as questions RPC.
  SELECT jsonb_agg(
    jsonb_build_object(
      'section_code', section_code,
      'answered', answered,
      'total', total,
      'progress_ratio', CASE WHEN total > 0 THEN answered::NUMERIC / total::NUMERIC ELSE 0 END,
      'last_updated_at', last_updated_at
    ) ORDER BY 
      CASE section_code
        WHEN 'B1' THEN 1
        WHEN 'B2' THEN 2
        WHEN 'B8' THEN 3
        WHEN 'B3' THEN 4
        WHEN 'B4' THEN 5
        WHEN 'B5' THEN 6
        WHEN 'B6' THEN 7
        WHEN 'B7' THEN 8
        ELSE 99
      END
  ) INTO v_sections
  FROM (
    SELECT
      q.section_code,
      COUNT(*) AS total,
      COUNT(q.value_text) + COUNT(q.value_numeric) + COUNT(q.value_date) AS answered,
      MAX(q.updated_at) AS last_updated_at
    FROM public.get_vsme_questions_for_report_v2(p_report_id) q
    GROUP BY q.section_code
  ) sub;
  
  -- Find continue section (last section with activity, incomplete)
  SELECT section_code INTO v_continue_section
  FROM (
    SELECT
      q.section_code,
      COUNT(*) AS total,
      COUNT(q.value_text) + COUNT(q.value_numeric) + COUNT(q.value_date) AS answered,
      MAX(q.updated_at) AS last_updated
    FROM public.get_vsme_questions_for_report_v2(p_report_id) q
    GROUP BY q.section_code
    HAVING COUNT(q.value_text) + COUNT(q.value_numeric) + COUNT(q.value_date) < COUNT(*)
  ) sub
  WHERE last_updated IS NOT NULL
  ORDER BY last_updated DESC NULLS LAST
  LIMIT 1;
  
  -- Find suggested section (first incomplete in priority order)
  SELECT section_code INTO v_suggested_section
  FROM (
    SELECT
      q.section_code,
      COUNT(*) AS total,
      COUNT(q.value_text) + COUNT(q.value_numeric) + COUNT(q.value_date) AS answered,
      CASE q.section_code
        WHEN 'B1' THEN 1
        WHEN 'B2' THEN 2
        WHEN 'B8' THEN 3
        WHEN 'B3' THEN 4
        WHEN 'B4' THEN 5
        WHEN 'B5' THEN 6
        WHEN 'B6' THEN 7
        WHEN 'B7' THEN 8
        ELSE 99
      END AS priority
    FROM public.get_vsme_questions_for_report_v2(p_report_id) q
    GROUP BY q.section_code
    HAVING COUNT(q.value_text) + COUNT(q.value_numeric) + COUNT(q.value_date) < COUNT(*)
  ) sub
  ORDER BY priority
  LIMIT 1;
  
  -- Build result
  v_result := jsonb_build_object(
    'continue_section_code', COALESCE(v_continue_section, 'B1'),
    'suggested_section_code', COALESCE(v_suggested_section, 'B1'),
    'sections', COALESCE(v_sections, '[]'::JSONB)
  );
  
  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.get_vsme_ctas_for_report(UUID) IS 
  'Returns call-to-action recommendations with section progress for VSME report navigation';


-- ============================================================================
-- VSME CTAs RPC Function v2
-- ============================================================================
-- Returns explicit completion semantics per section.
-- NOTE: Keeps old get_vsme_ctas_for_report contract unchanged.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_vsme_ctas_for_report_v2(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_sections JSONB;
  v_continue_section TEXT;
  v_suggested_section TEXT;
  v_result JSONB;
BEGIN
  WITH section_stats AS (
    SELECT
      q.section_code,
      COUNT(*) AS total,
      COUNT(*) FILTER (
        WHERE COALESCE(LOWER(q.value_jsonb->>'na'), 'false') = 'true'
      ) AS na_count,
      COUNT(*) FILTER (
        WHERE COALESCE(LOWER(q.value_jsonb->>'na'), 'false') <> 'true'
          AND (
            q.value_boolean IS NOT NULL
            OR q.value_numeric IS NOT NULL
            OR q.value_integer IS NOT NULL
            OR q.value_date IS NOT NULL
            OR NULLIF(BTRIM(COALESCE(q.value_text, '')), '') IS NOT NULL
          )
      ) AS answered_count,
      MAX(q.updated_at) AS last_updated_at
    FROM public.get_vsme_questions_for_report_v2(p_report_id) q
    WHERE COALESCE(q.datapoint_kind, 'fact') <> 'xbrl_technical'
      AND q.vsme_datapoint_id NOT IN (
        'GrossScope3GreenhouseGasEmissions',
        'TotalGrossLocationBasedGHGEmissions',
        'TotalGrossMarketBasedGHGEmissions',
        'TotalLocationBasedGreenhouseGasEmissionsIntensityValue',
        'TotalMarketBasedGreenhouseGasEmissionsIntensityValue'
      )
    GROUP BY q.section_code
  ),
  normalized AS (
    SELECT
      s.section_code,
      s.total,
      s.answered_count,
      s.na_count,
      (s.answered_count + s.na_count) AS completed,
      GREATEST(s.total - (s.answered_count + s.na_count), 0) AS missing_count,
      CASE
        WHEN s.total > 0 THEN (s.answered_count + s.na_count)::NUMERIC / s.total::NUMERIC
        ELSE 0
      END AS progress_ratio,
      s.last_updated_at,
      CASE s.section_code
        WHEN 'B1' THEN 1
        WHEN 'B2' THEN 2
        WHEN 'B8' THEN 3
        WHEN 'B3' THEN 4
        WHEN 'B4' THEN 5
        WHEN 'B5' THEN 6
        WHEN 'B6' THEN 7
        WHEN 'B7' THEN 8
        ELSE 99
      END AS priority
    FROM section_stats s
  )
  SELECT
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'section_code', n.section_code,
            'total', n.total,
            'completed', n.completed,
            'answered_count', n.answered_count,
            'na_count', n.na_count,
            'missing_count', n.missing_count,
            'progress_ratio', n.progress_ratio,
            'last_updated_at', n.last_updated_at
          )
          ORDER BY n.priority
        )
        FROM normalized n
      ),
      '[]'::JSONB
    ) AS sections,
    COALESCE(
      (
        SELECT n.section_code
        FROM normalized n
        WHERE n.completed < n.total
          AND n.last_updated_at IS NOT NULL
        ORDER BY n.last_updated_at DESC NULLS LAST
        LIMIT 1
      ),
      'B1'
    ) AS continue_section_code,
    COALESCE(
      (
        SELECT n.section_code
        FROM normalized n
        WHERE n.completed < n.total
        ORDER BY n.priority
        LIMIT 1
      ),
      'B1'
    ) AS suggested_section_code
  INTO v_sections, v_continue_section, v_suggested_section;

  v_result := jsonb_build_object(
    'continue_section_code', COALESCE(v_continue_section, 'B1'),
    'suggested_section_code', COALESCE(v_suggested_section, 'B1'),
    'sections', COALESCE(v_sections, '[]'::JSONB)
  );

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.get_vsme_ctas_for_report_v2(UUID) IS
  'Returns v2 CTA payload with explicit per-section completion semantics: total, completed, answered_count, na_count, missing_count, progress_ratio, last_updated_at.';
