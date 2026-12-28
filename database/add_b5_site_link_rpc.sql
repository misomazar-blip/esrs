-- ============================================================================
-- add_b5_site_link_rpc.sql
--
-- Deployment status is environment-specific.
-- Verify the migration preconditions before applying.
-- Do not rerun on an already migrated database.
-- (Numeric Input & Persistence, P2B.0C)
-- Run once, as postgres, e.g. in the Supabase SQL editor.
--
-- Adds a dedicated, additive RPC for the B5 Site linkage (structural
-- metadata, not a completion-bearing datapoint):
--
--   public.set_b5_site_link(
--     p_report_id uuid,
--     p_b5_repeatable_instance_id uuid,
--     p_linked_site_repeatable_instance_id uuid   -- explicit NULL = unlink
--   ) RETURNS void
--
-- Behaviour (all answer operations are scoped to the report, the B5 instance
-- and the three B5 table datapoints AreaOfSiteInBiodiversitySensitiveArea,
-- SiteLocatedInABiodiversitySensitiveArea and
-- SiteLocatedNearABiodiversitySensitiveArea):
--   - Validates that the B5 instance belongs to p_report_id with section 'B5'
--     and group 'B5_BIODIVERSITY_TABLE', and that a non-null Site is a B1
--     'sites' instance of the same report.
--   - Assign / change: sets value_jsonb.linked_site_id on every existing B5
--     answer row of the instance (metadata merged, all other keys kept). If no
--     B5 answer row exists, inserts only an Area metadata carrier
--     (value_numeric NULL, value_jsonb {"unit": "ha", "linked_site_id": ...}).
--     No Relation answer rows are created.
--   - Unlink: removes linked_site_id from every existing B5 answer row. No
--     answer row is inserted or deleted; no full-row clear.
--   - Never changes Area numeric values, Relation booleans, N/A or Omitted
--     flags, other metadata, repeatable instances, completion or applicability.
--   - A value_jsonb that is neither an object nor JSON/SQL NULL is never
--     overwritten: the call fails instead of discarding it.
--   - A metadata-only Area answer remains Missing in
--     get_vsme_ctas_for_report_v2 (verified on the live definition).
--
-- Security: SECURITY INVOKER (RLS applies), owner postgres, search_path ''
-- with fully qualified relations. EXECUTE only for authenticated and
-- service_role: PUBLIC and anon are explicitly revoked, so default privileges
-- that would grant them are neutralised. No existing RPC, permission or RLS
-- policy is changed.
--
-- Preconditions (asserted; the transaction aborts if any fails):
--   - public.set_b5_site_link does not exist (any signature);
--   - exactly one overload each, owner postgres, SECURITY INVOKER, proconfig
--     NULL and LF-normalized md5(prosrc):
--       create_b5_site_instance(uuid, uuid)                b8315baca6e0b4888306121db4ee137a
--       delete_b5_site_instance(uuid, uuid)                f59e8e8bd50d3a0313c7752700d33a1b
--       upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean)
--                                                          dcc3df880f9f69e6a96c4d0eefbc3122
-- Postconditions: those three are byte-for-byte unchanged (body, owner,
-- security, config and ACL); the new function exists once with the exact
-- signature, SECURITY INVOKER, owner postgres, search_path '' and ACL
-- {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}, and
-- PUBLIC / anon cannot execute it.
--
-- Deployment order: apply BEFORE any client that calls set_b5_site_link.
-- Rollback: see the commented ROLLBACK section at the end of this file.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Preconditions
-- ----------------------------------------------------------------------------
CREATE TEMP TABLE b5_site_link_rpc_baseline ON COMMIT DROP AS
SELECT p.oid::regprocedure::text AS signature,
       md5(replace(p.prosrc, E'\r\n', E'\n')) AS body_md5,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef,
       p.proconfig,
       p.proacl::text AS acl_text
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('create_b5_site_instance', 'delete_b5_site_instance', 'upsert_b5_repeatable_row');

