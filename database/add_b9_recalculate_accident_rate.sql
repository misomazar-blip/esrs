-- ============================================================================
-- B9 derived accident rate recompute
-- Persists RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod from:
--   NumberOfRecordableWorkRelatedAccidentsInTheReportingPeriod
--   NumberOfHoursWorkedByOneFullTimeEmployeeInReportingPeriod
--   NumberOfEmployees (B1 workforce figure)
-- using the 200,000-hour denominator convention.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recalculate_b9_accident_rate(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_q_total UUID;
  v_q_accidents UUID;
  v_q_hours UUID;
  v_q_rate UUID;
  v_q_b1_basis_metric UUID;
  v_q_b1_basis_method UUID;

  v_total_omitted BOOLEAN := false;
  v_total_na BOOLEAN := false;
  v_total_answered BOOLEAN := false;
  v_total_numeric NUMERIC := NULL;

  v_accidents_omitted BOOLEAN := false;
  v_accidents_na BOOLEAN := false;
  v_accidents_answered BOOLEAN := false;
  v_accidents_numeric NUMERIC := NULL;

  v_hours_omitted BOOLEAN := false;
  v_hours_na BOOLEAN := false;
  v_hours_answered BOOLEAN := false;
  v_hours_numeric NUMERIC := NULL;

  v_rate_numeric NUMERIC := NULL;
  v_total_hours NUMERIC := NULL;
  v_next_na BOOLEAN := false;
  v_next_omitted BOOLEAN := false;
  v_next_state TEXT := 'missing';

  v_basis_metric TEXT := NULL;
  v_basis_method TEXT := NULL;

  v_base_meta JSONB := jsonb_build_object(
    'source', 'system',
    'derived', true,
    'derived_from', jsonb_build_array(
      'NumberOfEmployees',
      'NumberOfRecordableWorkRelatedAccidentsInTheReportingPeriod',
      'NumberOfHoursWorkedByOneFullTimeEmployeeInReportingPeriod',
      'TypeOfNumberOfEmployees',
      'EmployeeCountingMethodology'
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
      LOWER(COALESCE(q.vsme_datapoint_id, '')) = LOWER('NumberOfEmployees')
      OR LOWER(COALESCE(q.code, '')) = LOWER('NumberOfEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_accidents
  FROM public.disclosure_question q
  WHERE q.section_code = 'B9'
    AND (
      LOWER(COALESCE(q.vsme_datapoint_id, '')) = LOWER('NumberOfRecordableWorkRelatedAccidentsInTheReportingPeriod')
      OR LOWER(COALESCE(q.code, '')) = LOWER('NumberOfRecordableWorkRelatedAccidentsInTheReportingPeriod')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_hours
  FROM public.disclosure_question q
  WHERE q.section_code = 'B9'
    AND (
      LOWER(COALESCE(q.vsme_datapoint_id, '')) = LOWER('NumberOfHoursWorkedByOneFullTimeEmployeeInReportingPeriod')
      OR LOWER(COALESCE(q.code, '')) = LOWER('NumberOfHoursWorkedByOneFullTimeEmployeeInReportingPeriod')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_rate
  FROM public.disclosure_question q
  WHERE q.section_code = 'B9'
    AND (
      LOWER(COALESCE(q.vsme_datapoint_id, '')) = LOWER('RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod')
      OR LOWER(COALESCE(q.code, '')) = LOWER('RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_b1_basis_metric
  FROM public.disclosure_question q
  WHERE q.section_code = 'B1'
    AND (
      LOWER(COALESCE(q.vsme_datapoint_id, '')) = LOWER('TypeOfNumberOfEmployees')
      OR LOWER(COALESCE(q.code, '')) = LOWER('TypeOfNumberOfEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_b1_basis_method
  FROM public.disclosure_question q
  WHERE q.section_code = 'B1'
    AND (
      LOWER(COALESCE(q.vsme_datapoint_id, '')) = LOWER('EmployeeCountingMethodology')
      OR LOWER(COALESCE(q.code, '')) = LOWER('EmployeeCountingMethodology')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_q_total IS NULL OR v_q_accidents IS NULL OR v_q_hours IS NULL OR v_q_rate IS NULL THEN
    RAISE EXCEPTION 'Missing one or more required B1/B9 questions for accident-rate recompute';
  END IF;

  SELECT
    COALESCE((a.value_jsonb ->> 'omitted_sensitive')::BOOLEAN, FALSE),
    COALESCE((a.value_jsonb ->> 'na')::BOOLEAN, FALSE),
    (
      NULLIF(BTRIM(COALESCE(a.value_text, '')), '') IS NOT NULL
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
    COALESCE((a.value_jsonb ->> 'omitted_sensitive')::BOOLEAN, FALSE),
    COALESCE((a.value_jsonb ->> 'na')::BOOLEAN, FALSE),
    (
      NULLIF(BTRIM(COALESCE(a.value_text, '')), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    ),
    a.value_numeric
  INTO
    v_accidents_omitted,
    v_accidents_na,
    v_accidents_answered,
    v_accidents_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_accidents
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  SELECT
    COALESCE((a.value_jsonb ->> 'omitted_sensitive')::BOOLEAN, FALSE),
    COALESCE((a.value_jsonb ->> 'na')::BOOLEAN, FALSE),
    (
      NULLIF(BTRIM(COALESCE(a.value_text, '')), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    ),
    a.value_numeric
  INTO
    v_hours_omitted,
    v_hours_na,
    v_hours_answered,
    v_hours_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_hours
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  IF v_q_b1_basis_metric IS NOT NULL THEN
    SELECT COALESCE(NULLIF(BTRIM(a.value_text), ''), NULL)
    INTO v_basis_metric
    FROM public.disclosure_answer a
    WHERE a.report_id = p_report_id
      AND a.question_id = v_q_b1_basis_metric
      AND a.repeatable_instance_id IS NULL
    LIMIT 1;
  END IF;

  IF v_q_b1_basis_method IS NOT NULL THEN
    SELECT COALESCE(NULLIF(BTRIM(a.value_text), ''), NULL)
    INTO v_basis_method
    FROM public.disclosure_answer a
    WHERE a.report_id = p_report_id
      AND a.question_id = v_q_b1_basis_method
      AND a.repeatable_instance_id IS NULL
    LIMIT 1;
  END IF;

  IF v_total_omitted OR v_accidents_omitted OR v_hours_omitted THEN
    v_next_state := 'omitted';
    v_next_omitted := true;
    v_next_na := false;
    v_rate_numeric := NULL;
  ELSIF v_total_na OR v_accidents_na OR v_hours_na THEN
    v_next_state := 'na';
    v_next_omitted := false;
    v_next_na := true;
    v_rate_numeric := NULL;
  ELSE
    IF NOT v_total_answered OR NOT v_accidents_answered OR v_total_numeric IS NULL OR v_accidents_numeric IS NULL THEN
      v_next_state := 'missing';
    ELSIF v_hours_answered AND v_hours_numeric IS NOT NULL AND v_hours_numeric <= 0 THEN
      v_next_state := 'missing';
    ELSE
      v_total_hours := v_total_numeric * COALESCE(NULLIF(v_hours_numeric, 0), 2000);
      IF v_total_hours IS NULL OR v_total_hours <= 0 THEN
        v_next_state := 'missing';
      ELSE
        v_next_state := 'answered';
        v_rate_numeric := (v_accidents_numeric / v_total_hours) * 200000;
      END IF;
    END IF;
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
    v_q_rate,
    NULL,
    NULL,
    v_rate_numeric,
    NULL,
    NULL,
    v_base_meta
    || jsonb_build_object(
      'inputs', jsonb_build_object(
        'workforce', v_total_numeric,
        'recordable_accidents', v_accidents_numeric,
        'hours_per_fte', COALESCE(v_hours_numeric, 2000),
        'basis_metric', v_basis_metric,
        'basis_method', v_basis_method,
        'total_hours', v_total_hours
      ),
      'state', v_next_state
    )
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
          (COALESCE(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive' - 'source' - 'derived' - 'derived_from')
          || v_base_meta
          || jsonb_build_object(
            'inputs', jsonb_build_object(
              'workforce', v_total_numeric,
              'recordable_accidents', v_accidents_numeric,
              'hours_per_fte', COALESCE(v_hours_numeric, 2000),
              'basis_metric', v_basis_metric,
              'basis_method', v_basis_method,
              'total_hours', v_total_hours
            ),
            'state', v_next_state
          )
          || CASE WHEN v_next_na THEN jsonb_build_object('na', true) ELSE '{}'::jsonb END
          || CASE WHEN v_next_omitted THEN jsonb_build_object('omitted_sensitive', true) ELSE '{}'::jsonb END
        ),
        updated_at = NOW();

  RETURN jsonb_build_object(
    'rate_question_id', v_q_rate,
    'state', v_next_state,
    'value_numeric', v_rate_numeric,
    'inputs', jsonb_build_object(
      'workforce', v_total_numeric,
      'recordable_accidents', v_accidents_numeric,
      'hours_per_fte', COALESCE(v_hours_numeric, 2000),
      'basis_metric', v_basis_metric,
      'basis_method', v_basis_method,
      'total_hours', v_total_hours
    )
  );
END;
$$;

COMMENT ON FUNCTION public.recalculate_b9_accident_rate(UUID)
IS 'Recomputes B9 recordable accident rate from B1 workforce and B9 source inputs using Omitted > N/A > Answered > Missing priority and persists derived system metadata.';

GRANT EXECUTE ON FUNCTION public.recalculate_b9_accident_rate(UUID) TO authenticated;