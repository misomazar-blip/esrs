-- harden_questionnaire_metadata_access.sql  (S1.1B)
--
-- Security-only hardening of the shared questionnaire metadata catalogs
--   public.question_group, public.question_group_item, public.question_interaction_rule
-- (Supabase Security Advisor: rls_disabled_in_public).
-- NOT YET APPROVED FOR EXECUTION. Run, in this order:
--   1. harden_questionnaire_metadata_access_discovery.sql  (read-only; OVERALL must be BASELINE)
--   2. harden_questionnaire_metadata_access_dryrun.sql     (rollback-only; must end with the PASSED row)
--   3. this file                                           (after explicit approval)
--   4. the discovery script again                          (OVERALL must be HARDENED)
--
-- VERIFIED BASELINE (live, read-only inspection):
--   all three tables owned by postgres, RLS and FORCE RLS disabled, no policies,
--   all table privileges granted to anon, authenticated, service_role and postgres,
--   no column-level grants, no owned sequences, not in any publication;
--   anon / authenticated without BYPASSRLS, postgres / service_role with BYPASSRLS.
--   Readers: get_vsme_ctas_for_report_v2(uuid) (reads question_interaction_rule) and
--   prefill_company_profile_into_open_reports(uuid) (reads question_group /
--   question_group_item), both SECURITY INVOKER, i.e. executed as the calling
--   authenticated user. The browser client reads all three as authenticated.
--
-- CHANGES (no data, column, constraint, index, trigger or function change):
--   A. REVOKE ALL on the three tables FROM PUBLIC, anon, authenticated (RESTRICT, never CASCADE).
--   B. GRANT SELECT TO authenticated (the only application-role privilege left).
--   C. ENABLE ROW LEVEL SECURITY (FORCE is NOT enabled: the owner postgres and
--      service_role keep their administrative access; both also have BYPASSRLS).
--   D. One policy per table: <table>_select_authenticated, PERMISSIVE, FOR SELECT,
--      TO authenticated, USING (true) -- shared global metadata, no tenant filter.
--      No INSERT / UPDATE / DELETE / ALL policy exists for application users.
--   postgres and service_role grants are not touched. No new role. No SECURITY DEFINER.
--   Company owners / admins are plain authenticated users here: read-only.
--
-- RLS, the grants and the policies are applied in ONE transaction. RLS without the
-- SELECT policy would silently hide rows from both SECURITY INVOKER readers and the
-- client (wrong completion / no grouping, no error) -- that state can never be committed.
--
-- SAFETY (fail closed, nothing is changed on any failure):
--   * lock_timeout 5s (ALTER TABLE / CREATE POLICY take ACCESS EXCLUSIVE on three small tables).
--   * Preconditions: run as postgres; role attributes and no app-role path to a
--     trusted role; each table exists, is an ordinary non-inherited table owned by
--     postgres, FORCE RLS off, no column grants, app-role grants removable by
--     postgres without CASCADE; the exact verified baseline (RLS off, no policies,
--     the exact baseline ACL) on all three; no view / rule over the catalogs; only
--     the set_updated_at() trigger; no publication; no SECURITY DEFINER function
--     referencing the catalogs executable by anon / authenticated; the three
--     verified function definitions (md5(pg_get_functiondef)) unchanged.
--   * Postconditions before COMMIT: RLS on / FORCE off / owner; exactly the intended
--     policy; exact ACL; no column grants; EFFECTIVE privileges via
--     has_table_privilege / has_any_column_privilege for PUBLIC, anon,
--     authenticated, service_role, postgres over every table privilege of this
--     server version (incl. TRUNCATE, REFERENCES, TRIGGER, MAINTAIN); catalog row
--     fingerprints unchanged; catalog columns / constraints (incl. foreign keys in
--     both directions) / indexes / triggers unchanged; every other public relation
--     ACL / RLS flag / policy, every public function definition and ACL, default
--     privileges and the public schema ACL unchanged; pinned functions unchanged.
--
-- RERUN: safe. A second run finds the hardened target state and stops with
--   'QMETA already applied ... No changes made.' Any other state (partial or manual
--   change, drift) stops with 'QMETA precondition failed ... No changes made.'
--   Nothing is ever dropped, revoked with CASCADE, or silently replaced.
--
-- DEPLOYMENT vs DRY-RUN: the block between the QMETA MIGRATION BODY markers is
--   byte-identical in harden_questionnaire_metadata_access_dryrun.sql. Verify before
--   running (Git Bash, from database/; both hashes must be equal):
--     for f in harden_questionnaire_metadata_access.sql harden_questionnaire_metadata_access_dryrun.sql; do
--       sed -n '/^-- >>> QMETA MIGRATION BODY BEGIN/,/^-- <<< QMETA MIGRATION BODY END/p' "$f" | tr -d '\r' | md5sum; done
--   Expected body md5 (LF): 52264811d6a75a8942231d692c838c93
--
-- RECOVERY (never re-open anon / write access):
--   * Reads missing for signed-in users: check the policies and grants with the
--     discovery script and fix forward with a new guarded migration.
--   * Emergency, fail-safe partial rollback (keeps least privilege; the Advisor
--     finding returns, but anon stays without access and authenticated read-only):
--       BEGIN;
--       DROP POLICY question_group_select_authenticated ON public.question_group;
--       DROP POLICY question_group_item_select_authenticated ON public.question_group_item;
--       DROP POLICY question_interaction_rule_select_authenticated ON public.question_interaction_rule;
--       ALTER TABLE public.question_group DISABLE ROW LEVEL SECURITY;
--       ALTER TABLE public.question_group_item DISABLE ROW LEVEL SECURITY;
--       ALTER TABLE public.question_interaction_rule DISABLE ROW LEVEL SECURITY;
--       COMMIT;
--   * Restoring the original grants to anon / authenticated re-opens anonymous
--     catalog writes and must not be done.

