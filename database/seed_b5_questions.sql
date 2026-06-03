-- ============================================================================
-- B5 Questions Seed - Phase 1
-- ============================================================================
-- Purpose:
-- - Create disclosure_question rows for 3 B5 repeatable completion datapoints
-- - Create 1 question_group for B5 table header
-- - Create 3 question_group_items linking questions to group
-- 
-- Schema:
-- - Uses existing vsme_datapoint IDs (no new datapoints created)
-- - Links to section_code='B5' for CTA/projection logic
-- 
-- Critical Implementation Notes:
-- - Relation is represented by TWO boolean datapoints, not one
-- - Site selector is metadata linkage only (NOT a question)
-- - Area unit persisted as 'ha' (overrides catalog default if needed)
-- - All 3 questions are repeatable (has_repeatable_rows = true)
-- ============================================================================

DO $$
DECLARE
  v_area_q_id UUID;
  v_in_q_id UUID;
  v_near_q_id UUID;
  v_group_id UUID;
BEGIN
  -- =========================================================================
  -- 1. Create disclosure_question rows for B5 repeatable datapoints
  -- =========================================================================

  INSERT INTO disclosure_question (
    id,
    code,
    question_text,
    guidance_text,
    example_answer,
    answer_type,
    data_type,
    section_code,
    vsme_datapoint_id,
    vsme_level,
    framework,
    order_index,
    has_repeatable_rows,
    unit
  ) VALUES
  -- Area question (completion-bearing)
  (
    gen_random_uuid(),
    'B5-AREA',
    'Area of site in biodiversity-sensitive area (hectares)',
    'Enter the area of the site located in a biodiversity-sensitive area, in hectares (ha).',
    '25.5',
    'numeric',
    'number',
    'B5',
    'AreaOfSiteInBiodiversitySensitiveArea',
    'core',
    'VSME',
    1,
    true,
    'ha'
  )
  RETURNING id INTO v_area_q_id;

  INSERT INTO disclosure_question (
    id,
    code,
    question_text,
    guidance_text,
    example_answer,
    answer_type,
    data_type,
    section_code,
    vsme_datapoint_id,
    vsme_level,
    framework,
    order_index,
    has_repeatable_rows,
    config_jsonb
  ) VALUES
  -- Located in area (COMPOSITE PART - not rendered standalone)
  -- Rendered as part of B5 Relation dropdown only
  (
    gen_random_uuid(),
    'B5-LOCATED-IN',
    'Site located in biodiversity-sensitive area',
    'Implementation detail of B5 Relation dropdown. Not rendered as standalone question.',
    'true',
    'boolean',
    'boolean',
    'B5',
    'SiteLocatedInABiodiversitySensitiveArea',
    'core',
    'VSME',
    2,
    true,
    '{"composite_datapoint": true, "part_of": "B5_RELATION_DROPDOWN"}'
  )
  RETURNING id INTO v_in_q_id;

  INSERT INTO disclosure_question (
    id,
    code,
    question_text,
    guidance_text,
    example_answer,
    answer_type,
    data_type,
    section_code,
    vsme_datapoint_id,
    vsme_level,
    framework,
    order_index,
    has_repeatable_rows,
    config_jsonb
  ) VALUES
  -- Located near area (COMPOSITE PART - not rendered standalone)
  -- Rendered as part of B5 Relation dropdown only
  (
    gen_random_uuid(),
    'B5-LOCATED-NEAR',
    'Site located near biodiversity-sensitive area',
    'Implementation detail of B5 Relation dropdown. Not rendered as standalone question.',
    'false',
    'boolean',
    'boolean',
    'B5',
    'SiteLocatedNearABiodiversitySensitiveArea',
    'core',
    'VSME',
    3,
    true,
    '{"composite_datapoint": true, "part_of": "B5_RELATION_DROPDOWN"}'
  )
  RETURNING id INTO v_near_q_id;

  -- =========================================================================
  -- 2. Create question_group for B5 table header
  -- =========================================================================

  INSERT INTO question_group (
    id,
    code,
    section_code,
    group_kind,
    title_en,
    title_fr,
    title_de,
    sort_order
  ) VALUES (
    gen_random_uuid(),
    'B5_BIODIVERSITY_TABLE',
    'B5',
    'block',
    'Sites in biodiversity-sensitive areas',
    'Sites dans des zones sensibles pour la biodiversité',
    'Standorte in Biodiversitäts-Hotspots',
    1
  )
  RETURNING id INTO v_group_id;

  -- =========================================================================
  -- 3. Create question_group_items linking questions to group
  -- =========================================================================

  INSERT INTO question_group_item (
    id,
    group_id,
    question_id,
    role,
    sort_order
  ) VALUES
  (gen_random_uuid(), v_group_id, v_area_q_id, 'entry', 1),
  (gen_random_uuid(), v_group_id, v_in_q_id, 'entry', 2),
  (gen_random_uuid(), v_group_id, v_near_q_id, 'entry', 3);


  -- =========================================================================
  -- 4. Create B5 aggregate total questions (MVP-hidden, UI-suppressed only)
  -- =========================================================================
  -- These are seeded as normal disclosure_questions but hidden in B5 UI only.
  -- They are NOT deleted, NOT removed from RPC, and NOT globally filtered.
  -- config_jsonb marks them as MVP-hidden aggregate totals.

  INSERT INTO disclosure_question (
    id,
    code,
    question_text,
    guidance_text,
    example_answer,
    answer_type,
    data_type,
    section_code,
    vsme_datapoint_id,
    vsme_level,
    framework,
    order_index,
    has_repeatable_rows,
    config_jsonb
  ) VALUES
  (
    gen_random_uuid(),
    'B5-TOTAL-AREA',
    'Total area in biodiversity-sensitive areas (aggregate)',
    'Aggregate total of all site areas in biodiversity-sensitive areas. This is an MVP-hidden aggregate, not shown in B5 UI.',
    NULL,
    'numeric',
    'number',
    'B5',
    'TotalAreaInBiodiversitySensitiveAreas',
    'core',
    'VSME',
    100,
    false,
    '{"mvp_hidden": true, "aggregate": true, "summary_category": "B5_TOTALS", "hidden_reason": "B5 aggregate datapoint deferred from MVP UI"}'
  ),
  (
    gen_random_uuid(),
    'B5-TOTAL-SITES',
    'Total number of sites in biodiversity-sensitive areas (aggregate)',
    'Aggregate total of all sites in biodiversity-sensitive areas. This is an MVP-hidden aggregate, not shown in B5 UI.',
    NULL,
    'numeric',
    'number',
    'B5',
    'TotalSitesInBiodiversitySensitiveAreas',
    'core',
    'VSME',
    101,
    false,
    '{"mvp_hidden": true, "aggregate": true, "summary_category": "B5_TOTALS", "hidden_reason": "B5 aggregate datapoint deferred from MVP UI"}'
  );

  RAISE NOTICE 'B5 seed complete: 3 questions created, 1 group created, 3 items created, 2 aggregate totals (MVP-hidden) created';

END $$;

-- ============================================================================
-- Verification (manual check after seed):
-- ============================================================================
-- SELECT COUNT(*) FROM disclosure_question WHERE section_code = 'B5';
-- Expected: 3 rows

-- SELECT id, code FROM question_group WHERE code = 'B5_BIODIVERSITY_TABLE';
-- Expected: 1 row

-- SELECT qgi.sort_order, q.code FROM question_group_item qgi
--   JOIN disclosure_question q ON qgi.question_id = q.id
--   WHERE qgi.group_id IN (SELECT id FROM question_group WHERE code = 'B5_BIODIVERSITY_TABLE')
--   ORDER BY qgi.sort_order;
-- Expected: 3 rows (Area, Located-in, Located-near)
