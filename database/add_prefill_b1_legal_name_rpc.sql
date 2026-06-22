-- ============================================================================
-- Prefill RPC: company legal name -> VSME B1 legal-name question
-- ============================================================================
DROP FUNCTION IF EXISTS public.prefill_vsme_b1_legal_name_for_company(UUID);

-- ============================================================================
-- Prefill RPC: company profile -> overlapping VSME B1 fields (open reports)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prefill_company_profile_into_open_reports(
  p_company_id UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_prefilled_count INTEGER := 0;
  v_row_count       INTEGER := 0;
BEGIN
  -- Step 1: update eligible existing flat answers (repeatable_instance_id IS NULL).
  -- Only touches rows where all typed value columns are empty — never overwrites
  -- user-entered data.  value_jsonb is merged, not replaced.
  WITH company_values AS (
    SELECT
      c.id AS company_id,
      NULLIF(btrim(c.name), '') AS legal_name,
      NULLIF(btrim(c.address), '') AS address,
      NULLIF(btrim(c.city), '') AS city,
      NULLIF(btrim(c.postal_code), '') AS postal_code,
      NULLIF(btrim(c.country_code), '') AS country_code,
      NULLIF(btrim(c.identification_number), '') AS identification_number,
      NULLIF(btrim(c.vat_number), '') AS vat_number
    FROM public.company c
    WHERE c.id = p_company_id
  ),
  target_reports AS (
    SELECT r.id AS report_id
    FROM public.report r
    WHERE r.company_id = p_company_id
      AND r.framework = 'VSME'
      AND COALESCE(r.status, 'draft') <> 'submitted'
  ),
  mapping_inputs AS (
    SELECT
      'legal_name'::TEXT AS map_key,
      cv.legal_name AS source_value,
      '84496cc7-9946-484b-951e-0f2464274b85'::UUID AS known_question_id,
      ARRAY['template_reporting_entity_name']::TEXT[] AS datapoint_candidates,
      ARRAY[]::TEXT[] AS code_candidates
    FROM company_values cv

    UNION ALL

    SELECT
      'identification_number',
      cv.identification_number,
      NULL::UUID,
      ARRAY['template_reporting_entity_identifier']::TEXT[],
      ARRAY[]::TEXT[]
    FROM company_values cv

    UNION ALL

    SELECT
      'identifier_scheme',
      CASE
        WHEN cv.identification_number IS NOT NULL
        THEN 'National company register number'::TEXT
        ELSE NULL
      END,
      NULL::UUID,
      ARRAY['template_reporting_entity_identifier_scheme']::TEXT[],
      ARRAY[]::TEXT[]
    FROM company_values cv

    UNION ALL

    SELECT
      'vat_number',
      cv.vat_number,
      NULL::UUID,
      ARRAY[
        'VATNumber',
        'VatNumber',
        'template_vat_number',
        'template_reporting_entity_vat_number'
      ]::TEXT[],
      ARRAY[
        'B1_VAT',
        'B1-VAT'
      ]::TEXT[]
    FROM company_values cv
  ),
  target_questions AS (
    SELECT DISTINCT
      q.id AS question_id,
      mi.map_key,
      mi.source_value
    FROM mapping_inputs mi
    JOIN public.disclosure_question q
      ON q.framework = 'VSME'
     AND (
          (mi.known_question_id IS NOT NULL AND q.id = mi.known_question_id)
       OR (q.vsme_datapoint_id IS NOT NULL AND q.vsme_datapoint_id = ANY(mi.datapoint_candidates))
       OR q.code = ANY(mi.code_candidates)
     )
    WHERE mi.source_value IS NOT NULL
  )
  UPDATE public.disclosure_answer da
  SET
    value_text  = tq.source_value,
    value_jsonb = COALESCE(da.value_jsonb, '{}'::jsonb)
                  || jsonb_build_object('source', 'company_profile'),
    updated_at  = NOW()
  FROM target_reports tr
  CROSS JOIN target_questions tq
  WHERE da.report_id              = tr.report_id
    AND da.question_id            = tq.question_id
    AND da.repeatable_instance_id IS NULL
    AND (da.value_text IS NULL OR btrim(da.value_text) = '')
    AND da.value_numeric          IS NULL
    AND da.value_date             IS NULL;

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_prefilled_count := v_prefilled_count + v_row_count;

  -- Step 2: insert flat answer rows that do not yet exist.
  -- NOT EXISTS scoped to repeatable_instance_id IS NULL so repeatable rows
  -- for the same question are never mistaken for a flat answer.
  WITH company_values AS (
    SELECT
      c.id AS company_id,
      NULLIF(btrim(c.name), '') AS legal_name,
      NULLIF(btrim(c.address), '') AS address,
      NULLIF(btrim(c.city), '') AS city,
      NULLIF(btrim(c.postal_code), '') AS postal_code,
      NULLIF(btrim(c.country_code), '') AS country_code,
      NULLIF(btrim(c.identification_number), '') AS identification_number,
      NULLIF(btrim(c.vat_number), '') AS vat_number
    FROM public.company c
    WHERE c.id = p_company_id
  ),
  target_reports AS (
    SELECT r.id AS report_id
    FROM public.report r
    WHERE r.company_id = p_company_id
      AND r.framework = 'VSME'
      AND COALESCE(r.status, 'draft') <> 'submitted'
  ),
  mapping_inputs AS (
    SELECT
      'legal_name'::TEXT AS map_key,
      cv.legal_name AS source_value,
      '84496cc7-9946-484b-951e-0f2464274b85'::UUID AS known_question_id,
      ARRAY['template_reporting_entity_name']::TEXT[] AS datapoint_candidates,
      ARRAY[]::TEXT[] AS code_candidates
    FROM company_values cv

    UNION ALL

    SELECT
      'identification_number',
      cv.identification_number,
      NULL::UUID,
      ARRAY['template_reporting_entity_identifier']::TEXT[],
      ARRAY[]::TEXT[]
    FROM company_values cv

    UNION ALL

    SELECT
      'identifier_scheme',
      CASE
        WHEN cv.identification_number IS NOT NULL
        THEN 'National company register number'::TEXT
        ELSE NULL
      END,
      NULL::UUID,
      ARRAY['template_reporting_entity_identifier_scheme']::TEXT[],
      ARRAY[]::TEXT[]
    FROM company_values cv

    UNION ALL

    SELECT
      'vat_number',
      cv.vat_number,
      NULL::UUID,
      ARRAY[
        'VATNumber',
        'VatNumber',
        'template_vat_number',
        'template_reporting_entity_vat_number'
      ]::TEXT[],
      ARRAY[
        'B1_VAT',
        'B1-VAT'
      ]::TEXT[]
    FROM company_values cv
  ),
  target_questions AS (
    SELECT DISTINCT
      q.id AS question_id,
      mi.map_key,
      mi.source_value
    FROM mapping_inputs mi
    JOIN public.disclosure_question q
      ON q.framework = 'VSME'
     AND (
          (mi.known_question_id IS NOT NULL AND q.id = mi.known_question_id)
       OR (q.vsme_datapoint_id IS NOT NULL AND q.vsme_datapoint_id = ANY(mi.datapoint_candidates))
       OR q.code = ANY(mi.code_candidates)
     )
    WHERE mi.source_value IS NOT NULL
  )
  INSERT INTO public.disclosure_answer (
    report_id,
    question_id,
    repeatable_instance_id,
    value_text,
    value_jsonb
  )
  SELECT
    tr.report_id,
    tq.question_id,
    NULL,
    tq.source_value,
    jsonb_build_object('source', 'company_profile')
  FROM target_reports tr
  CROSS JOIN target_questions tq
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.disclosure_answer da
    WHERE da.report_id              = tr.report_id
      AND da.question_id            = tq.question_id
      AND da.repeatable_instance_id IS NULL
  );

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_prefilled_count := v_prefilled_count + v_row_count;

  -- Step 3: Create the first B1 site instance and prefill/migrate site answers.
  -- Two sub-cases handled in one statement:
  --   A) legacy state: flat company_profile site answers already exist
  --      (written by old Steps 1+2 before this fix) — UPDATE their repeatable_instance_id
  --   B) fresh state: no flat site answers exist — INSERT new repeatable answers
  -- Guards:
  --   (a) company has at least one non-null address field
  --   (b) no B1 site report_repeatable_instance already exists for the report
  --   (c) no site disclosure_answer with repeatable_instance_id IS NOT NULL (user-deleted guard)
  WITH site_group AS (
    -- Resolve group_code dynamically from question_group — no hardcoded code filter,
    -- so any live DB value (e.g. 'LIST_OF_SITES', 'B1_LIST_OF_SITES', etc.) is accepted.
    SELECT qg.code AS group_code
    FROM public.question_group      qg
    JOIN public.question_group_item qgi ON qgi.group_id  = qg.id
    JOIN public.disclosure_question dq  ON dq.id         = qgi.question_id
    WHERE dq.framework         = 'VSME'
      AND dq.vsme_datapoint_id = 'AddressOfSite'
    ORDER BY qg.sort_order NULLS LAST
    LIMIT 1
  ),
  company_addr AS (
    SELECT
      NULLIF(btrim(c.address),      '')  AS address,
      NULLIF(btrim(c.city),         '')  AS city,
      NULLIF(btrim(c.postal_code),  '')  AS postal_code,
      NULLIF(btrim(c.country_code), '')  AS country_code
    FROM public.company c
    WHERE c.id = p_company_id
  ),
  eligible_reports AS (
    SELECT r.id AS report_id
    FROM public.report r
    CROSS JOIN site_group sg
    CROSS JOIN company_addr ca
    WHERE r.company_id              = p_company_id
      AND r.framework               = 'VSME'
      AND COALESCE(r.status,'draft') <> 'submitted'
      AND sg.group_code             IS NOT NULL
      AND (
            ca.address      IS NOT NULL
         OR ca.city         IS NOT NULL
         OR ca.postal_code  IS NOT NULL
         OR ca.country_code IS NOT NULL
          )
      AND NOT EXISTS (
        SELECT 1
        FROM public.report_repeatable_instance rri
        WHERE rri.report_id   = r.id
          AND rri.section_code = 'B1'
          AND rri.group_code   = sg.group_code
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.disclosure_answer    da
        JOIN  public.disclosure_question dq2 ON dq2.id = da.question_id
        WHERE da.report_id              = r.id
          AND da.repeatable_instance_id IS NOT NULL
          AND dq2.framework             = 'VSME'
          AND dq2.vsme_datapoint_id    IN (
                'AddressOfSite', 'CityOfSite', 'PostalCodeOfSite',
                'CountryOfSite', 'GPSLocationOfSite'
              )
      )
  ),
  new_instances AS (
    INSERT INTO public.report_repeatable_instance
      (report_id, section_code, group_code, axis_identifier, sort_order)
    SELECT
      er.report_id,
      'B1',
      sg.group_code,         -- canonical: use exact question_group.code (client no longer uppercases)
      'IdentifierOfSiteTypedAxis_' || gen_random_uuid()::TEXT,
      1
    FROM eligible_reports er
    CROSS JOIN site_group sg
    RETURNING id, report_id
  ),
  -- Sub-case A: migrate existing flat company_profile site answers onto the new instance.
  -- Only rows where source = 'company_profile' and repeatable_instance_id IS NULL are touched.
  migrate_flat AS (
    UPDATE public.disclosure_answer da_upd
    SET    repeatable_instance_id = ni.id,
           updated_at             = NOW()
    FROM   new_instances ni
    JOIN   public.disclosure_question dq2 ON dq2.id = da_upd.question_id
    WHERE  da_upd.report_id                  = ni.report_id
      AND  da_upd.repeatable_instance_id     IS NULL
      AND  dq2.framework                     = 'VSME'
      AND  dq2.vsme_datapoint_id            IN ('AddressOfSite', 'CityOfSite', 'PostalCodeOfSite', 'CountryOfSite')
      AND  (da_upd.value_jsonb->>'source')   = 'company_profile'
    RETURNING da_upd.report_id, da_upd.question_id
  )
  -- Sub-case B: for site datapoints that had NO flat answer to migrate, INSERT new rows.
  INSERT INTO public.disclosure_answer
    (report_id, question_id, repeatable_instance_id, value_text, value_jsonb)
  SELECT
    ni.report_id,
    dq.id   AS question_id,
    ni.id   AS repeatable_instance_id,
    CASE dq.vsme_datapoint_id
      WHEN 'AddressOfSite'    THEN ca.address
      WHEN 'CityOfSite'       THEN ca.city
      WHEN 'PostalCodeOfSite' THEN ca.postal_code
      WHEN 'CountryOfSite'    THEN ca.country_code
    END     AS value_text,
    jsonb_build_object('source', 'company_profile') AS value_jsonb
  FROM new_instances ni
  CROSS JOIN company_addr ca
  JOIN public.disclosure_question dq
    ON dq.framework          = 'VSME'
   AND dq.vsme_datapoint_id IN ('AddressOfSite', 'CityOfSite', 'PostalCodeOfSite', 'CountryOfSite')
  WHERE CASE dq.vsme_datapoint_id
    WHEN 'AddressOfSite'    THEN ca.address
    WHEN 'CityOfSite'       THEN ca.city
    WHEN 'PostalCodeOfSite' THEN ca.postal_code
    WHEN 'CountryOfSite'    THEN ca.country_code
  END IS NOT NULL
    -- Skip questions already handled by migrate_flat
    AND NOT EXISTS (
      SELECT 1 FROM migrate_flat mf
      WHERE mf.report_id   = ni.report_id
        AND mf.question_id = dq.id
    );

  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_prefilled_count := v_prefilled_count + v_row_count;

  RETURN v_prefilled_count;
END;
$$;

COMMENT ON FUNCTION public.prefill_company_profile_into_open_reports(UUID)
IS 'Prefills overlapping company-profile fields into open/non-submitted VSME B1 answers when typed values are missing; preserves value_jsonb metadata and marks source=company_profile.';

GRANT EXECUTE ON FUNCTION public.prefill_company_profile_into_open_reports(UUID) TO authenticated;

-- One-time data fix: downcase any B1 site instances that were previously stored with
-- an uppercase group_code (created by the brief UPPER() patch).  Canonical value is
-- the raw question_group.code, which the live DB stores as lowercase ('sites').
UPDATE public.report_repeatable_instance
SET    group_code = LOWER(group_code)
WHERE  section_code = 'B1'
  AND  UPPER(group_code) IN ('LIST_OF_SITES', 'SITES')
  AND  group_code <> LOWER(group_code);
