-- fix_b8_non_reported_gender_missing_on_excess_dryrun.sql  (B8 Phase 2A.2) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the 2A.2 migration (embedded verbatim between the MIGRATION markers)
-- inside ONE transaction and verifies recalculate_b8_non_reported_gender_employees
-- before and after the replacement, called as a simulated authenticated
-- company owner (role authenticated + request.jwt.claims; current_user and
-- auth.uid() asserted in every call) under the real RLS policies. Ends with
-- ROLLBACK; there is no COMMIT.
--
-- All fixtures (user, company, report, answers) are created in this
-- transaction with fresh UUIDs; catalogue questions are discovered read-only.
-- No existing report data is read or modified. Run as postgres (Supabase SQL
-- editor) as one script; any failed assertion aborts the transaction.
--
-- NOTE: the embedded migration contains BEGIN / COMMIT statements; here they
-- are removed (see MIGRATION markers) so everything stays in this transaction.
--
-- Scenarios (the acceptance scenarios of Phase 2A.2):
--   1. Baseline (before): a valid breakdown is calculated; an excessive one
--      returns 'invalid' and leaves the obsolete value persisted (the defect).
--   2. After: A valid breakdown unchanged; B B1 total reduced -> Missing,
--      inputs preserved, provenance and unrelated metadata kept, legacy typed
--      values cleared; C incremental repair stays Missing; D recovery to
--      0 and to B1 total - sum; E Omitted / N/A priority and restoration.

BEGIN;
SET LOCAL statement_timeout = '120s';

-- ============================================================ 0. Catalogue discovery (read-only, fail fast)
DO $catalog$
DECLARE
  k text;
  v_section text;
  v_n bigint;
  v_id uuid;
  v_fn_id uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['NumberOfEmployees', 'NumberOfMaleEmployees', 'NumberOfFemaleEmployees',
                           'NumberOfOtherGenderEmployees', 'NumberOfNonReportedGenderEmployees'] LOOP
    v_section := CASE WHEN k = 'NumberOfEmployees' THEN 'B1' ELSE 'B8' END;
    SELECT count(*), min(q.id::text)::uuid INTO v_n, v_id
    FROM public.disclosure_question q
    WHERE q.section_code = v_section
      AND (lower(coalesce(q.vsme_datapoint_id, '')) = lower(k) OR lower(coalesce(q.code, '')) = lower(k));
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'dry-run setup: expected exactly one % question for % (found %)', v_section, k, v_n;
    END IF;
    -- Same resolution as the function itself.
    SELECT q.id INTO v_fn_id
    FROM public.disclosure_question q
    WHERE q.section_code = v_section
      AND (lower(coalesce(q.vsme_datapoint_id, '')) = lower(k) OR lower(coalesce(q.code, '')) = lower(k))
    ORDER BY q.order_index NULLS LAST, q.id
    LIMIT 1;
    IF v_fn_id IS DISTINCT FROM v_id THEN
      RAISE EXCEPTION 'dry-run setup: ambiguous question resolution for %', k;
    END IF;
    PERFORM set_config('b8g.q.' || k, v_id::text, true);
  END LOOP;
END
$catalog$;

-- ============================================================ 1. Fixtures (this transaction only)
DO $fixtures$
DECLARE
  v_user uuid := gen_random_uuid();
  v_company uuid := gen_random_uuid();
  v_report uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (id, email, aud, role)
  VALUES (v_user, 'b8g-owner-' || left(v_user::text, 8) || '@example.invalid', 'authenticated', 'authenticated');
  INSERT INTO public.company (id, name, country_code) VALUES (v_company, 'B8G dry-run company', 'SK');
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode, status) VALUES (v_report, v_company, 2099, 'core', 'draft');
  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES (v_company, v_user, 'owner', 'all');
  PERFORM set_config('b8g.user', v_user::text, true);
  PERFORM set_config('b8g.report', v_report::text, true);
END
$fixtures$;

-- ============================================================ Helpers (pg_temp; dropped with the session)
CREATE FUNCTION pg_temp.b8g_q(p_key text) RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('b8g.q.' || p_key)::uuid $$;

-- Input answer written as postgres (fixture setup, not under test).
CREATE FUNCTION pg_temp.b8g_set(p_key text, p_value numeric, p_jsonb jsonb DEFAULT '{}'::jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.disclosure_answer (report_id, question_id, value_numeric, value_jsonb)
  VALUES (current_setting('b8g.report')::uuid, pg_temp.b8g_q(p_key), p_value, p_jsonb)
  ON CONFLICT (report_id, question_id) WHERE repeatable_instance_id IS NULL
  DO UPDATE SET value_numeric = EXCLUDED.value_numeric, value_jsonb = EXCLUDED.value_jsonb
$$;

-- The function under test, as the authenticated company owner.
CREATE FUNCTION pg_temp.b8g_recalc() RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_uid text := current_setting('b8g.user');
  v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid, true);
  PERFORM set_config('role', 'authenticated', true);
  IF current_user <> 'authenticated' OR auth.uid() IS DISTINCT FROM v_uid::uuid THEN
    RAISE EXCEPTION 'identity simulation failed (% / %)', current_user, auth.uid();
  END IF;
  v := public.recalculate_b8_non_reported_gender_employees(current_setting('b8g.report')::uuid);
  PERFORM set_config('role', 'none', true);
  RETURN v;
