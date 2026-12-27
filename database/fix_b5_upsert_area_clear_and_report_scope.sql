-- ============================================================================
-- fix_b5_upsert_area_clear_and_report_scope.sql
--
-- Deployment status is environment-specific.
-- Verify the migration preconditions before applying.
-- Do not rerun on an already migrated database.
-- (Numeric Input & Persistence, P2B.0A)
-- Run once, as the function owner (postgres), e.g. in the Supabase SQL editor.
--
-- Corrects public.upsert_b5_repeatable_row:
--   1. New parameter p_clear_area boolean DEFAULT false: an explicit,
--      standalone Area-only clear (value_numeric := NULL on the existing Area
--      answer; row, metadata incl. linked_site_id, instance, Site, Relation and
--      other datapoints untouched; no Area answer is created).
--   2. The B5 repeatable instance must belong to p_report_id (in addition to
--      the existing section/group checks).
--   3. Area value updates MERGE value_jsonb instead of replacing it: existing
--      keys (na, omitted_sensitive, provenance keys, ...) are preserved; the
--      existing assignments of "unit" = 'ha' and "linked_site_id" =
--      p_linked_site_repeatable_instance_id are kept unchanged.
--
-- With p_clear_area = false every existing parameter combination behaves as
-- before, apart from corrections 2 and 3.
--
-- Signature change: the 7-parameter function is dropped (RESTRICT, never
-- CASCADE) and the 8-parameter function is created in the same transaction,
-- so no ambiguous PostgREST overload remains. Existing 7-parameter callers
-- keep working through the new parameter's default.
--
-- Preserved exactly (asserted below): owner postgres, SECURITY INVOKER,
-- function configuration NULL (no SET clauses), and the exact ACL
-- {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,
-- service_role=X/postgres} (EXECUTE for PUBLIC, postgres, anon, authenticated
-- and service_role, all granted by postgres, without grant options).
--
-- Preconditions (asserted below; the transaction aborts if any fails):
--   - public.upsert_b5_repeatable_row exists only with the 7-parameter
--     signature (uuid, uuid, uuid, numeric, text, boolean, boolean);
--   - its body equals the repository reference
--     (database/add_b5_repeatable_persistence.sql) after normalizing CRLF to
--     LF: md5(replace(prosrc, CRLF, LF)) = c8f7286124d95222c564d440aa670a14.
--     The live body is stored with CRLF line endings (raw live
--     md5(prosrc) = 74fd78e0e5e96c0e32c768d0726b0a0d); converting the
--     repository body from LF to CRLF reproduces exactly that hash, so the two
--     differ in line endings only. No other whitespace is normalized;
--   - owner postgres, SECURITY INVOKER, proconfig NULL, and exactly the ACL
--     {=X/postgres,postgres=X/postgres,anon=X/postgres,
--      authenticated=X/postgres,service_role=X/postgres}
--     (compared entry by entry as an order-independent set: grantee,
--     privileges, grant options and grantor).
--
-- Optional manual pre-check (read-only):
--   SELECT md5(p.prosrc), md5(replace(p.prosrc, E'\r\n', E'\n')),
--          pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig, p.proacl,
--          pg_get_function_identity_arguments(p.oid)
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public' AND p.proname = 'upsert_b5_repeatable_row';
--
-- Deployment order: apply this migration BEFORE any client that sends
-- p_clear_area. Current clients are unaffected.
--
-- Rollback: see the commented ROLLBACK section at the end of this file.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Preconditions
-- ----------------------------------------------------------------------------
DO $pre$
DECLARE
  v_old regprocedure := to_regprocedure(
    'public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean)');
  v_overloads integer;
  v_proc record;
  v_expected_acl text[] := ARRAY['=X/postgres', 'postgres=X/postgres', 'anon=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres'];
  v_acl_mismatch boolean;
