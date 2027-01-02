-- fix_b8_country_decimal_employee_counts_dryrun.sql  (B8 Phase 2B.0) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the 2B.0 migration (embedded verbatim between the MIGRATION markers)
-- inside ONE transaction and verifies upsert_b8_country_employment_row before
-- and after the replacement, called as a simulated authenticated company owner
-- (role authenticated + request.jwt.claims; current_user and auth.uid()
-- asserted in every call) under the real RLS policies. Ends with ROLLBACK;
-- there is no COMMIT.
--
-- All fixtures (user, company, report, rows, answers) are created in this
-- transaction with fresh UUIDs; catalogue questions are discovered read-only.
-- No existing report data is read or modified. Run as postgres (Supabase SQL
-- editor) as one script; any failed assertion aborts the transaction.
--
-- Scenarios:
--   1. Baseline integer values work.
--   2. Baseline fractional values are rejected.
--   3. After: 0, trailing zeros, one to four decimal places are accepted.
--   4. Persisted values exactly equal the submitted values.
--   5. Values needing rounding are rejected; the previous answer (and country) is unchanged.
--   6. Negative values stay rejected.
--   7. Duplicate countries stay rejected.
--   8. Clearing employees keeps a populated country row.
--   9. Zero-answer orphan removal and returned instance identity.
--  10. Table-level N/A and Omitted preserve row data.
--  11. Everything rolls back (post-run checks at the end of this file).

BEGIN;
SET LOCAL statement_timeout = '120s';

-- ============================================================ 0. Catalogue discovery (read-only, fail fast)
DO $catalog$
DECLARE
  k text;
  v_n bigint;
  v_id uuid;
  v_fn_id uuid;
  v_type text;
BEGIN
  FOREACH k IN ARRAY ARRAY['CountryOfEmploymentContractAxis', 'NumberOfEmployeesForCountryOfEmploymentContract',
                           'NumberOfEmployeesForCountryOfEmploymentContractTable'] LOOP
    SELECT count(*), min(q.id::text)::uuid INTO v_n, v_id
    FROM public.disclosure_question q
    WHERE q.section_code = 'B8'
      AND (lower(coalesce(q.vsme_datapoint_id, '')) = lower(k) OR lower(coalesce(q.code, '')) = lower(k));
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'dry-run setup: expected exactly one B8 question for % (found %)', k, v_n;
    END IF;
    -- Same resolution as the functions themselves.
    SELECT q.id INTO v_fn_id
    FROM public.disclosure_question q
    WHERE q.section_code = 'B8'
      AND (lower(coalesce(q.vsme_datapoint_id, '')) = lower(k) OR lower(coalesce(q.code, '')) = lower(k))
    ORDER BY q.order_index NULLS LAST, q.id
    LIMIT 1;
    IF v_fn_id IS DISTINCT FROM v_id THEN
      RAISE EXCEPTION 'dry-run setup: ambiguous question resolution for %', k;
    END IF;
    PERFORM set_config('b8c.q.' || k, v_id::text, true);
  END LOOP;

  SELECT q.answer_type INTO v_type FROM public.disclosure_question q
  WHERE q.id = current_setting('b8c.q.NumberOfEmployeesForCountryOfEmploymentContract')::uuid;
  IF v_type IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'dry-run setup: Country employees answer_type is % (expected number)', v_type;
  END IF;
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
  VALUES (v_user, 'b8c-dryrun-' || left(v_user::text, 8) || '@example.invalid', 'authenticated', 'authenticated');
  INSERT INTO public.company (id, name, country_code) VALUES (v_company, 'B8C dry-run company', 'SK');
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode, status) VALUES (v_report, v_company, 2099, 'core', 'draft');
  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES (v_company, v_user, 'owner', 'all');
  PERFORM set_config('b8c.user', v_user::text, true);
  PERFORM set_config('b8c.report', v_report::text, true);
END
$fixtures$;

-- ============================================================ Helpers (pg_temp; dropped with the session)
CREATE FUNCTION pg_temp.b8c_q(p_key text) RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('b8c.q.' || p_key)::uuid $$;
CREATE FUNCTION pg_temp.b8c_report() RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('b8c.report')::uuid $$;

CREATE FUNCTION pg_temp.b8c_check(p_ok boolean, p_label text, p_detail text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'dry-run assertion failed: % (%)', p_label, p_detail;
  END IF;
END
$$;

-- Switch to / from the authenticated company owner.
CREATE FUNCTION pg_temp.b8c_as_owner() RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_uid text := current_setting('b8c.user');
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_uid, true);
  PERFORM set_config('role', 'authenticated', true);
  IF current_user <> 'authenticated' OR auth.uid() IS DISTINCT FROM v_uid::uuid THEN
    RAISE EXCEPTION 'identity simulation failed (% / %)', current_user, auth.uid();
  END IF;
