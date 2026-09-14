-- ============================================================================
-- Move four "DisclosureOfAnyOther…" questions from C-sections to B-sections
-- and update both VSME RPCs to section_code-pattern scope logic.
-- ============================================================================
-- Confirmed live DB state (verified 2026-07-18):
--
--   DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation         C1 → B2  order_index=544  vsme_level='core'
--   DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecific…             C4 → B6  order_index=118  vsme_level='core'
--   DisclosureOfAnyOtherSocialAndOrEntitySpecific…                    C7 → B10 order_index=170  vsme_level='core'
--   DisclosureOfAnyOtherGovernanceAndOrEntitySpecific…                C9 → B11 order_index=39   vsme_level='core'
--
-- disclosure_question columns updated: section_code, order_index, vsme_level
-- vsme_datapoint.level is NOT changed (separate taxonomy metadata).
-- config_jsonb and answer_type are NOT changed.
-- Existing disclosure_answer rows are unaffected (keyed by question_id).
--
-- RPCs patched:
--   get_vsme_questions_for_report_v2  — scope: section_code LIKE 'B%'/'C%'
--                                     — activation: 4 IDs removed from
--                                       manual_optional; fall back to always_active
--   get_vsme_ctas_for_report_v2       — scope: section_code LIKE 'B%'/'C%'
--
-- Supersedes: move_disclosure_general_info_to_b1.sql (incorrect, never applied)
-- ============================================================================


-- ============================================================================
-- 1) Pre-flight assertions
--    Each datapoint must exist exactly once and be in either its old C-section
--    or the already-applied B-section (so the migration is idempotent).
-- ============================================================================

DO $$
DECLARE
  v_total INT;
  v_state INT;
BEGIN

  -- ── DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation ──────────────
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation not found in disclosure_question';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation duplicated (% rows found)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation'
      AND section_code IN ('C1', 'B2');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation is in an unexpected section_code (expected C1 or B2)';
  END IF;

  -- ── DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures ──
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures not found in disclosure_question';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures duplicated (% rows found)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures'
      AND section_code IN ('C4', 'B6');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures is in an unexpected section_code (expected C4 or B6)';
  END IF;

  -- ── DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures ─────────
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures not found in disclosure_question';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures duplicated (% rows found)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures'
      AND section_code IN ('C7', 'B10');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures is in an unexpected section_code (expected C7 or B10)';
  END IF;

  -- ── DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures ─
  SELECT COUNT(*) INTO v_total FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures not found in disclosure_question';
  END IF;
  IF v_total > 1 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures duplicated (% rows found)', v_total;
  END IF;
  SELECT COUNT(*) INTO v_state FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures'
      AND section_code IN ('C9', 'B11');
  IF v_state = 0 THEN
    RAISE EXCEPTION 'Pre-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures is in an unexpected section_code (expected C9 or B11)';
  END IF;

END;
$$;


-- ============================================================================
-- 2) Update disclosure_question rows
--    WHERE guards accept both old and new section_code, so re-running is safe.
-- ============================================================================

UPDATE public.disclosure_question
SET
  section_code = 'B2',
  order_index  = 544,
  vsme_level   = 'core'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation'
  AND section_code IN ('C1', 'B2');

UPDATE public.disclosure_question
SET
  section_code = 'B6',
  order_index  = 118,
  vsme_level   = 'core'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures'
  AND section_code IN ('C4', 'B6');

UPDATE public.disclosure_question
SET
  section_code = 'B10',
  order_index  = 170,
  vsme_level   = 'core'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures'
  AND section_code IN ('C7', 'B10');

UPDATE public.disclosure_question
SET
  section_code = 'B11',
  order_index  = 39,
  vsme_level   = 'core'
WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures'
  AND section_code IN ('C9', 'B11');


-- ============================================================================
-- 3) Post-flight assertions
--    Every row must now have the exact confirmed live values.
-- ============================================================================

DO $$
DECLARE
  v_count INT;
