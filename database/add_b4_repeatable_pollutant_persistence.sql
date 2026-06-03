-- ============================================================================
-- B4 repeatable pollutant persistence
-- - Ensures TypeOfPollutant datapoint + question
-- - Adds B4 repeatable instance helper RPCs
-- - Adds B4 repeatable answer save RPC
-- - Patches CTA v2 to aggregate answer state per question_id across all answers
-- ============================================================================

-- 1) Ensure VSME datapoint: TypeOfPollutant
INSERT INTO public.vsme_datapoint (
  id,
  module,
  level,
  label_en,
  value_type,
  unit
)
VALUES (
  'TypeOfPollutant',
  'B4',
  'core',
  'Type of pollutant',
  'text',
  NULL
)
ON CONFLICT (id)
DO UPDATE SET
  module = EXCLUDED.module,
  level = EXCLUDED.level,
  label_en = EXCLUDED.label_en,
  value_type = EXCLUDED.value_type,
  unit = EXCLUDED.unit;


-- 2) Ensure disclosure_question for TypeOfPollutant in B4
DO $$
DECLARE
  v_topic_id UUID;
  v_framework TEXT;
  v_vsme_level TEXT;
  v_order_index INTEGER;
  v_pollutant_options JSONB;
BEGIN
  SELECT
    q.topic_id,
    COALESCE(q.framework, 'VSME'),
    COALESCE(q.vsme_level, 'core')
  INTO
    v_topic_id,
    v_framework,
    v_vsme_level
  FROM public.disclosure_question q
  WHERE q.section_code = 'B4'
    AND q.vsme_datapoint_id IN (
      'AmountOfEmissionToAir',
      'AmountOfEmissionToWater',
      'AmountOfEmissionToSoil'
    )
  ORDER BY q.order_index
  LIMIT 1;

  IF v_topic_id IS NULL THEN
    RAISE EXCEPTION 'Cannot ensure TypeOfPollutant question: no B4 template question found';
  END IF;

  SELECT COALESCE(MAX(q.order_index), 0) + 1
  INTO v_order_index
  FROM public.disclosure_question q
  WHERE q.section_code = 'B4';

  SELECT q.config_jsonb -> 'pollutant_options'
  INTO v_pollutant_options
  FROM public.disclosure_question q
  WHERE q.section_code = 'B4'
    AND q.vsme_datapoint_id IN (
      'AmountOfEmissionToAir',
      'AmountOfEmissionToWater',
      'AmountOfEmissionToSoil'
    )
    AND jsonb_typeof(q.config_jsonb -> 'pollutant_options') = 'array'
  ORDER BY q.order_index
  LIMIT 1;

  IF NOT EXISTS (
    SELECT 1
    FROM public.disclosure_question q
    WHERE q.section_code = 'B4'
      AND q.code = 'TypeOfPollutant'
  ) THEN
    INSERT INTO public.disclosure_question (
      topic_id,
      code,
      question_text,
      answer_type,
      order_index,
      config_jsonb,
      vsme_datapoint_id,
      framework,
      section_code,
      vsme_level,
      data_type,
      unit
    )
    VALUES (
      v_topic_id,
      'TypeOfPollutant',
      'Which pollutant are you reporting?',
      'text',
      v_order_index,
      jsonb_build_object(
        'kind', 'fact',
        'data_type', 'text',
        'allowed_units', NULL,
        'unit_required', false,
        'pollutant_options', v_pollutant_options
      ),
      'TypeOfPollutant',
      v_framework,
      'B4',
      v_vsme_level,
      'text',
      NULL
    );
  END IF;

  UPDATE public.disclosure_question q
  SET
    question_text = 'Which pollutant are you reporting?',
    answer_type = 'text',
    config_jsonb = (COALESCE(q.config_jsonb, '{}'::jsonb) || jsonb_build_object(
      'kind', 'fact',
      'data_type', 'text',
      'allowed_units', NULL,
      'unit_required', false,
      'pollutant_options', v_pollutant_options
    )),
    vsme_datapoint_id = 'TypeOfPollutant',
    section_code = 'B4',
    data_type = 'text',
    unit = NULL,
    framework = COALESCE(q.framework, 'VSME'),
    vsme_level = COALESCE(q.vsme_level, 'core'),
    updated_at = now()
  WHERE q.section_code = 'B4'
    AND q.code = 'TypeOfPollutant';
END;
$$;