DO $pre$
DECLARE
  v_expected record;
  v_actual record;
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'set_b5_site_link';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'precondition failed: public.set_b5_site_link already exists (% overload(s)); already migrated?', v_count;
  END IF;

  FOR v_expected IN
    SELECT * FROM (VALUES
      ('create_b5_site_instance', 'public.create_b5_site_instance(uuid, uuid)', 'b8315baca6e0b4888306121db4ee137a'),
      ('delete_b5_site_instance', 'public.delete_b5_site_instance(uuid, uuid)', 'f59e8e8bd50d3a0313c7752700d33a1b'),
      ('upsert_b5_repeatable_row', 'public.upsert_b5_repeatable_row(uuid, uuid, uuid, numeric, text, boolean, boolean, boolean)', 'dcc3df880f9f69e6a96c4d0eefbc3122')
    ) AS t(proname, signature, body_md5)
  LOOP
    SELECT count(*) INTO v_count
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = v_expected.proname;
    IF v_count <> 1 THEN
      RAISE EXCEPTION 'precondition failed: expected exactly 1 public.% overload, found %', v_expected.proname, v_count;
    END IF;

    IF to_regprocedure(v_expected.signature) IS NULL THEN
      RAISE EXCEPTION 'precondition failed: % not found', v_expected.signature;
    END IF;

    SELECT md5(replace(p.prosrc, E'\r\n', E'\n')) AS body_md5,
           pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig
    INTO v_actual
    FROM pg_catalog.pg_proc p
    WHERE p.oid = to_regprocedure(v_expected.signature);

    IF v_actual.body_md5 <> v_expected.body_md5 THEN
      RAISE EXCEPTION 'precondition failed: % body differs (LF-normalized md5 %, expected %)',
        v_expected.signature, v_actual.body_md5, v_expected.body_md5;
    END IF;
    IF v_actual.owner <> 'postgres' OR v_actual.prosecdef OR v_actual.proconfig IS NOT NULL THEN
      RAISE EXCEPTION 'precondition failed: % has owner %, security definer %, config %',
        v_expected.signature, v_actual.owner, v_actual.prosecdef, v_actual.proconfig;
    END IF;
  END LOOP;

  SELECT count(*) INTO v_count FROM pg_temp.b5_site_link_rpc_baseline;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'precondition failed: baseline captured % B5 RPCs, expected 3', v_count;
  END IF;
END
$pre$;

