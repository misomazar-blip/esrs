-- ============================================================================
-- Repeatable Subsidiaries save RPC
-- ============================================================================

CREATE OR REPLACE FUNCTION public.save_repeatable_subsidiary_answer(
  p_report_id              UUID,
  p_question_id            UUID,
  p_repeatable_instance_id UUID,
  p_value_text             TEXT    DEFAULT NULL,
  p_set_omitted            BOOLEAN DEFAULT NULL,
  p_clear                  BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_answer_id   UUID;
  v_datapoint_id TEXT;
BEGIN
  IF p_report_id IS NULL OR p_question_id IS NULL OR p_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id, question_id, and repeatable_instance_id are required';
  END IF;

  -- Guardrail: instance must belong to the same report.
  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id        = p_repeatable_instance_id
      AND rri.report_id = p_report_id
  ) THEN
    RAISE EXCEPTION 'repeatable instance % does not belong to report %',
      p_repeatable_instance_id, p_report_id;
  END IF;

  -- Guardrail: question must exist and be a writable subsidiary datapoint.
  SELECT coalesce(q.vsme_datapoint_id, '')
  INTO   v_datapoint_id
  FROM   public.disclosure_question q
  WHERE  q.id = p_question_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'question % does not exist', p_question_id;
  END IF;

  IF v_datapoint_id NOT IN (
    'NameOfTheSubsidiary',
    'RegisteredAddressOfTheSubsidiary'
  ) THEN
    RAISE EXCEPTION 'datapoint % is not allowed for repeatable Subsidiaries save', v_datapoint_id;
  END IF;

  -- Omit/unomit: set or clear omitted_sensitive flag, preserve existing value.
  IF p_set_omitted IS NOT NULL THEN
    INSERT INTO public.disclosure_answer (
      report_id, question_id, repeatable_instance_id, value_text, value_jsonb
    )
    VALUES (
      p_report_id, p_question_id, p_repeatable_instance_id,
      p_value_text,
      CASE WHEN p_set_omitted
        THEN '{"source":"user","omitted_sensitive":true}'::jsonb
        ELSE '{"source":"user"}'::jsonb
      END
    )
    ON CONFLICT (report_id, question_id, repeatable_instance_id)
      WHERE repeatable_instance_id IS NOT NULL
    DO UPDATE
      SET value_jsonb = CASE WHEN p_set_omitted
            THEN (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb)
                  || '{"omitted_sensitive":true}'::jsonb)
            ELSE (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb)
                  - 'omitted_sensitive')
          END,
          updated_at  = now()
    RETURNING id INTO v_answer_id;
    RETURN v_answer_id;
  END IF;

  IF p_clear IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id              = p_report_id
      AND da.question_id            = p_question_id
      AND da.repeatable_instance_id = p_repeatable_instance_id;
    RETURN NULL;
  END IF;

  INSERT INTO public.disclosure_answer (
    report_id,
    question_id,
    repeatable_instance_id,
    value_text,
    value_jsonb
  )
  VALUES (
    p_report_id,
    p_question_id,
    p_repeatable_instance_id,
    p_value_text,
    '{"source":"user"}'::jsonb
  )
  ON CONFLICT (report_id, question_id, repeatable_instance_id)
    WHERE repeatable_instance_id IS NOT NULL
  DO UPDATE
    SET value_text  = EXCLUDED.value_text,
        value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb)
                       || '{"source":"user"}'::jsonb),
        updated_at  = now()
  RETURNING id INTO v_answer_id;

  RETURN v_answer_id;
END;
$$;

COMMENT ON FUNCTION public.save_repeatable_subsidiary_answer(UUID, UUID, UUID, TEXT, BOOLEAN, BOOLEAN)
IS 'Saves repeatable B1 Subsidiaries answers (Name/RegisteredAddress) keyed by (report_id, question_id, repeatable_instance_id). Supports p_set_omitted for sensitivity flagging. SECURITY INVOKER.';

GRANT EXECUTE ON FUNCTION public.save_repeatable_subsidiary_answer(UUID, UUID, UUID, TEXT, BOOLEAN, BOOLEAN)
  TO authenticated;
