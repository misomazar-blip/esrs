  -- fix_b8_country_repeatable_instance_lifecycle.sql
  --
  -- B8 Country of employment: close the zero-answer orphan
  -- report_repeatable_instance lifecycle gap identified in the B8 Country
  -- orphan audit.
  --
  -- Root cause (unchanged since the audit): upsert_b8_country_employment_row's
  -- "clear country" / "clear employees" branches only ever delete the
  -- corresponding disclosure_answer row; neither branch ever deletes the
  -- report_repeatable_instance itself, so a row can be driven back to zero
  -- disclosure_answer rows and never get cleaned up unless the user explicitly
  -- clicks "Delete row".
  --
  -- Scope: B8 Country repeatable-instance lifecycle only.
  --   - CTA completion logic (get_vsme_ctas_for_report_v2), Country completion
  --     semantics, and the B8 denominator are NOT touched by this migration.
  --   - create_b8_country_employment_instance and
  --     delete_b8_country_employment_instance (the explicit "Delete row" RPC)
  --     are NOT modified.
  --   - set_b8_country_employment_table_state (N/A/Omitted) is NOT modified.
  --
  -- CHANGE 1: upsert_b8_country_employment_row's return type changes from
  -- VOID to UUID (this requires DROP + CREATE -- Postgres does not allow
  -- CREATE OR REPLACE to change a function's return type). After applying the
  -- Country/employee change (in both the p_clear_row branch and the normal
  -- branch), the function now checks whether the instance has zero
  -- disclosure_answer rows; if so it deletes the report_repeatable_instance
  -- and returns NULL, otherwise it returns the surviving instance's own UUID
  -- unchanged. This makes "did this write leave the row referencing nothing"
  -- an atomic, single-transaction fact instead of something the frontend has
  -- to infer separately.
  --
  -- CHANGE 2 (additive): a new guarded RPC,
  -- delete_b8_country_employment_instance_if_orphaned, used ONLY by the
  -- frontend's create-succeeded/upsert-failed rollback path. Unlike the
  -- existing delete_b8_country_employment_instance (which deletes
  -- unconditionally -- correct for an explicit user "Delete row" click), this
  -- one only deletes if the instance is CURRENTLY still empty at the moment of
  -- the call, and reports which of three outcomes occurred:
  --   'deleted'   -- this call found it empty and removed it
  --   'retained'  -- it exists and has real answer data (do not touch it)
  --   'not_found' -- it no longer exists (already removed by a concurrent
  --                 caller's own successful cleanup)
  -- This tri-state contract is required because, under the B8 Country create
  -- de-duplication added in the frontend, multiple concurrent "first save"
  -- callers can legitimately share one instance id; a plain boolean cannot
  -- distinguish "still has a sibling's real data" from "already cleaned up by
  -- a sibling", and conflating them risks either destroying real data or
  -- leaving a caller pointed at a dead id.

  DROP FUNCTION IF EXISTS public.upsert_b8_country_employment_row(UUID, UUID, TEXT, NUMERIC, BOOLEAN);

  CREATE FUNCTION public.upsert_b8_country_employment_row(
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

  COMMENT ON FUNCTION public.upsert_b8_country_employment_row(UUID, UUID, TEXT, NUMERIC, BOOLEAN)
  IS 'Persists one B8 country-employment row (country axis + employee count). Enforces canonical country codes and duplicate-country prevention. Returns the surviving instance UUID, or NULL if the write left the instance with zero disclosure_answer rows (in which case the instance itself is deleted atomically in the same transaction).';

  GRANT EXECUTE ON FUNCTION public.upsert_b8_country_employment_row(UUID, UUID, TEXT, NUMERIC, BOOLEAN) TO authenticated;


  CREATE OR REPLACE FUNCTION public.delete_b8_country_employment_instance_if_orphaned(
    p_report_id UUID,
    p_b8_repeatable_instance_id UUID
  )
  RETURNS TEXT
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = public
  AS $$
  DECLARE
    v_deleted_count INT;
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
      RETURN 'not_found';
    END IF;

    DELETE FROM public.report_repeatable_instance rri
    WHERE rri.id = p_b8_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B8'
      AND rri.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE'
      AND NOT EXISTS (
        SELECT 1
        FROM public.disclosure_answer da
        WHERE da.repeatable_instance_id = rri.id
          AND da.report_id = rri.report_id
      );
    GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

    IF v_deleted_count > 0 THEN
      RETURN 'deleted';
    END IF;

    RETURN 'retained';
  END;
  $$;

  COMMENT ON FUNCTION public.delete_b8_country_employment_instance_if_orphaned(UUID, UUID)
  IS 'Guarded compensating-rollback delete for B8 country-employment instances. Deletes the instance ONLY if it currently has zero disclosure_answer rows. Returns deleted / retained / not_found. Safe to call from any concurrent caller -- never destroys real data written by a sibling caller. Not a replacement for delete_b8_country_employment_instance, which deletes unconditionally for the explicit user-initiated Delete row action.';

  GRANT EXECUTE ON FUNCTION public.delete_b8_country_employment_instance_if_orphaned(UUID, UUID) TO authenticated;

  -- Verification (read-only, run after deploying):
  -- SELECT public.upsert_b8_country_employment_row(
  --   '<report_id>'::uuid, '<instance_id>'::uuid, 'SK', 152, false
  -- ); -- should return the same instance_id
  -- SELECT public.upsert_b8_country_employment_row(
  --   '<report_id>'::uuid, '<instance_id>'::uuid, NULL, NULL, false
  -- ); -- clearing both fields should return NULL and delete the instance
  -- SELECT public.delete_b8_country_employment_instance_if_orphaned(
  --   '<report_id>'::uuid, '<some_instance_id>'::uuid
  -- ); -- 'deleted' | 'retained' | 'not_found'