BEGIN

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation'
      AND section_code = 'B2' AND order_index = 544 AND vsme_level = 'core';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: DisclosureOfAnyOtherGeneralAndOrEntitySpecificInformation — expected section_code=B2, order_index=544, vsme_level=core (found % matching rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures'
      AND section_code = 'B6' AND order_index = 118 AND vsme_level = 'core';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: DisclosureOfAnyOtherEnvironmentalAndOrEntitySpecificEnvironmentalDisclosures — expected section_code=B6, order_index=118, vsme_level=core (found % matching rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures'
      AND section_code = 'B10' AND order_index = 170 AND vsme_level = 'core';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: DisclosureOfAnyOtherSocialAndOrEntitySpecificSocialDisclosures — expected section_code=B10, order_index=170, vsme_level=core (found % matching rows)', v_count;
  END IF;

  SELECT COUNT(*) INTO v_count FROM public.disclosure_question
    WHERE vsme_datapoint_id = 'DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures'
      AND section_code = 'B11' AND order_index = 39 AND vsme_level = 'core';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Post-check FAILED: DisclosureOfAnyOtherGovernanceAndOrEntitySpecificGovernanceDisclosures — expected section_code=B11, order_index=39, vsme_level=core (found % matching rows)', v_count;
  END IF;

END;
$$;


-- ============================================================================
-- 4) get_vsme_questions_for_report_v2
--    - Scope: section_code LIKE patterns replaces vsme_datapoint.level check
--    - Activation: four DisclosureOfAnyOther* IDs removed from manual_optional
--      so they fall through to the default always_active classification
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_vsme_questions_for_report_v2(
  p_report_id UUID
)
RETURNS TABLE (
  question_id UUID,
  code TEXT,
  question_text TEXT,
  guidance_text TEXT,
  example_answer TEXT,
  answer_type TEXT,
  order_index INTEGER,
  section_code TEXT,
  vsme_level TEXT,
  vsme_datapoint_id TEXT,
  config_jsonb JSONB,
  value_boolean BOOLEAN,
  value_text TEXT,
  value_numeric NUMERIC,
  value_integer INTEGER,
  value_date DATE,
  value_jsonb JSONB,
  unit TEXT,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  WITH report_cfg AS (
    SELECT
      r.id AS report_id,
      LOWER(COALESCE(r.vsme_mode, 'core')) AS vsme_mode,
      COALESCE(r.vsme_pack_codes, '{}'::TEXT[]) AS vsme_pack_codes
    FROM report r
    WHERE r.id = p_report_id
  ),
  activation_overrides AS (
    SELECT *
    FROM (VALUES
      -- B3 market-based branch => if_applicable
      ('GrossMarketBasedScope2GreenhouseGasEmissions'::TEXT,                          'if_applicable'::TEXT),
      ('TotalGrossMarketBasedScope1AndScope2GHGEmissions'::TEXT,                      'if_applicable'::TEXT),
      ('Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased'::TEXT,         'if_applicable'::TEXT),

      -- B3 Scope 3 branch => if_parent_yes
      ('GrossScope3GreenhouseGasEmissions'::TEXT,                                     'if_parent_yes'::TEXT),
      ('TotalGrossLocationBasedGHGEmissions'::TEXT,                                   'if_parent_yes'::TEXT),
      ('TotalGrossMarketBasedGHGEmissions'::TEXT,                                     'if_parent_yes'::TEXT),
      ('TotalLocationBasedGreenhouseGasEmissionsIntensityValue'::TEXT,                 'if_parent_yes'::TEXT),
      ('TotalMarketBasedGreenhouseGasEmissionsIntensityValue'::TEXT,                   'if_parent_yes'::TEXT),

      -- B4 pollution => if_applicable
      ('AmountOfEmissionToAir'::TEXT,                                                 'if_applicable'::TEXT),
      ('AmountOfEmissionToSoil'::TEXT,                                                'if_applicable'::TEXT),
      ('AmountOfEmissionToWater'::TEXT,                                               'if_applicable'::TEXT),

      -- B5 biodiversity always
      ('SiteLocatedInABiodiversitySensitiveArea'::TEXT,                               'always_active'::TEXT),
      ('SiteLocatedNearABiodiversitySensitiveArea'::TEXT,                             'always_active'::TEXT),
      ('AreaOfSiteInBiodiversitySensitiveArea'::TEXT,                                 'always_active'::TEXT),

      -- B5 biodiversity if_applicable
      ('TotalUseOfLand'::TEXT,                                                        'if_applicable'::TEXT),
      ('TotalSealedArea'::TEXT,                                                       'if_applicable'::TEXT),
      ('TotalNatureOrientedAreaOnSite'::TEXT,                                         'if_applicable'::TEXT),
      ('TotalNatureOrientedAreaOffSite'::TEXT,                                        'if_applicable'::TEXT),

      -- B6 water always
      ('TotalAmountOfWaterWithdrawnFromAllSites'::TEXT,                               'always_active'::TEXT),

      -- B6 water if_applicable
      ('AmountOfWaterWithdrawnAtSitesLocatedInAreasOfHighWaterStress'::TEXT,           'if_applicable'::TEXT),
      ('TotalWaterConsumption'::TEXT,                                                 'if_applicable'::TEXT),
      ('WaterDischargeFromUndertakingProductionProcesses'::TEXT,                      'if_applicable'::TEXT)

      -- DisclosureOfAnyOther* IDs intentionally absent: these B-section questions
      -- now return as always_active via the default CASE branch below.
    ) AS t(vsme_datapoint_id, activation_rule)
  ),
  scoped_questions AS (
    SELECT
      q.id AS question_id,
      q.code,
      q.question_text,
      q.guidance_text,
      q.example_answer,
      COALESCE(NULLIF(q.answer_type, ''), NULLIF(q.data_type, '')) AS answer_type,
      q.order_index,
      q.section_code,
      q.vsme_datapoint_id,
      q.config_jsonb,
      COALESCE(dp.level, q.vsme_level, 'core') AS vsme_level,
      dp.kind AS datapoint_kind,
      a.value_boolean,
      a.value_text,
      a.value_numeric,
      a.value_integer,
      a.value_date,
      a.value_jsonb,
      COALESCE(a.unit, dp.unit, q.unit) AS unit,
      a.updated_at
    FROM report_cfg rc
    JOIN disclosure_question q
      ON COALESCE(q.framework, 'VSME') = 'VSME'
    LEFT JOIN vsme_datapoint dp
      ON dp.id = q.vsme_datapoint_id
    LEFT JOIN disclosure_answer a
      ON a.question_id = q.id
      AND a.report_id = rc.report_id
      AND a.repeatable_instance_id IS NULL
    WHERE
      q.vsme_datapoint_id IS NOT NULL
      AND NOT (
        UPPER(COALESCE(q.section_code, '')) = 'B3'
        AND UPPER(COALESCE(q.vsme_datapoint_id, '')) IN (
          'ENERGYCONSUMPTIONFROMELECTRICITY',
          'ENERGYCONSUMPTIONFROMFUELS',
          'ENERGYCONSUMPTIONFROMSELFGENERATEDELECTRICITY',
          'TOTALENERGYCONSUMPTION',
          'GREENHOUSEGASEMISSIONREDUCTIONTARGETBASEYEAR',
          'GREENHOUSEGASEMISSIONREDUCTIONTARGETYEAR'
        )
      )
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
  ),
  classified AS (
    SELECT
      sq.*,
      COALESCE(
        ao.activation_rule,
        CASE
          WHEN LOWER(COALESCE(sq.datapoint_kind, '')) = 'xbrl_technical' THEN 'never_render'
          ELSE 'always_active'
        END
      ) AS activation_rule
    FROM scoped_questions sq
    LEFT JOIN activation_overrides ao
      ON ao.vsme_datapoint_id = sq.vsme_datapoint_id
  )
  SELECT
    c.question_id,
    c.code,
    c.question_text,
    c.guidance_text,
    c.example_answer,
    c.answer_type,
    c.order_index,
    c.section_code,
    c.vsme_level,
    c.vsme_datapoint_id,
    c.config_jsonb,
    c.value_boolean,
    c.value_text,
    c.value_numeric,
    c.value_integer,
    c.value_date,
    COALESCE(c.value_jsonb, '{}'::JSONB) AS value_jsonb,
    c.unit,
    c.updated_at
  FROM classified c
  WHERE c.activation_rule = 'always_active'
  ORDER BY c.order_index, c.code;
END;
$$;

COMMENT ON FUNCTION public.get_vsme_questions_for_report_v2(UUID) IS
  'Returns deterministic in-scope VSME questions with activation-map v1 applied; excludes xbrl_technical and non-default branches by default. Scope uses section_code LIKE patterns (B%/C%) instead of vsme_datapoint.level.';


-- ============================================================================
-- 5) get_vsme_ctas_for_report_v2
--    Scope: section_code LIKE patterns replaces vsme_datapoint.level check.
--    All B5 projection logic, exclusion lists, and return shape are unchanged.
-- ============================================================================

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
  'Authoritative CTA completion dataset v2. Excludes xbrl_technical, temporary Scope 3 exclusions, B3 energy breakdown completion exclusions, B7 repeatable table internals/obsolete aggregates, INACTIVE conditional_child and gate_parent_boolean children; aggregates answer-state per question_id across all answers (repeatable and non-repeatable). Scope uses section_code LIKE patterns (B%/C%) instead of vsme_datapoint.level.';
