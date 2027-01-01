-- harden_company_membership_access_discovery.sql  (S2.0A.3) -- READ ONLY
--
-- Preflight before the dry-run / migration, and verification after deployment.
-- Run as postgres (Supabase SQL Editor) as ONE script: the editor shows the last result, the
-- CHECK MATRIX (section 10), whose OVERALL row reads
--   BASELINE  -> the verified pre-migration state; the migration preconditions are expected to pass
--   HARDENED  -> the migration has been applied (expected after deployment)
--   DRIFT     -> do not run the migration; inspect the DRIFT rows and report them
--   UNPINNED  -> no drift detected, but the exact live topic-access policy definitions are not yet pinned in
--                the scripts: send the single value of section 2b (topic access) so it can be pinned
-- Sections 1-9 are detail queries: select one and run it on its own to see it.
--
-- Only SELECT statements. The first statement makes the transaction read-only and pins search_path
-- (transaction-local) so that policy expressions deparse exactly as the migration compares them.
-- No table, catalog or setting is written persistently. No e-mail address, name or report content is
-- returned: section 9 returns counts only; function definitions contain no customer data.

SELECT set_config('transaction_read_only', 'on', true) AS read_only, set_config('search_path', 'public', true) AS search_path;

-- 1. Membership tables: ownership, RLS, inheritance, publications.
SELECT c.oid::regclass AS tbl, pg_get_userbyid(c.relowner) AS owner, c.relkind,
       c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
       EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid OR i.inhparent = c.oid) AS inheritance,
       (SELECT string_agg(pubname, ',') FROM pg_publication_tables pt WHERE pt.schemaname = 'public' AND pt.tablename = c.relname) AS publications
FROM pg_class c
WHERE c.oid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
ORDER BY 1;

-- 2. Policies (command, mode, roles, expressions).
SELECT p.polrelid::regclass AS tbl, p.polname,
       CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END AS cmd,
       CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END AS mode,
       ARRAY(SELECT CASE WHEN r = 0 THEN 'public' ELSE pg_get_userbyid(r) END FROM unnest(p.polroles) r) AS roles,
       pg_get_expr(p.polqual, p.polrelid) AS using_expr,
       pg_get_expr(p.polwithcheck, p.polrelid) AS with_check_expr
FROM pg_policy p
WHERE p.polrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
ORDER BY 1, p.polname COLLATE "C";

-- 2b. Canonical policy-set strings (exactly what the migration compares): name|cmd|mode|roles|USING|WITH CHECK,
--     PostgreSQL deparse under search_path = public, ';'-joined in C order of name. The topic-access value is
--     the one to pin in harden_company_membership_access.sql (v_ta_pol) and in section 10 below (ta_pol).
SELECT p.polrelid::regclass AS tbl, count(*) AS policies,
       string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                  || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                             FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                  || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                  || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                  ';' ORDER BY p.polname COLLATE "C") AS canonical_policy_set,
       md5(string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                  || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                             FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                  || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                  || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                  ';' ORDER BY p.polname COLLATE "C")) AS canonical_md5,
       quote_literal(string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                  || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                             FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                  || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                  || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                  ';' ORDER BY p.polname COLLATE "C")) AS pin_literal
FROM pg_policy p
WHERE p.polrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
GROUP BY p.polrelid
ORDER BY 1::text;

-- 2c. company_member column defaults (id and created_at must be database-generated).
SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS column_default
FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attrelid = 'public.company_member'::regclass AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum;

-- 3. Direct ACLs: table level (grantee, grantor, grant option), then column level.
SELECT c.oid::regclass AS tbl,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
       pg_get_userbyid(a.grantor) AS grantor, a.privilege_type, a.is_grantable
FROM pg_class c
CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
WHERE c.oid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
ORDER BY 1, 2, 4;

SELECT a.attrelid::regclass AS tbl, a.attname,
       CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END AS grantee,
       pg_get_userbyid(x.grantor) AS grantor, x.privilege_type, x.is_grantable
FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
WHERE a.attrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
  AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY 1, 2, 3, 5;

-- 4. Effective privileges (role membership and PUBLIC included): table level, then per column.
WITH privs AS (SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) AS p
               FROM aclexplode(acldefault('r', 'postgres'::regrole::oid)) a)
