-- ═══════════════════════════════════════════════════════════════════════════════
-- B5 Biodiversity-Sensitive Areas – Repeatable Row Persistence
-- ═══════════════════════════════════════════════════════════════════════════════
-- 
-- Phase 2: RPC Functions for B5 repeatable row persistence
-- 
-- This file creates three RPC functions:
-- 1. upsert_b5_repeatable_row: Row-centric persistence for all B5 datapoints
-- 2. create_b5_site_instance: Create new B5 row instance
-- 3. delete_b5_site_instance: Delete B5 row instance with cascade
-- 
-- Key Design:
-- - Row-centric RPC (not question-centric)
-- - Atomic dual-persist of relation (two booleans in single call)
-- - Validation: p_relation_choice only accepts 'in', 'near', 'clear', NULL
-- - p_clear_row: clears row state but preserves row instance
-- - Site selector: metadata linkage only, not completion-bearing
-- ═══════════════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────────────────────
-- 1. upsert_b5_repeatable_row
-- ───────────────────────────────────────────────────────────────────────────────
-- 
-- Row-centric persistence for B5 biodiversity sites.
-- Atomically persists: Area + Relation (2 booleans) + Site metadata + Omit state
-- 
-- Parameters:
--   p_report_id: Report ID
--   p_b5_repeatable_instance_id: B5 row instance ID
--   p_linked_site_repeatable_instance_id: Reference to B1 Site (metadata only)
--   p_area_numeric: Area value in hectares (or NULL to skip update)
--   p_relation_choice: 'in', 'near', 'clear', or NULL (validated)
--   p_set_omitted: Mark all 3 datapoints as omitted (default false)
--   p_clear_row: Clear all row state (area, relation, omitted, linkage) but preserve instance (default false)
--

CREATE OR REPLACE FUNCTION upsert_b5_repeatable_row(
  p_report_id uuid,
  p_b5_repeatable_instance_id uuid,
  p_linked_site_repeatable_instance_id uuid DEFAULT NULL,
  p_area_numeric numeric DEFAULT NULL,
  p_relation_choice text DEFAULT NULL,
  p_set_omitted boolean DEFAULT false,
  p_clear_row boolean DEFAULT false
)
RETURNS void AS $$
DECLARE
  v_area_question_id uuid;
  v_in_question_id uuid;
  v_near_question_id uuid;
  v_in_value boolean;
  v_near_value boolean;
