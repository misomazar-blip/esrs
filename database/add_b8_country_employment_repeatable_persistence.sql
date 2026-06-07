-- ============================================================================
-- B8 repeatable persistence: Country of employment allocation table (39c)
-- Stores one row per country in report_repeatable_instance + disclosure_answer.
-- No derived balancing datapoints are persisted.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_b8_country_employment_instance(
  p_report_id UUID,
  p_country_code TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_new_instance_id UUID;
  v_next_sort_order INTEGER;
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
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'report_id is required';
  END IF;

  IF v_country_code <> '' AND NOT (v_country_code = ANY(v_allowed_country_codes)) THEN
    RAISE EXCEPTION 'Invalid country code %. Expected canonical EFRAG country axis code.', v_country_code;
  END IF;

  SELECT COALESCE(MAX(sort_order), 0) + 1
  INTO v_next_sort_order
  FROM public.report_repeatable_instance
  WHERE report_id = p_report_id
    AND section_code = 'B8'
    AND group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE';

  v_new_instance_id := gen_random_uuid();

  INSERT INTO public.report_repeatable_instance (
    id,
    report_id,
    section_code,
    group_code,
    axis_identifier,
    label,
    sort_order,
    created_at,
    updated_at
  ) VALUES (
    v_new_instance_id,
    p_report_id,
    'B8',
    'B8_COUNTRY_EMPLOYMENT_TABLE',
    CASE WHEN v_country_code <> '' THEN 'country:' || v_country_code ELSE gen_random_uuid()::TEXT END,
    CASE WHEN v_country_code <> '' THEN 'Country ' || v_country_code ELSE 'Country row ' || v_next_sort_order END,
    v_next_sort_order,
    now(),
    now()
  );

  RETURN v_new_instance_id;
END;
$$;

COMMENT ON FUNCTION public.create_b8_country_employment_instance(UUID, TEXT)
IS 'Creates a B8 country-of-employment repeatable instance. Uses axis_identifier country:XX when country is known.';

GRANT EXECUTE ON FUNCTION public.create_b8_country_employment_instance(UUID, TEXT) TO authenticated;


CREATE OR REPLACE FUNCTION public.upsert_b8_country_employment_row(
  p_report_id UUID,
  p_b8_repeatable_instance_id UUID,
  p_country_code TEXT DEFAULT NULL,
  p_employees_numeric NUMERIC DEFAULT NULL,
  p_clear_row BOOLEAN DEFAULT FALSE
)
RETURNS VOID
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

    RETURN;
  END IF;

  IF v_country_code <> '' AND NOT (v_country_code = ANY(v_allowed_country_codes)) THEN
    RAISE EXCEPTION 'Invalid country code %. Expected canonical EFRAG country axis code.', v_country_code;
  END IF;

  IF p_employees_numeric IS NOT NULL THEN
    IF p_employees_numeric < 0 THEN
      RAISE EXCEPTION 'employees value must be non-negative';
    END IF;
    IF p_employees_numeric <> trunc(p_employees_numeric) THEN
      RAISE EXCEPTION 'employees value must be an integer';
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
END;
$$;

COMMENT ON FUNCTION public.upsert_b8_country_employment_row(UUID, UUID, TEXT, NUMERIC, BOOLEAN)
IS 'Persists one B8 country-employment row (country axis + employee count). Enforces canonical country codes and duplicate-country prevention.';

GRANT EXECUTE ON FUNCTION public.upsert_b8_country_employment_row(UUID, UUID, TEXT, NUMERIC, BOOLEAN) TO authenticated;


CREATE OR REPLACE FUNCTION public.set_b8_country_employment_table_state(
  p_report_id UUID,
  p_set_na BOOLEAN,
  p_set_omitted BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_table_question_id UUID;
  v_patch_jsonb JSONB := '{}'::jsonb;
BEGIN
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'report_id is required';
  END IF;

  IF coalesce(p_set_na, false) AND coalesce(p_set_omitted, false) THEN
    RAISE EXCEPTION 'na and omitted_sensitive cannot both be true in the same call';
  END IF;

  SELECT q.id
  INTO v_table_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND (
      lower(coalesce(q.vsme_datapoint_id, '')) = lower('NumberOfEmployeesForCountryOfEmploymentContractTable')
      OR lower(coalesce(q.code, '')) = lower('NumberOfEmployeesForCountryOfEmploymentContractTable')
    )
  ORDER BY q.order_index NULLS LAST, q.id
  LIMIT 1;

  IF v_table_question_id IS NULL THEN
    RAISE EXCEPTION 'Missing required B8 table carrier question NumberOfEmployeesForCountryOfEmploymentContractTable';
  END IF;

  IF p_set_na IS TRUE THEN
    v_patch_jsonb := '{"na": true}'::jsonb;
  ELSIF p_set_omitted IS TRUE THEN
    v_patch_jsonb := '{"omitted_sensitive": true}'::jsonb;
  ELSE
    v_patch_jsonb := '{}'::jsonb;
  END IF;

  UPDATE public.disclosure_answer da
  SET value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive') || v_patch_jsonb,
      updated_at = now()
  WHERE da.report_id = p_report_id
    AND da.question_id = v_table_question_id
    AND da.repeatable_instance_id IS NULL;

  IF NOT FOUND AND (p_set_na IS TRUE OR p_set_omitted IS TRUE) THEN
    INSERT INTO public.disclosure_answer (
      report_id,
      question_id,
      repeatable_instance_id,
      value_jsonb
    ) VALUES (
      p_report_id,
      v_table_question_id,
      NULL,
      v_patch_jsonb
    );
  END IF;
END;
$$;

COMMENT ON FUNCTION public.set_b8_country_employment_table_state(UUID, BOOLEAN, BOOLEAN)
IS 'Sets table-level state for B8 country employment carrier datapoint. set NA => na=true and remove omitted_sensitive; set Omit => omitted_sensitive=true and remove na; clear => remove both flags. Country rows are preserved.';

GRANT EXECUTE ON FUNCTION public.set_b8_country_employment_table_state(UUID, BOOLEAN, BOOLEAN) TO authenticated;


CREATE OR REPLACE FUNCTION public.delete_b8_country_employment_instance(
  p_report_id UUID,
  p_b8_repeatable_instance_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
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

  DELETE FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_b8_repeatable_instance_id;

  DELETE FROM public.report_repeatable_instance rri
  WHERE rri.id = p_b8_repeatable_instance_id
    AND rri.report_id = p_report_id;
END;
$$;

COMMENT ON FUNCTION public.delete_b8_country_employment_instance(UUID, UUID)
IS 'Deletes one B8 country-employment repeatable instance and all persisted row answers.';

GRANT EXECUTE ON FUNCTION public.delete_b8_country_employment_instance(UUID, UUID) TO authenticated;

-- Verification helper (replace :report_id)
-- SELECT
--   rri.id,
--   rri.axis_identifier,
--   q.vsme_datapoint_id,
--   q.code,
--   a.value_text,
--   a.value_numeric,
--   a.value_jsonb,
--   a.updated_at
-- FROM public.report_repeatable_instance rri
-- LEFT JOIN public.disclosure_answer a
--   ON a.repeatable_instance_id = rri.id
--  AND a.report_id = rri.report_id
-- LEFT JOIN public.disclosure_question q
--   ON q.id = a.question_id
-- WHERE rri.report_id = :report_id
--   AND rri.section_code = 'B8'
--   AND rri.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE'
-- ORDER BY rri.sort_order, rri.created_at, q.order_index;
