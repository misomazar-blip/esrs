-- ============================================================================
-- B7 derived aggregate totals recompute
-- Persists non-repeatable fact answers for B7 totals with source=system metadata.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recalculate_b7_waste_totals(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_haz_mass NUMERIC;
  v_nonhaz_mass NUMERIC;
  v_total_mass NUMERIC;
  v_haz_volume NUMERIC;
  v_nonhaz_volume NUMERIC;
  v_total_volume NUMERIC;

  v_has_haz_mass BOOLEAN;
  v_has_nonhaz_mass BOOLEAN;
  v_has_total_mass BOOLEAN;
  v_has_haz_volume BOOLEAN;
  v_has_nonhaz_volume BOOLEAN;
  v_has_total_volume BOOLEAN;

  v_q_haz_mass UUID;
  v_q_nonhaz_mass UUID;
  v_q_total_mass UUID;
  v_q_haz_volume UUID;
  v_q_nonhaz_volume UUID;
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
    SELECT
      rri.id,
      lower(coalesce(rri.label, '')) AS label_lc
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ),
  normalized_answers AS (
    SELECT
      CASE
        WHEN lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
          lower('WasteDivertedToRecycleOrReuseMass'),
          lower('WasteDirectedToDisposalMass')
        ) THEN
          CASE
            WHEN lower(coalesce(da.unit, '')) = 'kg' THEN da.value_numeric / 1000.0
            ELSE da.value_numeric
          END
        ELSE da.value_numeric
      END AS value_numeric,
      CASE
        WHEN lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
          lower('WasteDivertedToRecycleOrReuseMass'),
          lower('WasteDirectedToDisposalMass')
        ) THEN 'mass'
        WHEN lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
          lower('WasteDivertedToRecycleOrReuseVolume'),
          lower('WasteDirectedToDisposalVolume')
        ) THEN 'volume'
        ELSE NULL
      END AS mode,
      CASE
        WHEN b7.label_lc ~ 'non[ -]?hazardous' THEN 'nonhaz'
        WHEN b7.label_lc ~ 'hazardous' THEN 'haz'
        ELSE 'other'
      END AS hazard_kind
    FROM public.disclosure_answer da
    JOIN public.disclosure_question q
      ON q.id = da.question_id
    JOIN b7_rows b7
      ON b7.id = da.repeatable_instance_id
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NOT NULL
      AND da.value_numeric IS NOT NULL
      AND coalesce((da.value_jsonb ->> 'na')::boolean, false) = false
      AND coalesce((da.value_jsonb ->> 'omitted_sensitive')::boolean, false) = false
      AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
        lower('WasteDivertedToRecycleOrReuseMass'),
        lower('WasteDirectedToDisposalMass'),
        lower('WasteDivertedToRecycleOrReuseVolume'),
        lower('WasteDirectedToDisposalVolume')
      )
  )
  SELECT
    SUM(value_numeric) FILTER (WHERE mode = 'mass' AND hazard_kind = 'haz'),
    SUM(value_numeric) FILTER (WHERE mode = 'mass' AND hazard_kind = 'nonhaz'),
    SUM(value_numeric) FILTER (WHERE mode = 'mass'),
    SUM(value_numeric) FILTER (WHERE mode = 'volume' AND hazard_kind = 'haz'),
    SUM(value_numeric) FILTER (WHERE mode = 'volume' AND hazard_kind = 'nonhaz'),
    SUM(value_numeric) FILTER (WHERE mode = 'volume'),
    COUNT(*) FILTER (WHERE mode = 'mass' AND hazard_kind = 'haz') > 0,
    COUNT(*) FILTER (WHERE mode = 'mass' AND hazard_kind = 'nonhaz') > 0,
    COUNT(*) FILTER (WHERE mode = 'mass') > 0,
    COUNT(*) FILTER (WHERE mode = 'volume' AND hazard_kind = 'haz') > 0,
    COUNT(*) FILTER (WHERE mode = 'volume' AND hazard_kind = 'nonhaz') > 0,
    COUNT(*) FILTER (WHERE mode = 'volume') > 0
  INTO
    v_haz_mass,
    v_nonhaz_mass,
    v_total_mass,
    v_haz_volume,
    v_nonhaz_volume,
    v_total_volume,
    v_has_haz_mass,
    v_has_nonhaz_mass,
    v_has_total_mass,
    v_has_haz_volume,
    v_has_nonhaz_volume,
    v_has_total_volume
  FROM normalized_answers;

  SELECT q.id INTO v_q_haz_mass
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalHazardousWasteGeneratedMass')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_q_nonhaz_mass
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalNonHazardousWasteGeneratedMass')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_q_total_mass
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalWasteGeneratedMass')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_q_haz_volume
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalHazardousWasteGeneratedVolume')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_q_nonhaz_volume
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalNonHazardousWasteGeneratedVolume')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id INTO v_q_total_volume
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower('TotalWasteGeneratedVolume')
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_q_haz_mass IS NULL
    OR v_q_nonhaz_mass IS NULL
    OR v_q_total_mass IS NULL
    OR v_q_haz_volume IS NULL
    OR v_q_nonhaz_volume IS NULL
    OR v_q_total_volume IS NULL THEN
    RAISE EXCEPTION 'Missing one or more B7 derived total questions';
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
    v_q_haz_mass,
    NULL,
    CASE
      WHEN v_has_haz_mass THEN v_haz_mass
      WHEN v_has_nonhaz_mass THEN 0
      ELSE NULL
    END,
    't',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_WASTE_GENERATED_TABLE'
    )
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE'),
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
    v_q_nonhaz_mass,
    NULL,
    CASE WHEN v_has_nonhaz_mass THEN v_nonhaz_mass ELSE NULL END,
    't',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_WASTE_GENERATED_TABLE'
    )
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE'),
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
    v_q_total_mass,
    NULL,
    CASE WHEN v_has_total_mass THEN v_total_mass ELSE NULL END,
    't',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_WASTE_GENERATED_TABLE'
    )
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE'),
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
    v_q_haz_volume,
    NULL,
    CASE
      WHEN v_has_haz_volume THEN v_haz_volume
      WHEN v_has_nonhaz_volume THEN 0
      ELSE NULL
    END,
    'm3',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_WASTE_GENERATED_TABLE'
    )
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE'),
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
    v_q_nonhaz_volume,
    NULL,
    CASE WHEN v_has_nonhaz_volume THEN v_nonhaz_volume ELSE NULL END,
    'm3',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_WASTE_GENERATED_TABLE'
    )
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE'),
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
    CASE WHEN v_has_total_volume THEN v_total_volume ELSE NULL END,
    'm3',
    jsonb_build_object(
      'source', 'system',
      'derived', true,
      'derived_from', 'B7_WASTE_GENERATED_TABLE'
    )
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_numeric = EXCLUDED.value_numeric,
        unit = EXCLUDED.unit,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
          || jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE'),
        updated_at = now();

  RETURN jsonb_build_object(
    'TotalHazardousWasteGeneratedMass', CASE
      WHEN v_has_haz_mass THEN v_haz_mass
      WHEN v_has_nonhaz_mass THEN 0
      ELSE NULL
    END,
    'TotalNonHazardousWasteGeneratedMass', CASE WHEN v_has_nonhaz_mass THEN v_nonhaz_mass ELSE NULL END,
    'TotalWasteGeneratedMass', CASE WHEN v_has_total_mass THEN v_total_mass ELSE NULL END,
    'TotalHazardousWasteGeneratedVolume', CASE
      WHEN v_has_haz_volume THEN v_haz_volume
      WHEN v_has_nonhaz_volume THEN 0
      ELSE NULL
    END,
    'TotalNonHazardousWasteGeneratedVolume', CASE WHEN v_has_nonhaz_volume THEN v_nonhaz_volume ELSE NULL END,
    'TotalWasteGeneratedVolume', CASE WHEN v_has_total_volume THEN v_total_volume ELSE NULL END
  );