BEGIN
  IF v_old IS NULL THEN
    RAISE EXCEPTION 'precondition failed: public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean) not found (already migrated?)';
  END IF;

  SELECT count(*) INTO v_overloads
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'upsert_b5_repeatable_row';
  IF v_overloads <> 1 THEN
    RAISE EXCEPTION 'precondition failed: expected exactly 1 public.upsert_b5_repeatable_row overload, found %', v_overloads;
  END IF;

  SELECT p.prosrc, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl
  INTO v_proc
  FROM pg_proc p WHERE p.oid = v_old;

  -- Line endings only are normalized (CRLF -> LF); nothing else.
  IF md5(replace(v_proc.prosrc, E'\r\n', E'\n')) <> 'c8f7286124d95222c564d440aa670a14' THEN
    RAISE EXCEPTION 'precondition failed: live function body differs from the repository reference (LF-normalized md5 %, raw md5 %); review before applying',
      md5(replace(v_proc.prosrc, E'\r\n', E'\n')), md5(v_proc.prosrc);
  END IF;
  IF v_proc.owner <> 'postgres' THEN
    RAISE EXCEPTION 'precondition failed: owner is %, expected postgres', v_proc.owner;
  END IF;
  IF v_proc.prosecdef THEN
    RAISE EXCEPTION 'precondition failed: function is SECURITY DEFINER, expected SECURITY INVOKER';
  END IF;
  IF v_proc.proconfig IS NOT NULL THEN
    RAISE EXCEPTION 'precondition failed: function configuration is %, expected NULL', v_proc.proconfig;
  END IF;

  -- Exact ACL: every aclitem (grantee=privileges+grant options/grantor) is
  -- compared as text, as an order-independent set under the "C" collation;
  -- a NULL (implicit default) ACL is a mismatch.
  SELECT v_proc.proacl IS NULL
      OR cardinality(v_proc.proacl) <> cardinality(v_expected_acl)
      OR EXISTS (SELECT a::text COLLATE "C" FROM unnest(v_proc.proacl) a
                 EXCEPT SELECT e COLLATE "C" FROM unnest(v_expected_acl) e)
      OR EXISTS (SELECT e COLLATE "C" FROM unnest(v_expected_acl) e
                 EXCEPT SELECT a::text COLLATE "C" FROM unnest(v_proc.proacl) a)
  INTO v_acl_mismatch;
  IF v_acl_mismatch THEN
    RAISE EXCEPTION 'precondition failed: ACL is %, expected %', v_proc.proacl, v_expected_acl;
  END IF;
END
$pre$;

-- ----------------------------------------------------------------------------
-- 2. Replace the 7-parameter signature (no CASCADE)
-- ----------------------------------------------------------------------------
DROP FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean);

CREATE FUNCTION public.upsert_b5_repeatable_row(
  p_report_id uuid,
  p_b5_repeatable_instance_id uuid,
  p_linked_site_repeatable_instance_id uuid DEFAULT NULL,
  p_area_numeric numeric DEFAULT NULL,
  p_relation_choice text DEFAULT NULL,
  p_set_omitted boolean DEFAULT false,
  p_clear_row boolean DEFAULT false,
  p_clear_area boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_area_question_id uuid;
  v_in_question_id uuid;
  v_near_question_id uuid;
  v_in_value boolean;
  v_near_value boolean;
BEGIN
  -- ─────────────────────────────────────────────────────────────────────────
  -- Validation: Verify B5 instance exists and belongs to p_report_id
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
  -- Validation: p_relation_choice must be one of the allowed values
  -- ─────────────────────────────────────────────────────────────────────────
  IF p_relation_choice IS NOT NULL AND p_relation_choice NOT IN ('in', 'near', 'clear') THEN
    RAISE EXCEPTION 'Invalid p_relation_choice: %. Allowed: in, near, clear, NULL', p_relation_choice;
  END IF;

  -- ─────────────────────────────────────────────────────────────────────────
  -- Validation: Area-only clear is a standalone operation
  -- ─────────────────────────────────────────────────────────────────────────
  IF p_clear_area THEN
    IF p_area_numeric IS NOT NULL THEN
      RAISE EXCEPTION 'p_clear_area cannot be combined with a non-null p_area_numeric'
        USING ERRCODE = '22023';
    END IF;
    IF p_clear_row THEN
      RAISE EXCEPTION 'p_clear_area cannot be combined with p_clear_row'
        USING ERRCODE = '22023';
    END IF;
    IF p_set_omitted THEN
      RAISE EXCEPTION 'p_clear_area cannot be combined with p_set_omitted'
        USING ERRCODE = '22023';
    END IF;
    IF p_linked_site_repeatable_instance_id IS NOT NULL THEN
      RAISE EXCEPTION 'p_clear_area cannot be combined with a Site change (p_linked_site_repeatable_instance_id must be NULL)'
        USING ERRCODE = '22023';
    END IF;
    IF p_relation_choice IS NOT NULL THEN
      RAISE EXCEPTION 'p_clear_area cannot be combined with a Relation change (p_relation_choice must be NULL)'
        USING ERRCODE = '22023';
    END IF;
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
  -- AREA-ONLY CLEAR (standalone): typed value only; the answer row, its
  -- value_jsonb (linked_site_id, unit, na, omitted_sensitive, ...), the
  -- instance and all other datapoints are preserved. No row is created.
  -- ─────────────────────────────────────────────────────────────────────────
  IF p_clear_area THEN
    UPDATE disclosure_answer
    SET
      value_numeric = NULL,
      updated_at = now()
    WHERE report_id = p_report_id
      AND question_id = v_area_question_id
      AND repeatable_instance_id = p_b5_repeatable_instance_id;
    RETURN;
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
    -- UPDATE first, then INSERT if no existing row. value_jsonb is merged:
    -- existing keys are preserved; unit and linked_site_id are assigned as
    -- before (a non-object value_jsonb is replaced, as previously).
    UPDATE disclosure_answer
    SET
      value_numeric = p_area_numeric,
      value_jsonb = (CASE WHEN jsonb_typeof(value_jsonb) = 'object' THEN value_jsonb ELSE '{}'::jsonb END)
        || jsonb_build_object('unit', 'ha', 'linked_site_id', p_linked_site_repeatable_instance_id),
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
$$;

-- ----------------------------------------------------------------------------
-- 3. Preserve owner and exact EXECUTE permissions
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean)
  OWNER TO postgres;

