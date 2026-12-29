-- ============================================================================
-- B7 Table 3: Annual mass-flow of relevant materials
-- Repeatable row helpers + derived totals recompute + table-level NA helper
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_b7_relevant_material_row(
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
    SELECT 1 FROM public.report r WHERE r.id = p_report_id
  ) THEN
    RAISE EXCEPTION 'report % does not exist', p_report_id;
  END IF;

  IF p_sort_order IS NULL THEN
    SELECT COALESCE(MAX(rri.sort_order), 0) + 1
    INTO v_next_sort_order
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE';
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
    'B7_RELEVANT_MATERIALS_TABLE',
    COALESCE(NULLIF(trim(p_axis_identifier), ''), 'material_' || gen_random_uuid()::text),
    v_next_sort_order,
    NULLIF(trim(p_label), ''),
    now(),
    now()
  )
  RETURNING id INTO v_instance_id;

  RETURN v_instance_id;
END;
$$;

COMMENT ON FUNCTION public.create_b7_relevant_material_row(UUID, INTEGER, TEXT, TEXT)
IS 'Creates B7 relevant material repeatable row in report_repeatable_instance and returns id.';

GRANT EXECUTE ON FUNCTION public.create_b7_relevant_material_row(UUID, INTEGER, TEXT, TEXT) TO authenticated;


CREATE OR REPLACE FUNCTION public.update_b7_relevant_material_row_context(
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
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 relevant material row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
      AND rri.id <> p_repeatable_instance_id
      AND lower(coalesce(trim(rri.axis_identifier), '')) = lower(v_axis_identifier)
  ) THEN
    RAISE EXCEPTION 'axis_identifier % already exists in B7 relevant material rows for report %', v_axis_identifier, p_report_id;
  END IF;

  UPDATE public.report_repeatable_instance rri
  SET axis_identifier = v_axis_identifier,
      label = v_label,
      sort_order = COALESCE(p_sort_order, rri.sort_order),
      updated_at = now()
  WHERE rri.id = p_repeatable_instance_id
    AND rri.report_id = p_report_id
    AND rri.section_code = 'B7'
    AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  RETURNING rri.id INTO v_updated_id;

  RETURN v_updated_id;
END;
$$;

COMMENT ON FUNCTION public.update_b7_relevant_material_row_context(UUID, UUID, TEXT, TEXT, INTEGER)
IS 'Updates B7 relevant material repeatable row axis_identifier/label/sort_order only.';

GRANT EXECUTE ON FUNCTION public.update_b7_relevant_material_row_context(UUID, UUID, TEXT, TEXT, INTEGER) TO authenticated;


CREATE OR REPLACE FUNCTION public.delete_b7_relevant_material_row(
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
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 relevant material row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  DELETE FROM public.disclosure_answer da
  USING public.disclosure_question q
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id
    AND q.id = da.question_id
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('NameOfMaterialUsed'),
      lower('WeightOfMaterialUsed'),
      lower('VolumeOfMaterialUsed')
    );

  DELETE FROM public.report_repeatable_instance rri
  WHERE rri.id = p_repeatable_instance_id
    AND rri.report_id = p_report_id
    AND rri.section_code = 'B7'
    AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE';

  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;
  RETURN v_deleted_count > 0;
END;
$$;

COMMENT ON FUNCTION public.delete_b7_relevant_material_row(UUID, UUID)
IS 'Deletes B7 relevant material repeatable row and row-scoped answers.';

GRANT EXECUTE ON FUNCTION public.delete_b7_relevant_material_row(UUID, UUID) TO authenticated;