BEGIN
  -- ─────────────────────────────────────────────────────────────────────────
  -- Validation: Verify B5 instance exists
  -- ─────────────────────────────────────────────────────────────────────────
  IF NOT EXISTS (
    SELECT 1 FROM report_repeatable_instance
    WHERE id = p_b5_repeatable_instance_id
      AND section_code = 'B5'
      AND group_code = 'B5_BIODIVERSITY_TABLE'
  ) THEN
    RAISE EXCEPTION 'B5 instance % not found', p_b5_repeatable_instance_id;
  END IF;

  -- ─────────────────────────────────────────────────────────────────────────
  -- Validation: p_relation_choice must be one of the allowed values
  -- ─────────────────────────────────────────────────────────────────────────
  IF p_relation_choice IS NOT NULL AND p_relation_choice NOT IN ('in', 'near', 'clear') THEN
    RAISE EXCEPTION 'Invalid p_relation_choice: %. Allowed: in, near, clear, NULL', p_relation_choice;
  END IF;

  -- ─────────────────────────────────────────────────────────────────────────
  -- Lookup disclosure_question IDs for the three B5 datapoints
  -- ─────────────────────────────────────────────────────────────────────────
  SELECT id INTO v_area_question_id
  FROM disclosure_question
  WHERE section_code = 'B5'
    AND vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
  LIMIT 1;

  SELECT id INTO v_in_question_id
  FROM disclosure_question
  WHERE section_code = 'B5'
    AND vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea'
  LIMIT 1;

  SELECT id INTO v_near_question_id
  FROM disclosure_question
  WHERE section_code = 'B5'
    AND vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
  LIMIT 1;

  IF v_area_question_id IS NULL OR v_in_question_id IS NULL OR v_near_question_id IS NULL THEN
    RAISE EXCEPTION 'One or more B5 disclosure_question rows not found. Check seed_b5_questions.sql was run.';
  END IF;

  -- ─────────────────────────────────────────────────────────────────────────
  -- Determine relation values based on p_relation_choice
  -- ─────────────────────────────────────────────────────────────────────────
  CASE p_relation_choice
    WHEN 'in' THEN
      v_in_value := true;
      v_near_value := false;
    WHEN 'near' THEN
      v_in_value := false;
      v_near_value := true;
    WHEN 'clear' THEN
      v_in_value := NULL;
      v_near_value := NULL;
    ELSE
      -- If p_relation_choice is NULL and not clearing, don't update relation
      v_in_value := NULL;
      v_near_value := NULL;
  END CASE;

  -- ─────────────────────────────────────────────────────────────────────────
  -- AREA PERSISTENCE
  -- ─────────────────────────────────────────────────────────────────────────
  IF p_clear_row THEN
    -- Clear area value
    DELETE FROM disclosure_answer
    WHERE report_id = p_report_id
      AND question_id = v_area_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;
  ELSIF p_area_numeric IS NOT NULL THEN
    -- UPDATE first, then INSERT if no existing row
    UPDATE disclosure_answer
    SET
      value_numeric = p_area_numeric,
      value_jsonb = jsonb_build_object('unit', 'ha', 'linked_site_id', p_linked_site_repeatable_instance_id),
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id = v_area_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;

    IF NOT FOUND THEN
      INSERT INTO disclosure_answer (
        report_id,
        question_id,
        repeatable_instance_id,
        value_numeric,
        value_jsonb,
        updated_at
      ) VALUES (
        p_report_id,
        v_area_question_id,
        p_b5_repeatable_instance_id,
        p_area_numeric,
        jsonb_build_object('unit', 'ha', 'linked_site_id', p_linked_site_repeatable_instance_id),
        now()
      );
    END IF;
  ELSIF p_set_omitted THEN
    -- Mark area as omitted without clearing value
    UPDATE disclosure_answer
    SET
      value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('omitted_sensitive', true),
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id = v_area_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;
  ELSIF p_linked_site_repeatable_instance_id IS NOT NULL THEN
    -- Update only linkage metadata (if row exists)
    UPDATE disclosure_answer
    SET
      value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id = v_area_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;
  END IF;

  -- ─────────────────────────────────────────────────────────────────────────
  -- RELATION PERSISTENCE (Atomic dual-persist)
  -- ─────────────────────────────────────────────────────────────────────────
  IF p_clear_row OR p_relation_choice IS NOT NULL THEN
    -- UPDATE first, then INSERT if no existing row
    UPDATE disclosure_answer
    SET
      value_boolean = CASE WHEN p_clear_row THEN NULL ELSE v_in_value END,
      value_jsonb = CASE
        WHEN p_clear_row THEN jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
        ELSE COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
      END,
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id = v_in_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;

    IF NOT FOUND THEN
      INSERT INTO disclosure_answer (
        report_id,
        question_id,
        repeatable_instance_id,
        value_boolean,
        value_jsonb,
        updated_at
      ) VALUES (
        p_report_id,
        v_in_question_id,
        p_b5_repeatable_instance_id,
        CASE WHEN p_clear_row THEN NULL ELSE v_in_value END,
        jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
        now()
      );
    END IF;

    -- UPDATE first, then INSERT if no existing row
    UPDATE disclosure_answer
    SET
      value_boolean = CASE WHEN p_clear_row THEN NULL ELSE v_near_value END,
      value_jsonb = CASE
        WHEN p_clear_row THEN jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
        ELSE COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
      END,
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id = v_near_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;

    IF NOT FOUND THEN
      INSERT INTO disclosure_answer (
        report_id,
        question_id,
        repeatable_instance_id,
        value_boolean,
        value_jsonb,
        updated_at
      ) VALUES (
        p_report_id,
        v_near_question_id,
        p_b5_repeatable_instance_id,
        CASE WHEN p_clear_row THEN NULL ELSE v_near_value END,
        jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
        now()
      );
    END IF;

    -- If clearing relation, also clear omitted flags
    IF p_clear_row THEN
      UPDATE disclosure_answer
      SET
        value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) - 'omitted_sensitive',
        updated_at = now()
      WHERE report_id = p_report_id
        AND question_id IN (v_in_question_id, v_near_question_id)
        AND repeatable_instance_id = p_b5_repeatable_instance_id;
    END IF;
  ELSIF p_set_omitted THEN
    -- Mark both relation booleans as omitted without clearing values
    UPDATE disclosure_answer
    SET
      value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('omitted_sensitive', true),
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id IN (v_in_question_id, v_near_question_id)
      AND repeatable_instance_id = p_b5_repeatable_instance_id;
  END IF;