SELECT c.oid::regclass AS tbl, r.role,
       (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(privs.p) x WHERE has_table_privilege(r.role, c.oid, x)) AS table_privileges,
       (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) x
         WHERE has_any_column_privilege(r.role, c.oid, x)) AS any_column_privileges
FROM pg_class c CROSS JOIN privs
CROSS JOIN unnest(ARRAY['public', 'anon', 'authenticated', 'service_role', 'postgres']) AS r(role)
WHERE c.oid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
ORDER BY 1, 2;

SELECT a.attrelid::regclass AS tbl, a.attname, r.role,
       (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) x
         WHERE has_column_privilege(r.role, a.attrelid, a.attname, x)) AS column_privileges
FROM pg_attribute a
CROSS JOIN unnest(ARRAY['public', 'anon', 'authenticated']) AS r(role)
WHERE a.attrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
  AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY 1, 2, 3;

-- 5. Roles: attributes and memberships among the relevant roles.
SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolinherit, r.rolcanlogin, r.rolcreaterole
FROM pg_roles r
WHERE r.rolname IN ('postgres', 'service_role', 'anon', 'authenticated', 'authenticator', 'supabase_admin')
ORDER BY 1;

SELECT am.roleid::regrole AS granted_role, am.member::regrole AS member, to_jsonb(am) - 'oid' - 'roleid' - 'member' AS options
FROM pg_auth_members am
WHERE am.roleid IN (SELECT oid FROM pg_roles WHERE rolname IN ('postgres', 'service_role', 'anon', 'authenticated', 'authenticator'))
   OR am.member IN (SELECT oid FROM pg_roles WHERE rolname IN ('postgres', 'service_role', 'anon', 'authenticated', 'authenticator'))
ORDER BY 1::text, 2::text;

-- 5b. Transaction isolation and timeout settings relevant to the concurrency exposure window (only these
--     keys are returned; other role / database settings are deliberately not shown).
SELECT 'role' AS scope, r.rolname AS name, c AS setting
FROM pg_roles r CROSS JOIN LATERAL unnest(coalesce(r.rolconfig, '{}')) c
WHERE r.rolname IN ('anon', 'authenticated', 'authenticator', 'service_role', 'postgres')
  AND split_part(c, '=', 1) IN ('default_transaction_isolation', 'statement_timeout', 'idle_in_transaction_session_timeout', 'transaction_timeout')
UNION ALL
SELECT 'database/role', coalesce(pg_get_userbyid(nullif(s.setrole, 0)), '(all roles)'), c
FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) c
WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
  AND split_part(c, '=', 1) IN ('default_transaction_isolation', 'statement_timeout', 'idle_in_transaction_session_timeout', 'transaction_timeout')
UNION ALL
SELECT 'server default', 'default_transaction_isolation', current_setting('default_transaction_isolation')
ORDER BY 1, 2, 3;

-- 6. Authorization helpers and the e-mail RPC: owner, mode, configuration, EXECUTE, hashes; then full definitions.
SELECT p.oid::regprocedure AS fn, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS security_definer,
       l.lanname AS language, p.provolatile AS volatility, p.proconfig,
       EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec,
       (SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || '<-' || pg_get_userbyid(a.grantor)
                          || CASE WHEN a.is_grantable THEN '*' ELSE '' END, ',' ORDER BY a.grantee, a.grantor)
          FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) AS execute_grants,
       md5(pg_get_functiondef(p.oid)) AS def_md5,
       md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) AS normalized_source_md5
FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
WHERE p.pronamespace = 'public'::regnamespace
  AND p.proname IN ('has_company_role', 'is_company_member', 'create_company', 'get_company_members_with_emails',
                    'user_has_company_access', 'user_can_edit_topic', 'user_can_view_topic')
ORDER BY 1::text;

SELECT p.oid::regprocedure AS fn, pg_get_functiondef(p.oid) AS definition
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace
  AND p.proname IN ('has_company_role', 'is_company_member', 'create_company', 'get_company_members_with_emails',
                    'user_has_company_access', 'user_can_edit_topic', 'user_can_view_topic')
ORDER BY 1::text;

