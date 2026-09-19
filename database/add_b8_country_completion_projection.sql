-- add_b8_country_completion_projection.sql
--
-- B8 Country of employment: authoritative single-item CTA v2 completion state.
--
-- BASIS: this CREATE OR REPLACE FUNCTION starts from the last body confirmed
-- live in this project via pg_get_functiondef('public.get_vsme_ctas_for_report_v2(uuid)'),
-- with the conditional_child na/omitted_sensitive fix already applied (the
-- two extra OR branches inside in_scope_questions' conditional_child NOT
-- EXISTS predicate). No other CTA v2 change has occurred since that
-- confirmation. Before running this against production, it is still
-- recommended to re-pull pg_get_functiondef and diff it against this file to
-- confirm no other out-of-band change has landed on the live function.
--
-- CHANGE SUMMARY (everything else is reproduced verbatim):
--   1. Six new CTEs (b8_country_instances, b8_country_row_state,
--      b8_country_allocation, b8_b1_total_employees, b8_country_table_state,
--      b8_country_projection) added after the existing B5 CTA projection
--      block, mirroring its shape and style exactly (same pattern already
--      used for B5's single-item repeatable-table projection -- no new
--      completion architecture introduced).
--   2. One new exclusion added to in_scope_questions, mirroring the existing
--      B5 exclusion: NumberOfEmployeesForCountryOfEmploymentContract (the
--      raw repeatable fact datapoint) is removed from the generic
--      per-question-id rollup so it is not also counted on its own.
--      CountryOfEmploymentContractAxis and
--      NumberOfEmployeesForCountryOfEmploymentContractTable are confirmed
--      live as datapoint_kind = xbrl_technical and were already excluded via
--      the existing COALESCE(dp.kind, 'fact') = 'fact' filter -- no new
--      exclusion needed for either of them.
--   3. One new UNION ALL branch added to answer_states, mirroring B5's,
--      contributing exactly one synthetic B8 completion item derived from
--      b8_country_projection.
--
-- Net effect on B8's total: -1 (raw NumberOfEmployeesForCountryOfEmploymentContract
-- excluded) +1 (synthetic Country item) = 0 change in count; only the
-- correctness of Country's single item's derived state changes.

