-- ============================================================================
-- B7 repeatable waste row context persistence (Phase 1, Option A)
-- - No schema changes
-- - No disclosure_answer writes
-- - Row context only in report_repeatable_instance
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_b7_waste_row(
  p_report_id UUID,
  p_sort_order INTEGER DEFAULT NULL,
  p_axis_identifier TEXT DEFAULT NULL,
  p_label TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_next_sort_order INTEGER;
  v_instance_id UUID;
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

  IF p_sort_order IS NULL THEN
    SELECT COALESCE(MAX(rri.sort_order), 0) + 1
    INTO v_next_sort_order
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE';
  ELSE
    IF p_sort_order <= 0 THEN
      RAISE EXCEPTION 'sort_order must be positive';
    END IF;
    v_next_sort_order := p_sort_order;
  END IF;

  INSERT INTO public.report_repeatable_instance (
    report_id,
    section_code,
    group_code,
    axis_identifier,
    sort_order,
    label,
    created_at,
    updated_at
  )
  VALUES (
    p_report_id,
    'B7',
    'B7_WASTE_GENERATED_TABLE',
    COALESCE(NULLIF(trim(p_axis_identifier), ''), 'waste_' || gen_random_uuid()::text),
    v_next_sort_order,
    NULLIF(trim(p_label), ''),
    now(),
    now()
  )
  RETURNING id INTO v_instance_id;

  RETURN v_instance_id;
END;
$$;

COMMENT ON FUNCTION public.create_b7_waste_row(UUID, INTEGER, TEXT, TEXT)
IS 'Creates B7 waste repeatable row in report_repeatable_instance and returns id.';

GRANT EXECUTE ON FUNCTION public.create_b7_waste_row(UUID, INTEGER, TEXT, TEXT) TO authenticated;


CREATE OR REPLACE FUNCTION public.update_b7_waste_row_context(
  p_report_id UUID,
  p_repeatable_instance_id UUID,
  p_axis_identifier TEXT,
  p_label TEXT,
  p_sort_order INTEGER DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_axis_identifier TEXT;
  v_label TEXT;
  v_updated_id UUID;
BEGIN
  IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id and repeatable_instance_id are required';
  END IF;

  v_axis_identifier := NULLIF(trim(p_axis_identifier), '');
  v_label := NULLIF(trim(p_label), '');

  IF v_axis_identifier IS NULL THEN
    RAISE EXCEPTION 'axis_identifier is required';
  END IF;

  IF v_label IS NULL THEN
    RAISE EXCEPTION 'label is required';
  END IF;

  IF p_sort_order IS NOT NULL AND p_sort_order <= 0 THEN
    RAISE EXCEPTION 'sort_order must be positive when provided';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 waste row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
      AND rri.id <> p_repeatable_instance_id
      AND lower(coalesce(trim(rri.axis_identifier), '')) = lower(v_axis_identifier)
  ) THEN
    RAISE EXCEPTION 'axis_identifier % already exists in B7 waste rows for report %', v_axis_identifier, p_report_id;
  END IF;

  UPDATE public.report_repeatable_instance rri
  SET axis_identifier = v_axis_identifier,
      label = v_label,
      sort_order = COALESCE(p_sort_order, rri.sort_order),
      updated_at = now()
  WHERE rri.id = p_repeatable_instance_id
    AND rri.report_id = p_report_id
    AND rri.section_code = 'B7'
    AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  RETURNING rri.id INTO v_updated_id;

  RETURN v_updated_id;
END;
$$;

COMMENT ON FUNCTION public.update_b7_waste_row_context(UUID, UUID, TEXT, TEXT, INTEGER)
IS 'Updates B7 waste repeatable row axis_identifier/label/sort_order only.';

GRANT EXECUTE ON FUNCTION public.update_b7_waste_row_context(UUID, UUID, TEXT, TEXT, INTEGER) TO authenticated;


CREATE OR REPLACE FUNCTION public.delete_b7_waste_row(
  p_report_id UUID,
  p_repeatable_instance_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_deleted_count INTEGER;
BEGIN
  IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id and repeatable_instance_id are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 waste row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  DELETE FROM public.disclosure_answer da
  USING public.disclosure_question q
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id
    AND q.id = da.question_id
    AND lower(coalesce(q.vsme_datapoint_id, '')) IN (
      lower('WasteDivertedToRecycleOrReuseMass'),
      lower('WasteDivertedToRecycleOrReuseVolume'),
      lower('WasteDirectedToDisposalMass'),
      lower('WasteDirectedToDisposalVolume')
    );

  DELETE FROM public.report_repeatable_instance rri
  WHERE rri.id = p_repeatable_instance_id
    AND rri.report_id = p_report_id
    AND rri.section_code = 'B7'
    AND rri.group_code = 'B7_WASTE_GENERATED_TABLE';

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  RETURN v_deleted_count > 0;
END;
$$;

COMMENT ON FUNCTION public.delete_b7_waste_row(UUID, UUID)
IS 'Deletes B7 waste repeatable row only (Phase 1: disclosure_answer untouched).';

GRANT EXECUTE ON FUNCTION public.delete_b7_waste_row(UUID, UUID) TO authenticated;


CREATE OR REPLACE FUNCTION public.save_b7_waste_diverted_answer(
  p_report_id UUID,
  p_repeatable_instance_id UUID,
  p_value_numeric NUMERIC DEFAULT NULL,
  p_unit TEXT DEFAULT NULL,
  p_clear BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_unit TEXT;
  v_mass_question_id UUID;
  v_volume_question_id UUID;
  v_target_question_id UUID;
  v_incompatible_question_id UUID;
  v_answer_id UUID;
BEGIN
  IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id and repeatable_instance_id are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 waste row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  SELECT q.id
  INTO v_mass_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND q.vsme_datapoint_id = 'WasteDivertedToRecycleOrReuseMass'
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_volume_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND q.vsme_datapoint_id = 'WasteDivertedToRecycleOrReuseVolume'
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_mass_question_id IS NULL OR v_volume_question_id IS NULL THEN
    RAISE EXCEPTION 'B7 diverted disclosure_question rows are missing';
  END IF;

  IF p_clear IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
      AND da.question_id IN (v_mass_question_id, v_volume_question_id);
    RETURN NULL;
  END IF;

  v_unit := lower(trim(coalesce(p_unit, '')));
  IF v_unit NOT IN ('kg', 't', 'm3') THEN
    RAISE EXCEPTION 'unit must be one of kg, t, m3';
  END IF;

  IF p_value_numeric IS NULL OR p_value_numeric < 0 THEN
    RAISE EXCEPTION 'value_numeric must be provided and >= 0';
  END IF;

  IF v_unit = 'm3' THEN
    v_target_question_id := v_volume_question_id;
    v_incompatible_question_id := v_mass_question_id;
  ELSE
    v_target_question_id := v_mass_question_id;
    v_incompatible_question_id := v_volume_question_id;
  END IF;

  INSERT INTO public.disclosure_answer (
    report_id,
    question_id,
    repeatable_instance_id,
    value_numeric,
    unit,
    value_jsonb
  )
  VALUES (
    p_report_id,
    v_target_question_id,
    p_repeatable_instance_id,
    p_value_numeric,
    v_unit,
    jsonb_build_object('source', 'user')
  )
  ON CONFLICT (report_id, question_id, repeatable_instance_id)
    WHERE repeatable_instance_id IS NOT NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive') || jsonb_build_object('source', 'user'),
        updated_at = now()
  RETURNING id INTO v_answer_id;

  DELETE FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id
    AND da.question_id = v_incompatible_question_id;

  RETURN v_answer_id;
END;
$$;

COMMENT ON FUNCTION public.save_b7_waste_diverted_answer(UUID, UUID, NUMERIC, TEXT, BOOLEAN)
IS 'Saves B7 diverted answer + unit for one repeatable row and enforces mass/volume exclusivity.';

GRANT EXECUTE ON FUNCTION public.save_b7_waste_diverted_answer(UUID, UUID, NUMERIC, TEXT, BOOLEAN) TO authenticated;


CREATE OR REPLACE FUNCTION public.save_b7_waste_disposal_answer(
  p_report_id UUID,
  p_repeatable_instance_id UUID,
  p_value_numeric NUMERIC DEFAULT NULL,
  p_unit TEXT DEFAULT NULL,
  p_clear BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_unit TEXT;
  v_mass_question_id UUID;
  v_volume_question_id UUID;
  v_target_question_id UUID;
  v_incompatible_question_id UUID;
  v_answer_id UUID;
BEGIN
  IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id and repeatable_instance_id are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 waste row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  SELECT q.id
  INTO v_mass_question_id
  FROM public.disclosure_question q
  WHERE (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('WasteDirectedToDisposalMass')
      OR lower(coalesce(q.code, '')) = lower('WasteDirectedToDisposalMass')
    )
  ORDER BY
    CASE WHEN q.section_code = 'B7' THEN 0 ELSE 1 END,
    q.order_index NULLS LAST,
    q.id
  LIMIT 1;

  SELECT q.id
  INTO v_volume_question_id
  FROM public.disclosure_question q
  WHERE (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('WasteDirectedToDisposalVolume')
      OR lower(coalesce(q.code, '')) = lower('WasteDirectedToDisposalVolume')
    )
  ORDER BY
    CASE WHEN q.section_code = 'B7' THEN 0 ELSE 1 END,
    q.order_index NULLS LAST,
    q.id
  LIMIT 1;

  IF v_mass_question_id IS NULL OR v_volume_question_id IS NULL THEN
    RAISE EXCEPTION 'B7 disposal disclosure_question rows are missing';
  END IF;

  IF p_clear IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
      AND da.question_id IN (v_mass_question_id, v_volume_question_id);
    RETURN NULL;
  END IF;

  v_unit := lower(trim(coalesce(p_unit, '')));
  IF v_unit NOT IN ('kg', 't', 'm3') THEN
    RAISE EXCEPTION 'unit must be one of kg, t, m3';
  END IF;

  IF p_value_numeric IS NULL OR p_value_numeric < 0 THEN
    RAISE EXCEPTION 'value_numeric must be provided and >= 0';
  END IF;

  IF v_unit = 'm3' THEN
    v_target_question_id := v_volume_question_id;
    v_incompatible_question_id := v_mass_question_id;
  ELSE
    v_target_question_id := v_mass_question_id;
    v_incompatible_question_id := v_volume_question_id;
  END IF;

  INSERT INTO public.disclosure_answer (
    report_id,
    question_id,
    repeatable_instance_id,
    value_numeric,
    unit,
    value_jsonb
  )
  VALUES (
    p_report_id,
    v_target_question_id,
    p_repeatable_instance_id,
    p_value_numeric,
    v_unit,
    jsonb_build_object('source', 'user')
  )
  ON CONFLICT (report_id, question_id, repeatable_instance_id)
    WHERE repeatable_instance_id IS NOT NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive') || jsonb_build_object('source', 'user'),
        updated_at = now()
  RETURNING id INTO v_answer_id;

  DELETE FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id
    AND da.question_id = v_incompatible_question_id;

  RETURN v_answer_id;
END;
$$;

COMMENT ON FUNCTION public.save_b7_waste_disposal_answer(UUID, UUID, NUMERIC, TEXT, BOOLEAN)
IS 'Saves B7 disposal answer + unit for one repeatable row and enforces mass/volume exclusivity.';

GRANT EXECUTE ON FUNCTION public.save_b7_waste_disposal_answer(UUID, UUID, NUMERIC, TEXT, BOOLEAN) TO authenticated;
