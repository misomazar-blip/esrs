-- ============================================================================
-- Activate B3 Scope 3 GHG emissions + combined Scope 1+2+3 totals for render.
-- ============================================================================
-- Reclassifies 3 datapoints in get_vsme_questions_for_report_v2's
-- activation_overrides map from 'if_parent_yes' (a branch this function never
-- resolves — there is no code path that re-includes if_parent_yes rows, so
-- they are unconditionally excluded by the final `WHERE activation_rule =
-- 'always_active'`) to 'always_active':
--
--   GrossScope3GreenhouseGasEmissions
--   TotalGrossLocationBasedGHGEmissions   (Scope 1+2+3, location-based)
--   TotalGrossMarketBasedGHGEmissions     (Scope 1+2+3, market-based)
--
-- Product rationale: Scope 3 now behaves like Scope 1 — a single numeric
-- input whose own N/A toggle is the gate (mark N/A if the undertaking does
-- not report Scope 3), matching how B5 biodiversity datapoints are already
-- classified 'always_active' in this same table. No separate parent
-- yes/no question exists or is needed.
--
-- NOT changed:
--   - Signature / return shape of get_vsme_questions_for_report_v2 (identical).
--   - TotalLocationBasedGreenhouseGasEmissionsIntensityValue /
--     TotalMarketBasedGreenhouseGasEmissionsIntensityValue — left as
--     'if_parent_yes' (still excluded). Out of scope for this change; no
--     Scope 1+2+3 intensity figure was requested.
--   - get_vsme_ctas_for_report_v2 (completion RPC) — untouched. It already
--     excludes these same 3 datapoints via its own exclusion list
--     (lines ~415-417 of move_other_disclosures_to_b_sections.sql), so
--     completion behaviour is unaffected by this migration.
--   - All other activation_overrides rows (B3 market-based branch, B4
--     pollution, B5 biodiversity, B6 water) — copied through unchanged.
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

      -- B3 Scope 3: own N/A toggle is the gate (matches B5 biodiversity below)
      ('GrossScope3GreenhouseGasEmissions'::TEXT,                                     'always_active'::TEXT),
      ('TotalGrossLocationBasedGHGEmissions'::TEXT,                                   'always_active'::TEXT),
      ('TotalGrossMarketBasedGHGEmissions'::TEXT,                                     'always_active'::TEXT),

      -- B3 Scope 1+2+3 intensity: unresolved parent gate, out of scope, still excluded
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
  'Returns deterministic in-scope VSME questions with activation-map v1 applied; excludes xbrl_technical and non-default branches by default. Scope uses section_code LIKE patterns (B%/C%) instead of vsme_datapoint.level. Scope 3 GHG emissions and combined Scope 1+2+3 totals are always_active as of activate_scope3_ghg_emissions.sql.';

-- ============================================================================
-- Verification (read-only; run manually after applying)
-- ============================================================================
-- Expect these 3 rows present, activation_rule = 'always_active':
--
-- SELECT vsme_datapoint_id, activation_rule
-- FROM (VALUES
--   ('GrossScope3GreenhouseGasEmissions'),
--   ('TotalGrossLocationBasedGHGEmissions'),
--   ('TotalGrossMarketBasedGHGEmissions')
-- ) AS t(vsme_datapoint_id)
-- ...or simply spot check via:
--   SELECT vsme_datapoint_id, code, section_code
--   FROM get_vsme_questions_for_report_v2('<some report id>')
--   WHERE vsme_datapoint_id IN (
--     'GrossScope3GreenhouseGasEmissions',
--     'TotalGrossLocationBasedGHGEmissions',
--     'TotalGrossMarketBasedGHGEmissions'
--   );
-- Expect 3 rows back (previously 0).