-- 7. Dependencies: functions referencing the membership tables (write / dynamic-SQL indicators), triggers
--    (incl. signup on auth.users), views / rules, foreign keys.
SELECT p.oid::regprocedure AS fn, n.nspname AS schema, p.prosecdef AS security_definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       p.prosrc ~* '(insert\s+into|update|delete\s+from|truncate(\s+table)?|merge\s+into)\s+(only\s+)?("?public"?\s*\.\s*)?"?company_member\y' AS writes_company_member,
       p.prosrc ~* '(insert\s+into|update|delete\s+from|truncate(\s+table)?|merge\s+into)\s+(only\s+)?("?public"?\s*\.\s*)?"?company_member_topic_access\y' AS writes_topic_access,
       p.prosrc ~* '\yexecute\y' AS dynamic_sql
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosrc ~* 'company_member'
ORDER BY 8 DESC, 9 DESC, 3 DESC, 1::text;

SELECT t.tgrelid::regclass AS tbl, t.tgname, t.tgenabled, t.tgfoid::regprocedure AS fn, pg_get_triggerdef(t.oid) AS def
FROM pg_trigger t
WHERE NOT t.tgisinternal
  AND t.tgrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass,
                    'public.company'::regclass, coalesce(to_regclass('auth.users'), 0::oid))
ORDER BY 1::text, 2;

SELECT DISTINCT rw.ev_class::regclass AS dependent, v.relkind, d.refobjid::regclass AS base_table
FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class v ON v.oid = rw.ev_class
WHERE d.classid = 'pg_rewrite'::regclass
  AND d.refobjid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
  AND rw.ev_class <> d.refobjid;

SELECT con.conrelid::regclass AS referencing, con.conname, con.confrelid::regclass AS referenced,
       con.confdeltype AS on_delete, pg_get_constraintdef(con.oid) AS def
FROM pg_constraint con
WHERE con.conrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
   OR con.confrelid IN ('public.company_member'::regclass, 'public.company_member_topic_access'::regclass)
ORDER BY 1::text, 2;

-- 8. Schema privileges and SECURITY DEFINER trust assumptions (informational; S3 follow-up).
SELECT r.role,
       has_schema_privilege(r.role, 'public', 'USAGE') AS public_usage,
       has_schema_privilege(r.role, 'public', 'CREATE') AS public_create,
       has_schema_privilege(r.role, 'auth', 'USAGE') AS auth_usage,
       has_schema_privilege(r.role, 'auth', 'CREATE') AS auth_create,
       has_database_privilege(r.role, current_database(), 'TEMP') AS temp
FROM unnest(ARRAY['public', 'anon', 'authenticated']) AS r(role);

SELECT p.oid::regprocedure AS secdef_fn_without_pinned_search_path,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
  AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')
ORDER BY 1::text;

-- 9. Membership integrity indicators (counts only).
SELECT metric, value FROM (
  SELECT 1 AS ord, 'memberships' AS metric, count(*)::text AS value FROM public.company_member
  UNION ALL SELECT 2, 'users_with_memberships', count(DISTINCT user_id)::text FROM public.company_member
  UNION ALL SELECT 3, 'users_in_multiple_companies', count(*)::text
    FROM (SELECT user_id FROM public.company_member GROUP BY user_id HAVING count(*) > 1) x
  UNION ALL SELECT 4, 'role=' || role, count(*)::text FROM public.company_member GROUP BY role
  UNION ALL SELECT 5, 'companies_without_owner', count(*)::text FROM public.company c
    WHERE NOT EXISTS (SELECT 1 FROM public.company_member m WHERE m.company_id = c.id AND m.role = 'owner')
  UNION ALL SELECT 6, 'companies_with_multiple_owners', count(*)::text
    FROM (SELECT company_id FROM public.company_member WHERE role = 'owner' GROUP BY company_id HAVING count(*) > 1) x
  UNION ALL SELECT 7, 'uninvited_non_creator_memberships', count(*)::text
    FROM public.company_member m JOIN public.company c ON c.id = m.company_id
    WHERE m.invited_by IS NULL AND m.user_id IS DISTINCT FROM c.user_id
  UNION ALL SELECT 8, 'self_invited_memberships', count(*)::text FROM public.company_member WHERE invited_by = user_id
  UNION ALL SELECT 9, 'inviter_not_current_owner_admin', count(*)::text FROM public.company_member m
    WHERE m.invited_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.company_member i
      WHERE i.company_id = m.company_id AND i.user_id = m.invited_by AND i.role IN ('owner', 'admin'))
  UNION ALL SELECT 10, 'topic_access_rows', count(*)::text FROM public.company_member_topic_access
  UNION ALL SELECT 11, 'topic_access_rows_of_owner_admin', count(*)::text FROM public.company_member_topic_access t
    JOIN public.company_member m ON m.id = t.company_member_id WHERE m.role IN ('owner', 'admin')
) x ORDER BY ord, metric COLLATE "C";

