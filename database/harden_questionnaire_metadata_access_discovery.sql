-- harden_questionnaire_metadata_access_discovery.sql  (S1.1B) -- READ ONLY
--
-- Preflight before the dry-run / migration, and verification after deployment.
-- Run as postgres (Supabase SQL Editor) as ONE script: the editor shows the last
-- result, the CHECK MATRIX (section 9), whose OVERALL row reads
--   BASELINE  -> the migration preconditions are expected to pass
--   HARDENED  -> the migration has been applied (expected after deployment)
--   DRIFT     -> do not run the migration; inspect the DRIFT rows
-- Sections 1-8 are detail queries: select one and run it on its own to see it.
--
-- Only SELECT statements and DO blocks that read and store transaction-local
-- settings. The first statement makes the transaction read-only; no table,
-- catalog or setting is written persistently. The role probes in section 8 use
-- SET LOCAL ROLE inside a block and reset it before the block ends.

SELECT set_config('transaction_read_only', 'on', true) AS read_only;

-- 1. Target tables: ownership, RLS, inheritance.
SELECT c.oid::regclass AS tbl, pg_get_userbyid(c.relowner) AS owner, c.relkind,
       c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
       EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid OR i.inhparent = c.oid) AS inheritance
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace
  AND c.relname IN ('question_group', 'question_group_item', 'question_interaction_rule')
ORDER BY 1;

-- 2. Policies (expected: none before, exactly <table>_select_authenticated after).
SELECT p.polrelid::regclass AS tbl, p.polname, p.polcmd, p.polpermissive,
       ARRAY(SELECT CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r) END FROM unnest(p.polroles) r) AS roles,
       pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS with_check
FROM pg_policy p
WHERE p.polrelid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
ORDER BY 1, 2;

-- 3. Explicit ACL (grantee, grantor, grant option) and column-level ACLs.
SELECT c.oid::regclass AS tbl,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
       pg_get_userbyid(a.grantor) AS grantor, a.privilege_type, a.is_grantable
FROM pg_class c
CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
WHERE c.oid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
ORDER BY 1, 2, 4;

SELECT a.attrelid::regclass AS tbl, a.attname, a.attacl
FROM pg_attribute a
WHERE a.attrelid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
  AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL;

-- 4. Effective privileges (membership and PUBLIC included) per role and table.
WITH privs AS (SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) AS p
               FROM aclexplode(acldefault('r', 'postgres'::regrole::oid)) a)
SELECT c.oid::regclass AS tbl, r.role,
       (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(privs.p) x WHERE has_table_privilege(r.role, c.oid, x)) AS effective_table_privileges,
       (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) x
         WHERE has_any_column_privilege(r.role, c.oid, x)) AS effective_column_privileges
FROM pg_class c
CROSS JOIN privs
CROSS JOIN unnest(ARRAY['public', 'anon', 'authenticated', 'service_role', 'postgres']) AS r(role)
WHERE c.oid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
ORDER BY 1, 2;

-- 5. Roles: RLS bypass and paths from application roles to trusted roles.
SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolinherit, r.rolcanlogin
FROM pg_roles r
WHERE r.rolname IN ('postgres', 'service_role', 'anon', 'authenticated', 'authenticator')
ORDER BY 1;

SELECT m.rolname AS app_role, t.rolname AS trusted_role, pg_has_role(m.rolname, t.rolname, 'MEMBER') AS is_member
FROM pg_roles m CROSS JOIN pg_roles t
WHERE m.rolname IN ('anon', 'authenticated') AND t.rolname IN ('authenticated', 'service_role', 'postgres') AND m.rolname <> t.rolname
ORDER BY 1, 2;

-- 6. Functions: pinned readers / trigger, every function referencing the catalogs,
--    and SECURITY DEFINER functions with dynamic SQL callable by app roles (indirect-path triage).
SELECT v.sig, v.expected_md5, md5(pg_get_functiondef(to_regprocedure(v.sig))) AS live_md5,
       md5(pg_get_functiondef(to_regprocedure(v.sig))) IS NOT DISTINCT FROM v.expected_md5 AS matches,
       p.prosecdef AS security_definer, p.proconfig, p.proacl
FROM (VALUES ('public.get_vsme_ctas_for_report_v2(uuid)', '9e09b17c9c23b322d5e1500fa822c20a'),
             ('public.prefill_company_profile_into_open_reports(uuid)', '1137eecb1e7229499ed202f07a265981'),
             ('public.set_updated_at()', '8de7ae383447503e8949149bfb3f0efb')) v(sig, expected_md5)
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(v.sig);

