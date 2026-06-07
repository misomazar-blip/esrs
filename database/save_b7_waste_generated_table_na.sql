-- ============================================================================
-- B7 table-level N/A toggle helper
-- Sets or clears NA on all B7 repeatable waste inputs and B7 derived totals.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.save_b7_waste_generated_table_na(
  p_report_id UUID,
  p_set_na BOOLEAN DEFAULT TRUE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_input_question_ids UUID[];
  v_total_question_ids UUID[];
  v_total_question_id UUID;
BEGIN
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'report_id is required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report r
    WHERE r.id = p_report_id
  ) THEN
    RAISE EXCEPTION 'report % does not exist', p_report_id;
  END IF;

  SELECT array_agg(q.id ORDER BY q.order_index NULLS LAST, q.id)
  INTO v_input_question_ids
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('WasteDivertedToRecycleOrReuseMass'),
      lower('WasteDirectedToDisposalMass'),
      lower('WasteDivertedToRecycleOrReuseVolume'),
      lower('WasteDirectedToDisposalVolume')
    );

  SELECT array_agg(q.id ORDER BY q.order_index NULLS LAST, q.id)
  INTO v_total_question_ids
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('TotalHazardousWasteGeneratedMass'),
      lower('TotalNonHazardousWasteGeneratedMass'),
      lower('TotalWasteGeneratedMass'),
      lower('TotalHazardousWasteGeneratedVolume'),
      lower('TotalNonHazardousWasteGeneratedVolume'),
      lower('TotalWasteGeneratedVolume')
    );

  IF v_input_question_ids IS NULL OR array_length(v_input_question_ids, 1) <> 4
    OR v_total_question_ids IS NULL OR array_length(v_total_question_ids, 1) <> 6 THEN
    RAISE EXCEPTION 'Missing one or more B7 table N/A questions';
  END IF;

  IF p_set_na IS TRUE THEN
    -- Update only existing repeatable input answers (do not create fake row datapoints).
    UPDATE public.disclosure_answer da
    SET value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'omitted_sensitive') || '{"na": true}'::jsonb,
        updated_at = now()
    FROM public.report_repeatable_instance rri
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = rri.id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
      AND da.question_id = ANY(v_input_question_ids);

    -- Derived totals are flat datapoints: ensure each row exists and is NA-marked.
    FOREACH v_total_question_id IN ARRAY v_total_question_ids LOOP
      UPDATE public.disclosure_answer da
      SET value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'omitted_sensitive') || '{"na": true}'::jsonb,
          updated_at = now()
      WHERE da.report_id = p_report_id
        AND da.repeatable_instance_id IS NULL
        AND da.question_id = v_total_question_id;

      IF NOT FOUND THEN
        INSERT INTO public.disclosure_answer (
          report_id,
          question_id,
          repeatable_instance_id,
          value_jsonb,
          updated_at
        ) VALUES (
          p_report_id,
          v_total_question_id,
          NULL,
          '{"na": true}'::jsonb,
          now()
        );
      END IF;
    END LOOP;
  ELSE
    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'na',
        updated_at = now()
    FROM public.report_repeatable_instance rri
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = rri.id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
      AND da.question_id = ANY(v_input_question_ids);

    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'na',
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NULL
      AND da.question_id = ANY(v_total_question_ids);

    PERFORM public.recalculate_b7_waste_totals(p_report_id);
  END IF;

  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.save_b7_waste_generated_table_na(UUID, BOOLEAN)
IS 'Sets or clears NA on B7 waste generated repeatable inputs and derived totals, then recomputes totals when NA is cleared.';

GRANT EXECUTE ON FUNCTION public.save_b7_waste_generated_table_na(UUID, BOOLEAN) TO authenticated;