END;
$$;

COMMENT ON FUNCTION public.recalculate_b7_waste_totals(UUID)
IS 'Recomputes B7 hazardous/non-hazardous and total waste aggregates (mass/volume) and persists them as derived system answers; hazardous totals are 0 when the branch has non-hazardous input but no hazardous input, and NULL when the branch is untouched.';

GRANT EXECUTE ON FUNCTION public.recalculate_b7_waste_totals(UUID) TO authenticated;

-- Verification query for one report id
-- Replace :report_id with UUID in your SQL client.
-- SELECT
--   q.vsme_datapoint_id,
--   q.code,
--   a.value_numeric,
--   a.value_jsonb,
--   a.updated_at
-- FROM public.disclosure_answer a
-- JOIN public.disclosure_question q ON q.id = a.question_id
-- WHERE a.report_id = :report_id
--   AND a.repeatable_instance_id IS NULL
--   AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
--     lower('TotalHazardousWasteGeneratedMass'),
--     lower('TotalNonHazardousWasteGeneratedMass'),
--     lower('TotalWasteGeneratedMass'),
--     lower('TotalHazardousWasteGeneratedVolume'),
--     lower('TotalNonHazardousWasteGeneratedVolume'),
--     lower('TotalWasteGeneratedVolume')
--   )
-- ORDER BY q.vsme_datapoint_id NULLS LAST, q.code;
