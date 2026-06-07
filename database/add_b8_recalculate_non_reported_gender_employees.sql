-- ============================================================================
-- B8 derived non-reported gender employees recompute
-- Persists NumberOfNonReportedGenderEmployees from:
--   NumberOfEmployees (B1) - NumberOfMaleEmployees - NumberOfFemaleEmployees - NumberOfOtherGenderEmployees
-- with Omitted > N/A > Answered > Missing state priority.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recalculate_b8_non_reported_gender_employees(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_q_total UUID;
  v_q_male UUID;
  v_q_female UUID;
  v_q_other UUID;
  v_q_non_reported UUID;

  v_total_omitted BOOLEAN := false;
  v_total_na BOOLEAN := false;
  v_total_answered BOOLEAN := false;
  v_total_numeric NUMERIC := NULL;

  v_male_omitted BOOLEAN := false;
  v_male_na BOOLEAN := false;
  v_male_answered BOOLEAN := false;
  v_male_numeric NUMERIC := NULL;

  v_female_omitted BOOLEAN := false;
  v_female_na BOOLEAN := false;
  v_female_answered BOOLEAN := false;
  v_female_numeric NUMERIC := NULL;

  v_other_omitted BOOLEAN := false;
  v_other_na BOOLEAN := false;
  v_other_answered BOOLEAN := false;
  v_other_numeric NUMERIC := NULL;

  v_input_sum NUMERIC := NULL;
  v_next_numeric NUMERIC := NULL;
  v_next_na BOOLEAN := false;
  v_next_omitted BOOLEAN := false;
  v_next_state TEXT := 'missing';

  v_base_meta JSONB := jsonb_build_object(
    'source', 'system',
    'derived', true,
    'derived_from', jsonb_build_array(
      'NumberOfEmployees',
      'NumberOfMaleEmployees',
      'NumberOfFemaleEmployees',
      'NumberOfOtherGenderEmployees'
    )
  );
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

  SELECT q.id
  INTO v_q_total
  FROM public.disclosure_question q
  WHERE q.section_code = 'B1'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_male
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfMaleEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfMaleEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_female
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfFemaleEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfFemaleEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_other
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfOtherGenderEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfOtherGenderEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_non_reported
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfNonReportedGenderEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfNonReportedGenderEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_q_total IS NULL OR v_q_male IS NULL OR v_q_female IS NULL OR v_q_other IS NULL OR v_q_non_reported IS NULL THEN
    RAISE EXCEPTION 'Missing one or more required B1/B8 questions for gender recompute';
  END IF;

  SELECT
    coalesce((a.value_jsonb ->> 'omitted_sensitive')::boolean, false),
    coalesce((a.value_jsonb ->> 'na')::boolean, false),
    (
      nullif(btrim(coalesce(a.value_text, '')), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    ),
    a.value_numeric
  INTO
    v_total_omitted,
    v_total_na,
    v_total_answered,
    v_total_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_total
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  SELECT
    coalesce((a.value_jsonb ->> 'omitted_sensitive')::boolean, false),
    coalesce((a.value_jsonb ->> 'na')::boolean, false),
    (
      nullif(btrim(coalesce(a.value_text, '')), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    ),
    a.value_numeric
  INTO
    v_male_omitted,
    v_male_na,
    v_male_answered,
    v_male_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_male
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  SELECT
    coalesce((a.value_jsonb ->> 'omitted_sensitive')::boolean, false),
    coalesce((a.value_jsonb ->> 'na')::boolean, false),
    (
      nullif(btrim(coalesce(a.value_text, '')), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    ),
    a.value_numeric
  INTO
    v_female_omitted,
    v_female_na,
    v_female_answered,
    v_female_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_female
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  SELECT
    coalesce((a.value_jsonb ->> 'omitted_sensitive')::boolean, false),
    coalesce((a.value_jsonb ->> 'na')::boolean, false),
    (
      nullif(btrim(coalesce(a.value_text, '')), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    ),
    a.value_numeric
  INTO
    v_other_omitted,
    v_other_na,
    v_other_answered,
    v_other_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_other
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  IF v_total_omitted OR v_male_omitted OR v_female_omitted OR v_other_omitted THEN
    v_next_state := 'omitted';
    v_next_omitted := true;
    v_next_na := false;
    v_next_numeric := NULL;
  ELSIF v_total_na OR v_male_na OR v_female_na OR v_other_na THEN
    v_next_state := 'na';
    v_next_omitted := false;
    v_next_na := true;
    v_next_numeric := NULL;
  ELSIF NOT v_total_answered
        OR NOT v_male_answered
        OR NOT v_female_answered
        OR NOT v_other_answered
        OR v_total_numeric IS NULL
        OR v_male_numeric IS NULL
        OR v_female_numeric IS NULL
        OR v_other_numeric IS NULL THEN
    v_next_state := 'missing';
    v_next_omitted := false;
    v_next_na := false;
    v_next_numeric := NULL;
  ELSE
    v_input_sum := coalesce(v_male_numeric, 0) + coalesce(v_female_numeric, 0) + coalesce(v_other_numeric, 0);

    IF v_input_sum > v_total_numeric THEN
      RETURN jsonb_build_object(
        'non_reported_question_id', v_q_non_reported,
        'state', 'invalid',
        'value_numeric', NULL,
        'validation_error', 'The gender breakdown cannot be higher than your total workforce.'
      );
    END IF;

    v_next_state := 'answered';
    v_next_omitted := false;
    v_next_na := false;
    v_next_numeric := v_total_numeric - v_input_sum;
  END IF;

  INSERT INTO public.disclosure_answer (
    report_id,
    question_id,
    repeatable_instance_id,
    value_text,
    value_numeric,
    value_date,
    value_boolean,
    value_jsonb
  )
  VALUES (
    p_report_id,
    v_q_non_reported,
    NULL,
    NULL,
    v_next_numeric,
    NULL,
    NULL,
    v_base_meta
    || CASE WHEN v_next_na THEN jsonb_build_object('na', true) ELSE '{}'::jsonb END
    || CASE WHEN v_next_omitted THEN jsonb_build_object('omitted_sensitive', true) ELSE '{}'::jsonb END
  )
  ON CONFLICT (report_id, question_id)
    WHERE repeatable_instance_id IS NULL
  DO UPDATE
    SET value_text = NULL,
        value_numeric = EXCLUDED.value_numeric,
        value_date = NULL,
        value_boolean = NULL,
        value_jsonb = (
          (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive' - 'source' - 'derived' - 'derived_from')
          || v_base_meta
          || CASE WHEN v_next_na THEN jsonb_build_object('na', true) ELSE '{}'::jsonb END
          || CASE WHEN v_next_omitted THEN jsonb_build_object('omitted_sensitive', true) ELSE '{}'::jsonb END
        ),
        updated_at = now();

  RETURN jsonb_build_object(
    'non_reported_question_id', v_q_non_reported,
    'state', v_next_state,
    'value_numeric', v_next_numeric,
    'inputs', jsonb_build_object(
      'NumberOfEmployees', jsonb_build_object(
        'answered', v_total_answered,
        'na', v_total_na,
        'omitted_sensitive', v_total_omitted,
        'value_numeric', v_total_numeric
      ),
      'NumberOfMaleEmployees', jsonb_build_object(
        'answered', v_male_answered,
        'na', v_male_na,
        'omitted_sensitive', v_male_omitted,
        'value_numeric', v_male_numeric
      ),
      'NumberOfFemaleEmployees', jsonb_build_object(
        'answered', v_female_answered,
        'na', v_female_na,
        'omitted_sensitive', v_female_omitted,
        'value_numeric', v_female_numeric
      ),
      'NumberOfOtherGenderEmployees', jsonb_build_object(
        'answered', v_other_answered,
        'na', v_other_na,
        'omitted_sensitive', v_other_omitted,
        'value_numeric', v_other_numeric
      )
    )
  );
END;
$$;

COMMENT ON FUNCTION public.recalculate_b8_non_reported_gender_employees(UUID)
IS 'Recomputes B8 non-reported gender employees from B1 NumberOfEmployees minus B8 Male/Female/Other employees using Omitted > N/A > Answered > Missing priority and persists derived system metadata.';

GRANT EXECUTE ON FUNCTION public.recalculate_b8_non_reported_gender_employees(UUID) TO authenticated;

-- Verification query (replace :report_id)
-- SELECT
--   q.section_code,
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
--     lower('NumberOfEmployees'),
--     lower('NumberOfMaleEmployees'),
--     lower('NumberOfFemaleEmployees'),
--     lower('NumberOfOtherGenderEmployees'),
--     lower('NumberOfNonReportedGenderEmployees')
--   )
-- ORDER BY q.section_code, q.vsme_datapoint_id, q.code;
