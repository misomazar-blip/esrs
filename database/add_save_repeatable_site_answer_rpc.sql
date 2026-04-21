-- ============================================================================
-- Repeatable Sites save RPC (Unit 2 only)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.save_repeatable_site_answer(
  p_report_id UUID,
  p_question_id UUID,
  p_repeatable_instance_id UUID,
  p_value_text TEXT DEFAULT NULL,
  p_value_numeric NUMERIC DEFAULT NULL,
  p_value_integer INTEGER DEFAULT NULL,
  p_value_date DATE DEFAULT NULL,
  p_value_boolean BOOLEAN DEFAULT NULL,
  p_set_na BOOLEAN DEFAULT NULL,
  p_set_omitted BOOLEAN DEFAULT NULL,
  p_source TEXT DEFAULT NULL,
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
  v_has_typed_input BOOLEAN;
  v_typed_input_count INTEGER;
BEGIN
  IF p_report_id IS NULL OR p_question_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id, question_id, and repeatable_instance_id are required';
  END IF;

  -- Guardrail: repeatable instance must belong to the same report.
  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
  ) THEN
    RAISE EXCEPTION 'repeatable instance % does not belong to report %', p_repeatable_instance_id, p_report_id;
  END IF;

  -- Guardrail: question must exist + datapoint allow/block checks.
  SELECT
    lower(coalesce(q.answer_type, '')),
    coalesce(q.vsme_datapoint_id, '')
  INTO
    v_answer_type,
    v_datapoint_id
  FROM public.disclosure_question q
  WHERE q.id = p_question_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'question % does not exist', p_question_id;
  END IF;

  IF v_datapoint_id IN (
    'IdentifierOfSiteTypedAxis',
    'ListOfSitesTable'
  ) THEN
    RAISE EXCEPTION 'technical datapoint % is not writable via save_repeatable_site_answer', v_datapoint_id;
  END IF;

  IF v_datapoint_id NOT IN (
    'AddressOfSite',
    'CityOfSite',
    'PostalCodeOfSite',
    'CountryOfSite',
    'GPSLocationOfSite'
  ) THEN
    RAISE EXCEPTION 'datapoint % is not allowed for repeatable Sites save', v_datapoint_id;
  END IF;

  IF p_clear IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = p_question_id
      AND da.repeatable_instance_id = p_repeatable_instance_id;
    RETURN NULL;
  END IF;

  IF coalesce(p_set_na, false) AND coalesce(p_set_omitted, false) THEN
    RAISE EXCEPTION 'na and omitted_sensitive cannot both be true in the same call';
  END IF;

  IF p_set_na IS NOT NULL AND p_set_omitted IS NOT NULL THEN
    RAISE EXCEPTION 'set only one state toggle per call (p_set_na or p_set_omitted)';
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

  IF (p_set_na IS NOT NULL OR p_set_omitted IS NOT NULL) AND v_has_typed_input THEN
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

  IF p_set_na IS FALSE THEN
    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'na',
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.question_id = p_question_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
    RETURNING da.id INTO v_answer_id;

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

  IF p_set_omitted IS FALSE THEN
    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'omitted_sensitive',
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.question_id = p_question_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
    RETURNING da.id INTO v_answer_id;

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
    CASE WHEN p_source IS NOT NULL THEN jsonb_build_object('source', p_source) ELSE '{}'::jsonb END
  )
  ON CONFLICT (report_id, question_id, repeatable_instance_id)
    WHERE repeatable_instance_id IS NOT NULL
  DO UPDATE
    SET value_text = EXCLUDED.value_text,
        value_numeric = EXCLUDED.value_numeric,
        value_integer = EXCLUDED.value_integer,
        value_date = EXCLUDED.value_date,
        value_boolean = EXCLUDED.value_boolean,
        value_jsonb = ((coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
                       || CASE WHEN p_source IS NOT NULL THEN jsonb_build_object('source', p_source) ELSE '{}'::jsonb END),
        updated_at = now()
  RETURNING id INTO v_answer_id;

  RETURN v_answer_id;
END;
$$;

COMMENT ON FUNCTION public.save_repeatable_site_answer(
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
  TEXT,
  BOOLEAN
)
IS 'Saves repeatable B1 Sites answers only (Address/City/PostalCode/Country/GPS) keyed by (report_id, question_id, repeatable_instance_id). SECURITY INVOKER, metadata merge semantics, and typed compatibility checks.';

GRANT EXECUTE ON FUNCTION public.save_repeatable_site_answer(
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
  TEXT,
  BOOLEAN
) TO authenticated;