CREATE OR REPLACE FUNCTION public.get_vsme_ctas_for_report_v2(
  p_report_id UUID
)
RETURNS TABLE (
  continue_section_code TEXT,
  suggested_section_code TEXT,
  sections JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result JSONB;
BEGIN
  WITH report_cfg AS (
    SELECT
      r.id,
      LOWER(COALESCE(r.vsme_mode, 'core')) AS vsme_mode,
      COALESCE(r.vsme_pack_codes, '{}'::TEXT[]) AS vsme_pack_codes
    FROM report r
    WHERE r.id = p_report_id
  ),
  scope_3_temp_exclusions AS (
    SELECT *
    FROM (VALUES
      ('GrossScope3GreenhouseGasEmissions'::TEXT),
      ('TotalGrossLocationBasedGHGEmissions'::TEXT),
      ('TotalGrossMarketBasedGHGEmissions'::TEXT),
      ('TotalLocationBasedGreenhouseGasEmissionsIntensityValue'::TEXT),
      ('TotalMarketBasedGreenhouseGasEmissionsIntensityValue'::TEXT)
    ) AS t(datapoint_id)
  ),
  energy_breakdown_completion_exclusions AS (
    SELECT *
    FROM (VALUES
      ('EnergyConsumptionFromElectricity'::TEXT),
      ('EnergyConsumptionFromSelfGeneratedElectricity'::TEXT),
      ('EnergyConsumptionFromFuels'::TEXT)
    ) AS t(datapoint_id)
  ),
  b7_completion_exclusions AS (
    SELECT *
    FROM (VALUES
      -- B7 Waste Generated table internals and obsolete aggregates.
      ('WasteDivertedToRecycleOrReuseMass'::TEXT),
      ('WasteDirectedToDisposalMass'::TEXT),
      ('WasteDivertedToRecycleOrReuseVolume'::TEXT),
      ('WasteDirectedToDisposalVolume'::TEXT),
      ('TotalWasteRecycledReusedAndDirectedToDisposalMass'::TEXT),
      ('TotalWasteRecycledReusedAndDirectedToDisposalVolume'::TEXT),
      -- B7 Relevant Materials repeatable row internals.
      ('NameOfMaterialUsed'::TEXT),
      ('WeightOfMaterialUsed'::TEXT),
      ('VolumeOfMaterialUsed'::TEXT)
    ) AS t(datapoint_id)
  ),
  -- =============================
  -- B5 CTA PROJECTION CTEs
  -- =============================
  b5_completion_questions AS (
    SELECT q.id AS question_id, q.vsme_datapoint_id
    FROM disclosure_question q
    WHERE q.section_code = 'B5'
      AND q.vsme_datapoint_id IN (
        'SiteLocatedInABiodiversitySensitiveArea',
        'SiteLocatedNearABiodiversitySensitiveArea',
        'AreaOfSiteInBiodiversitySensitiveArea'
      )
  ),
  b5_active_instances AS (
    SELECT rri.id AS b5_instance_id
    FROM report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B5'
      AND rri.group_code = 'B5_BIODIVERSITY_TABLE'
  ),
  b5_row_answers AS (
    SELECT
      da.repeatable_instance_id AS b5_instance_id,
      q.vsme_datapoint_id,
      da.value_numeric,
      da.value_boolean,
      da.value_jsonb
    FROM disclosure_answer da
    JOIN disclosure_question q ON q.id = da.question_id
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NOT NULL
      AND q.section_code = 'B5'
      AND q.vsme_datapoint_id IN (
        'SiteLocatedInABiodiversitySensitiveArea',
        'SiteLocatedNearABiodiversitySensitiveArea',
        'AreaOfSiteInBiodiversitySensitiveArea'
      )
  ),
  b5_active_sites AS (
    SELECT
      ai.b5_instance_id,
      CASE
        WHEN bool_or((ra.value_jsonb->>'omitted_sensitive')::boolean IS TRUE) THEN 'omitted'
        WHEN min(
          CASE
            WHEN ra.vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
              THEN (ra.value_numeric IS NOT NULL AND coalesce((ra.value_jsonb->>'na')::boolean, false) = false AND coalesce((ra.value_jsonb->>'omitted_sensitive')::boolean, false) = false)
            WHEN ra.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea'
              THEN (ra.value_boolean IS NOT NULL AND coalesce((ra.value_jsonb->>'na')::boolean, false) = false AND coalesce((ra.value_jsonb->>'omitted_sensitive')::boolean, false) = false)
            WHEN ra.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
              THEN (ra.value_boolean IS NOT NULL AND coalesce((ra.value_jsonb->>'na')::boolean, false) = false AND coalesce((ra.value_jsonb->>'omitted_sensitive')::boolean, false) = false)
            ELSE false
          END
        )
        AND (
          max(CASE WHEN ra.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea' THEN ra.value_boolean::int ELSE NULL END) +
          max(CASE WHEN ra.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea' THEN ra.value_boolean::int ELSE NULL END)
        ) = 1
        THEN 'answered'
        ELSE NULL
      END AS answer_state
    FROM b5_active_instances ai
    LEFT JOIN b5_row_answers ra ON ra.b5_instance_id = ai.b5_instance_id
    GROUP BY ai.b5_instance_id
    HAVING bool_or((ra.value_jsonb->>'na')::boolean IS DISTINCT FROM TRUE)
  ),
  b5_sites_all_na AS (
    SELECT count(*) = 3 AS all_na
    FROM b5_completion_questions q
    LEFT JOIN disclosure_answer da
      ON da.question_id = q.question_id
      AND da.report_id = p_report_id
      AND da.repeatable_instance_id IS NULL
    WHERE coalesce((da.value_jsonb->>'na')::boolean, false) = true
  ),
  b5_table_projection AS (
    SELECT
      'B5'::TEXT AS section_code,
      CASE
        WHEN (SELECT all_na FROM b5_sites_all_na) THEN 'na'
        WHEN EXISTS (SELECT 1 FROM b5_active_sites WHERE answer_state = 'omitted') THEN 'omitted'
        WHEN EXISTS (SELECT 1 FROM b5_active_sites WHERE answer_state = 'answered') THEN 'answered'
        ELSE 'missing'
      END AS answer_state
  ),
  -- =============================
  -- END B5 CTA PROJECTION CTEs
  -- =============================
  -- =============================
  -- B8 COUNTRY CTA PROJECTION CTEs
  -- =============================
  b8_country_instances AS (
    SELECT rri.id
    FROM report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B8'
      AND rri.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE'
  ),
  b8_country_row_state AS (
    SELECT
      bi.id AS instance_id,
      bool_or(q.vsme_datapoint_id = 'CountryOfEmploymentContractAxis' AND NULLIF(BTRIM(da.value_text), '') IS NOT NULL) AS has_country,
      bool_or(q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract' AND da.value_numeric IS NOT NULL) AS has_employees,
      SUM(CASE WHEN q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract' THEN da.value_numeric ELSE 0 END) AS employees_value
    FROM b8_country_instances bi
    LEFT JOIN disclosure_answer da
      ON da.repeatable_instance_id = bi.id
     AND da.report_id = p_report_id
    LEFT JOIN disclosure_question q
      ON q.id = da.question_id
     AND q.section_code = 'B8'
    GROUP BY bi.id
  ),
  b8_country_allocation AS (
    SELECT
      COUNT(*) AS row_count,
      bool_and(COALESCE(rs.has_country, false)) AS all_rows_have_country,
      bool_and(COALESCE(rs.has_employees, false)) AS all_rows_have_employees,
      SUM(rs.employees_value) AS total_employees
    FROM b8_country_row_state rs
  ),
  b8_b1_total_employees AS (
    SELECT da.value_numeric AS total_employees
    FROM disclosure_question q
    JOIN disclosure_answer da
      ON da.question_id = q.id
     AND da.report_id = p_report_id
     AND da.repeatable_instance_id IS NULL
    WHERE q.section_code = 'B1'
      AND q.vsme_datapoint_id = 'NumberOfEmployees'
      AND da.value_numeric IS NOT NULL
      AND COALESCE((da.value_jsonb->>'na')::boolean, false) = false
      AND COALESCE((da.value_jsonb->>'omitted_sensitive')::boolean, false) = false
    LIMIT 1
  ),
  b8_country_table_state AS (
    SELECT
      COALESCE((da.value_jsonb->>'na')::boolean, false) AS is_na,
      COALESCE((da.value_jsonb->>'omitted_sensitive')::boolean, false) AS is_omitted
    FROM disclosure_question q
    LEFT JOIN disclosure_answer da
      ON da.question_id = q.id
     AND da.report_id = p_report_id
     AND da.repeatable_instance_id IS NULL
    WHERE q.section_code = 'B8'
      AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable'
    LIMIT 1
  ),
  b8_country_projection AS (
    SELECT
      'B8'::TEXT AS section_code,
      CASE
        WHEN COALESCE((SELECT is_na FROM b8_country_table_state), false) THEN 'na'
        WHEN COALESCE((SELECT is_omitted FROM b8_country_table_state), false) THEN 'omitted'
        WHEN (
          COALESCE((SELECT row_count FROM b8_country_allocation), 0) > 0
          AND COALESCE((SELECT all_rows_have_country FROM b8_country_allocation), false) IS TRUE
          AND COALESCE((SELECT all_rows_have_employees FROM b8_country_allocation), false) IS TRUE
          AND (SELECT total_employees FROM b8_b1_total_employees) IS NOT NULL
          AND (SELECT total_employees FROM b8_country_allocation) = (SELECT total_employees FROM b8_b1_total_employees)
        ) THEN 'answered'
        ELSE 'missing'
      END AS answer_state
  ),
  -- =============================
  -- END B8 COUNTRY CTA PROJECTION CTEs
  -- =============================
  in_scope_questions AS (
    SELECT
      q.id AS question_id,
      q.section_code,
      q.vsme_datapoint_id,
      dp.kind AS datapoint_kind
    FROM report_cfg rc
    JOIN disclosure_question q
      ON COALESCE(q.framework, 'VSME') = 'VSME'
    LEFT JOIN vsme_datapoint dp
      ON dp.id = q.vsme_datapoint_id
    WHERE
      q.vsme_datapoint_id IS NOT NULL
      AND (
        (rc.vsme_mode = 'core' AND q.section_code LIKE 'B%')
        OR
        (
          rc.vsme_mode = 'core_plus'
          AND (
            q.section_code LIKE 'B%'
            OR EXISTS (
              SELECT 1
              FROM vsme_datapoint_pack vdp
              WHERE vdp.datapoint_id = q.vsme_datapoint_id
                AND vdp.pack_code = ANY(rc.vsme_pack_codes)
            )
          )
        )
        OR
        (
          rc.vsme_mode = 'comprehensive'
          AND (q.section_code LIKE 'B%' OR q.section_code LIKE 'C%')
        )
      )
      AND COALESCE(dp.kind, 'fact') = 'fact'
      AND q.vsme_datapoint_id NOT IN (
        SELECT datapoint_id FROM scope_3_temp_exclusions
      )
      AND q.vsme_datapoint_id NOT IN (
        SELECT datapoint_id FROM energy_breakdown_completion_exclusions
      )
      AND q.vsme_datapoint_id NOT IN (
        SELECT datapoint_id FROM b7_completion_exclusions
      )
      AND NOT (
        q.section_code = 'B5'
        AND q.vsme_datapoint_id IN (
          'SiteLocatedInABiodiversitySensitiveArea',
          'SiteLocatedNearABiodiversitySensitiveArea',
          'AreaOfSiteInBiodiversitySensitiveArea'
        )
      )
      AND NOT (
        q.section_code = 'B8'
        AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM question_interaction_rule ir
        LEFT JOIN disclosure_answer pa
          ON pa.question_id = ir.parent_question_id
         AND pa.report_id = rc.id
         AND pa.repeatable_instance_id IS NULL
        WHERE
          ir.child_question_id = q.id
          AND LOWER(COALESCE(ir.rule_type, '')) = 'conditional_child'
          AND (
            pa.id IS NULL
            OR COALESCE(LOWER(pa.value_jsonb->>'na'), 'false') = 'true'
            OR COALESCE(LOWER(pa.value_jsonb->>'omitted_sensitive'), 'false') = 'true'
            OR COALESCE(pa.value_boolean::TEXT, pa.value_text, '')
               NOT ILIKE COALESCE(ir.config_jsonb->>'show_when_parent_value', '')
          )
      )
      AND NOT (
        COALESCE(q.config_jsonb->'activation'->>'type', '') = 'gate_parent_boolean'
        AND NOT EXISTS (
          SELECT 1
          FROM disclosure_question parent_q
          JOIN disclosure_answer parent_a
            ON parent_a.question_id = parent_q.id
           AND parent_a.report_id = rc.id
          WHERE parent_q.code = q.config_jsonb->'activation'->>'parent_code'
            AND parent_a.value_boolean IS TRUE
            AND COALESCE((parent_a.value_jsonb->>'na')::BOOLEAN, false) IS FALSE
            AND COALESCE((parent_a.value_jsonb->>'omitted_sensitive')::BOOLEAN, false) IS FALSE
        )
      )
  ),
  answer_rollup AS (
    SELECT
      da.question_id,
      BOOL_OR(COALESCE(LOWER(da.value_jsonb->>'omitted_sensitive') = 'true', FALSE)) AS has_omitted,
      BOOL_OR(COALESCE(LOWER(da.value_jsonb->>'na') = 'true', FALSE)) AS has_na,
      BOOL_OR(
        NULLIF(BTRIM(da.value_text), '') IS NOT NULL
        OR da.value_numeric IS NOT NULL
        OR da.value_integer IS NOT NULL
        OR da.value_date IS NOT NULL
        OR da.value_boolean IS NOT NULL
        OR da.value_number IS NOT NULL
      ) AS has_answered
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
    GROUP BY da.question_id
  ),
  answer_states AS (
    SELECT
      q.question_id,
      q.section_code,
      CASE
        WHEN COALESCE(ar.has_omitted, FALSE) THEN 'omitted'
        WHEN COALESCE(ar.has_na, FALSE) THEN 'na'
        WHEN COALESCE(ar.has_answered, FALSE) THEN 'answered'
        ELSE 'missing'
      END AS answer_state
    FROM in_scope_questions q
    LEFT JOIN answer_rollup ar
      ON ar.question_id = q.question_id

    UNION ALL
    -- B5 synthetic table disclosure (single item)
    SELECT
      NULL::UUID AS question_id,
      b5_table_projection.section_code,
      b5_table_projection.answer_state
    FROM b5_table_projection

    UNION ALL
    -- B8 Country synthetic table disclosure (single item)
    SELECT
      NULL::UUID AS question_id,
      b8_country_projection.section_code,
      b8_country_projection.answer_state
    FROM b8_country_projection
  ),
  section_totals AS (
    SELECT
      section_code,
      COUNT(*) AS total,
      COUNT(CASE WHEN answer_state IN ('answered', 'na', 'omitted') THEN 1 END) AS completed,
      COUNT(CASE WHEN answer_state = 'answered' THEN 1 END) AS answered_count,
      COUNT(CASE WHEN answer_state = 'na' THEN 1 END) AS na_count,
      COUNT(CASE WHEN answer_state = 'omitted' THEN 1 END) AS omitted_count,
      COUNT(CASE WHEN answer_state = 'missing' THEN 1 END) AS missing_count,
      NOW() AS last_updated_at
    FROM answer_states
    GROUP BY section_code
  ),
  sections_json AS (
    SELECT
      JSON_AGG(
        JSON_BUILD_OBJECT(
          'section_code', section_code,
          'total', total,
          'completed', completed,
          'answered_count', answered_count,
          'na_count', na_count,
          'omitted_count', omitted_count,
          'missing_count', missing_count,
          'progress_ratio', CASE WHEN total > 0 THEN ROUND((completed::NUMERIC / total), 10) ELSE 1.0 END,
          'last_updated_at', last_updated_at
        ) ORDER BY section_code
      ) AS sections_array
    FROM section_totals
  ),
  continue_suggest AS (
    SELECT
      (
        SELECT section_code
        FROM section_totals
        WHERE missing_count > 0
        ORDER BY section_code
        LIMIT 1
      ) AS continue_section,
      (
        SELECT section_code
        FROM section_totals
        WHERE completed < total
        ORDER BY missing_count DESC, section_code
        LIMIT 1
      ) AS suggested_section
  )
  SELECT
    JSON_BUILD_OBJECT(
      'continue_section_code', COALESCE(cs.continue_section, ''),
      'suggested_section_code', COALESCE(cs.suggested_section, ''),
      'sections', COALESCE(sj.sections_array, '[]'::JSON)
    )
  INTO v_result
  FROM sections_json sj, continue_suggest cs;

  RETURN QUERY
  SELECT
    (v_result->>'continue_section_code')::TEXT,
    (v_result->>'suggested_section_code')::TEXT,
    (v_result->'sections')::JSONB;
END;
$$;

COMMENT ON FUNCTION public.get_vsme_ctas_for_report_v2(UUID) IS
  'Authoritative CTA completion dataset v2. Excludes xbrl_technical, temporary Scope 3 exclusions, B3 energy breakdown completion exclusions, B7 repeatable table internals/obsolete aggregates, INACTIVE conditional_child and gate_parent_boolean children; aggregates answer-state per question_id across all answers (repeatable and non-repeatable). B5 and B8 Country each contribute one synthetic single-item completion state instead of their raw repeatable-row datapoints. Scope uses section_code LIKE patterns (B%/C%) instead of vsme_datapoint.level.';

-- Verification (read-only, run after deploying, against a test report):
-- SELECT * FROM public.get_vsme_ctas_for_report_v2('<report_id>'::uuid);
-- Check the 'B8' entry in the returned sections array: total should be 8,
-- and completed/answered_count/na_count/omitted_count/missing_count should
-- match manual inspection of Contract type (2), Gender (4), Country (1),
-- Turnover (1).
