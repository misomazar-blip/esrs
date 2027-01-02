-- fix_b8_country_decimal_employee_counts.sql  (B8 Phase 2B.0)
--
-- Functional change of public.upsert_b8_country_employment_row(uuid, uuid, text, numeric, boolean):
-- allow fractional non-negative employee counts in B8 Country of employment,
-- consistently with the B1 employee reporting basis (headcount or FTE) and the
-- migrated B8 Contract Type and Gender inputs.
-- NOT YET APPROVED FOR EXECUTION. Run the rollback-only dry-run
-- (fix_b8_country_decimal_employee_counts_dryrun.sql) first.
--
-- BASIS: the verified live body = the upsert_b8_country_employment_row body in
-- database/fix_b8_country_repeatable_instance_lifecycle.sql without its extra
-- two-space indentation: raw md5 a6bbe0351d1e379cdcf2d704881d0d71 (CRLF as
-- deployed), LF-normalized md5 70f333ef751e8eda62087a6c4bd92f28.
-- That historical migration is not modified.
--
-- CHANGE (the only body change):
--   The integer-only check
--     IF p_employees_numeric <> trunc(p_employees_numeric) -> 'employees value must be an integer'
--   is replaced by an exact NUMERIC scale check against the existing storage
--   scale of disclosure_answer.value_numeric NUMERIC(20,4):
--     IF p_employees_numeric <> trunc(p_employees_numeric, 4) -> 'employees value must have at most 4 decimal places'
--   0, 12, 12.5, 12.1234 and 12.12340 (insignificant trailing zeros) are
--   accepted; 12.12345 is rejected instead of being silently rounded by the
--   column. The non-negative check runs first and is unchanged; NULL keeps its
--   clear semantics.
--
-- UNCHANGED: signature and argument defaults, UUID return type, owner postgres,
-- SECURITY INVOKER, search_path = public, all other function properties,
-- comment and EXECUTE privileges (no GRANT or REVOKE here). Country-code
-- validation, duplicate-country prevention, repeatable-instance identity and
-- lifecycle, NULL clearing / answer deletion, orphan cleanup, surviving
-- instance UUID / NULL return, metadata merge, RLS and every other function,
-- the schema and the catalogue.
--
-- New body md5: LF 23b6be420ad84d38f43856c31dbc2f7f / CRLF 90e263516f432de9b75aa7c4cb2ddd7c.
--
-- SAFETY: one transaction; fail-fast preconditions (single overload, exact
-- baseline body, signature, defaults, return type, security, owner, config,
-- value_numeric NUMERIC(20,4)); postconditions re-verify the new body, the
-- unchanged properties, privileges and comment before COMMIT. Not re-runnable
-- after success (the baseline precondition then fails, changing nothing).
--
-- ROLLBACK (if required): a new guarded migration restoring the baseline body
-- verbatim (CREATE OR REPLACE only, no privilege changes). Fractional values
-- already stored would stay stored; the restored integer check only applies to
-- later writes.

BEGIN;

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

COMMIT;