END
$$;
CREATE FUNCTION pg_temp.b8c_as_postgres() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'none', true);
  IF current_user = 'authenticated' THEN
    RAISE EXCEPTION 'identity reset failed (%)', current_user;
  END IF;
END
$$;

-- RPCs under test / used, as the authenticated owner.
CREATE FUNCTION pg_temp.b8c_create() RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.b8c_as_owner();
  v := public.create_b8_country_employment_instance(pg_temp.b8c_report(), NULL);
  PERFORM pg_temp.b8c_as_postgres();
  RETURN v;
END
$$;
CREATE FUNCTION pg_temp.b8c_upsert(p_instance uuid, p_country text, p_employees numeric, p_clear boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  PERFORM pg_temp.b8c_as_owner();
  v := public.upsert_b8_country_employment_row(pg_temp.b8c_report(), p_instance, p_country, p_employees, p_clear);
  PERFORM pg_temp.b8c_as_postgres();
  RETURN v;
END
$$;
-- The upsert expected to fail: returns the error message (NULL if it succeeded).
-- The aborted sub-transaction also reverts the simulated identity.
CREATE FUNCTION pg_temp.b8c_upsert_error(p_instance uuid, p_country text, p_employees numeric) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM pg_temp.b8c_upsert(p_instance, p_country, p_employees, false);
  EXCEPTION WHEN OTHERS THEN
    IF current_user = 'authenticated' THEN
      RAISE EXCEPTION 'identity not reverted after failed upsert';
    END IF;
    RETURN SQLERRM;
  END;
  RETURN NULL;
END
$$;
CREATE FUNCTION pg_temp.b8c_table_state(p_na boolean, p_omitted boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.b8c_as_owner();
  PERFORM public.set_b8_country_employment_table_state(pg_temp.b8c_report(), p_na, p_omitted);
  PERFORM pg_temp.b8c_as_postgres();
END
$$;

-- Persisted state (read as postgres).
CREATE FUNCTION pg_temp.b8c_employees(p_instance uuid) RETURNS numeric LANGUAGE sql AS $$
  SELECT a.value_numeric FROM public.disclosure_answer a
  WHERE a.report_id = pg_temp.b8c_report() AND a.repeatable_instance_id = p_instance
    AND a.question_id = pg_temp.b8c_q('NumberOfEmployeesForCountryOfEmploymentContract')
$$;
CREATE FUNCTION pg_temp.b8c_employees_text(p_instance uuid) RETURNS text LANGUAGE sql AS $$
  SELECT a.value_numeric::text || '|' || coalesce(a.value_text, '<null>') || '|' || coalesce(a.value_integer::text, '<null>')
  FROM public.disclosure_answer a
  WHERE a.report_id = pg_temp.b8c_report() AND a.repeatable_instance_id = p_instance
    AND a.question_id = pg_temp.b8c_q('NumberOfEmployeesForCountryOfEmploymentContract')
$$;
CREATE FUNCTION pg_temp.b8c_country(p_instance uuid) RETURNS text LANGUAGE sql AS $$
  SELECT a.value_text FROM public.disclosure_answer a
  WHERE a.report_id = pg_temp.b8c_report() AND a.repeatable_instance_id = p_instance
    AND a.question_id = pg_temp.b8c_q('CountryOfEmploymentContractAxis')
$$;
CREATE FUNCTION pg_temp.b8c_answers(p_instance uuid) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM public.disclosure_answer a
  WHERE a.report_id = pg_temp.b8c_report() AND a.repeatable_instance_id = p_instance
$$;
CREATE FUNCTION pg_temp.b8c_instance_exists(p_instance uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM public.report_repeatable_instance r
                 WHERE r.id = p_instance AND r.report_id = pg_temp.b8c_report()
                   AND r.section_code = 'B8' AND r.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE')
$$;
CREATE FUNCTION pg_temp.b8c_axis(p_instance uuid) RETURNS text LANGUAGE sql AS $$
  SELECT r.axis_identifier FROM public.report_repeatable_instance r WHERE r.id = p_instance
$$;
-- Snapshot of every row answer of the report (used to prove row data is preserved).
CREATE FUNCTION pg_temp.b8c_rows_snapshot() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(a.repeatable_instance_id::text || ':' || a.question_id::text || ':' ||
                             coalesce(a.value_text, '') || ':' || coalesce(a.value_numeric::text, '') || ':' ||
                             coalesce(a.value_jsonb::text, ''), ',' ORDER BY a.repeatable_instance_id, a.question_id), '<empty>')
  FROM public.disclosure_answer a
  WHERE a.report_id = pg_temp.b8c_report() AND a.repeatable_instance_id IS NOT NULL
$$;
CREATE FUNCTION pg_temp.b8c_table_flags() RETURNS jsonb LANGUAGE sql AS $$
  SELECT a.value_jsonb FROM public.disclosure_answer a
  WHERE a.report_id = pg_temp.b8c_report() AND a.repeatable_instance_id IS NULL
    AND a.question_id = pg_temp.b8c_q('NumberOfEmployeesForCountryOfEmploymentContractTable')
$$;

-- ============================================================ 2. Baseline behaviour (before the replacement)
DO $baseline$
DECLARE
  v_row uuid;
  v_ret uuid;
  v_err text;
BEGIN
  v_row := pg_temp.b8c_create();
  PERFORM set_config('b8c.row_base', v_row::text, true);

  -- 1. Integer values work.
  v_ret := pg_temp.b8c_upsert(v_row, 'SK', 12);
  PERFORM pg_temp.b8c_check(v_ret = v_row, 'baseline integer returns the instance', v_ret::text);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_employees(v_row) = 12 AND pg_temp.b8c_country(v_row) = 'SK', 'baseline integer persisted', pg_temp.b8c_employees_text(v_row));
  v_ret := pg_temp.b8c_upsert(v_row, 'SK', 0);
  PERFORM pg_temp.b8c_check(v_ret = v_row AND pg_temp.b8c_employees(v_row) = 0, 'baseline zero persisted', pg_temp.b8c_employees_text(v_row));
  v_ret := pg_temp.b8c_upsert(v_row, 'SK', 12);

  -- 2. Fractional values are rejected.
  v_err := pg_temp.b8c_upsert_error(v_row, 'SK', 12.5);
  PERFORM pg_temp.b8c_check(v_err LIKE '%must be an integer%', 'baseline 12.5 rejected as non-integer', v_err);
  v_err := pg_temp.b8c_upsert_error(v_row, 'SK', 0.5);
  PERFORM pg_temp.b8c_check(v_err LIKE '%must be an integer%', 'baseline 0.5 rejected as non-integer', v_err);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_employees(v_row) = 12, 'baseline rejection left 12', pg_temp.b8c_employees_text(v_row));