END;
$$ LANGUAGE plpgsql;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. create_b5_site_instance
-- ───────────────────────────────────────────────────────────────────────────
-- 
-- Create a new B5 repeatable row instance.
-- 
-- Parameters:
--   p_report_id: Report ID
--   p_linked_site_repeatable_instance_id: Reference to B1 Site (for UI context)
-- 
-- Returns: UUID of created B5 instance
--

CREATE OR REPLACE FUNCTION create_b5_site_instance(
  p_report_id uuid,
  p_linked_site_repeatable_instance_id uuid DEFAULT NULL
)
RETURNS uuid AS $$
DECLARE
  v_new_instance_id uuid;
  v_next_sort_order integer;
BEGIN
  -- ─────────────────────────────────────────────────────────────────────────
  -- Find next sort order for this B5 table
  -- ─────────────────────────────────────────────────────────────────────────
  SELECT COALESCE(MAX(sort_order), 0) + 1 INTO v_next_sort_order
  FROM report_repeatable_instance
  WHERE report_id = p_report_id
    AND section_code = 'B5'
    AND group_code = 'B5_BIODIVERSITY_TABLE';

  -- ─────────────────────────────────────────────────────────────────────────
  -- Create new B5 instance row
  -- ─────────────────────────────────────────────────────────────────────────
  v_new_instance_id := gen_random_uuid();

  INSERT INTO report_repeatable_instance (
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
    'B5',
    'B5_BIODIVERSITY_TABLE',
    gen_random_uuid(),  -- axis identifier for this row
    'B5 Site ' || v_next_sort_order,  -- placeholder label (UI can customize)
    v_next_sort_order,
    now(),
    now()
  );

  RETURN v_new_instance_id;
END;
$$ LANGUAGE plpgsql;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. delete_b5_site_instance
-- ───────────────────────────────────────────────────────────────────────────
-- 
-- Delete a B5 repeatable row instance.
-- Cascades to all disclosure_answer rows for this instance.
-- 
-- Parameters:
--   p_report_id: Report ID
--   p_b5_repeatable_instance_id: B5 instance ID to delete
--

CREATE OR REPLACE FUNCTION delete_b5_site_instance(
  p_report_id uuid,
  p_b5_repeatable_instance_id uuid
)
RETURNS void AS $$
BEGIN
  -- ─────────────────────────────────────────────────────────────────────────
  -- Verify instance exists and belongs to this report
  -- ─────────────────────────────────────────────────────────────────────────
  IF NOT EXISTS (
    SELECT 1 FROM report_repeatable_instance
    WHERE id = p_b5_repeatable_instance_id
      AND report_id = p_report_id
      AND section_code = 'B5'
      AND group_code = 'B5_BIODIVERSITY_TABLE'
  ) THEN
    RAISE EXCEPTION 'B5 instance % not found in report %', p_b5_repeatable_instance_id, p_report_id;
  END IF;

  -- ─────────────────────────────────────────────────────────────────────────
  -- Delete all disclosure_answer rows for this instance (cascade)
  -- ─────────────────────────────────────────────────────────────────────────
  DELETE FROM disclosure_answer
  WHERE report_id = p_report_id
    AND repeatable_instance_id = p_b5_repeatable_instance_id;

  -- ─────────────────────────────────────────────────────────────────────────
  -- Delete the instance row itself
  -- ─────────────────────────────────────────────────────────────────────────
  DELETE FROM report_repeatable_instance
  WHERE id = p_b5_repeatable_instance_id
    AND report_id = p_report_id;

END;
$$ LANGUAGE plpgsql;

-- ═══════════════════════════════════════════════════════════════════════════════
-- End of B5 repeatable persistence functions
-- ═══════════════════════════════════════════════════════════════════════════════