END
$$;

-- The persisted Not reported answer (read as postgres).
CREATE FUNCTION pg_temp.b8g_nr() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('value_numeric', a.value_numeric, 'value_integer', a.value_integer,
                            'value_number', a.value_number, 'value_text', a.value_text, 'value_jsonb', a.value_jsonb)
  FROM public.disclosure_answer a
  WHERE a.report_id = current_setting('b8g.report')::uuid
    AND a.question_id = pg_temp.b8g_q('NumberOfNonReportedGenderEmployees')
    AND a.repeatable_instance_id IS NULL
$$;

CREATE FUNCTION pg_temp.b8g_check(p_ok boolean, p_label text, p_detail jsonb DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'dry-run assertion failed: % (%)', p_label, p_detail;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.b8g_inputs(p_total numeric, p_male numeric, p_female numeric, p_other numeric) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.b8g_set('NumberOfEmployees', p_total);
  SELECT pg_temp.b8g_set('NumberOfMaleEmployees', p_male);
  SELECT pg_temp.b8g_set('NumberOfFemaleEmployees', p_female);
  SELECT pg_temp.b8g_set('NumberOfOtherGenderEmployees', p_other);
$$;

-- ============================================================ 2. Baseline behaviour (before the replacement)
DO $baseline$
DECLARE
  v jsonb;
  v_nr jsonb;
BEGIN
  PERFORM pg_temp.b8g_inputs(100, 50, 30, 10);
  v := pg_temp.b8g_recalc();
  v_nr := pg_temp.b8g_nr();
  PERFORM pg_temp.b8g_check(v->>'state' = 'answered' AND (v->>'value_numeric')::numeric = 10, 'baseline valid breakdown', v);
  PERFORM pg_temp.b8g_check((v_nr->>'value_numeric')::numeric = 10, 'baseline persisted 10', v_nr);

  PERFORM pg_temp.b8g_set('NumberOfEmployees', 70);
  v := pg_temp.b8g_recalc();
  v_nr := pg_temp.b8g_nr();
  PERFORM pg_temp.b8g_check(v->>'state' = 'invalid', 'baseline excessive sum returns invalid', v);
  PERFORM pg_temp.b8g_check((v_nr->>'value_numeric')::numeric = 10, 'baseline defect: obsolete value stays persisted', v_nr);
END
$baseline$;

-- ============================================================ MIGRATION BEGIN (verbatim core of database/fix_b8_non_reported_gender_missing_on_excess.sql, without BEGIN / COMMIT)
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
-- ============================================================ MIGRATION END

-- ============================================================ 3. After the replacement
DO $after$
DECLARE
  v jsonb;
  v_nr jsonb;
  v_state_keys text[];
BEGIN
  -- A. Valid breakdown: unchanged.
  PERFORM pg_temp.b8g_inputs(100, 50, 30, 10);
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'answered' AND (v->>'value_numeric')::numeric = 10 AND NOT v ? 'validation_error', 'A valid breakdown', v);
  PERFORM pg_temp.b8g_check((pg_temp.b8g_nr()->>'value_numeric')::numeric = 10, 'A persisted 10', pg_temp.b8g_nr());

  -- Legacy typed values and an unrelated metadata key on the derived answer.
  UPDATE public.disclosure_answer
  SET value_integer = 7, value_number = 7, value_jsonb = value_jsonb || '{"unrelated_key": "kept"}'::jsonb
  WHERE report_id = current_setting('b8g.report')::uuid
    AND question_id = pg_temp.b8g_q('NumberOfNonReportedGenderEmployees') AND repeatable_instance_id IS NULL;

  -- B. B1 total reduced: Missing, inputs preserved, no obsolete value.
  PERFORM pg_temp.b8g_set('NumberOfEmployees', 70);
  v := pg_temp.b8g_recalc();
  v_nr := pg_temp.b8g_nr();
  PERFORM pg_temp.b8g_check(v->>'state' = 'missing' AND v->'value_numeric' = 'null'::jsonb, 'B returns missing', v);
  PERFORM pg_temp.b8g_check(v->>'validation_error' = 'The gender breakdown cannot be higher than your total workforce.', 'B informational validation_error', v);
  PERFORM pg_temp.b8g_check(v ? 'inputs' AND v ? 'non_reported_question_id', 'B existing return keys kept', v);
  PERFORM pg_temp.b8g_check(v_nr->'value_numeric' = 'null'::jsonb AND v_nr->'value_integer' = 'null'::jsonb
                            AND v_nr->'value_number' = 'null'::jsonb AND v_nr->'value_text' = 'null'::jsonb, 'B no typed value persisted', v_nr);
  PERFORM pg_temp.b8g_check(NOT (v_nr->'value_jsonb' ? 'na') AND NOT (v_nr->'value_jsonb' ? 'omitted_sensitive'), 'B no N/A or Omitted flag', v_nr);
  PERFORM pg_temp.b8g_check(v_nr->'value_jsonb'->>'source' = 'system' AND (v_nr->'value_jsonb'->>'derived')::boolean
                            AND v_nr->'value_jsonb'->'derived_from' = '["NumberOfEmployees", "NumberOfMaleEmployees", "NumberOfFemaleEmployees", "NumberOfOtherGenderEmployees"]'::jsonb,
                            'B provenance kept', v_nr);
  PERFORM pg_temp.b8g_check(v_nr->'value_jsonb'->>'unrelated_key' = 'kept', 'B unrelated metadata kept', v_nr);
  PERFORM pg_temp.b8g_check(
    (SELECT count(*) FROM public.disclosure_answer a
      WHERE a.report_id = current_setting('b8g.report')::uuid
        AND a.question_id IN (pg_temp.b8g_q('NumberOfMaleEmployees'), pg_temp.b8g_q('NumberOfFemaleEmployees'), pg_temp.b8g_q('NumberOfOtherGenderEmployees'))
        AND a.value_numeric IN (50, 30, 10)) = 3,
    'B Gender inputs preserved');

  -- C. Incremental repair: still Missing while excessive.
  PERFORM pg_temp.b8g_set('NumberOfMaleEmployees', 40);       -- 80 > 70
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'missing' AND pg_temp.b8g_nr()->'value_numeric' = 'null'::jsonb, 'C still missing', v);

  -- D. Recovery: equal -> 0; below -> total - sum; no validation_error.
  PERFORM pg_temp.b8g_set('NumberOfMaleEmployees', 30);       -- 70 = 70
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'answered' AND (v->>'value_numeric')::numeric = 0 AND NOT v ? 'validation_error', 'D equal -> 0', v);
  PERFORM pg_temp.b8g_check((pg_temp.b8g_nr()->>'value_numeric')::numeric = 0, 'D persisted 0', pg_temp.b8g_nr());
  PERFORM pg_temp.b8g_set('NumberOfMaleEmployees', 20.5);     -- 60.5 < 70
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'answered' AND (v->>'value_numeric')::numeric = 9.5, 'D below -> 9.5', v);
  PERFORM pg_temp.b8g_check(pg_temp.b8g_nr()->'value_jsonb'->>'unrelated_key' = 'kept', 'D unrelated metadata kept', pg_temp.b8g_nr());

  -- Exact NUMERIC comparison: 0.1 + 0.2 + 0 = 0.3 is consistent.
  PERFORM pg_temp.b8g_inputs(0.3, 0.1, 0.2, 0);
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'answered' AND (v->>'value_numeric')::numeric = 0, 'exact 0.1 + 0.2 + 0 = 0.3', v);

  -- E. Omitted > N/A > calculated / Missing, also while the sum is excessive.
  PERFORM pg_temp.b8g_inputs(70, 60, 30, 10);
  PERFORM pg_temp.b8g_set('NumberOfMaleEmployees', 60, '{"omitted_sensitive": true}'::jsonb);
  v := pg_temp.b8g_recalc();
  v_nr := pg_temp.b8g_nr();
  PERFORM pg_temp.b8g_check(v->>'state' = 'omitted' AND (v_nr->'value_jsonb'->>'omitted_sensitive')::boolean AND NOT v ? 'validation_error', 'E Male Omitted -> Omitted', v);
  PERFORM pg_temp.b8g_set('NumberOfEmployees', 70, '{"na": true}'::jsonb);
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'omitted', 'E Omitted wins over N/A', v);
  PERFORM pg_temp.b8g_set('NumberOfMaleEmployees', 60);
  v := pg_temp.b8g_recalc();
  v_nr := pg_temp.b8g_nr();
  PERFORM pg_temp.b8g_check(v->>'state' = 'na' AND (v_nr->'value_jsonb'->>'na')::boolean AND NOT (v_nr->'value_jsonb' ? 'omitted_sensitive'), 'E N/A wins over excess', v);
  PERFORM pg_temp.b8g_set('NumberOfEmployees', 70);
  v := pg_temp.b8g_recalc();
  v_nr := pg_temp.b8g_nr();
  PERFORM pg_temp.b8g_check(v->>'state' = 'missing' AND NOT (v_nr->'value_jsonb' ? 'na') AND NOT (v_nr->'value_jsonb' ? 'omitted_sensitive'), 'E restored -> Missing while excessive', v);
  PERFORM pg_temp.b8g_set('NumberOfEmployees', 100, '{"omitted_sensitive": true}'::jsonb);
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'omitted', 'E B1 total Omitted -> Omitted', v);
  PERFORM pg_temp.b8g_set('NumberOfEmployees', 100);
  v := pg_temp.b8g_recalc();
  PERFORM pg_temp.b8g_check(v->>'state' = 'answered' AND (v->>'value_numeric')::numeric = 0, 'E restored -> calculated', v);
END
$after$;

SELECT 'B8 Phase 2A.2 dry-run: all assertions passed; rolling back' AS result;

ROLLBACK;