-- 3) Helper RPC: create B4 repeatable pollutant instance
CREATE OR REPLACE FUNCTION public.create_b4_pollutant_instance(
  p_report_id UUID,
  p_sort_order INTEGER DEFAULT NULL,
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

  IF p_sort_order IS NULL THEN
    SELECT COALESCE(MAX(rri.sort_order), 0) + 1
    INTO v_next_sort_order
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B4'
      AND rri.group_code = 'PollutantsEmitted';
  ELSE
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
    'B4',
    'PollutantsEmitted',
    'pollutant_' || gen_random_uuid()::text,
    v_next_sort_order,
    p_label,
    now(),
    now()
  )
  RETURNING id INTO v_instance_id;

  RETURN v_instance_id;
END;
$$;

COMMENT ON FUNCTION public.create_b4_pollutant_instance(UUID, INTEGER, TEXT)
IS 'Creates a B4/PollutantsEmitted repeatable instance row and returns report_repeatable_instance.id.';

GRANT EXECUTE ON FUNCTION public.create_b4_pollutant_instance(UUID, INTEGER, TEXT) TO authenticated;


-- 4) Save RPC: repeatable B4 pollutant answer
CREATE OR REPLACE FUNCTION public.save_repeatable_b4_pollutant_answer(
  p_report_id UUID,
  p_question_id UUID,
  p_repeatable_instance_id UUID,
  p_value_text TEXT DEFAULT NULL,
  p_value_numeric NUMERIC DEFAULT NULL,
  p_value_integer INTEGER DEFAULT NULL,
  p_value_date DATE DEFAULT NULL,
  p_value_boolean BOOLEAN DEFAULT NULL,
  p_set_na BOOLEAN DEFAULT FALSE,
  p_set_omitted BOOLEAN DEFAULT FALSE,
  p_clear BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_answer_id UUID;
  v_answer_type TEXT;
  v_datapoint_id TEXT;
  v_datapoint_kind TEXT;
  v_has_typed_input BOOLEAN;
  v_typed_input_count INTEGER;
BEGIN
  IF p_report_id IS NULL OR p_question_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id, question_id, and repeatable_instance_id are required';
  END IF;

  -- Guardrail: repeatable instance must belong to this report and B4/PollutantsEmitted.
  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B4'
      AND rri.group_code = 'PollutantsEmitted'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B4/PollutantsEmitted row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  SELECT
    lower(coalesce(q.answer_type, '')),
    coalesce(q.vsme_datapoint_id, ''),
    lower(coalesce(dp.kind, 'fact'))
  INTO
    v_answer_type,
    v_datapoint_id,
    v_datapoint_kind
  FROM public.disclosure_question q
  LEFT JOIN public.vsme_datapoint dp
    ON dp.id = q.vsme_datapoint_id
  WHERE q.id = p_question_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'question % does not exist', p_question_id;
  END IF;

  IF v_datapoint_kind = 'xbrl_technical' THEN
    RAISE EXCEPTION 'technical datapoint % is not writable via save_repeatable_b4_pollutant_answer', v_datapoint_id;
  END IF;

  IF v_datapoint_id NOT IN (
    'TypeOfPollutant',
    'AmountOfEmissionToAir',
    'AmountOfEmissionToWater',
    'AmountOfEmissionToSoil'
  ) THEN
    RAISE EXCEPTION 'datapoint % is not allowed for repeatable B4 pollutant save', v_datapoint_id;
  END IF;

  IF p_set_na AND p_set_omitted THEN
    RAISE EXCEPTION 'na and omitted_sensitive cannot both be true in the same call';
  END IF;

  IF p_clear IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = p_question_id
      AND da.repeatable_instance_id = p_repeatable_instance_id;
    RETURN NULL;
  END IF;

  v_typed_input_count :=
    (CASE WHEN p_value_text IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN p_value_numeric IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN p_value_integer IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN p_value_date IS NOT NULL THEN 1 ELSE 0 END) +
    (CASE WHEN p_value_boolean IS NOT NULL THEN 1 ELSE 0 END);

  v_has_typed_input := v_typed_input_count > 0;

  IF v_typed_input_count > 1 THEN
    RAISE EXCEPTION 'only one typed value may be set per call';
  END IF;

  IF (p_set_na OR p_set_omitted) AND v_has_typed_input THEN
    RAISE EXCEPTION 'typed value and state toggle cannot be set in the same call';
  END IF;

  -- State toggles: metadata merge only; preserve typed values.
  IF p_set_na IS TRUE THEN
    INSERT INTO public.disclosure_answer (
      report_id,
      question_id,
      repeatable_instance_id,
      value_jsonb
    )
    VALUES (
      p_report_id,
      p_question_id,
      p_repeatable_instance_id,
      '{"na": true}'::jsonb
    )
    ON CONFLICT (report_id, question_id, repeatable_instance_id)
      WHERE repeatable_instance_id IS NOT NULL
    DO UPDATE
      SET value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'omitted_sensitive') || '{"na": true}'::jsonb,
          updated_at = now()
    RETURNING id INTO v_answer_id;

    RETURN v_answer_id;
  END IF;

  IF p_set_omitted IS TRUE THEN
    INSERT INTO public.disclosure_answer (
      report_id,
      question_id,
      repeatable_instance_id,
      value_jsonb
    )
    VALUES (
      p_report_id,
      p_question_id,
      p_repeatable_instance_id,
      '{"omitted_sensitive": true}'::jsonb
    )
    ON CONFLICT (report_id, question_id, repeatable_instance_id)
      WHERE repeatable_instance_id IS NOT NULL
    DO UPDATE
      SET value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na') || '{"omitted_sensitive": true}'::jsonb,
          updated_at = now()
    RETURNING id INTO v_answer_id;

    RETURN v_answer_id;
  END IF;

  -- No toggle and no typed input means clear.
  IF NOT v_has_typed_input THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = p_question_id
      AND da.repeatable_instance_id = p_repeatable_instance_id;
    RETURN NULL;
  END IF;

  -- Guardrail: answer_type compatibility for typed write mode.
  IF v_answer_type IN ('text', 'string', 'select', 'enum') THEN
    IF p_value_text IS NULL THEN
      RAISE EXCEPTION 'question % expects text/string input', p_question_id;
    END IF;
  ELSIF v_answer_type IN ('number', 'numeric') THEN
    IF p_value_numeric IS NULL THEN
      RAISE EXCEPTION 'question % expects numeric input', p_question_id;
    END IF;
  ELSIF v_answer_type = 'integer' THEN
    IF p_value_integer IS NULL THEN
      RAISE EXCEPTION 'question % expects integer input', p_question_id;
    END IF;
  ELSIF v_answer_type = 'date' THEN
    IF p_value_date IS NULL THEN
      RAISE EXCEPTION 'question % expects date input', p_question_id;
    END IF;
  ELSIF v_answer_type = 'boolean' THEN
    IF p_value_boolean IS NULL THEN
      RAISE EXCEPTION 'question % expects boolean input', p_question_id;
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported answer_type % for question %', v_answer_type, p_question_id;
  END IF;

  INSERT INTO public.disclosure_answer (
    report_id,
    question_id,
    repeatable_instance_id,
    value_text,
    value_numeric,
    value_integer,
    value_date,
    value_boolean,
    value_jsonb
  )
  VALUES (
    p_report_id,
    p_question_id,
    p_repeatable_instance_id,
    p_value_text,
    p_value_numeric,
    p_value_integer,
    p_value_date,
    p_value_boolean,
    '{}'::jsonb
  )
  ON CONFLICT (report_id, question_id, repeatable_instance_id)
    WHERE repeatable_instance_id IS NOT NULL
  DO UPDATE
    SET value_text = EXCLUDED.value_text,
        value_numeric = EXCLUDED.value_numeric,
        value_integer = EXCLUDED.value_integer,
        value_date = EXCLUDED.value_date,
        value_boolean = EXCLUDED.value_boolean,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive'),
        updated_at = now()
  RETURNING id INTO v_answer_id;

  RETURN v_answer_id;