END
$baseline$;

-- ============================================================ MIGRATION BEGIN (verbatim core of database/fix_b8_country_decimal_employee_counts.sql, without BEGIN / COMMIT)
DO $preflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public.upsert_b8_country_employment_row(uuid, uuid, text, numeric, boolean)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
  v_col text;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'upsert_b8_country_employment_row';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: expected exactly one public.upsert_b8_country_employment_row(uuid, uuid, text, numeric, boolean) (found % overload(s)). No changes made.', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Verified live body = database/fix_b8_country_repeatable_instance_lifecycle.sql
  -- without its extra two-space indentation:
  -- raw a6bbe0351d1e379cdcf2d704881d0d71 (CRLF as deployed) / LF-normalized 70f333ef751e8eda62087a6c4bd92f28.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM '70f333ef751e8eda62087a6c4bd92f28'
     OR md5(v_p.prosrc) NOT IN ('a6bbe0351d1e379cdcf2d704881d0d71', '70f333ef751e8eda62087a6c4bd92f28') THEN
    RAISE EXCEPTION 'Precondition failed: installed body differs from the verified baseline (raw %, LF %). No changes made.',
      md5(v_p.prosrc), md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR v_p.prokind IS DISTINCT FROM 'f'
     OR v_p.proretset IS NOT FALSE
     OR v_p.pronargdefaults IS DISTINCT FROM 3::smallint
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid, p_b8_repeatable_instance_id uuid, p_country_code text, p_employees_numeric numeric, p_clear_row boolean'
     OR pg_get_function_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid, p_b8_repeatable_instance_id uuid, p_country_code text DEFAULT NULL::text, p_employees_numeric numeric DEFAULT NULL::numeric, p_clear_row boolean DEFAULT false'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'uuid' THEN
    RAISE EXCEPTION 'Precondition failed: signature / defaults / return type / security / owner / config drift (secdef %, owner %, config %, volatile %, args %, result %). No changes made.',
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  -- Storage the new validation is aligned with: value_numeric NUMERIC(20,4).
  SELECT format_type(a.atttypid, a.atttypmod) INTO v_col
  FROM pg_attribute a
  WHERE a.attrelid = 'public.disclosure_answer'::regclass AND a.attname = 'value_numeric' AND NOT a.attisdropped;
  IF v_col IS DISTINCT FROM 'numeric(20,4)' THEN
    RAISE EXCEPTION 'Precondition failed: disclosure_answer.value_numeric is % (expected numeric(20,4)). No changes made.', v_col;
  END IF;

  -- Every remaining property, the privileges and the comment are recorded
  -- here and must be identical after the replacement (CREATE OR REPLACE keeps
  -- them; this migration grants and revokes nothing).
  PERFORM set_config('b8c_fix.props', concat_ws('|', pg_get_userbyid(v_p.proowner), v_p.prosecdef, coalesce(v_p.proconfig::text, '<none>'),
    v_p.provolatile, v_p.proparallel, v_p.proisstrict, v_p.proleakproof, v_p.proretset, v_p.prokind,
    v_p.procost, v_p.prorows, v_p.pronargdefaults, (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang),
    pg_get_function_arguments(v_fn), pg_get_function_result(v_fn)), true);
  PERFORM set_config('b8c_fix.acl', coalesce(v_p.proacl::text, '<default>'), true);
  PERFORM set_config('b8c_fix.comment', coalesce(obj_description(v_fn, 'pg_proc'), '<none>'), true);
