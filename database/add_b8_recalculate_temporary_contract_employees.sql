-- ============================================================================
-- B8 derived temporary contract employees recompute
-- Persists NumberOfTemporaryContractEmployees from:
--   NumberOfEmployees (B1) - NumberOfPermanentContractEmployees (B8)
-- with Omitted > N/A > Answered > Missing state priority.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recalculate_b8_temporary_contract_employees(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_q_total UUID;
  v_q_permanent UUID;
  v_q_temporary UUID;

  v_total_omitted BOOLEAN := false;
  v_total_na BOOLEAN := false;
  v_total_answered BOOLEAN := false;
  v_total_numeric NUMERIC := NULL;

  v_perm_omitted BOOLEAN := false;
  v_perm_na BOOLEAN := false;
  v_perm_answered BOOLEAN := false;
  v_perm_numeric NUMERIC := NULL;

  v_next_numeric NUMERIC := NULL;
  v_next_na BOOLEAN := false;
  v_next_omitted BOOLEAN := false;
  v_next_state TEXT := 'missing';

  v_base_meta JSONB := jsonb_build_object(
    'source', 'system',
    'derived', true,
    'derived_from', jsonb_build_array('NumberOfEmployees', 'NumberOfPermanentContractEmployees')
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
  INTO v_q_permanent
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfPermanentContractEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfPermanentContractEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_q_temporary
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfTemporaryContractEmployees')
      OR lower(coalesce(q.code, '')) = lower('NumberOfTemporaryContractEmployees')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_q_total IS NULL OR v_q_permanent IS NULL OR v_q_temporary IS NULL THEN
    RAISE EXCEPTION 'Missing one or more required B1/B8 questions for contract recompute';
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
    v_perm_omitted,
    v_perm_na,
    v_perm_answered,
    v_perm_numeric
  FROM public.disclosure_answer a
  WHERE a.report_id = p_report_id
    AND a.question_id = v_q_permanent
    AND a.repeatable_instance_id IS NULL
  LIMIT 1;

  IF v_total_omitted OR v_perm_omitted THEN
    v_next_state := 'omitted';
    v_next_omitted := true;
    v_next_na := false;
    v_next_numeric := NULL;
  ELSIF v_total_na OR v_perm_na THEN
    v_next_state := 'na';
    v_next_omitted := false;
    v_next_na := true;
    v_next_numeric := NULL;
  ELSIF NOT v_total_answered OR NOT v_perm_answered OR v_total_numeric IS NULL OR v_perm_numeric IS NULL THEN
    v_next_state := 'missing';
    v_next_omitted := false;
    v_next_na := false;
    v_next_numeric := NULL;
  ELSIF v_perm_numeric > v_total_numeric THEN
    v_next_state := 'missing';
    v_next_omitted := false;
    v_next_na := false;
    v_next_numeric := NULL;
  ELSE
    v_next_state := 'answered';
    v_next_omitted := false;
    v_next_na := false;
    v_next_numeric := v_total_numeric - v_perm_numeric;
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
    v_q_temporary,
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
    'temporary_question_id', v_q_temporary,
    'state', v_next_state,
    'value_numeric', v_next_numeric,
    'inputs', jsonb_build_object(
      'NumberOfEmployees', jsonb_build_object(
        'answered', v_total_answered,
        'na', v_total_na,
        'omitted_sensitive', v_total_omitted,
        'value_numeric', v_total_numeric
      ),
      'NumberOfPermanentContractEmployees', jsonb_build_object(
        'answered', v_perm_answered,
        'na', v_perm_na,
        'omitted_sensitive', v_perm_omitted,
        'value_numeric', v_perm_numeric
      )
    )
  );
END;
$$;

COMMENT ON FUNCTION public.recalculate_b8_temporary_contract_employees(UUID)
IS 'Recomputes B8 temporary contract employees from B1 NumberOfEmployees minus B8 NumberOfPermanentContractEmployees using Omitted > N/A > Answered > Missing priority and persists derived system metadata.';

GRANT EXECUTE ON FUNCTION public.recalculate_b8_temporary_contract_employees(UUID) TO authenticated;

-- Verification query (replace :report_id)
-- SELECT
--   q.section_code,
--   q.vsme_datapoint_id,
--   a.value_numeric,
--   a.value_jsonb,
--   a.updated_at
-- FROM public.disclosure_answer a
-- JOIN public.disclosure_question q ON q.id = a.question_id
-- WHERE a.report_id = :report_id
--   AND a.repeatable_instance_id IS NULL
--   AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
--     lower('NumberOfEmployees'),
--     lower('NumberOfPermanentContractEmployees'),
--     lower('NumberOfTemporaryContractEmployees')
--   )
-- ORDER BY q.section_code, q.vsme_datapoint_id;
