-- fix_b8_non_reported_gender_missing_on_excess.sql  (B8 Phase 2A.2)
--
-- Functional fix of public.recalculate_b8_non_reported_gender_employees(uuid).
-- NOT YET APPROVED FOR EXECUTION. Run the rollback-only dry-run
-- (fix_b8_non_reported_gender_missing_on_excess_dryrun.sql) first.
--
-- BASIS: the verified deployed body = database/add_b8_recalculate_non_reported_gender_employees.sql
--   raw md5 f0c0b4be7f52049b1a424fb7e9ead4e6 (CRLF as deployed), LF-normalized md5 bf72a500f69025dc97bca4804115016b.
-- That historical migration is not modified.
--
-- CHANGES (inputs, formula, state priority and return keys otherwise unchanged):
--   A. Excessive Gender sum (Male + Female + Other > B1 total, all Answered):
--      instead of returning {state: 'invalid'} WITHOUT writing (which left an
--      obsolete calculated Not reported value persisted), Not reported is
--      persisted through the existing upsert as Missing -- value_numeric NULL,
--      no na / omitted_sensitive flag, system-derived provenance
--      (source / derived / derived_from) kept, unrelated value_jsonb keys kept --
--      and the function returns state 'missing' with the existing
--      validation_error text as informational feedback.
--   B. The derived upsert also clears the legacy typed columns value_integer
--      and value_number (in every branch), so no legacy typed value can keep
--      the system-derived Not reported answer Answered.
--   Priority is unchanged: Omitted > N/A > valid calculated answer / Missing.
--   When the inputs become consistent again the existing formula restores
--   Not reported (B1 total - Male - Female - Other) on the next recalculation.
--
-- UNCHANGED: signature, return type, owner postgres, SECURITY INVOKER,
-- search_path = public, volatility, comment and EXECUTE privileges (no GRANT
-- or REVOKE here; the PUBLIC / anon EXECUTE grants are a separate audit
-- finding). No RLS, authorization or other function is changed.
--
-- New body md5: LF 2d6cb77207ce3c0123af241276cefd7c / CRLF 3eae993aca09604d24a10e2e4bfa6bca.
--
-- SAFETY: one transaction; fail-fast preconditions (exact baseline body,
-- single overload, signature, security, owner, config, volatility, language);
-- postconditions re-verify the new body, the same properties, the unchanged
-- privileges and comment before COMMIT. Not re-runnable after success (the
-- baseline precondition then fails, changing nothing).
--
-- ROLLBACK (if required): a new guarded migration restoring the baseline body
-- verbatim from database/add_b8_recalculate_non_reported_gender_employees.sql
-- (CREATE OR REPLACE only, no privilege changes). Persisted Missing answers
-- are recalculated by the next recalculation either way.

BEGIN;

DO $preflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public.recalculate_b8_non_reported_gender_employees(uuid)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'recalculate_b8_non_reported_gender_employees';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: expected exactly one public.recalculate_b8_non_reported_gender_employees(uuid) (found % overload(s)). No changes made.', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Verified deployed body = database/add_b8_recalculate_non_reported_gender_employees.sql:
  -- raw f0c0b4be7f52049b1a424fb7e9ead4e6 (CRLF as deployed) / LF-normalized bf72a500f69025dc97bca4804115016b.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM 'bf72a500f69025dc97bca4804115016b'
     OR md5(v_p.prosrc) NOT IN ('f0c0b4be7f52049b1a424fb7e9ead4e6', 'bf72a500f69025dc97bca4804115016b') THEN
    RAISE EXCEPTION 'Precondition failed: installed body differs from the verified baseline (raw %, LF %). No changes made.',
      md5(v_p.prosrc), md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'jsonb' THEN
    RAISE EXCEPTION 'Precondition failed: signature / security / owner / config / volatility drift (secdef %, owner %, config %, volatile %, args %, result %). No changes made.',
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  -- Privileges and comment are recorded here and must be identical after the
  -- replacement (CREATE OR REPLACE keeps them; this migration grants and
  -- revokes nothing -- the PUBLIC / anon EXECUTE finding is handled separately).
  PERFORM set_config('b8g_fix.acl', coalesce(v_p.proacl::text, '<default>'), true);
  PERFORM set_config('b8g_fix.comment', coalesce(obj_description(v_fn, 'pg_proc'), '<none>'), true);
END
$preflight$;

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
  v_validation_error TEXT := NULL;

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
      -- Inconsistent breakdown (for example after the B1 total was reduced):
      -- Not reported is persisted as Missing by the upsert below, so no
      -- obsolete calculated value remains. The inputs are not changed.
      v_next_state := 'missing';
      v_next_omitted := false;
      v_next_na := false;
      v_next_numeric := NULL;
      v_validation_error := 'The gender breakdown cannot be higher than your total workforce.';
    ELSE
      v_next_state := 'answered';
      v_next_omitted := false;
      v_next_na := false;
      v_next_numeric := v_total_numeric - v_input_sum;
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
    value_integer,
    value_number,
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
        value_integer = NULL,
        value_number = NULL,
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
  ) || CASE
    WHEN v_validation_error IS NOT NULL THEN jsonb_build_object('validation_error', v_validation_error)
    ELSE '{}'::jsonb
  END;
END;
$$;

DO $postflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public.recalculate_b8_non_reported_gender_employees(uuid)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'recalculate_b8_non_reported_gender_employees';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Postcondition failed: expected exactly one overload (found %).', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- New body: LF 2d6cb77207ce3c0123af241276cefd7c / CRLF 3eae993aca09604d24a10e2e4bfa6bca.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM '2d6cb77207ce3c0123af241276cefd7c' THEN
    RAISE EXCEPTION 'Postcondition failed: installed body is not the expected new body (LF %).', md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'jsonb' THEN
    RAISE EXCEPTION 'Postcondition failed: signature / security / owner / config / volatility changed.';
  END IF;

  IF coalesce(v_p.proacl::text, '<default>') IS DISTINCT FROM current_setting('b8g_fix.acl') THEN
    RAISE EXCEPTION 'Postcondition failed: EXECUTE privileges changed (before %, after %).', current_setting('b8g_fix.acl'), v_p.proacl;
  END IF;
  IF coalesce(obj_description(v_fn, 'pg_proc'), '<none>') IS DISTINCT FROM current_setting('b8g_fix.comment') THEN
    RAISE EXCEPTION 'Postcondition failed: function comment changed.';
  END IF;
END
$postflight$;

COMMIT;