END
$preflight$;

CREATE OR REPLACE FUNCTION public.upsert_b8_country_employment_row(
  p_report_id UUID,
  p_b8_repeatable_instance_id UUID,
  p_country_code TEXT DEFAULT NULL,
  p_employees_numeric NUMERIC DEFAULT NULL,
  p_clear_row BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_country_question_id UUID;
  v_employees_question_id UUID;
  v_country_code TEXT := upper(trim(coalesce(p_country_code, '')));
  v_allowed_country_codes TEXT[] := ARRAY[
    'AD','AE','AF','AG','AI','AL','AM','AN','AO','AQ','AR','AS','AT','AU','AW','AX',
    'AZ','BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR',
    'BS','BT','BU','BV','BW','BY','BZ','CA','CC','CD','CF','CG','CH','CI','CK','CL',
    'CM','CN','CO','CR','CS','CU','CV','CW','CX','CY','CZ','DE','DJ','DK','DM','DO',
    'DZ','EC','EE','EG','EH','ER','ES','ET','FI','FJ','FK','FM','FO','FR','GA','GB',
    'GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW',
    'GY','HK','HM','HN','HR','HT','HU','ID','IE','IL','IM','IN','IO','IQ','IR','IS',
    'IT','JE','JM','JO','JP','KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ',
    'LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY','MA','MC','MD','ME','MF',
    'MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX',
    'MY','MZ','NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NT','NU','NZ','OM',
    'PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY','QA','RE',
    'RO','RS','RU','RW','SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM',
    'SN','SO','SR','SS','ST','SV','SX','SY','SZ','TC','TD','TF','TG','TH','TJ','TK',
    'TL','TM','TN','TO','TP','TR','TT','TV','TW','TZ','UA','UG','UM','US','UY','UZ',
    'VA','VC','VE','VG','VI','VN','VU','WF','WS','YE','YT','YU','ZA','ZM','ZR','ZW'
  ];
BEGIN
  IF p_report_id IS NULL OR p_b8_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'report_id and b8_repeatable_instance_id are required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_b8_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B8'
      AND rri.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE'
  ) THEN
    RAISE EXCEPTION 'B8 country instance % not found in report %', p_b8_repeatable_instance_id, p_report_id;
  END IF;

  SELECT q.id
  INTO v_country_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('CountryOfEmploymentContractAxis')
      OR lower(coalesce(q.code, '')) = lower('CountryOfEmploymentContractAxis')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  SELECT q.id
  INTO v_employees_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfEmployeesForCountryOfEmploymentContract')
      OR lower(coalesce(q.code, '')) = lower('NumberOfEmployeesForCountryOfEmploymentContract')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_country_question_id IS NULL OR v_employees_question_id IS NULL THEN
    RAISE EXCEPTION 'Missing required B8 country-employment questions';
  END IF;

  IF p_clear_row IS TRUE THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b8_repeatable_instance_id
      AND da.question_id IN (v_country_question_id, v_employees_question_id);

    UPDATE public.report_repeatable_instance
    SET axis_identifier = gen_random_uuid()::TEXT,
        updated_at = now()
    WHERE id = p_b8_repeatable_instance_id
      AND report_id = p_report_id;

    IF NOT EXISTS (
      SELECT 1
      FROM public.disclosure_answer da
      WHERE da.report_id = p_report_id
        AND da.repeatable_instance_id = p_b8_repeatable_instance_id
    ) THEN
      DELETE FROM public.report_repeatable_instance
      WHERE id = p_b8_repeatable_instance_id
        AND report_id = p_report_id;
      RETURN NULL;
    END IF;

    RETURN p_b8_repeatable_instance_id;
  END IF;

  IF v_country_code <> '' AND NOT (v_country_code = ANY(v_allowed_country_codes)) THEN
    RAISE EXCEPTION 'Invalid country code %. Expected canonical EFRAG country axis code.', v_country_code;
  END IF;

  IF p_employees_numeric IS NOT NULL THEN
    IF p_employees_numeric < 0 THEN
      RAISE EXCEPTION 'employees value must be non-negative';
    END IF;
    -- Fractional counts (FTE / average headcount) are allowed up to the
    -- storage scale of disclosure_answer.value_numeric NUMERIC(20,4). A value
    -- that would need rounding to fit is rejected, never silently rounded.
    IF p_employees_numeric <> trunc(p_employees_numeric, 4) THEN
      RAISE EXCEPTION 'employees value must have at most 4 decimal places';
    END IF;
  END IF;

  -- Duplicate-country guard at persistence layer.
  IF v_country_code <> '' AND EXISTS (
    SELECT 1
    FROM public.disclosure_answer da
    JOIN public.report_repeatable_instance rri ON rri.id = da.repeatable_instance_id
    WHERE da.report_id = p_report_id
      AND rri.section_code = 'B8'
      AND rri.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE'
      AND da.question_id = v_country_question_id
      AND da.repeatable_instance_id <> p_b8_repeatable_instance_id
      AND upper(trim(coalesce(da.value_text, ''))) = v_country_code
  ) THEN
    RAISE EXCEPTION 'Country % is already used in this table', v_country_code;
  END IF;

  -- Country axis answer.
  IF v_country_code = '' THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b8_repeatable_instance_id
      AND da.question_id = v_country_question_id;

    UPDATE public.report_repeatable_instance
    SET axis_identifier = gen_random_uuid()::TEXT,
        updated_at = now()
    WHERE id = p_b8_repeatable_instance_id
      AND report_id = p_report_id;
  ELSE
    UPDATE public.disclosure_answer da
    SET value_text = v_country_code,
        value_numeric = NULL,
        value_integer = NULL,
        value_date = NULL,
        value_boolean = NULL,
        value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive'),
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b8_repeatable_instance_id
      AND da.question_id = v_country_question_id;

    IF NOT FOUND THEN
      INSERT INTO public.disclosure_answer (
        report_id,
        question_id,
        repeatable_instance_id,
        value_text,
        value_jsonb
      ) VALUES (
        p_report_id,
        v_country_question_id,
        p_b8_repeatable_instance_id,
        v_country_code,
        '{}'::jsonb
      );
    END IF;

    UPDATE public.report_repeatable_instance
    SET axis_identifier = 'country:' || v_country_code,
        label = 'Country ' || v_country_code,
        updated_at = now()
    WHERE id = p_b8_repeatable_instance_id
      AND report_id = p_report_id;
  END IF;

  -- Employees answer.
  IF p_employees_numeric IS NULL THEN
    DELETE FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b8_repeatable_instance_id
      AND da.question_id = v_employees_question_id;
  ELSE
    UPDATE public.disclosure_answer da
    SET value_text = NULL,
        value_numeric = p_employees_numeric,
        value_integer = NULL,
        value_date = NULL,
        value_boolean = NULL,
        value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive'),
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b8_repeatable_instance_id
      AND da.question_id = v_employees_question_id;

    IF NOT FOUND THEN
      INSERT INTO public.disclosure_answer (
        report_id,
        question_id,
        repeatable_instance_id,
        value_numeric,
        value_jsonb
      ) VALUES (
        p_report_id,
        v_employees_question_id,
        p_b8_repeatable_instance_id,
        p_employees_numeric,
        '{}'::jsonb
      );
    END IF;
  END IF;

  -- Atomic lifecycle check: if this write left the instance referencing zero
  -- disclosure_answer rows, remove the instance itself instead of leaving a
  -- zero-answer orphan behind.
  IF NOT EXISTS (
    SELECT 1
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b8_repeatable_instance_id
  ) THEN
    DELETE FROM public.report_repeatable_instance
    WHERE id = p_b8_repeatable_instance_id
      AND report_id = p_report_id;
    RETURN NULL;
  END IF;

  RETURN p_b8_repeatable_instance_id;