-- 10. CHECK MATRIX (last result; keep this statement last).
WITH
k AS (
  SELECT 'public.company_member'::regclass AS cm, 'public.company_member_topic_access'::regclass AS ta,
         to_regprocedure('public.get_company_members_with_emails(uuid)') AS fn,
         (SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) FROM aclexplode(acldefault('r', 'postgres'::regrole::oid)) a) AS privs,
         'company_member_delete_owner_admin|d|permissive|authenticated|(has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text]) AND (role <> ''owner''::text))|'
         || ';company_member_insert_self|a|permissive|authenticated||(user_id = auth.uid())'
         || ';company_member_select_member_scope|r|permissive|authenticated|((user_id = auth.uid()) OR is_company_member(company_id))|'
         || ';company_member_update_owner_admin|w|permissive|authenticated|has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text])|has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text])' AS base_pol,
         'company_member_delete_owner_admin|d|permissive|authenticated|(has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text]) AND (role <> ''owner''::text))|'
         || ';company_member_insert_owner_admin|a|permissive|authenticated||((invited_by = auth.uid()) AND (has_company_role(company_id, ARRAY[''owner''::text]) OR ((role <> ''owner''::text) AND has_company_role(company_id, ARRAY[''admin''::text]))))'
         || ';company_member_select_member_scope|r|permissive|authenticated|((user_id = auth.uid()) OR is_company_member(company_id))|'
         || ';company_member_update_owner_admin|w|permissive|authenticated|((role <> ''owner''::text) AND has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text]))|(has_company_role(company_id, ARRAY[''owner''::text]) OR ((role <> ''owner''::text) AND has_company_role(company_id, ARRAY[''admin''::text])))' AS hard_pol,
         -- Exact verified live topic-access policy set (identical to v_ta_pol in the migration; see section 2b).
         'Owners and admins can manage topic access|*|permissive|public|(EXISTS ( SELECT 1
   FROM (company_member cm
     JOIN company_member cm_user ON ((cm_user.company_id = cm.company_id)))
  WHERE ((cm.id = company_member_topic_access.company_member_id) AND (cm_user.user_id = auth.uid()) AND (cm_user.role = ANY (ARRAY[''owner''::text, ''admin''::text])))))|;Users can view topic access|r|permissive|public|(EXISTS ( SELECT 1
   FROM company_member cm
  WHERE ((cm.id = company_member_topic_access.company_member_id) AND (EXISTS ( SELECT 1
           FROM company_member cm2
          WHERE ((cm2.company_id = cm.company_id) AND (cm2.user_id = auth.uid())))))))|;cmta_delete_owner_admin|d|permissive|authenticated|(EXISTS ( SELECT 1
   FROM (company_member cm_target
     JOIN company_member cm_actor ON ((cm_actor.company_id = cm_target.company_id)))
  WHERE ((cm_target.id = company_member_topic_access.company_member_id) AND (cm_actor.user_id = auth.uid()) AND (cm_actor.role = ANY (ARRAY[''owner''::text, ''admin''::text])))))|;cmta_insert_owner_admin|a|permissive|authenticated||(EXISTS ( SELECT 1
   FROM (company_member cm_target
     JOIN company_member cm_actor ON ((cm_actor.company_id = cm_target.company_id)))
  WHERE ((cm_target.id = company_member_topic_access.company_member_id) AND (cm_actor.user_id = auth.uid()) AND (cm_actor.role = ANY (ARRAY[''owner''::text, ''admin''::text])))));cmta_select_owner_admin|r|permissive|authenticated|(EXISTS ( SELECT 1
   FROM (company_member cm_target
     JOIN company_member cm_actor ON ((cm_actor.company_id = cm_target.company_id)))
  WHERE ((cm_target.id = company_member_topic_access.company_member_id) AND (cm_actor.user_id = auth.uid()) AND (cm_actor.role = ANY (ARRAY[''owner''::text, ''admin''::text])))))|;cmta_select_self|r|permissive|authenticated|(EXISTS ( SELECT 1
   FROM company_member cm
  WHERE ((cm.id = company_member_topic_access.company_member_id) AND (cm.user_id = auth.uid()))))|;cmta_update_owner_admin|w|permissive|authenticated|(EXISTS ( SELECT 1
   FROM (company_member cm_target
     JOIN company_member cm_actor ON ((cm_actor.company_id = cm_target.company_id)))
  WHERE ((cm_target.id = company_member_topic_access.company_member_id) AND (cm_actor.user_id = auth.uid()) AND (cm_actor.role = ANY (ARRAY[''owner''::text, ''admin''::text])))))|(EXISTS ( SELECT 1
   FROM (company_member cm_target
     JOIN company_member cm_actor ON ((cm_actor.company_id = cm_target.company_id)))
  WHERE ((cm_target.id = company_member_topic_access.company_member_id) AND (cm_actor.user_id = auth.uid()) AND (cm_actor.role = ANY (ARRAY[''owner''::text, ''admin''::text])))))'::text AS ta_pol,
         '51281c41e2054557c880bd906063ae82'::text AS fn_base_src,
         '49257a5eed53c9c65de8d32be81c7978'::text AS fn_hard_src),
