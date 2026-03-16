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