END;
$$;

DO $postflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public.upsert_b8_country_employment_row(uuid, uuid, text, numeric, boolean)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'upsert_b8_country_employment_row';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Postcondition failed: expected exactly one public.upsert_b8_country_employment_row(uuid, uuid, text, numeric, boolean) (found %). Rolled back.', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Expected new body: LF 23b6be420ad84d38f43856c31dbc2f7f / CRLF 90e263516f432de9b75aa7c4cb2ddd7c.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM '23b6be420ad84d38f43856c31dbc2f7f' THEN
    RAISE EXCEPTION 'Postcondition failed: new body hash % (expected 23b6be420ad84d38f43856c31dbc2f7f). Rolled back.',
      md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF concat_ws('|', pg_get_userbyid(v_p.proowner), v_p.prosecdef, coalesce(v_p.proconfig::text, '<none>'),
    v_p.provolatile, v_p.proparallel, v_p.proisstrict, v_p.proleakproof, v_p.proretset, v_p.prokind,
    v_p.procost, v_p.prorows, v_p.pronargdefaults, (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang),
    pg_get_function_arguments(v_fn), pg_get_function_result(v_fn)) IS DISTINCT FROM current_setting('b8c_fix.props') THEN
    RAISE EXCEPTION 'Postcondition failed: function properties changed (% vs %). Rolled back.',
      concat_ws('|', pg_get_userbyid(v_p.proowner), v_p.prosecdef, coalesce(v_p.proconfig::text, '<none>'),
    v_p.provolatile, v_p.proparallel, v_p.proisstrict, v_p.proleakproof, v_p.proretset, v_p.prokind,
    v_p.procost, v_p.prorows, v_p.pronargdefaults, (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang),
    pg_get_function_arguments(v_fn), pg_get_function_result(v_fn)), current_setting('b8c_fix.props');
  END IF;

  IF coalesce(v_p.proacl::text, '<default>') IS DISTINCT FROM current_setting('b8c_fix.acl') THEN
    RAISE EXCEPTION 'Postcondition failed: privileges changed (% vs %). Rolled back.',
      coalesce(v_p.proacl::text, '<default>'), current_setting('b8c_fix.acl');
  END IF;

  IF coalesce(obj_description(v_fn, 'pg_proc'), '<none>') IS DISTINCT FROM current_setting('b8c_fix.comment') THEN
    RAISE EXCEPTION 'Postcondition failed: comment changed. Rolled back.';
  END IF;