CREATE OR REPLACE FUNCTION public.save_b7_relevant_material_answer(
  p_report_id UUID,
  p_repeatable_instance_id UUID,
  p_name_text TEXT DEFAULT NULL,
  p_value_numeric NUMERIC DEFAULT NULL,
  p_unit TEXT DEFAULT NULL,
  p_clear_numeric BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_name_question_id UUID;
  v_weight_question_id UUID;
  v_volume_question_id UUID;
  v_target_question_id UUID;
  v_incompatible_question_id UUID;
  v_unit TEXT;
  v_name_text TEXT;
  v_numeric_answer_id UUID;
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
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 relevant material row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  SELECT q.id INTO v_name_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('NameOfMaterialUsed')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_weight_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('WeightOfMaterialUsed')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_volume_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('VolumeOfMaterialUsed')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_name_question_id IS NULL OR v_weight_question_id IS NULL OR v_volume_question_id IS NULL THEN
    RAISE EXCEPTION 'Missing one or more B7 relevant material disclosure_question rows';
  END IF;

  v_name_text := NULLIF(trim(p_name_text), '');

  IF v_name_text IS NULL THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
      AND da.question_id = v_name_question_id;
  ELSE
    INSERT INTO public.disclosure_answer (
      report_id,
      question_id,
      repeatable_instance_id,
      value_text,
      value_jsonb
    )
    VALUES (
      p_report_id,
      v_name_question_id,
      p_repeatable_instance_id,
      v_name_text,
      jsonb_build_object('source', 'user')
    )
    ON CONFLICT (report_id, question_id, repeatable_instance_id)
      WHERE repeatable_instance_id IS NOT NULL
    DO UPDATE
      SET value_text = EXCLUDED.value_text,
          value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
            || jsonb_build_object('source', 'user'),
          updated_at = now();
  END IF;

  IF p_clear_numeric IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
      AND da.question_id IN (v_weight_question_id, v_volume_question_id);

    RETURN NULL;
  END IF;

  IF p_value_numeric IS NULL AND NULLIF(trim(coalesce(p_unit, '')), '') IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_value_numeric IS NULL OR p_value_numeric < 0 THEN
    RAISE EXCEPTION 'value_numeric must be provided and >= 0';
  END IF;

  v_unit := lower(trim(coalesce(p_unit, '')));
  IF v_unit NOT IN ('kg', 't', 'm3') THEN
    RAISE EXCEPTION 'unit must be one of kg, t, m3';
  END IF;

  IF v_unit = 'm3' THEN
    v_target_question_id := v_volume_question_id;
    v_incompatible_question_id := v_weight_question_id;
  ELSE
    v_target_question_id := v_weight_question_id;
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
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'user'),
        updated_at = now()
  RETURNING id INTO v_numeric_answer_id;

  DELETE FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id
    AND da.question_id = v_incompatible_question_id;

  RETURN v_numeric_answer_id;
END;
$$;

COMMENT ON FUNCTION public.save_b7_relevant_material_answer(UUID, UUID, TEXT, NUMERIC, TEXT, BOOLEAN)
IS 'Saves B7 relevant material name and one active numeric branch (weight/volume) for a repeatable row.';

GRANT EXECUTE ON FUNCTION public.save_b7_relevant_material_answer(UUID, UUID, TEXT, NUMERIC, TEXT, BOOLEAN) TO authenticated;