END;
$$;

COMMENT ON FUNCTION public.save_repeatable_b4_pollutant_answer(
  UUID,
  UUID,
  UUID,
  TEXT,
  NUMERIC,
  INTEGER,
  DATE,
  BOOLEAN,
  BOOLEAN,
  BOOLEAN,
  BOOLEAN
)
IS 'Saves repeatable B4 pollutant answers for TypeOfPollutant and AmountOfEmissionToAir/Water/Soil keyed by (report_id, question_id, repeatable_instance_id).';

GRANT EXECUTE ON FUNCTION public.save_repeatable_b4_pollutant_answer(
  UUID,
  UUID,
  UUID,
  TEXT,
  NUMERIC,
  INTEGER,
  DATE,
  BOOLEAN,
  BOOLEAN,
  BOOLEAN,
  BOOLEAN
) TO authenticated;


-- 5) Optional helper RPC: delete B4 repeatable pollutant instance
CREATE OR REPLACE FUNCTION public.delete_b4_pollutant_instance(
  p_report_id UUID,
  p_repeatable_instance_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id and repeatable_instance_id are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B4'
      AND rri.group_code = 'PollutantsEmitted'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B4/PollutantsEmitted row for report %', p_repeatable_instance_id, p_report_id;
  END IF;

  DELETE FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id;

  DELETE FROM public.report_repeatable_instance rri
  WHERE rri.id = p_repeatable_instance_id
    AND rri.report_id = p_report_id
    AND rri.section_code = 'B4'
    AND rri.group_code = 'PollutantsEmitted';
END;
$$;

COMMENT ON FUNCTION public.delete_b4_pollutant_instance(UUID, UUID)
IS 'Deletes B4/PollutantsEmitted repeatable instance and all related disclosure_answer rows.';

GRANT EXECUTE ON FUNCTION public.delete_b4_pollutant_instance(UUID, UUID) TO authenticated;


-- 6) CTA v2 patch: aggregate answer-state per question_id across all answers
--    (repeatable + non-repeatable), preserving state priority:
--    Omitted > N/A > Answered > Missing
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
  b7_completion_exclusions AS (
    SELECT *
    FROM (VALUES
      -- B7 Waste Generated table internals and obsolete aggregates.
      ('WasteDivertedToRecycleOrReuseMass'::TEXT),
      ('WasteDirectedToDisposalMass'::TEXT),
      ('WasteDivertedToRecycleOrReuseVolume'::TEXT),
      ('WasteDirectedToDisposalVolume'::TEXT),
      ('TotalWasteRecycledReusedAndDirectedToDisposalMass'::TEXT),
      ('TotalWasteRecycledReusedAndDirectedToDisposalVolume'::TEXT),
      -- B7 Relevant Materials repeatable row internals.
      ('NameOfMaterialUsed'::TEXT),
      ('WeightOfMaterialUsed'::TEXT),
      ('VolumeOfMaterialUsed'::TEXT)
    ) AS t(datapoint_id)
  ),
  -- =============================
  -- B5 CTA PROJECTION CTEs
  -- =============================
  b5_completion_questions AS (
    SELECT q.id AS question_id, q.vsme_datapoint_id
    FROM disclosure_question q
    WHERE q.section_code = 'B5'
      AND q.vsme_datapoint_id IN (
        'SiteLocatedInABiodiversitySensitiveArea',
        'SiteLocatedNearABiodiversitySensitiveArea',
        'AreaOfSiteInBiodiversitySensitiveArea'
      )
  ),
  b5_active_instances AS (
    SELECT rri.id AS b5_instance_id
    FROM report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B5'
      AND rri.group_code = 'B5_BIODIVERSITY_TABLE'
  ),
  b5_row_answers AS (
    SELECT
      da.repeatable_instance_id AS b5_instance_id,
      q.vsme_datapoint_id,
      da.value_numeric,
      da.value_boolean,
      da.value_jsonb
    FROM disclosure_answer da
    JOIN disclosure_question q ON q.id = da.question_id
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NOT NULL
      AND q.section_code = 'B5'
      AND q.vsme_datapoint_id IN (
        'SiteLocatedInABiodiversitySensitiveArea',
        'SiteLocatedNearABiodiversitySensitiveArea',
        'AreaOfSiteInBiodiversitySensitiveArea'
      )
  ),
  b5_active_sites AS (
    -- Each row: b5_instance_id, answer_state ('answered' or 'omitted')
    SELECT
      ai.b5_instance_id,
      CASE
        WHEN bool_or((ra.value_jsonb->>'omitted_sensitive')::boolean IS TRUE) THEN 'omitted'
        WHEN min(
          CASE
            WHEN ra.vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
              THEN (ra.value_numeric IS NOT NULL AND coalesce((ra.value_jsonb->>'na')::boolean, false) = false AND coalesce((ra.value_jsonb->>'omitted_sensitive')::boolean, false) = false)
            WHEN ra.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea'
              THEN (ra.value_boolean IS NOT NULL AND coalesce((ra.value_jsonb->>'na')::boolean, false) = false AND coalesce((ra.value_jsonb->>'omitted_sensitive')::boolean, false) = false)
            WHEN ra.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
              THEN (ra.value_boolean IS NOT NULL AND coalesce((ra.value_jsonb->>'na')::boolean, false) = false AND coalesce((ra.value_jsonb->>'omitted_sensitive')::boolean, false) = false)
            ELSE false
          END
        )
        AND (
          max(CASE WHEN ra.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea' THEN ra.value_boolean::int ELSE NULL END) +
          max(CASE WHEN ra.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea' THEN ra.value_boolean::int ELSE NULL END)
        ) = 1
        THEN 'answered'
        ELSE NULL
      END AS answer_state
    FROM b5_active_instances ai
    LEFT JOIN b5_row_answers ra ON ra.b5_instance_id = ai.b5_instance_id
    GROUP BY ai.b5_instance_id
    HAVING bool_or((ra.value_jsonb->>'na')::boolean IS DISTINCT FROM TRUE)
  ),
  b5_sites_all_na AS (
    SELECT count(*) = 3 AS all_na
    FROM b5_completion_questions q
    LEFT JOIN disclosure_answer da
      ON da.question_id = q.question_id
      AND da.report_id = p_report_id
      AND da.repeatable_instance_id IS NULL
    WHERE coalesce((da.value_jsonb->>'na')::boolean, false) = true
  ),
  b5_table_projection AS (
    -- Exactly one synthetic disclosure item for the B5 custom table.
    SELECT
      'B5'::TEXT AS section_code,
      CASE
        WHEN (SELECT all_na FROM b5_sites_all_na) THEN 'na'
        WHEN EXISTS (SELECT 1 FROM b5_active_sites WHERE answer_state = 'omitted') THEN 'omitted'
        WHEN EXISTS (SELECT 1 FROM b5_active_sites WHERE answer_state = 'answered') THEN 'answered'
        ELSE 'missing'
      END AS answer_state
  ),
  -- =============================
  -- END B5 CTA PROJECTION CTEs
  -- =============================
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
      AND q.vsme_datapoint_id NOT IN (
        SELECT datapoint_id FROM b7_completion_exclusions
      )
      AND NOT (
        q.section_code = 'B5'
        AND q.vsme_datapoint_id IN (
          'SiteLocatedInABiodiversitySensitiveArea',
          'SiteLocatedNearABiodiversitySensitiveArea',
          'AreaOfSiteInBiodiversitySensitiveArea'
        )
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
    -- B5 synthetic table disclosure (single item)
    SELECT
      NULL::UUID AS question_id,
      b5_table_projection.section_code,
      b5_table_projection.answer_state
    FROM b5_table_projection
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
IS 'Authoritative CTA completion dataset v2. Excludes xbrl_technical, temporary Scope 3 exclusions, B3 energy breakdown completion exclusions, B7 repeatable table internals/obsolete aggregates, INACTIVE conditional_child and gate_parent_boolean children; aggregates answer-state per question_id across all answers (repeatable and non-repeatable).';


-- ============================================================================
-- Verification SQL (manual)
-- ============================================================================
-- 1) Datapoint exists and is fact-like.
-- SELECT id, module, level, label_en, value_type, unit
-- FROM public.vsme_datapoint
-- WHERE id = 'TypeOfPollutant';

-- 2) Question exists and carries pollutant_options config.
-- SELECT id, code, section_code, vsme_datapoint_id, answer_type, order_index, config_jsonb
-- FROM public.disclosure_question
-- WHERE section_code = 'B4' AND code = 'TypeOfPollutant';

-- 3) Create repeatable B4 instance.
-- SELECT public.create_b4_pollutant_instance(
--   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
--   NULL,
--   'Test pollutant row'
-- ) AS instance_id;

-- 4) Save pollutant name and amount into that instance.
-- SELECT public.save_repeatable_b4_pollutant_answer(
--   'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid,
--   'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'::uuid, -- question_id(TypeOfPollutant)
--   'cccccccc-cccc-cccc-cccc-cccccccccccc'::uuid, -- repeatable_instance_id
--   'Nitrogen oxides',
--   NULL, NULL, NULL, NULL,
--   FALSE,
--   FALSE,
--   FALSE
-- );

-- 5) Verify CTA dedup logic (one row per question, no repeatable inflation).
-- SELECT *
-- FROM public.get_vsme_ctas_for_report_v2('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::uuid);