END
$postflight$;
-- ============================================================ MIGRATION END

-- ============================================================ 3. After the replacement
DO $after$
DECLARE
  v_row uuid := current_setting('b8c.row_base')::uuid;
  v_row2 uuid;
  v_row3 uuid;
  v_ret uuid;
  v_err text;
  v_case record;
  v_snapshot text;
BEGIN
  -- 3 + 4. Accepted values persist exactly (numeric equality; the stored text is the scale-4 form).
  FOR v_case IN
    SELECT * FROM (VALUES
      (0::numeric,              '0.0000'),
      (0.0000::numeric,         '0.0000'),
      (12::numeric,             '12.0000'),
      (12.5::numeric,           '12.5000'),
      (12.50::numeric,          '12.5000'),
      (0.25::numeric,           '0.2500'),
      (3.125::numeric,          '3.1250'),
      (12.1234::numeric,        '12.1234'),
      (12.12340::numeric,       '12.1234'),
      (12.123400000::numeric,   '12.1234'),
      (0.0001::numeric,         '0.0001'),
      (1234567890.1234::numeric,'1234567890.1234')
    ) AS t(submitted, stored)
  LOOP
    v_ret := pg_temp.b8c_upsert(v_row, 'SK', v_case.submitted);
    PERFORM pg_temp.b8c_check(v_ret = v_row, 'accepted ' || v_case.submitted || ' returns the instance', v_ret::text);
    PERFORM pg_temp.b8c_check(pg_temp.b8c_employees(v_row) = v_case.submitted, 'persisted value equals submitted ' || v_case.submitted, pg_temp.b8c_employees_text(v_row));
    PERFORM pg_temp.b8c_check(pg_temp.b8c_employees_text(v_row) = v_case.stored || '|<null>|<null>', 'persisted form of ' || v_case.submitted, pg_temp.b8c_employees_text(v_row));
    PERFORM pg_temp.b8c_check(pg_temp.b8c_country(v_row) = 'SK' AND pg_temp.b8c_axis(v_row) = 'country:SK', 'country and axis unchanged for ' || v_case.submitted, pg_temp.b8c_axis(v_row));
  END LOOP;

  -- 5. Values needing rounding are rejected; the accepted answer is unchanged.
  v_ret := pg_temp.b8c_upsert(v_row, 'SK', 12.5);
  FOR v_case IN
    SELECT * FROM (VALUES (12.12345::numeric), (0.00001::numeric), (12.123450::numeric), (12.00001::numeric), (0.99999::numeric)) AS t(submitted)
  LOOP
    v_err := pg_temp.b8c_upsert_error(v_row, 'SK', v_case.submitted);
    PERFORM pg_temp.b8c_check(v_err LIKE '%must have at most 4 decimal places%', 'rounding-required ' || v_case.submitted || ' rejected', v_err);
    PERFORM pg_temp.b8c_check(pg_temp.b8c_employees(v_row) = 12.5, 'previous 12.5 kept after ' || v_case.submitted, pg_temp.b8c_employees_text(v_row));
  END LOOP;
  -- A rejected value also leaves a requested country change unapplied.
  v_err := pg_temp.b8c_upsert_error(v_row, 'DE', 7.00001);
  PERFORM pg_temp.b8c_check(v_err LIKE '%must have at most 4 decimal places%', 'rounding-required with country change rejected', v_err);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_country(v_row) = 'SK' AND pg_temp.b8c_axis(v_row) = 'country:SK' AND pg_temp.b8c_employees(v_row) = 12.5,
                            'country, axis and value unchanged after rejection', pg_temp.b8c_axis(v_row));

  -- 6. Negative values stay rejected.
  FOR v_case IN SELECT * FROM (VALUES (-1::numeric), (-0.5::numeric), (-0.0001::numeric), (-12.12345::numeric)) AS t(submitted) LOOP
    v_err := pg_temp.b8c_upsert_error(v_row, 'SK', v_case.submitted);
    PERFORM pg_temp.b8c_check(v_err LIKE '%must be non-negative%', 'negative ' || v_case.submitted || ' rejected', v_err);
    PERFORM pg_temp.b8c_check(pg_temp.b8c_employees(v_row) = 12.5, 'previous 12.5 kept after negative ' || v_case.submitted, pg_temp.b8c_employees_text(v_row));
  END LOOP;

  -- Canonical country-code validation is unchanged.
  v_err := pg_temp.b8c_upsert_error(v_row, 'XX', 1.5);
  PERFORM pg_temp.b8c_check(v_err LIKE '%Invalid country code XX%', 'invalid country code rejected', v_err);

  -- 7. Duplicate countries stay rejected (also with a valid fractional value).
  v_row2 := pg_temp.b8c_create();
  v_err := pg_temp.b8c_upsert_error(v_row2, 'sk', 2.5);
  PERFORM pg_temp.b8c_check(v_err LIKE '%Country SK is already used in this table%', 'duplicate country rejected', v_err);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_answers(v_row2) = 0, 'rejected duplicate wrote nothing', pg_temp.b8c_answers(v_row2)::text);
  v_ret := pg_temp.b8c_upsert(v_row2, 'AT', 2.75);
  PERFORM pg_temp.b8c_check(v_ret = v_row2 AND pg_temp.b8c_employees(v_row2) = 2.75 AND pg_temp.b8c_country(v_row2) = 'AT', 'second country with fraction', pg_temp.b8c_employees_text(v_row2));

  -- 8. Clearing employees keeps a populated country row.
  v_ret := pg_temp.b8c_upsert(v_row2, 'AT', NULL);
  PERFORM pg_temp.b8c_check(v_ret = v_row2, 'clear employees returns the surviving instance', v_ret::text);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_employees(v_row2) IS NULL AND pg_temp.b8c_answers(v_row2) = 1 AND pg_temp.b8c_country(v_row2) = 'AT'
                            AND pg_temp.b8c_instance_exists(v_row2), 'employees answer deleted, country row kept', pg_temp.b8c_answers(v_row2)::text);

  -- 9. Zero-answer orphan removal and returned instance identity.
  --   a. clearing the country of a row that still has employees keeps it (identity returned, axis reset)
  v_row3 := pg_temp.b8c_create();
  v_ret := pg_temp.b8c_upsert(v_row3, 'CZ', 4.5);
  PERFORM pg_temp.b8c_check(v_ret = v_row3, 'third row created', v_ret::text);
  v_ret := pg_temp.b8c_upsert(v_row3, NULL, 4.5);
  PERFORM pg_temp.b8c_check(v_ret = v_row3 AND pg_temp.b8c_country(v_row3) IS NULL AND pg_temp.b8c_employees(v_row3) = 4.5
                            AND pg_temp.b8c_axis(v_row3) NOT LIKE 'country:%', 'country cleared, fractional employees kept', pg_temp.b8c_axis(v_row3));
  --   b. clearing the last answer removes the instance and returns NULL
  v_ret := pg_temp.b8c_upsert(v_row3, NULL, NULL);
  PERFORM pg_temp.b8c_check(v_ret IS NULL AND NOT pg_temp.b8c_instance_exists(v_row3) AND pg_temp.b8c_answers(v_row3) = 0,
                            'zero-answer orphan removed, NULL returned', coalesce(v_ret::text, '<null>'));
  --   c. clearing the country of the country-only row leaves zero answers -> removed
  v_ret := pg_temp.b8c_upsert(v_row2, NULL, NULL);
  PERFORM pg_temp.b8c_check(v_ret IS NULL AND NOT pg_temp.b8c_instance_exists(v_row2), 'country-only row cleared -> removed', coalesce(v_ret::text, '<null>'));
  --   d. p_clear_row removes a populated fractional row
  v_row3 := pg_temp.b8c_create();
  v_ret := pg_temp.b8c_upsert(v_row3, 'PL', 0.5);
  PERFORM pg_temp.b8c_check(v_ret = v_row3 AND pg_temp.b8c_employees(v_row3) = 0.5, 'clear-row fixture', pg_temp.b8c_employees_text(v_row3));
  v_ret := pg_temp.b8c_upsert(v_row3, NULL, NULL, true);
  PERFORM pg_temp.b8c_check(v_ret IS NULL AND NOT pg_temp.b8c_instance_exists(v_row3), 'p_clear_row removed the instance, NULL returned', coalesce(v_ret::text, '<null>'));
  --   e. the freed country can be reused
  v_row3 := pg_temp.b8c_create();
  v_ret := pg_temp.b8c_upsert(v_row3, 'PL', 1.2500);
  PERFORM pg_temp.b8c_check(v_ret = v_row3 AND pg_temp.b8c_employees(v_row3) = 1.25, 'freed country reusable', pg_temp.b8c_employees_text(v_row3));
  PERFORM pg_temp.b8c_check(pg_temp.b8c_instance_exists(v_row) AND pg_temp.b8c_employees(v_row) = 12.5, 'unrelated row untouched', pg_temp.b8c_employees_text(v_row));

  -- 10. Table-level N/A and Omitted preserve row data.
  v_snapshot := pg_temp.b8c_rows_snapshot();
  PERFORM pg_temp.b8c_table_state(true, false);
  PERFORM pg_temp.b8c_check((pg_temp.b8c_table_flags()->>'na')::boolean AND NOT (pg_temp.b8c_table_flags() ? 'omitted_sensitive'), 'table N/A set', pg_temp.b8c_table_flags()::text);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_rows_snapshot() = v_snapshot, 'rows preserved under N/A', pg_temp.b8c_rows_snapshot());
  PERFORM pg_temp.b8c_table_state(false, true);
  PERFORM pg_temp.b8c_check((pg_temp.b8c_table_flags()->>'omitted_sensitive')::boolean AND NOT (pg_temp.b8c_table_flags() ? 'na'), 'table Omitted set', pg_temp.b8c_table_flags()::text);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_rows_snapshot() = v_snapshot, 'rows preserved under Omitted', pg_temp.b8c_rows_snapshot());
  PERFORM pg_temp.b8c_table_state(false, false);
  PERFORM pg_temp.b8c_check(NOT (pg_temp.b8c_table_flags() ? 'na') AND NOT (pg_temp.b8c_table_flags() ? 'omitted_sensitive'), 'table state cleared', pg_temp.b8c_table_flags()::text);
  PERFORM pg_temp.b8c_check(pg_temp.b8c_rows_snapshot() = v_snapshot AND pg_temp.b8c_employees(v_row) = 12.5 AND pg_temp.b8c_employees(v_row3) = 1.25,
                            'rows and fractional values preserved after clearing the table state', pg_temp.b8c_rows_snapshot());
END
$after$;

SELECT 'B8 Phase 2B.0 dry-run: all assertions passed; rolling back' AS result;

ROLLBACK;

-- ============================================================ 11. Post-run checks (read-only; run separately AFTER the script)
-- Fixtures are gone:
--   SELECT count(*) FROM auth.users WHERE email LIKE 'b8c-dryrun-%@example.invalid';   -- expected 0
--   SELECT count(*) FROM public.company WHERE name = 'B8C dry-run company';            -- expected 0
-- The live function is still the baseline:
--   SELECT md5(replace(p.prosrc, E'\r\n', E'\n')) FROM pg_proc p
--   WHERE p.oid = to_regprocedure('public.upsert_b8_country_employment_row(uuid, uuid, text, numeric, boolean)');
--   -- expected 70f333ef751e8eda62087a6c4bd92f28