-- ----------------------------------------------------------------------------
-- 2. New RPC (additive; no existing function is replaced)
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.set_b5_site_link(
  p_report_id uuid,
  p_b5_repeatable_instance_id uuid,
  p_linked_site_repeatable_instance_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_area_question_id uuid;
  v_in_question_id uuid;
  v_near_question_id uuid;
  v_existing_rows integer;
  v_bad_answer_id uuid;
BEGIN
  IF p_report_id IS NULL OR p_b5_repeatable_instance_id IS NULL THEN
    RAISE EXCEPTION 'p_report_id and p_b5_repeatable_instance_id are required'
      USING ERRCODE = '22004';
  END IF;

  -- B5 instance must belong to the report and be a B5 biodiversity row.
  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_b5_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B5'
      AND rri.group_code = 'B5_BIODIVERSITY_TABLE'
  ) THEN
    RAISE EXCEPTION 'B5 instance % not found in report %', p_b5_repeatable_instance_id, p_report_id
      USING ERRCODE = '22023';
  END IF;

  -- A non-null Site must be a B1 Site row of the same report.
  IF p_linked_site_repeatable_instance_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance site
    WHERE site.id = p_linked_site_repeatable_instance_id
      AND site.report_id = p_report_id
      AND site.section_code = 'B1'
      AND site.group_code = 'sites'
  ) THEN
    RAISE EXCEPTION 'Site % is not a B1 site of report %', p_linked_site_repeatable_instance_id, p_report_id
      USING ERRCODE = '22023';
  END IF;

  -- The three B5 table datapoints (same lookup as upsert_b5_repeatable_row).
  SELECT q.id INTO v_area_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B5' AND q.vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
  LIMIT 1;

  SELECT q.id INTO v_in_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B5' AND q.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea'
  LIMIT 1;

  SELECT q.id INTO v_near_question_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B5' AND q.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
  LIMIT 1;

  IF v_area_question_id IS NULL OR v_in_question_id IS NULL OR v_near_question_id IS NULL THEN
    RAISE EXCEPTION 'One or more B5 disclosure_question rows not found. Check seed_b5_questions.sql was run.';
  END IF;

  -- Never discard unexpected metadata: refuse instead of overwriting a
  -- value_jsonb that is neither an object nor JSON/SQL NULL.
  SELECT da.id INTO v_bad_answer_id
  FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_b5_repeatable_instance_id
    AND da.question_id IN (v_area_question_id, v_in_question_id, v_near_question_id)
    AND da.value_jsonb IS NOT NULL
    AND pg_catalog.jsonb_typeof(da.value_jsonb) NOT IN ('object', 'null')
  LIMIT 1;
  IF v_bad_answer_id IS NOT NULL THEN
    RAISE EXCEPTION 'disclosure_answer % has non-object value_jsonb; Site linkage not changed', v_bad_answer_id
      USING ERRCODE = '22023';
  END IF;

  IF p_linked_site_repeatable_instance_id IS NOT NULL THEN
    -- Assign / change: every existing B5 answer row of the instance gets the
    -- link (merged; all other metadata, values and flags untouched).
    SELECT count(*) INTO v_existing_rows
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b5_repeatable_instance_id
      AND da.question_id IN (v_area_question_id, v_in_question_id, v_near_question_id);

    IF v_existing_rows > 0 THEN
      UPDATE public.disclosure_answer da
      SET
        value_jsonb = (CASE WHEN pg_catalog.jsonb_typeof(da.value_jsonb) = 'object' THEN da.value_jsonb ELSE '{}'::jsonb END)
          || pg_catalog.jsonb_build_object('linked_site_id', p_linked_site_repeatable_instance_id),
        updated_at = pg_catalog.now()
      WHERE da.report_id = p_report_id
        AND da.repeatable_instance_id = p_b5_repeatable_instance_id
        AND da.question_id IN (v_area_question_id, v_in_question_id, v_near_question_id)
        AND (
          da.value_jsonb IS NULL
          OR pg_catalog.jsonb_typeof(da.value_jsonb) <> 'object'
          OR (da.value_jsonb ->> 'linked_site_id') IS DISTINCT FROM p_linked_site_repeatable_instance_id::text
        );
    ELSE
      -- No answer row can carry the link: insert only an Area metadata
      -- carrier (typed value NULL, so the Area answer stays Missing).
      INSERT INTO public.disclosure_answer (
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
        NULL,
        pg_catalog.jsonb_build_object('unit', 'ha', 'linked_site_id', p_linked_site_repeatable_instance_id),
        pg_catalog.now()
      );
    END IF;
  ELSE
    -- Unlink: remove the key where present; no row is inserted or deleted.
    UPDATE public.disclosure_answer da
    SET
      value_jsonb = da.value_jsonb - 'linked_site_id',
      updated_at = pg_catalog.now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_b5_repeatable_instance_id
      AND da.question_id IN (v_area_question_id, v_in_question_id, v_near_question_id)
      AND pg_catalog.jsonb_typeof(da.value_jsonb) = 'object'
      AND da.value_jsonb ? 'linked_site_id';
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Owner and permissions (default privileges explicitly neutralised)
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.set_b5_site_link(uuid, uuid, uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.set_b5_site_link(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_b5_site_link(uuid, uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_b5_site_link(uuid, uuid, uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.set_b5_site_link(uuid, uuid, uuid)
IS 'B5 Site linkage (structural metadata). Non-null Site: sets value_jsonb.linked_site_id on every existing B5 answer row of the instance, or inserts only an Area metadata carrier (value_numeric NULL) when none exists. NULL Site: removes linked_site_id from existing rows. Never changes typed values, N/A / Omitted flags, other metadata or instances. SECURITY INVOKER.';

-- ----------------------------------------------------------------------------
-- 4. Postconditions
-- ----------------------------------------------------------------------------
DO $post$
DECLARE
  v_new regprocedure := to_regprocedure('public.set_b5_site_link(uuid, uuid, uuid)');
  v_count integer;
  v_proc record;
  v_expected_acl text[] := ARRAY['postgres=X/postgres', 'authenticated=X/postgres', 'service_role=X/postgres'];
  v_acl_mismatch boolean;
  v_changed text;
BEGIN
  -- Existing B5 RPCs unchanged (body, owner, security, config, ACL).
  SELECT string_agg(b.signature, ', ') INTO v_changed
  FROM pg_temp.b5_site_link_rpc_baseline b
  LEFT JOIN (
    SELECT p.oid::regprocedure::text AS signature,
           md5(replace(p.prosrc, E'\r\n', E'\n')) AS body_md5,
           pg_get_userbyid(p.proowner) AS owner,
           p.prosecdef, p.proconfig, p.proacl::text AS acl_text
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('create_b5_site_instance', 'delete_b5_site_instance', 'upsert_b5_repeatable_row')
  ) c ON c.signature = b.signature
  WHERE c.signature IS NULL
     OR c.body_md5 IS DISTINCT FROM b.body_md5
     OR c.owner IS DISTINCT FROM b.owner
     OR c.prosecdef IS DISTINCT FROM b.prosecdef
     OR c.proconfig IS DISTINCT FROM b.proconfig
     OR c.acl_text IS DISTINCT FROM b.acl_text;
  IF v_changed IS NOT NULL THEN
    RAISE EXCEPTION 'postcondition failed: existing B5 RPC(s) changed: %', v_changed;
  END IF;

  -- New function: exact signature, single overload, security, owner, config.
  IF v_new IS NULL THEN
    RAISE EXCEPTION 'postcondition failed: public.set_b5_site_link(uuid, uuid, uuid) not found';
  END IF;
  SELECT count(*) INTO v_count
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'set_b5_site_link';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'postcondition failed: % set_b5_site_link overloads', v_count;
  END IF;

  SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig, p.proacl,
         pg_catalog.format_type(p.prorettype, NULL) AS return_type
  INTO v_proc
  FROM pg_catalog.pg_proc p WHERE p.oid = v_new;
  IF v_proc.owner <> 'postgres' OR v_proc.prosecdef OR v_proc.return_type <> 'void'
     OR v_proc.proconfig IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'postcondition failed: owner %, security definer %, returns %, config %',
      v_proc.owner, v_proc.prosecdef, v_proc.return_type, v_proc.proconfig;
  END IF;

  -- Exact ACL (order-independent, "C" collation; NULL ACL is a mismatch).
  SELECT v_proc.proacl IS NULL
      OR cardinality(v_proc.proacl) <> cardinality(v_expected_acl)
      OR EXISTS (SELECT a::text COLLATE "C" FROM unnest(v_proc.proacl) a
                 EXCEPT SELECT e COLLATE "C" FROM unnest(v_expected_acl) e)
      OR EXISTS (SELECT e COLLATE "C" FROM unnest(v_expected_acl) e
                 EXCEPT SELECT a::text COLLATE "C" FROM unnest(v_proc.proacl) a)
  INTO v_acl_mismatch;
  IF v_acl_mismatch THEN
    RAISE EXCEPTION 'postcondition failed: set_b5_site_link ACL is %, expected %', v_proc.proacl, v_expected_acl;
  END IF;

  -- Effective permissions.
  IF NOT pg_catalog.has_function_privilege('authenticated', v_new, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_new, 'EXECUTE') THEN
    RAISE EXCEPTION 'postcondition failed: authenticated / service_role cannot execute set_b5_site_link';
  END IF;
  IF pg_catalog.has_function_privilege('anon', v_new, 'EXECUTE') THEN
    RAISE EXCEPTION 'postcondition failed: anon can execute set_b5_site_link';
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
-- Removes only the RPC introduced here; no existing function, permission,
-- RLS policy or answer row is touched. Metadata already written through it
-- (linked_site_id values, Area metadata carriers) is intentionally kept.
-- Revert any client that calls set_b5_site_link BEFORE rolling back.
--
-- BEGIN;
-- DROP FUNCTION public.set_b5_site_link(uuid, uuid, uuid);
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- ============================================================================