SELECT p.oid::regprocedure AS fn, p.prosecdef AS security_definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       p.prosrc ~* '(insert\s+into|update|delete\s+from|truncate(\s+table)?)\s+(only\s+)?(public\.)?question_(group|group_item|interaction_rule)\y' AS static_write_pattern
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND p.prosrc ~* 'question_(group|interaction_rule)'
ORDER BY 2 DESC, 1;

SELECT p.oid::regprocedure AS secdef_fn_with_dynamic_sql,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosecdef AND p.prosrc ~* '\yexecute\y'
  AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
ORDER BY 1;

-- 7. Dependencies: views / rules, triggers, publications, foreign keys (both directions)
--    with the application-role write privileges on the OTHER table of each key.
SELECT DISTINCT rw.ev_class::regclass AS dependent_relation, d.refobjid::regclass AS catalog
FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid
WHERE d.classid = 'pg_rewrite'::regclass
  AND d.refobjid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
  AND rw.ev_class <> d.refobjid;

SELECT t.tgrelid::regclass AS tbl, t.tgname, t.tgenabled, t.tgfoid::regprocedure AS fn, pg_get_triggerdef(t.oid) AS def
FROM pg_trigger t
WHERE t.tgrelid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
  AND NOT t.tgisinternal
ORDER BY 1, 2;

SELECT pubname, schemaname, tablename FROM pg_publication_tables
WHERE schemaname = 'public' AND tablename IN ('question_group', 'question_group_item', 'question_interaction_rule');

SELECT con.conname, con.conrelid::regclass AS referencing, con.confrelid::regclass AS referenced,
       con.confdeltype AS on_delete, con.confupdtype AS on_update, pg_get_constraintdef(con.oid) AS def,
       o.other AS other_table, oc.relrowsecurity AS other_rls,
       has_table_privilege('anon', o.other, 'DELETE') AS anon_delete_other,
       has_table_privilege('anon', o.other, 'UPDATE') AS anon_update_other,
       has_table_privilege('authenticated', o.other, 'DELETE') AS auth_delete_other,
       has_table_privilege('authenticated', o.other, 'UPDATE') AS auth_update_other,
       (SELECT string_agg(p.polname || ' [' || p.polcmd::text || ']', '; ') FROM pg_policy p
         WHERE p.polrelid = o.other AND p.polcmd IN ('d', 'w', '*')) AS other_write_policies
FROM pg_constraint con
CROSS JOIN LATERAL (SELECT CASE WHEN con.conrelid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
                                THEN con.confrelid ELSE con.conrelid END AS other) o
JOIN pg_class oc ON oc.oid = o.other
WHERE con.contype = 'f'
  AND (con.conrelid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass)
    OR con.confrelid IN ('public.question_group'::regclass, 'public.question_group_item'::regclass, 'public.question_interaction_rule'::regclass))
ORDER BY 2, 1;

-- 8. Role-context read probes (results stored transaction-locally for section 9).
DO $qmdisc_probe$
DECLARE
  v_name text;
  v_role text;
  v_out text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['question_group', 'question_group_item', 'question_interaction_rule'] LOOP
    EXECUTE format('SELECT count(*) || '':'' || md5(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text), '''')) FROM public.%I t', v_name) INTO v_out;
    PERFORM set_config('qmdisc.ref.' || v_name, v_out, true);
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      PERFORM set_config('request.jwt.claims', CASE WHEN v_role = 'authenticated' THEN '{"role":"authenticated"}' ELSE '' END, true);
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      BEGIN
        EXECUTE format('SELECT count(*) || '':'' || md5(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text), '''')) FROM public.%I t', v_name) INTO v_out;
        v_out := 'ok:' || v_out;
      EXCEPTION
        WHEN insufficient_privilege THEN v_out := 'denied';
        WHEN OTHERS THEN v_out := 'error:' || SQLSTATE;
      END;
      EXECUTE 'RESET ROLE';
      PERFORM set_config('request.jwt.claims', '', true);
      PERFORM set_config('qmdisc.' || v_role || '.' || v_name, v_out, true);
    END LOOP;
  END LOOP;
END
$qmdisc_probe$;

-- 9. CHECK MATRIX (last result; keep this statement last).
WITH
names AS (SELECT n AS name, to_regclass('public.' || n) AS rel
          FROM unnest(ARRAY['question_group', 'question_group_item', 'question_interaction_rule']) n),
privs AS (SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) AS p
          FROM aclexplode(acldefault('r', 'postgres'::regrole::oid)) a),