pol AS (
  SELECT p.polrelid,
         string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                    || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                               FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                    || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                    || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                    ';' ORDER BY p.polname COLLATE "C") AS full_text
  FROM pg_policy p, k WHERE p.polrelid IN (k.cm, k.ta) GROUP BY p.polrelid),
eff AS (
  SELECT t.name, t.rel, r.role,
         (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(k.privs) x WHERE has_table_privilege(r.role, t.rel, x)) AS tbl_privs,
         (SELECT coalesce(string_agg(x, ',' ORDER BY x), '') FROM unnest(ARRAY['INSERT', 'REFERENCES', 'SELECT', 'UPDATE']) x
           WHERE has_any_column_privilege(r.role, t.rel, x)) AS col_privs
  FROM k CROSS JOIN LATERAL (VALUES ('company_member', k.cm), ('company_member_topic_access', k.ta)) t(name, rel)
  CROSS JOIN unnest(ARRAY['public', 'anon', 'authenticated', 'service_role', 'postgres']) r(role)),
fnx AS (
  SELECT p.*, md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) AS src_md5 FROM pg_proc p, k WHERE p.oid = k.fn),
checks AS (
  SELECT 10 AS ord, 'table_state' AS check_name, c.relname::text AS object,
         c.relkind::text || '|' || pg_get_userbyid(c.relowner) || '|rls=' || c.relrowsecurity || '|force=' || c.relforcerowsecurity
           || '|inherit=' || EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid OR i.inhparent = c.oid) AS actual,
         'r|postgres|rls=true|force=false|inherit=false' AS expected_baseline, 'r|postgres|rls=true|force=false|inherit=false' AS expected_hardened
    FROM pg_class c, k WHERE c.oid IN (k.cm, k.ta)
  UNION ALL SELECT 11, 'company_member_columns', 'company_member',
    (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname::text COLLATE "C") FROM pg_attribute a, k WHERE a.attrelid = k.cm AND a.attnum > 0 AND NOT a.attisdropped),
    'access_type,company_id,created_at,id,invited_at,invited_by,role,user_id', 'access_type,company_id,created_at,id,invited_at,invited_by,role,user_id'
  UNION ALL SELECT 12, 'company_member_policies', 'company_member', (SELECT full_text FROM pol, k WHERE pol.polrelid = k.cm), k.base_pol, k.hard_pol FROM k
  UNION ALL SELECT 13, 'topic_access_policies (exact; never changed by the migration)', 'company_member_topic_access',
    (SELECT full_text FROM pol, k WHERE pol.polrelid = k.ta), replace(k.ta_pol, E'\r', ''), replace(k.ta_pol, E'\r', '') FROM k
  UNION ALL SELECT 14, 'id_and_created_at_have_defaults', 'company_member',
    ((SELECT count(*) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum, k
       WHERE a.attrelid = k.cm AND a.attname IN ('id', 'created_at') AND NOT a.attisdropped) = 2)::text, 'true', 'true'
  UNION ALL SELECT 20, 'effective_table_' || e.role, e.name, e.tbl_privs,
    CASE WHEN e.role IN ('public', 'anon') THEN '' WHEN e.role = 'authenticated' THEN 'DELETE,INSERT,SELECT,UPDATE' ELSE array_to_string(k.privs, ',') END,
    CASE WHEN e.role IN ('public', 'anon') THEN '' WHEN e.role = 'authenticated' THEN
           CASE WHEN e.name = 'company_member' THEN 'DELETE,SELECT' ELSE 'DELETE,INSERT,SELECT,UPDATE' END
         ELSE array_to_string(k.privs, ',') END
    FROM eff e, k
  UNION ALL SELECT 21, 'effective_any_column_' || e.role, e.name, e.col_privs,
    CASE WHEN e.role IN ('public', 'anon') THEN '' ELSE 'INSERT,SELECT,UPDATE' END,
    CASE WHEN e.role IN ('public', 'anon') THEN '' ELSE 'INSERT,SELECT,UPDATE' END
    FROM eff e WHERE e.role IN ('public', 'anon', 'authenticated')
  UNION ALL SELECT 22, 'authenticated_updatable_columns', 'company_member',
    (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname::text COLLATE "C") FROM pg_attribute a, k
      WHERE a.attrelid = k.cm AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('authenticated', k.cm, a.attname, 'UPDATE')),
    'access_type,company_id,created_at,id,invited_at,invited_by,role,user_id', 'access_type,role'
  UNION ALL SELECT 22, 'authenticated_insertable_columns', 'company_member',
    (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname::text COLLATE "C") FROM pg_attribute a, k
      WHERE a.attrelid = k.cm AND a.attnum > 0 AND NOT a.attisdropped AND has_column_privilege('authenticated', k.cm, a.attname, 'INSERT')),
    'access_type,company_id,created_at,id,invited_at,invited_by,role,user_id', 'access_type,company_id,invited_at,invited_by,role,user_id'
  UNION ALL SELECT 23, 'app_role_column_acl', t.name,
    (SELECT coalesce(string_agg(a.attname || ':' || CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END || ':' || x.privilege_type, ','
                     ORDER BY a.attname || ':' || CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END || ':' || x.privilege_type COLLATE "C"), '')
       FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
      WHERE a.attrelid = t.rel AND a.attnum > 0 AND NOT a.attisdropped AND x.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)),
    '', CASE WHEN t.name = 'company_member'
             THEN 'access_type:authenticated:INSERT,access_type:authenticated:UPDATE,company_id:authenticated:INSERT,invited_at:authenticated:INSERT,'
                  || 'invited_by:authenticated:INSERT,role:authenticated:INSERT,role:authenticated:UPDATE,user_id:authenticated:INSERT'
             ELSE '' END
    FROM k CROSS JOIN LATERAL (VALUES ('company_member', k.cm), ('company_member_topic_access', k.ta)) t(name, rel)
  UNION ALL SELECT 24, 'app_role_grant_option_or_foreign_grantor', 'membership tables + e-mail RPC',
    ((SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a, k
       WHERE c.oid IN (k.cm, k.ta) AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
         AND (a.is_grantable OR a.grantor <> 'postgres'::regrole::oid))
     + (SELECT count(*) FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x, k
         WHERE a.attrelid IN (k.cm, k.ta) AND a.attnum > 0 AND NOT a.attisdropped AND x.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
           AND (x.is_grantable OR x.grantor <> 'postgres'::regrole::oid))
     + (SELECT count(*) FROM fnx f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a
         WHERE a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid) AND (a.is_grantable OR a.grantor <> 'postgres'::regrole::oid)))::text,
    '0', '0'
  UNION ALL SELECT 30, 'email_rpc_definition', 'get_company_members_with_emails(uuid)',
    (SELECT 'owner=' || pg_get_userbyid(f.proowner) || '|definer=' || f.prosecdef || '|returns=' || f.prorettype::regtype::text || '|volatility=' || f.provolatile::text
            || '|config=' || coalesce(f.proconfig::text, '') || '|source=' || f.src_md5 FROM fnx f),
    'owner=postgres|definer=true|returns=jsonb|volatility=v|config={search_path=public}|source=' || k.fn_base_src,
    'owner=postgres|definer=true|returns=jsonb|volatility=v|config={"search_path=\"\""}|source=' || k.fn_hard_src FROM k
  UNION ALL SELECT 31, 'email_rpc_execute', 'get_company_members_with_emails(uuid)',
    (SELECT 'public=' || EXISTS (SELECT 1 FROM aclexplode(coalesce(f.proacl, acldefault('f', f.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
            || '|anon=' || has_function_privilege('anon', f.oid, 'EXECUTE') || '|authenticated=' || has_function_privilege('authenticated', f.oid, 'EXECUTE')
            || '|service_role=' || has_function_privilege('service_role', f.oid, 'EXECUTE') FROM fnx f),
    'public=true|anon=true|authenticated=true|service_role=true', 'public=false|anon=false|authenticated=true|service_role=true'
  UNION ALL SELECT 32, 'helper_function_mode', s.sig,
    (SELECT 'owner=' || pg_get_userbyid(p.proowner) || '|definer=' || p.prosecdef || '|config=' || coalesce(p.proconfig::text, '')
       FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)),
    'owner=postgres|definer=true|config={search_path=public}', 'owner=postgres|definer=true|config={search_path=public}'
    FROM (VALUES ('public.has_company_role(uuid,text[])'), ('public.is_company_member(uuid)'), ('public.user_has_company_access(uuid,uuid)'),
                 ('public.user_can_edit_topic(uuid,uuid,uuid)'), ('public.user_can_view_topic(uuid,uuid,uuid)')) s(sig)
  UNION ALL SELECT 33, 'helper_function_mode', 'public.create_company',
    (SELECT string_agg('owner=' || pg_get_userbyid(p.proowner) || '|definer=' || p.prosecdef || '|config=' || coalesce(p.proconfig::text, ''), ' / ')
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_company'),
    'owner=postgres|definer=true|config={search_path=public}', 'owner=postgres|definer=true|config={search_path=public}'
  UNION ALL SELECT 34, 'helper_definition_md5 (informational; must be identical before and after)', p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid)), NULL, NULL
    FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('has_company_role', 'is_company_member', 'create_company', 'user_has_company_access', 'user_can_edit_topic', 'user_can_view_topic')
  UNION ALL SELECT 40, 'app_roles_superuser_or_bypassrls', 'anon,authenticated',
    (SELECT bool_or(rolsuper OR rolbypassrls)::text FROM pg_roles WHERE rolname IN ('anon', 'authenticated')), 'false', 'false'
  UNION ALL SELECT 41, 'trusted_roles_bypassrls', 'postgres,service_role',
    (SELECT bool_and(rolbypassrls)::text FROM pg_roles WHERE rolname IN ('postgres', 'service_role')), 'true', 'true'
  UNION ALL SELECT 42, 'app_role_member_of_more_privileged_role', 'anon,authenticated',
    (pg_has_role('anon', 'authenticated', 'MEMBER') OR pg_has_role('anon', 'service_role', 'MEMBER') OR pg_has_role('anon', 'postgres', 'MEMBER')
     OR pg_has_role('authenticated', 'service_role', 'MEMBER') OR pg_has_role('authenticated', 'postgres', 'MEMBER'))::text, 'false', 'false'
  UNION ALL SELECT 50, 'tables_referencing_company_member', 'pg_constraint',
    (SELECT coalesce(string_agg(con.conrelid::regclass::text || ':' || con.confdeltype::text, ',' ORDER BY con.conrelid::regclass::text COLLATE "C"), '') FROM pg_constraint con, k
      WHERE con.contype = 'f' AND con.confrelid = k.cm),
    'company_member_topic_access:c', 'company_member_topic_access:c'
  UNION ALL SELECT 51, 'unique_company_user', 'company_member',
    (SELECT count(*)::text FROM pg_constraint con, k WHERE con.conrelid = k.cm AND con.contype = 'u' AND pg_get_constraintdef(con.oid) = 'UNIQUE (company_id, user_id)'), '1', '1'
  UNION ALL SELECT 52, 'non_internal_triggers', 'company_member, topic access, company, auth.users',
    (SELECT count(*)::text FROM pg_trigger t, k WHERE NOT t.tgisinternal
      AND t.tgrelid IN (k.cm, k.ta, coalesce(to_regclass('public.company'), 0::oid), coalesce(to_regclass('auth.users'), 0::oid))), '0', '0'
  UNION ALL SELECT 53, 'dependent_views_or_rules', 'pg_rewrite',
    (SELECT count(*)::text FROM (
       SELECT rw.oid FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid, k
       WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid IN (k.cm, k.ta) AND rw.ev_class <> d.refobjid
       UNION SELECT rw.oid FROM pg_rewrite rw, k WHERE rw.ev_class IN (k.cm, k.ta)) x), '0', '0'
  UNION ALL SELECT 54, 'secdef_app_executable_membership_writers_or_dynamic_sql (excl. create_company)', 'pg_proc',
    (SELECT coalesce(string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text COLLATE "C"), '') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosecdef
        AND NOT (p.pronamespace = 'public'::regnamespace AND p.proname = 'create_company')
        AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
        AND (p.prosrc ~* '(insert\s+into|update|delete\s+from|truncate(\s+table)?|merge\s+into)\s+(only\s+)?("?public"?\s*\.\s*)?"?company_member(_topic_access)?\y'
             OR (p.prosrc ~* 'company_member' AND p.prosrc ~* '\yexecute\y'))), '', ''
  UNION ALL SELECT 60, 'authenticated_create_on_public (informational; S3)', 'schema public', has_schema_privilege('authenticated', 'public', 'CREATE')::text, NULL, NULL
  UNION ALL SELECT 61, 'memberships (informational; 8 on inspection)', 'company_member', (SELECT count(*)::text FROM public.company_member), NULL, NULL
  UNION ALL SELECT 62, 'topic_access_rows (informational; 0 on inspection)', 'company_member_topic_access', (SELECT count(*)::text FROM public.company_member_topic_access), NULL, NULL
  UNION ALL SELECT 63, 'companies_without_owner (informational; 0 on inspection)', 'company',
    (SELECT count(*)::text FROM public.company c WHERE NOT EXISTS (SELECT 1 FROM public.company_member m WHERE m.company_id = c.id AND m.role = 'owner')), NULL, NULL
),
classified AS (
  SELECT c.*,
         CASE WHEN c.expected_baseline IS NULL THEN 'INFO'
              WHEN c.expected_baseline = 'CMH_TA_POLICIES_UNPINNED' THEN 'UNPINNED'
              WHEN c.actual IS NOT DISTINCT FROM c.expected_baseline AND c.actual IS NOT DISTINCT FROM c.expected_hardened THEN 'OK'
              WHEN c.actual IS NOT DISTINCT FROM c.expected_baseline THEN 'BASELINE'
              WHEN c.actual IS NOT DISTINCT FROM c.expected_hardened THEN 'HARDENED'
              ELSE 'DRIFT' END AS status
  FROM checks c)
SELECT ord, check_name, object, status, actual, expected_baseline, expected_hardened FROM classified
UNION ALL
SELECT 0, 'OVERALL', 'company_member, company_member_topic_access, get_company_members_with_emails',
       CASE WHEN bool_or(status = 'DRIFT') THEN 'DRIFT'
            WHEN bool_or(status = 'UNPINNED') THEN 'UNPINNED'
            WHEN bool_and(status IN ('OK', 'BASELINE', 'INFO')) THEN 'BASELINE'
            WHEN bool_and(status IN ('OK', 'HARDENED', 'INFO')) THEN 'HARDENED'
            ELSE 'DRIFT' END,
       string_agg(DISTINCT status, ','), 'all BASELINE / OK', 'all HARDENED / OK'
FROM classified
ORDER BY 1, 2, 3;