BEGIN;

-- >>> QMETA MIGRATION BODY BEGIN (S1.1B) -- byte-identical in harden_questionnaire_metadata_access.sql and harden_questionnaire_metadata_access_dryrun.sql
-- Do not wait behind long-running readers; fail instead (nothing is changed).
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- preflight
DO $qmeta_preflight$
DECLARE
  v_names CONSTANT text[] := ARRAY['question_group', 'question_group_item', 'question_interaction_rule'];
  v_privs text[];
  v_rels oid[] := '{}';
  v_name text;
  v_rel regclass;
  v_c pg_class%ROWTYPE;
  v_acl text[];
  v_pol text;
  v_list text;
  v_n bigint;
  v_md5 text;
  v_rows text := '';
  v_baseline int := 0;
  v_hardened int := 0;
  v_expect_base_acl text[];
  v_expect_hard_acl text[];
  v_fn regprocedure;
  v_trg_fn regprocedure := to_regprocedure('public.set_updated_at()');
  r record;
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'QMETA precondition failed: must run as postgres (current_user = %). No changes made.', current_user;
  END IF;

  -- Complete table privilege set of this server version (PG17: 8 incl. MAINTAIN).
  SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) INTO v_privs
  FROM aclexplode(acldefault('r', 'postgres'::regrole::oid)) a;

  -- Roles: existence, RLS bypass attributes, and no path from app roles to trusted roles.
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('postgres', 'service_role', 'anon', 'authenticated')) <> 4 THEN
    RAISE EXCEPTION 'QMETA precondition failed: one of postgres / service_role / anon / authenticated is missing. No changes made.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon', 'authenticated') AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'QMETA precondition failed: anon or authenticated is superuser or has BYPASSRLS. No changes made.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('postgres', 'service_role') AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'QMETA precondition failed: postgres or service_role lacks BYPASSRLS; trusted catalog maintenance would become subject to RLS. No changes made.';
  END IF;
  IF pg_has_role('anon', 'authenticated', 'MEMBER') OR pg_has_role('anon', 'service_role', 'MEMBER') OR pg_has_role('anon', 'postgres', 'MEMBER')
     OR pg_has_role('authenticated', 'service_role', 'MEMBER') OR pg_has_role('authenticated', 'postgres', 'MEMBER') THEN
    RAISE EXCEPTION 'QMETA precondition failed: anon / authenticated is a member of a more privileged role. No changes made.';
  END IF;

  SELECT array_agg(g || ':' || p ORDER BY g || ':' || p) INTO v_expect_base_acl
  FROM unnest(ARRAY['anon', 'authenticated', 'postgres', 'service_role']) g CROSS JOIN unnest(v_privs) p;
  SELECT array_agg(e ORDER BY e) INTO v_expect_hard_acl
  FROM (SELECT g || ':' || p AS e FROM unnest(ARRAY['postgres', 'service_role']) g CROSS JOIN unnest(v_privs) p
        UNION ALL SELECT 'authenticated:SELECT') s;

  FOREACH v_name IN ARRAY v_names LOOP
    v_rel := to_regclass('public.' || quote_ident(v_name));
    IF v_rel IS NULL THEN
      RAISE EXCEPTION 'QMETA precondition failed: public.% does not exist. No changes made.', v_name;
    END IF;
    SELECT * INTO v_c FROM pg_class WHERE oid = v_rel;
    IF v_c.relkind <> 'r' OR pg_get_userbyid(v_c.relowner) <> 'postgres' OR v_c.relforcerowsecurity THEN
      RAISE EXCEPTION 'QMETA precondition failed: public.% drift (relkind %, owner %, force_rls %). No changes made.',
        v_name, v_c.relkind, pg_get_userbyid(v_c.relowner), v_c.relforcerowsecurity;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = v_rel OR inhparent = v_rel) THEN
      RAISE EXCEPTION 'QMETA precondition failed: public.% takes part in inheritance / partitioning. No changes made.', v_name;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = v_rel AND attnum > 0 AND NOT attisdropped AND attacl IS NOT NULL) THEN
      RAISE EXCEPTION 'QMETA precondition failed: public.% has column-level grants. No changes made.', v_name;
    END IF;
    -- REVOKE (issued by postgres, RESTRICT) must be able to remove every app-role grant.
    IF EXISTS (SELECT 1 FROM aclexplode(coalesce(v_c.relacl, acldefault('r', v_c.relowner))) a
               WHERE a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
                 AND (a.is_grantable OR a.grantor <> 'postgres'::regrole::oid)) THEN
      RAISE EXCEPTION 'QMETA precondition failed: public.% has an app-role grant WITH GRANT OPTION or from a grantor other than postgres. No changes made.', v_name;
    END IF;

    SELECT coalesce(array_agg(e ORDER BY e), '{}') INTO v_acl
    FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type AS e
          FROM aclexplode(coalesce(v_c.relacl, acldefault('r', v_c.relowner))) a) s;

    SELECT string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                      || '|' || (SELECT string_agg(rn, ',' ORDER BY rn)
                                 FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                      || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                      || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                      ';' ORDER BY p.polname)
      INTO v_pol
    FROM pg_policy p WHERE p.polrelid = v_rel;

    IF NOT v_c.relrowsecurity AND v_pol IS NULL AND v_acl = v_expect_base_acl THEN
      v_baseline := v_baseline + 1;
    ELSIF v_c.relrowsecurity AND v_pol = v_name || '_select_authenticated|r|permissive|authenticated|true|' AND v_acl = v_expect_hard_acl THEN
      v_hardened := v_hardened + 1;
    ELSE
      RAISE EXCEPTION 'QMETA precondition failed: public.% is neither in the verified baseline nor in the hardened target state (rls %, policies [%], acl [%]). No changes made.',
        v_name, v_c.relrowsecurity, coalesce(v_pol, ''), array_to_string(v_acl, ',');
    END IF;
    v_rels := v_rels || v_rel::oid;
  END LOOP;

  IF v_hardened = 3 THEN
    RAISE EXCEPTION 'QMETA already applied: all three catalogs are already in the hardened target state. No changes made.';
  ELSIF v_baseline <> 3 THEN
    RAISE EXCEPTION 'QMETA precondition failed: mixed state (baseline %, hardened %); a partial manual change is suspected. No changes made.', v_baseline, v_hardened;
  END IF;

  -- Dependencies that RLS / grants would interact with unexpectedly.
  SELECT count(*) INTO v_n FROM (
    SELECT rw.oid FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid
    WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
      AND d.refobjid = ANY (v_rels) AND rw.ev_class <> d.refobjid
    UNION
    SELECT rw.oid FROM pg_rewrite rw WHERE rw.ev_class = ANY (v_rels)) x;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'QMETA precondition failed: % view(s) / rule(s) depend on the catalogs. No changes made.', v_n;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = ANY (v_rels) AND NOT t.tgisinternal
               AND (v_trg_fn IS NULL OR t.tgfoid <> v_trg_fn::oid)) THEN
    RAISE EXCEPTION 'QMETA precondition failed: a trigger other than public.set_updated_at() exists on the catalogs. No changes made.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = ANY (v_names)) THEN
    RAISE EXCEPTION 'QMETA precondition failed: a catalog is part of a publication. No changes made.';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text) INTO v_list
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND p.prosecdef
    AND p.prosrc ~* 'question_(group|interaction_rule)'
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION 'QMETA precondition failed: SECURITY DEFINER function(s) referencing the catalogs are executable by anon / authenticated: %. No changes made.', v_list;
  END IF;

  -- Verified live readers / trigger (md5(pg_get_functiondef(oid))).
  FOR r IN SELECT * FROM (VALUES
      ('public.get_vsme_ctas_for_report_v2(uuid)', '9e09b17c9c23b322d5e1500fa822c20a'),
      ('public.prefill_company_profile_into_open_reports(uuid)', '1137eecb1e7229499ed202f07a265981'),
      ('public.set_updated_at()', '8de7ae383447503e8949149bfb3f0efb')) v(sig, h) LOOP
    v_fn := to_regprocedure(r.sig);
    IF v_fn IS NULL OR md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'QMETA precondition failed: % is missing or differs from the verified definition (md5 %). No changes made.',
        r.sig, CASE WHEN v_fn IS NULL THEN NULL ELSE md5(pg_get_functiondef(v_fn)) END;
    END IF;
  END LOOP;

  -- Fingerprints carried to the postcondition (transaction-local).
  FOREACH v_name IN ARRAY v_names LOOP
    EXECUTE format('SELECT count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text), '''')) FROM public.%I t', v_name)
      INTO v_n, v_md5;
    v_rows := v_rows || v_name || ':' || v_n || ':' || v_md5 || ';';
  END LOOP;
  PERFORM set_config('qmeta.rows', v_rows, true);

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x), '')) INTO v_md5 FROM (
    SELECT 'col|' || a.attrelid::regclass || '|' || a.attnum || '|' || a.attname || '|' || format_type(a.atttypid, a.atttypmod)
           || '|' || a.attnotnull || '|' || a.attidentity::text || '|' || a.attgenerated::text || '|' || coalesce(pg_get_expr(ad.adbin, ad.adrelid), '') AS x
    FROM pg_attribute a LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE a.attrelid = ANY (v_rels) AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'con|' || con.conrelid::regclass || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con WHERE con.conrelid = ANY (v_rels) OR con.confrelid = ANY (v_rels)
    UNION ALL
    SELECT 'idx|' || i.indexrelid::regclass || '|' || pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid = ANY (v_rels)
    UNION ALL
    SELECT 'trg|' || t.tgrelid::regclass || '|' || t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid)
    FROM pg_trigger t WHERE t.tgrelid = ANY (v_rels) AND NOT t.tgisinternal) s;
  PERFORM set_config('qmeta.schema', v_md5, true);

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x), '')) INTO v_md5 FROM (
    SELECT 'rel|' || c.oid::regclass || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity || '|' || coalesce(c.relacl::text, '') AS x
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND NOT (c.oid = ANY (v_rels))
    UNION ALL
    SELECT 'att|' || a.attrelid::regclass || '|' || a.attname || '|' || a.attacl::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL AND NOT (c.oid = ANY (v_rels))
    UNION ALL
    SELECT 'pol|' || p.polrelid::regclass || '|' || p.polname || '|' || p.polcmd::text || '|' || p.polpermissive || '|' || p.polroles::text
           || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT (p.polrelid = ANY (v_rels))
    UNION ALL
    SELECT 'fn|' || p.oid::regprocedure || '|' || md5(pg_get_functiondef(p.oid)) || '|' || coalesce(p.proacl::text, '') || '|' || pg_get_userbyid(p.proowner)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p', 'w')
    UNION ALL
    SELECT 'defacl|' || pg_get_userbyid(d.defaclrole) || '|' || d.defaclnamespace || '|' || d.defaclobjtype::text || '|' || d.defaclacl::text
    FROM pg_default_acl d
    UNION ALL
    SELECT 'ns|' || n.nspname || '|' || coalesce(n.nspacl::text, '') FROM pg_namespace n WHERE n.nspname = 'public') s;
  PERFORM set_config('qmeta.other', v_md5, true);

  PERFORM set_config('qmeta.rels', array_to_string(v_rels, ','), true);
  PERFORM set_config('qmeta.privs', array_to_string(v_privs, ','), true);
END
$qmeta_preflight$;

-- ---------------------------------------------------------------- changes
-- RESTRICT (the default) is explicit: the statement fails instead of cascading
-- if any dependent grant exists; the preflight has already excluded grant options.
REVOKE ALL PRIVILEGES ON TABLE public.question_group, public.question_group_item, public.question_interaction_rule
  FROM PUBLIC, anon, authenticated RESTRICT;

GRANT SELECT ON TABLE public.question_group, public.question_group_item, public.question_interaction_rule TO authenticated;

ALTER TABLE public.question_group ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_group_item ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_interaction_rule ENABLE ROW LEVEL SECURITY;

CREATE POLICY question_group_select_authenticated
  ON public.question_group AS PERMISSIVE FOR SELECT TO authenticated USING (true);
CREATE POLICY question_group_item_select_authenticated
  ON public.question_group_item AS PERMISSIVE FOR SELECT TO authenticated USING (true);
CREATE POLICY question_interaction_rule_select_authenticated
  ON public.question_interaction_rule AS PERMISSIVE FOR SELECT TO authenticated USING (true);

-- ---------------------------------------------------------------- postcondition
DO $qmeta_postcondition$
DECLARE
  v_names CONSTANT text[] := ARRAY['question_group', 'question_group_item', 'question_interaction_rule'];
  v_privs text[] := string_to_array(current_setting('qmeta.privs'), ',');
  v_rels oid[] := string_to_array(current_setting('qmeta.rels'), ',')::oid[];
  v_expect_hard_acl text[];
  v_name text;
  v_rel regclass;
  v_c pg_class%ROWTYPE;
  v_acl text[];
  v_pol text;
  v_p text;
  v_i int := 0;
  v_n bigint;
  v_md5 text;
  v_rows text := '';
  v_fn regprocedure;
  r record;
BEGIN
  SELECT array_agg(e ORDER BY e) INTO v_expect_hard_acl
  FROM (SELECT g || ':' || p AS e FROM unnest(ARRAY['postgres', 'service_role']) g CROSS JOIN unnest(v_privs) p
        UNION ALL SELECT 'authenticated:SELECT') s;

  FOREACH v_name IN ARRAY v_names LOOP
    v_i := v_i + 1;
    v_rel := to_regclass('public.' || quote_ident(v_name));
    IF v_rel IS NULL OR v_rel::oid <> v_rels[v_i] THEN
      RAISE EXCEPTION 'QMETA postcondition failed: public.% identity (oid) changed.', v_name;
    END IF;
    SELECT * INTO v_c FROM pg_class WHERE oid = v_rel;
    IF NOT v_c.relrowsecurity OR v_c.relforcerowsecurity OR v_c.relkind <> 'r' OR pg_get_userbyid(v_c.relowner) <> 'postgres' THEN
      RAISE EXCEPTION 'QMETA postcondition failed: public.% (rls %, force_rls %, relkind %, owner %).',
        v_name, v_c.relrowsecurity, v_c.relforcerowsecurity, v_c.relkind, pg_get_userbyid(v_c.relowner);
    END IF;

    SELECT string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                      || '|' || (SELECT string_agg(rn, ',' ORDER BY rn)
                                 FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                      || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                      || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                      ';' ORDER BY p.polname)
      INTO v_pol
    FROM pg_policy p WHERE p.polrelid = v_rel;
    IF v_pol IS DISTINCT FROM v_name || '_select_authenticated|r|permissive|authenticated|true|' THEN
      RAISE EXCEPTION 'QMETA postcondition failed: public.% policies are [%], expected exactly one permissive SELECT policy for authenticated USING (true).', v_name, v_pol;
    END IF;

    SELECT coalesce(array_agg(e ORDER BY e), '{}') INTO v_acl
    FROM (SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type AS e
          FROM aclexplode(coalesce(v_c.relacl, acldefault('r', v_c.relowner))) a) s;
    IF v_acl IS DISTINCT FROM v_expect_hard_acl THEN
      RAISE EXCEPTION 'QMETA postcondition failed: public.% ACL is [%], expected [%].', v_name, array_to_string(v_acl, ','), array_to_string(v_expect_hard_acl, ',');
    END IF;
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = v_rel AND attnum > 0 AND NOT attisdropped AND attacl IS NOT NULL) THEN
      RAISE EXCEPTION 'QMETA postcondition failed: public.% has column-level grants.', v_name;
    END IF;

    -- Effective privileges (membership and PUBLIC included), not only ACL text.
    FOREACH v_p IN ARRAY v_privs LOOP
      IF has_table_privilege('public', v_rel, v_p) THEN
        RAISE EXCEPTION 'QMETA postcondition failed: PUBLIC has % on public.%.', v_p, v_name;
      END IF;
      IF has_table_privilege('anon', v_rel, v_p) THEN
        RAISE EXCEPTION 'QMETA postcondition failed: anon effectively has % on public.%.', v_p, v_name;
      END IF;
      IF has_table_privilege('authenticated', v_rel, v_p) IS DISTINCT FROM (v_p = 'SELECT') THEN
        RAISE EXCEPTION 'QMETA postcondition failed: authenticated effective % on public.% is %.', v_p, v_name, has_table_privilege('authenticated', v_rel, v_p);
      END IF;
      IF NOT has_table_privilege('service_role', v_rel, v_p) OR NOT has_table_privilege('postgres', v_rel, v_p) THEN
        RAISE EXCEPTION 'QMETA postcondition failed: service_role / postgres lost % on public.%.', v_p, v_name;
      END IF;
    END LOOP;
    FOREACH v_p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_any_column_privilege('anon', v_rel, v_p)
         OR has_any_column_privilege('authenticated', v_rel, v_p) IS DISTINCT FROM (v_p = 'SELECT') THEN
        RAISE EXCEPTION 'QMETA postcondition failed: unexpected column-level % on public.% (anon %, authenticated %).',
          v_p, v_name, has_any_column_privilege('anon', v_rel, v_p), has_any_column_privilege('authenticated', v_rel, v_p);
      END IF;
    END LOOP;

    EXECUTE format('SELECT count(*), md5(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text), '''')) FROM public.%I t', v_name)
      INTO v_n, v_md5;
    v_rows := v_rows || v_name || ':' || v_n || ':' || v_md5 || ';';
  END LOOP;

  IF v_rows IS DISTINCT FROM current_setting('qmeta.rows') THEN
    RAISE EXCEPTION 'QMETA postcondition failed: catalog content changed (% -> %).', current_setting('qmeta.rows'), v_rows;
  END IF;

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x), '')) INTO v_md5 FROM (
    SELECT 'col|' || a.attrelid::regclass || '|' || a.attnum || '|' || a.attname || '|' || format_type(a.atttypid, a.atttypmod)
           || '|' || a.attnotnull || '|' || a.attidentity::text || '|' || a.attgenerated::text || '|' || coalesce(pg_get_expr(ad.adbin, ad.adrelid), '') AS x
    FROM pg_attribute a LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE a.attrelid = ANY (v_rels) AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'con|' || con.conrelid::regclass || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con WHERE con.conrelid = ANY (v_rels) OR con.confrelid = ANY (v_rels)
    UNION ALL
    SELECT 'idx|' || i.indexrelid::regclass || '|' || pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid = ANY (v_rels)
    UNION ALL
    SELECT 'trg|' || t.tgrelid::regclass || '|' || t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid)
    FROM pg_trigger t WHERE t.tgrelid = ANY (v_rels) AND NOT t.tgisinternal) s;
  IF v_md5 IS DISTINCT FROM current_setting('qmeta.schema') THEN
    RAISE EXCEPTION 'QMETA postcondition failed: catalog columns / constraints / indexes / triggers changed.';
  END IF;

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x), '')) INTO v_md5 FROM (
    SELECT 'rel|' || c.oid::regclass || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity || '|' || coalesce(c.relacl::text, '') AS x
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND NOT (c.oid = ANY (v_rels))
    UNION ALL
    SELECT 'att|' || a.attrelid::regclass || '|' || a.attname || '|' || a.attacl::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL AND NOT (c.oid = ANY (v_rels))
    UNION ALL
    SELECT 'pol|' || p.polrelid::regclass || '|' || p.polname || '|' || p.polcmd::text || '|' || p.polpermissive || '|' || p.polroles::text
           || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    WHERE c.relnamespace = 'public'::regnamespace AND NOT (p.polrelid = ANY (v_rels))
    UNION ALL
    SELECT 'fn|' || p.oid::regprocedure || '|' || md5(pg_get_functiondef(p.oid)) || '|' || coalesce(p.proacl::text, '') || '|' || pg_get_userbyid(p.proowner)
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p', 'w')
    UNION ALL
    SELECT 'defacl|' || pg_get_userbyid(d.defaclrole) || '|' || d.defaclnamespace || '|' || d.defaclobjtype::text || '|' || d.defaclacl::text
    FROM pg_default_acl d
    UNION ALL
    SELECT 'ns|' || n.nspname || '|' || coalesce(n.nspacl::text, '') FROM pg_namespace n WHERE n.nspname = 'public') s;
  IF v_md5 IS DISTINCT FROM current_setting('qmeta.other') THEN
    RAISE EXCEPTION 'QMETA postcondition failed: a relation, policy, function, default privilege or schema ACL outside the three catalogs changed.';
  END IF;

  FOR r IN SELECT * FROM (VALUES
      ('public.get_vsme_ctas_for_report_v2(uuid)', '9e09b17c9c23b322d5e1500fa822c20a'),
      ('public.prefill_company_profile_into_open_reports(uuid)', '1137eecb1e7229499ed202f07a265981'),
      ('public.set_updated_at()', '8de7ae383447503e8949149bfb3f0efb')) v(sig, h) LOOP
    v_fn := to_regprocedure(r.sig);
    IF v_fn IS NULL OR md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'QMETA postcondition failed: % changed.', r.sig;
    END IF;
  END LOOP;

  PERFORM set_config('qmeta.applied', 'S1.1B', true);
  RAISE NOTICE 'QMETA S1.1B: preconditions and postconditions passed for question_group, question_group_item, question_interaction_rule.';
END
$qmeta_postcondition$;
-- <<< QMETA MIGRATION BODY END (S1.1B)

COMMIT;