exp AS (
  SELECT array_to_string(privs.p, ',') AS all_privs,
         (SELECT string_agg(g || ':' || x, ',' ORDER BY g || ':' || x)
            FROM unnest(ARRAY['anon', 'authenticated', 'postgres', 'service_role']) g, unnest(privs.p) x) AS base_acl,
         (SELECT string_agg(e, ',' ORDER BY e) FROM (
            SELECT g || ':' || x AS e FROM unnest(ARRAY['postgres', 'service_role']) g, unnest(privs.p) x
            UNION ALL SELECT 'authenticated:SELECT') s) AS hard_acl
  FROM privs),
tbl AS (
  SELECT n.name, n.rel, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) AS owner,
         (SELECT coalesce(string_agg(e, ',' ORDER BY e), '') FROM (
            SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type AS e
            FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a) s) AS acl,
         (SELECT coalesce(string_agg(
                   p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                   || '|' || (SELECT string_agg(rn, ',' ORDER BY rn) FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                   || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                   ';' ORDER BY p.polname), '')
            FROM pg_policy p WHERE p.polrelid = n.rel) AS policies
  FROM names n LEFT JOIN pg_class c ON c.oid = n.rel),
checks AS (
  SELECT 10 AS ord, 'rls_enabled' AS check_name, t.name AS object, t.relrowsecurity::text AS actual, 'false' AS expected_baseline, 'true' AS expected_hardened FROM tbl t
  UNION ALL SELECT 11, 'force_rls', t.name, t.relforcerowsecurity::text, 'false', 'false' FROM tbl t
  UNION ALL SELECT 12, 'owner', t.name, t.owner, 'postgres', 'postgres' FROM tbl t
  UNION ALL SELECT 13, 'policies', t.name, t.policies, '', t.name || '_select_authenticated|r|permissive|authenticated|true|' FROM tbl t
  UNION ALL SELECT 14, 'acl', t.name, t.acl, e.base_acl, e.hard_acl FROM tbl t, exp e
  UNION ALL SELECT 15, 'column_acl_count', t.name,
    (SELECT count(*)::text FROM pg_attribute a WHERE a.attrelid = t.rel AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL), '0', '0' FROM tbl t
  UNION ALL SELECT 16, 'app_role_grant_option_or_foreign_grantor', t.name,
    (SELECT count(*)::text FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      WHERE c.oid = t.rel AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
        AND (a.is_grantable OR a.grantor <> 'postgres'::regrole::oid)), '0', '0' FROM tbl t
  UNION ALL SELECT 17, 'inheritance', t.name,
    (SELECT count(*)::text FROM pg_inherits i WHERE i.inhrelid = t.rel OR i.inhparent = t.rel), '0', '0' FROM tbl t
  UNION ALL SELECT 20, 'effective_' || r.role, t.name,
    (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(string_to_array(e.all_privs, ',')) x WHERE has_table_privilege(r.role, t.rel, x)),
    CASE WHEN r.role = 'public' THEN '' ELSE e.all_privs END,
    CASE r.role WHEN 'public' THEN '' WHEN 'anon' THEN '' WHEN 'authenticated' THEN 'SELECT' ELSE e.all_privs END
    FROM tbl t, exp e, unnest(ARRAY['public', 'anon', 'authenticated', 'service_role', 'postgres']) AS r(role)
  UNION ALL SELECT 21, 'effective_column_privileges_anon', t.name,
    (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) x WHERE has_any_column_privilege('anon', t.rel, x)),
    'INSERT,REFERENCES,SELECT,UPDATE', '' FROM tbl t
  UNION ALL SELECT 22, 'effective_column_privileges_authenticated', t.name,
    (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) x WHERE has_any_column_privilege('authenticated', t.rel, x)),
    'INSERT,REFERENCES,SELECT,UPDATE', 'SELECT' FROM tbl t
  UNION ALL SELECT 30, 'probe_anon_select', t.name, split_part(coalesce(current_setting('qmdisc.anon.' || t.name, true), 'not run'), ':', 1), 'ok', 'denied' FROM tbl t
  UNION ALL SELECT 31, 'probe_authenticated_reads_complete_catalog', t.name,
    CASE WHEN current_setting('qmdisc.authenticated.' || t.name, true) = 'ok:' || current_setting('qmdisc.ref.' || t.name, true) THEN 'complete'
         ELSE coalesce(current_setting('qmdisc.authenticated.' || t.name, true), 'not run') END,
    'complete', 'complete' FROM tbl t
  UNION ALL SELECT 32, 'row_count (informational; 13 / 74 / 7 on inspection)', t.name, split_part(current_setting('qmdisc.ref.' || t.name, true), ':', 1), NULL, NULL FROM tbl t
  UNION ALL SELECT 40, 'function_md5', v.sig, md5(pg_get_functiondef(to_regprocedure(v.sig))), v.h, v.h
    FROM (VALUES ('public.get_vsme_ctas_for_report_v2(uuid)', '9e09b17c9c23b322d5e1500fa822c20a'),
                 ('public.prefill_company_profile_into_open_reports(uuid)', '1137eecb1e7229499ed202f07a265981'),
                 ('public.set_updated_at()', '8de7ae383447503e8949149bfb3f0efb')) v(sig, h)
  UNION ALL SELECT 41, 'secdef_functions_referencing_catalogs_callable_by_app_roles', 'pg_proc',
    (SELECT count(*)::text FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosecdef AND p.prosrc ~* 'question_(group|interaction_rule)'
        AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))), '0', '0'
  UNION ALL SELECT 42, 'dependent_views_or_rules', 'pg_rewrite',
    (SELECT count(*)::text FROM (
       SELECT rw.oid FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid
       WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
         AND d.refobjid IN (SELECT rel FROM names) AND rw.ev_class <> d.refobjid
       UNION SELECT rw.oid FROM pg_rewrite rw WHERE rw.ev_class IN (SELECT rel FROM names)) x), '0', '0'
  UNION ALL SELECT 43, 'triggers_other_than_set_updated_at', 'pg_trigger',
    (SELECT count(*)::text FROM pg_trigger t WHERE t.tgrelid IN (SELECT rel FROM names) AND NOT t.tgisinternal
       AND t.tgfoid IS DISTINCT FROM to_regprocedure('public.set_updated_at()')::oid), '0', '0'
  UNION ALL SELECT 44, 'publication_membership', 'pg_publication_tables',
    (SELECT count(*)::text FROM pg_publication_tables WHERE schemaname = 'public' AND tablename IN (SELECT name FROM names)), '0', '0'
  UNION ALL SELECT 50, 'app_roles_superuser_or_bypassrls', 'anon,authenticated',
    (SELECT bool_or(rolsuper OR rolbypassrls)::text FROM pg_roles WHERE rolname IN ('anon', 'authenticated')), 'false', 'false'
  UNION ALL SELECT 51, 'trusted_roles_bypassrls', 'postgres,service_role',
    (SELECT bool_and(rolbypassrls)::text FROM pg_roles WHERE rolname IN ('postgres', 'service_role')), 'true', 'true'
  UNION ALL SELECT 52, 'app_role_member_of_more_privileged_role', 'anon,authenticated',
    (pg_has_role('anon', 'authenticated', 'MEMBER') OR pg_has_role('anon', 'service_role', 'MEMBER') OR pg_has_role('anon', 'postgres', 'MEMBER')
     OR pg_has_role('authenticated', 'service_role', 'MEMBER') OR pg_has_role('authenticated', 'postgres', 'MEMBER'))::text, 'false', 'false'
  UNION ALL SELECT 60, 'fk_cascades_touching_catalogs (informational; see section 7)', 'pg_constraint',
    (SELECT count(*)::text FROM pg_constraint con WHERE con.contype = 'f'
       AND (con.conrelid IN (SELECT rel FROM names) OR con.confrelid IN (SELECT rel FROM names))
       AND (con.confdeltype IN ('c', 'n', 'd') OR con.confupdtype IN ('c', 'n', 'd'))), NULL, NULL
),
classified AS (
  SELECT c.*,
         CASE WHEN c.expected_baseline IS NULL THEN 'INFO'
              WHEN c.actual IS NOT DISTINCT FROM c.expected_baseline AND c.actual IS NOT DISTINCT FROM c.expected_hardened THEN 'OK'
              WHEN c.actual IS NOT DISTINCT FROM c.expected_baseline THEN 'BASELINE'
              WHEN c.actual IS NOT DISTINCT FROM c.expected_hardened THEN 'HARDENED'
              ELSE 'DRIFT' END AS status
  FROM checks c)
SELECT ord, check_name, object, status, actual, expected_baseline, expected_hardened FROM classified
UNION ALL
SELECT 0, 'OVERALL', 'question_group, question_group_item, question_interaction_rule',
       CASE WHEN bool_and(status IN ('OK', 'BASELINE', 'INFO')) THEN 'BASELINE'
            WHEN bool_and(status IN ('OK', 'HARDENED', 'INFO')) THEN 'HARDENED'
            ELSE 'DRIFT' END,
       string_agg(DISTINCT status, ','), 'all BASELINE / OK', 'all HARDENED / OK'
FROM classified
ORDER BY 1, 2, 3;