GRANT EXECUTE ON FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean)
  TO PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean)
IS 'Row-centric B5 biodiversity persistence (Area + Relation + Site linkage + Omit). p_area_numeric NULL skips the Area; p_clear_area = true is a standalone Area-only clear (value_numeric := NULL, metadata preserved). Area updates merge value_jsonb. The instance must belong to p_report_id.';

-- ----------------------------------------------------------------------------
-- 4. Postconditions
-- ----------------------------------------------------------------------------
DO $post$
DECLARE
  v_new regprocedure := to_regprocedure(
    'public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean)');
  v_overloads integer;
  v_proc record;
  v_expected_acl text[] := ARRAY['=X/postgres', 'postgres=X/postgres', 'anon=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres'];
  v_acl_mismatch boolean;
BEGIN
  IF v_new IS NULL THEN
    RAISE EXCEPTION 'postcondition failed: 8-parameter upsert_b5_repeatable_row not found';
  END IF;
  IF to_regprocedure('public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'postcondition failed: 7-parameter overload still exists';
  END IF;

  SELECT count(*) INTO v_overloads
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'upsert_b5_repeatable_row';
  IF v_overloads <> 1 THEN
    RAISE EXCEPTION 'postcondition failed: % upsert_b5_repeatable_row overloads', v_overloads;
  END IF;

  SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl
  INTO v_proc
  FROM pg_proc p WHERE p.oid = v_new;
  IF v_proc.owner <> 'postgres' OR v_proc.prosecdef OR v_proc.proconfig IS NOT NULL THEN
    RAISE EXCEPTION 'postcondition failed: owner %, security definer %, config %', v_proc.owner, v_proc.prosecdef, v_proc.proconfig;
  END IF;

  SELECT v_proc.proacl IS NULL
      OR cardinality(v_proc.proacl) <> cardinality(v_expected_acl)
      OR EXISTS (SELECT a::text COLLATE "C" FROM unnest(v_proc.proacl) a
                 EXCEPT SELECT e COLLATE "C" FROM unnest(v_expected_acl) e)
      OR EXISTS (SELECT e COLLATE "C" FROM unnest(v_expected_acl) e
                 EXCEPT SELECT a::text COLLATE "C" FROM unnest(v_proc.proacl) a)
  INTO v_acl_mismatch;
  IF v_acl_mismatch THEN
    RAISE EXCEPTION 'postcondition failed: ACL is %, expected %', v_proc.proacl, v_expected_acl;
  END IF;
END
$post$;

-- ----------------------------------------------------------------------------
-- 5. Reload the PostgREST schema cache (delivered on COMMIT)
-- ----------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';

COMMIT;

-- ============================================================================
-- ROLLBACK (do not run as part of this migration)
--
-- Restores the original 7-parameter function: the body below is the
-- repository reference (database/add_b5_repeatable_persistence.sql), which
-- the precondition above verified equals the live body after CRLF -> LF
-- normalization. Recreated from this LF text, the restored prosrc hashes to
-- c8f7286124d95222c564d440aa670a14 instead of the previous raw
-- 74fd78e0e5e96c0e32c768d0726b0a0d: line endings differ, the code and its
-- behaviour are identical. Deploy (or revert) any client that sends
-- p_clear_area BEFORE rolling back.
--
-- BEGIN;
-- DROP FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean);
-- -- Original definition, verbatim from database/add_b5_repeatable_persistence.sql
-- -- (schema-qualified only); LF md5(prosrc) c8f7286124d95222c564d440aa670a14.
-- CREATE FUNCTION public.upsert_b5_repeatable_row(
--   p_report_id uuid,
--   p_b5_repeatable_instance_id uuid,
--   p_linked_site_repeatable_instance_id uuid DEFAULT NULL,
--   p_area_numeric numeric DEFAULT NULL,
--   p_relation_choice text DEFAULT NULL,
--   p_set_omitted boolean DEFAULT false,
--   p_clear_row boolean DEFAULT false
-- )
-- RETURNS void AS $$
-- DECLARE
--   v_area_question_id uuid;
--   v_in_question_id uuid;
--   v_near_question_id uuid;
--   v_in_value boolean;
--   v_near_value boolean;
-- BEGIN
--   -- ─────────────────────────────────────────────────────────────────────────
--   -- Validation: Verify B5 instance exists
--   -- ─────────────────────────────────────────────────────────────────────────
--   IF NOT EXISTS (
--     SELECT 1 FROM report_repeatable_instance
--     WHERE id = p_b5_repeatable_instance_id
--       AND section_code = 'B5'
--       AND group_code = 'B5_BIODIVERSITY_TABLE'
--   ) THEN
--     RAISE EXCEPTION 'B5 instance % not found', p_b5_repeatable_instance_id;
--   END IF;
--
--   -- ─────────────────────────────────────────────────────────────────────────
--   -- Validation: p_relation_choice must be one of the allowed values
--   -- ─────────────────────────────────────────────────────────────────────────
--   IF p_relation_choice IS NOT NULL AND p_relation_choice NOT IN ('in', 'near', 'clear') THEN
--     RAISE EXCEPTION 'Invalid p_relation_choice: %. Allowed: in, near, clear, NULL', p_relation_choice;
--   END IF;
--
--   -- ─────────────────────────────────────────────────────────────────────────
--   -- Lookup disclosure_question IDs for the three B5 datapoints
--   -- ─────────────────────────────────────────────────────────────────────────
--   SELECT id INTO v_area_question_id
--   FROM disclosure_question
--   WHERE section_code = 'B5'
--     AND vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
--   LIMIT 1;
--
--   SELECT id INTO v_in_question_id
--   FROM disclosure_question
--   WHERE section_code = 'B5'
--     AND vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea'
--   LIMIT 1;
--
--   SELECT id INTO v_near_question_id
--   FROM disclosure_question
--   WHERE section_code = 'B5'
--     AND vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
--   LIMIT 1;
--
--   IF v_area_question_id IS NULL OR v_in_question_id IS NULL OR v_near_question_id IS NULL THEN
--     RAISE EXCEPTION 'One or more B5 disclosure_question rows not found. Check seed_b5_questions.sql was run.';
--   END IF;
--
--   -- ─────────────────────────────────────────────────────────────────────────
--   -- Determine relation values based on p_relation_choice
--   -- ─────────────────────────────────────────────────────────────────────────
--   CASE p_relation_choice
--     WHEN 'in' THEN
--       v_in_value := true;
--       v_near_value := false;
--     WHEN 'near' THEN
--       v_in_value := false;
--       v_near_value := true;
--     WHEN 'clear' THEN
--       v_in_value := NULL;
--       v_near_value := NULL;
--     ELSE
--       -- If p_relation_choice is NULL and not clearing, don't update relation
--       v_in_value := NULL;
--       v_near_value := NULL;
--   END CASE;
--
--   -- ─────────────────────────────────────────────────────────────────────────
--   -- AREA PERSISTENCE
--   -- ─────────────────────────────────────────────────────────────────────────
--   IF p_clear_row THEN
--     -- Clear area value
--     DELETE FROM disclosure_answer
--     WHERE report_id = p_report_id
--       AND question_id = v_area_question_id
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--   ELSIF p_area_numeric IS NOT NULL THEN
--     -- UPDATE first, then INSERT if no existing row
--     UPDATE disclosure_answer
--     SET
--       value_numeric = p_area_numeric,
--       value_jsonb = jsonb_build_object('unit', 'ha', 'linked_site_id', p_linked_site_repeatable_instance_id),
--       updated_at = now()
--     WHERE report_id = p_report_id
--       AND question_id = v_area_question_id
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--
--     IF NOT FOUND THEN
--       INSERT INTO disclosure_answer (
--         report_id,
--         question_id,
--         repeatable_instance_id,
--         value_numeric,
--         value_jsonb,
--         updated_at
--       ) VALUES (
--         p_report_id,
--         v_area_question_id,
--         p_b5_repeatable_instance_id,
--         p_area_numeric,
--         jsonb_build_object('unit', 'ha', 'linked_site_id', p_linked_site_repeatable_instance_id),
--         now()
--       );
--     END IF;
--   ELSIF p_set_omitted THEN
--     -- Mark area as omitted without clearing value
--     UPDATE disclosure_answer
--     SET
--       value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('omitted_sensitive', true),
--       updated_at = now()
--     WHERE report_id = p_report_id
--       AND question_id = v_area_question_id
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--   ELSIF p_linked_site_repeatable_instance_id IS NOT NULL THEN
--     -- Update only linkage metadata (if row exists)
--     UPDATE disclosure_answer
--     SET
--       value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
--       updated_at = now()
--     WHERE report_id = p_report_id
--       AND question_id = v_area_question_id
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--   END IF;
--
--   -- ─────────────────────────────────────────────────────────────────────────
--   -- RELATION PERSISTENCE (Atomic dual-persist)
--   -- ─────────────────────────────────────────────────────────────────────────
--   IF p_clear_row OR p_relation_choice IS NOT NULL THEN
--     -- UPDATE first, then INSERT if no existing row
--     UPDATE disclosure_answer
--     SET
--       value_boolean = CASE WHEN p_clear_row THEN NULL ELSE v_in_value END,
--       value_jsonb = CASE
--         WHEN p_clear_row THEN jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
--         ELSE COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
--       END,
--       updated_at = now()
--     WHERE report_id = p_report_id
--       AND question_id = v_in_question_id
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--
--     IF NOT FOUND THEN
--       INSERT INTO disclosure_answer (
--         report_id,
--         question_id,
--         repeatable_instance_id,
--         value_boolean,
--         value_jsonb,
--         updated_at
--       ) VALUES (
--         p_report_id,
--         v_in_question_id,
--         p_b5_repeatable_instance_id,
--         CASE WHEN p_clear_row THEN NULL ELSE v_in_value END,
--         jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
--         now()
--       );
--     END IF;
--
--     -- UPDATE first, then INSERT if no existing row
--     UPDATE disclosure_answer
--     SET
--       value_boolean = CASE WHEN p_clear_row THEN NULL ELSE v_near_value END,
--       value_jsonb = CASE
--         WHEN p_clear_row THEN jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
--         ELSE COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id)
--       END,
--       updated_at = now()
--     WHERE report_id = p_report_id
--       AND question_id = v_near_question_id
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--
--     IF NOT FOUND THEN
--       INSERT INTO disclosure_answer (
--         report_id,
--         question_id,
--         repeatable_instance_id,
--         value_boolean,
--         value_jsonb,
--         updated_at
--       ) VALUES (
--         p_report_id,
--         v_near_question_id,
--         p_b5_repeatable_instance_id,
--         CASE WHEN p_clear_row THEN NULL ELSE v_near_value END,
--         jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
--         now()
--       );
--     END IF;
--
--     -- If clearing relation, also clear omitted flags
--     IF p_clear_row THEN
--       UPDATE disclosure_answer
--       SET
--         value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) - 'omitted_sensitive',
--         updated_at = now()
--       WHERE report_id = p_report_id
--         AND question_id IN (v_in_question_id, v_near_question_id)
--         AND repeatable_instance_id = p_b5_repeatable_instance_id;
--     END IF;
--   ELSIF p_set_omitted THEN
--     -- Mark both relation booleans as omitted without clearing values
--     UPDATE disclosure_answer
--     SET
--       value_jsonb = COALESCE(value_jsonb, '{}'::jsonb) || jsonb_build_object('omitted_sensitive', true),
--       updated_at = now()
--     WHERE report_id = p_report_id
--       AND question_id IN (v_in_question_id, v_near_question_id)
--       AND repeatable_instance_id = p_b5_repeatable_instance_id;
--   END IF;
--
-- END;
-- $$ LANGUAGE plpgsql;
-- ALTER FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean)
--   OWNER TO postgres;
-- GRANT EXECUTE ON FUNCTION public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean)
--   TO PUBLIC, anon, authenticated, service_role;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- ============================================================================