CREATE OR REPLACE FUNCTION public.recalculate_b7_relevant_material_totals(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_total_mass_t NUMERIC;
  v_total_volume_m3 NUMERIC;
  v_has_mass BOOLEAN;
  v_has_volume BOOLEAN;
  v_mass_has_omitted_input BOOLEAN := FALSE;
  v_volume_has_omitted_input BOOLEAN := FALSE;
  v_q_total_mass UUID;
  v_q_total_volume UUID;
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

  WITH b7_rows AS (
    SELECT rri.id
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  ),
  normalized_answers AS (
    SELECT
      CASE
        WHEN lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('WeightOfMaterialUsed') THEN
          CASE
            WHEN lower(coalesce(da.unit, '')) = 'kg' THEN da.value_numeric / 1000.0
            ELSE da.value_numeric
          END
        ELSE da.value_numeric
      END AS value_numeric,
      CASE
        WHEN lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('WeightOfMaterialUsed') THEN 'mass'
        WHEN lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('VolumeOfMaterialUsed') THEN 'volume'
        ELSE NULL
      END AS mode,
      coalesce((da.value_jsonb ->> 'omitted_sensitive')::boolean, false) AS is_omitted
    FROM public.disclosure_answer da
    JOIN public.disclosure_question q
      ON q.id = da.question_id
    JOIN b7_rows b7
      ON b7.id = da.repeatable_instance_id
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NOT NULL
      AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
        lower('WeightOfMaterialUsed'),
        lower('VolumeOfMaterialUsed')
      )
      AND coalesce((da.value_jsonb ->> 'na')::boolean, false) = false
  )
  SELECT
    CASE WHEN COUNT(*) FILTER (WHERE mode = 'mass' AND is_omitted AND value_numeric IS NULL) > 0
      THEN NULL ELSE SUM(value_numeric) FILTER (WHERE mode = 'mass') END,
    CASE WHEN COUNT(*) FILTER (WHERE mode = 'volume' AND is_omitted AND value_numeric IS NULL) > 0
      THEN NULL ELSE SUM(value_numeric) FILTER (WHERE mode = 'volume') END,
    COUNT(*) FILTER (WHERE mode = 'mass') > 0,
    COUNT(*) FILTER (WHERE mode = 'volume') > 0
  INTO
    v_total_mass_t,
    v_total_volume_m3,
    v_has_mass,
    v_has_volume
  FROM normalized_answers;

  WITH b7_rows AS (
    SELECT rri.id
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  )
  SELECT
    BOOL_OR(
      lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('WeightOfMaterialUsed')
      AND coalesce((da.value_jsonb ->> 'omitted_sensitive')::boolean, false) = true
    ),
    BOOL_OR(
      lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('VolumeOfMaterialUsed')
      AND coalesce((da.value_jsonb ->> 'omitted_sensitive')::boolean, false) = true
    )
  INTO
    v_mass_has_omitted_input,
    v_volume_has_omitted_input
  FROM public.disclosure_answer da
  JOIN public.disclosure_question q
    ON q.id = da.question_id
  JOIN b7_rows b7
    ON b7.id = da.repeatable_instance_id
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id IS NOT NULL
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('WeightOfMaterialUsed'),
      lower('VolumeOfMaterialUsed')
    );

  v_mass_has_omitted_input := coalesce(v_mass_has_omitted_input, false);
  v_volume_has_omitted_input := coalesce(v_volume_has_omitted_input, false);

  SELECT q.id INTO v_q_total_mass
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalMassOfMaterialUsed')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_q_total_volume
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalVolumeOfMaterialUsed')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_q_total_mass IS NULL OR v_q_total_volume IS NULL THEN
    RAISE EXCEPTION 'Missing one or more B7 relevant material total questions';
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
    v_q_total_mass,
    NULL,
    CASE WHEN v_has_mass THEN v_total_mass_t ELSE NULL END,
    't',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_RELEVANT_MATERIALS_TABLE'
    ) || CASE
      WHEN v_mass_has_omitted_input THEN jsonb_build_object('omitted_sensitive', true)
      ELSE '{}'::jsonb
    END
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_RELEVANT_MATERIALS_TABLE')
          || CASE
            WHEN v_mass_has_omitted_input THEN jsonb_build_object('omitted_sensitive', true)
            ELSE '{}'::jsonb
          END,
        updated_at = now();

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
    v_q_total_volume,
    NULL,
    CASE WHEN v_has_volume THEN v_total_volume_m3 ELSE NULL END,
    'm3',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_RELEVANT_MATERIALS_TABLE'
    ) || CASE
      WHEN v_volume_has_omitted_input THEN jsonb_build_object('omitted_sensitive', true)
      ELSE '{}'::jsonb
    END
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_RELEVANT_MATERIALS_TABLE')
          || CASE
            WHEN v_volume_has_omitted_input THEN jsonb_build_object('omitted_sensitive', true)
            ELSE '{}'::jsonb
          END,
        updated_at = now();

  RETURN jsonb_build_object(
    'TotalMassOfMaterialUsed', CASE WHEN v_has_mass THEN v_total_mass_t ELSE NULL END,
    'TotalVolumeOfMaterialUsed', CASE WHEN v_has_volume THEN v_total_volume_m3 ELSE NULL END
  );
END;
$$;

COMMENT ON FUNCTION public.recalculate_b7_relevant_material_totals(UUID)
IS 'Recomputes B7 relevant material totals, including stored omitted values and excluding N/A values. Missing omitted values prevent a complete numeric total.';

GRANT EXECUTE ON FUNCTION public.recalculate_b7_relevant_material_totals(UUID) TO authenticated;


CREATE OR REPLACE FUNCTION public.save_b7_relevant_materials_table_na(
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
      lower('NameOfMaterialUsed'),
      lower('WeightOfMaterialUsed'),
      lower('VolumeOfMaterialUsed')
    );

  SELECT array_agg(q.id ORDER BY q.order_index NULLS LAST, q.id)
  INTO v_total_question_ids
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('TotalMassOfMaterialUsed'),
      lower('TotalVolumeOfMaterialUsed')
    );

  IF v_input_question_ids IS NULL OR array_length(v_input_question_ids, 1) <> 3
    OR v_total_question_ids IS NULL OR array_length(v_total_question_ids, 1) <> 2 THEN
    RAISE EXCEPTION 'Missing one or more B7 relevant material table N/A questions';
  END IF;

  IF p_set_na IS TRUE THEN
    UPDATE public.disclosure_answer da
    SET value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'omitted_sensitive') || '{"na": true}'::jsonb,
        updated_at = now()
    FROM public.report_repeatable_instance rri
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = rri.id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
      AND da.question_id = ANY(v_input_question_ids);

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
      AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
      AND da.question_id = ANY(v_input_question_ids);

    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'na',
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NULL
      AND da.question_id = ANY(v_total_question_ids);

    PERFORM public.recalculate_b7_relevant_material_totals(p_report_id);
  END IF;

  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.save_b7_relevant_materials_table_na(UUID, BOOLEAN)
IS 'Sets or clears NA on B7 relevant material repeatable inputs and derived totals, then recomputes totals when NA is cleared.';

GRANT EXECUTE ON FUNCTION public.save_b7_relevant_materials_table_na(UUID, BOOLEAN) TO authenticated;
