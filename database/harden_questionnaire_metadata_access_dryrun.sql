-- harden_questionnaire_metadata_access_dryrun.sql  (S1.1B) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the migration body (embedded byte-identical between the QMETA MIGRATION
-- BODY markers; see harden_questionnaire_metadata_access.sql for the check command)
-- inside ONE transaction, runs the security and regression matrix with simulated
-- identities, and ends with ROLLBACK. There is no COMMIT anywhere in this file.
--
-- Run as postgres in the Supabase SQL Editor as ONE script. Success: the final
-- result is a single row 'PASSED ...'. Any failed assertion raises an error that
-- names it and aborts the transaction (nothing persists). If the editor then
-- reports an aborted transaction on its connection, run: ROLLBACK;
--
-- Identities: SET LOCAL ROLE anon / authenticated / service_role plus
-- request.jwt.claims; current_user and auth.uid() are asserted for every probe.
-- Fixtures (auth users, companies, reports, memberships, answers) are created here
-- with fresh UUIDs; no existing report or user UUID is used or assumed.
-- Catalog rows are only read, except the zero-row INSERT / UPDATE / DELETE privilege
-- probes (WHERE false) and the post-change TRUNCATE / LOCK probes that must be denied.
--
-- LOCKING: from the migration body until ROLLBACK this transaction holds ACCESS
-- EXCLUSIVE locks on the three catalogs (as the real migration does briefly), so
-- live questionnaire loading, CTA progress and prefill wait for the remaining
-- seconds of the run. Run at a quiet time. The pre-change capture runs before the
-- locks are taken.
--
-- Coverage:
--   security   anon: SELECT / INSERT / UPDATE / DELETE / TRUNCATE / LOCK denied (42501);
--              authenticated company owner and company admin: full catalog readable
--              (row fingerprint = postgres fingerprint), every write form denied;
--              service_role and postgres: full read and write privileges kept.
--              Before the change the same zero-row probes are ALLOWED for anon
--              (shows the probe can observe both outcomes).
--   regression before vs after, same transaction and fixtures: CTA v2 (owner base /
--              conditional parent on / off, admin, access_type=all member without
--              topic grants, outsider 42501, anon denied), conditional-child
--              activation has an effect (on <> off), B1 site-group resolution as
--              authenticated, company-profile prefill (return value and normalized
--              written rows), client catalog loading (the three queries the
--              questionnaire UI issues), tenant visibility of answers (owner vs
--              outsider). CTA results are compared without sections[].last_updated_at.
--   controls   the same checks run once more with a catalog SELECT policy removed
--              (in a subtransaction that is undone) and must then DIFFER -- proving
--              they would detect RLS without a policy.
--   The migration body itself re-verifies row / schema / other-object fingerprints,
--   the pinned function definitions and all effective privileges.

BEGIN;
SET LOCAL statement_timeout = '180s';

-- Prefill switch (default 'off'). The repository version of
-- prefill_company_profile_into_open_reports fails at runtime (42P01, invalid
-- reference to "da_upd" in Step 3); the live definition differs from it and is
-- expected to succeed. With 'off', a prefill that already fails BEFORE the
-- migration aborts the dry-run as a PRE-EXISTING defect. Set to 'on' only to
-- accept an identical pre-existing failure before and after (reported by NOTICE;
-- prefill is then not exercised). A difference before vs after always fails.
SELECT set_config('qmdr.accept_preexisting_prefill_error', 'off', true);

DO $qmdr_guard$
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'dry-run must run as postgres (current_user = %)', current_user;
  END IF;
END
$qmdr_guard$;

-- ============================================================ 0. Helpers (pg_temp, rollback-only)
-- Runs p_sql as p_role (with JWT claims for p_sub) and classifies the outcome:
--   'ok:<first value>' / 'ok'  executed
--   'denied:<message>'         SQLSTATE 42501 insufficient_privilege (expected authorization failure)
--   'error:<state>:<message>'  any other error (never expected; assertions reject it)
CREATE FUNCTION pg_temp.qmdr_probe(p_role text, p_sub text, p_sql text, p_returns boolean DEFAULT true)
RETURNS text LANGUAGE plpgsql AS $probe$
DECLARE
  v_val text;
  v_out text;
BEGIN
  IF p_role = 'authenticated' THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_sub, true);
  ELSIF p_role = 'service_role' THEN
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
  ELSE
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
  END IF;
  IF p_role <> 'postgres' THEN
    EXECUTE format('SET LOCAL ROLE %I', p_role);
  END IF;
  IF current_user IS DISTINCT FROM p_role THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %, expected %', current_user, p_role;
  END IF;
  IF p_role = 'authenticated' AND auth.uid() IS DISTINCT FROM p_sub::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %, expected %', auth.uid(), p_sub;
  ELSIF p_role <> 'authenticated' AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = % for %', auth.uid(), p_role;
  END IF;
  BEGIN
    IF p_returns THEN
      EXECUTE p_sql INTO v_val;
      v_out := 'ok:' || coalesce(v_val, '<null>');
    ELSE
      EXECUTE p_sql;
      v_out := 'ok';
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN v_out := 'denied:' || SQLERRM;
    WHEN OTHERS THEN v_out := 'error:' || SQLSTATE || ':' || SQLERRM;
  END;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'identity reset failed: current_user = %', current_user;
  END IF;
  RETURN v_out;
END
$probe$;

CREATE FUNCTION pg_temp.qmdr_put(p_key text, p_val text) RETURNS void LANGUAGE plpgsql AS $put$
BEGIN
  PERFORM set_config('qmdr.' || p_key, coalesce(p_val, '<null>'), true);
END
$put$;

CREATE FUNCTION pg_temp.qmdr_get(p_key text) RETURNS text LANGUAGE plpgsql AS $get$
DECLARE
  v text := current_setting('qmdr.' || p_key, true);
BEGIN
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION '[%] no result recorded', p_key;
  END IF;
  RETURN v;
END
$get$;

-- Row fingerprint of one catalog: '<count>:<md5 of all rows, deterministic order>'.
CREATE FUNCTION pg_temp.qmdr_fp_sql(p_table text) RETURNS text LANGUAGE sql AS $fps$
  SELECT format('SELECT count(*) || '':'' || md5(coalesce(string_agg(to_jsonb(t)::text, E''\n'' ORDER BY to_jsonb(t)::text), '''')) FROM public.%I t', p_table);
$fps$;

-- The three catalog reads the questionnaire UI issues (VsmeSectionClient), unioned over all sections.
CREATE FUNCTION pg_temp.qmdr_client_sql() RETURNS text LANGUAGE sql AS $cls$
  SELECT $q$SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x), '')) || ':' || count(*) FROM (
    SELECT 'g|' || to_jsonb(g)::text AS x FROM public.question_group g WHERE g.framework = 'VSME' AND g.taxonomy_version = '1.2.0'
    UNION ALL
    SELECT 'i|' || to_jsonb(i)::text FROM public.question_group_item i
    WHERE i.group_id IN (SELECT g.id FROM public.question_group g WHERE g.framework = 'VSME' AND g.taxonomy_version = '1.2.0')
    UNION ALL
    SELECT 'r|' || to_jsonb(r)::text FROM public.question_interaction_rule r) s$q$;
$cls$;

-- B1 site-group resolution exactly as in prefill_company_profile_into_open_reports.
CREATE FUNCTION pg_temp.qmdr_site_sql() RETURNS text LANGUAGE sql AS $sites$
  SELECT $q$SELECT coalesce((
    SELECT qg.code
    FROM public.question_group qg
    JOIN public.question_group_item qgi ON qgi.group_id = qg.id
    JOIN public.disclosure_question dq ON dq.id = qgi.question_id
    WHERE dq.framework = 'VSME' AND dq.vsme_datapoint_id = 'AddressOfSite'
    ORDER BY qg.sort_order NULLS LAST
    LIMIT 1), '<none>')$q$;
$sites$;

CREATE FUNCTION pg_temp.qmdr_cta_sql(p_report text) RETURNS text LANGUAGE sql AS $ctas$
  SELECT format('SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(%L::uuid) c', p_report);
$ctas$;

-- Validated, normalized CTA result (sections[].last_updated_at removed).
CREATE FUNCTION pg_temp.qmdr_cta(p_key text) RETURNS jsonb LANGUAGE plpgsql AS $cta$
DECLARE
  v_raw text := pg_temp.qmdr_get(p_key);
  v jsonb;
BEGIN
  IF left(v_raw, 3) <> 'ok:' OR v_raw = 'ok:<null>' THEN
    RAISE EXCEPTION '[%] expected a successful CTA result, got %', p_key, v_raw;
  END IF;
  v := substr(v_raw, 4)::jsonb;
  IF jsonb_typeof(v) <> 'object' OR NOT (v ?& ARRAY['continue_section_code', 'suggested_section_code', 'sections'])
     OR jsonb_typeof(v->'sections') <> 'array' THEN
    RAISE EXCEPTION '[%] not a CTA result: %', p_key, v_raw;
  END IF;
  RETURN jsonb_set(v, '{sections}', coalesce(
    (SELECT jsonb_agg(e.s - 'last_updated_at' ORDER BY e.ord) FROM jsonb_array_elements(v->'sections') WITH ORDINALITY e(s, ord)),
    '[]'::jsonb));
END
$cta$;

-- Conditional-child parent answer on the CTA fixture report: 'base' (none), 'on', 'off'.
CREATE FUNCTION pg_temp.qmdr_cta_state(p_state text) RETURNS void LANGUAGE plpgsql AS $state$
DECLARE
  v_report uuid := current_setting('qmdr.report_cta')::uuid;
  v_parent uuid := current_setting('qmdr.cond_parent')::uuid;
  v_show text := current_setting('qmdr.cond_show');
  v_bool boolean;
  v_text text;
BEGIN
  DELETE FROM public.disclosure_answer WHERE report_id = v_report AND question_id = v_parent AND repeatable_instance_id IS NULL;
  IF p_state = 'base' THEN
    RETURN;
  END IF;
  IF lower(v_show) IN ('true', 'false') THEN
    v_bool := CASE WHEN p_state = 'on' THEN v_show::boolean ELSE NOT v_show::boolean END;
  ELSE
    v_text := CASE WHEN p_state = 'on' THEN v_show ELSE 'qmdr-no-match' END;
  END IF;
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_boolean, value_text, value_jsonb)
  VALUES (v_report, v_parent, NULL, v_bool, v_text, '{}'::jsonb);
END
$state$;

-- Normalized rows written into one fixture report (ids, report id, timestamps and
-- the random axis suffix excluded).
CREATE FUNCTION pg_temp.qmdr_report_snapshot(p_report uuid) RETURNS jsonb LANGUAGE sql AS $snap$
  SELECT jsonb_build_object(
    'answers', (SELECT coalesce(jsonb_agg(x ORDER BY x::text), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('question_id', da.question_id, 'datapoint', q.vsme_datapoint_id,
                                  'value_text', da.value_text, 'value_numeric', da.value_numeric,
                                  'value_boolean', da.value_boolean, 'value_jsonb', da.value_jsonb,
                                  'instance_section', rri.section_code, 'instance_group', rri.group_code) AS x
        FROM public.disclosure_answer da
        JOIN public.disclosure_question q ON q.id = da.question_id
        LEFT JOIN public.report_repeatable_instance rri ON rri.id = da.repeatable_instance_id
        WHERE da.report_id = p_report) a),
    'instances', (SELECT coalesce(jsonb_agg(x ORDER BY x::text), '[]'::jsonb) FROM (
        SELECT jsonb_build_object('section', rri.section_code, 'group', rri.group_code, 'sort_order', rri.sort_order,
                                  'axis', regexp_replace(rri.axis_identifier, '[0-9a-fA-F-]{36}$', '<uuid>')) AS x
        FROM public.report_repeatable_instance rri WHERE rri.report_id = p_report) i));
$snap$;

-- ============================================================ 1. Catalog reference values (read-only, fail fast)
DO $qmdr_catalog$
DECLARE
  v_name text;
  v_col text;
  v_ref text;
  r record;
BEGIN
  IF (SELECT count(*) FROM pg_attribute a
      WHERE NOT a.attisdropped AND a.attnum > 0
        AND ((a.attrelid = 'public.question_group'::regclass AND a.attname IN ('id', 'code', 'section_code', 'framework', 'taxonomy_version', 'sort_order'))
          OR (a.attrelid = 'public.question_group_item'::regclass AND a.attname IN ('group_id', 'question_id', 'sort_order'))
          OR (a.attrelid = 'public.question_interaction_rule'::regclass AND a.attname IN ('rule_type', 'parent_question_id', 'child_question_id', 'config_jsonb')))) <> 13 THEN
    RAISE EXCEPTION 'dry-run setup: catalog columns used by the application are missing';
  END IF;

  FOREACH v_name IN ARRAY ARRAY['question_group', 'question_group_item', 'question_interaction_rule'] LOOP
    -- A plain column (no identity / generated) for the zero-row INSERT / UPDATE probes.
    SELECT a.attname INTO v_col FROM pg_attribute a
    WHERE a.attrelid = ('public.' || v_name)::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attidentity = '' AND a.attgenerated = ''
    ORDER BY a.attnum LIMIT 1;
    IF v_col IS NULL THEN
      RAISE EXCEPTION 'dry-run setup: no plain column on public.%', v_name;
    END IF;
    PERFORM pg_temp.qmdr_put('col.' || v_name, v_col);
    EXECUTE pg_temp.qmdr_fp_sql(v_name) INTO v_ref;
    PERFORM pg_temp.qmdr_put('ref.' || v_name, v_ref);
    RAISE NOTICE 'baseline public.%: % rows (reference count on inspection: %)', v_name, split_part(v_ref, ':', 1),
      CASE v_name WHEN 'question_group' THEN 13 WHEN 'question_group_item' THEN 74 ELSE 7 END;
  END LOOP;

  EXECUTE pg_temp.qmdr_client_sql() INTO v_ref;
  PERFORM pg_temp.qmdr_put('ref.client', v_ref);
  EXECUTE pg_temp.qmdr_site_sql() INTO v_ref;
  IF v_ref = '<none>' THEN
    RAISE EXCEPTION 'dry-run setup: no B1 site group (AddressOfSite) in question_group / question_group_item; site prefill cannot be exercised';
  END IF;
  PERFORM pg_temp.qmdr_put('ref.site_group', v_ref);

  -- One conditional_child rule whose child is an ordinary in-scope fact (same selection as the CTA v2 dry-run).
  SELECT ir.parent_question_id AS parent_id, ir.config_jsonb->>'show_when_parent_value' AS show_value INTO r
  FROM public.question_interaction_rule ir
  JOIN public.disclosure_question c ON c.id = ir.child_question_id
  JOIN public.disclosure_question p ON p.id = ir.parent_question_id
  LEFT JOIN public.vsme_datapoint dp ON dp.id = c.vsme_datapoint_id
  WHERE lower(coalesce(ir.rule_type, '')) = 'conditional_child'
    AND c.vsme_datapoint_id IS NOT NULL AND c.section_code LIKE 'B%' AND c.section_code NOT IN ('B4', 'B7', 'B8')
    AND coalesce(dp.kind, 'fact') = 'fact'
    AND coalesce(ir.config_jsonb->>'show_when_parent_value', '') <> ''
  ORDER BY c.section_code, c.code, c.id
  LIMIT 1;
  IF r.parent_id IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no conditional_child rule with an ordinary fact child';
  END IF;
  PERFORM pg_temp.qmdr_put('cond_parent', r.parent_id::text);
  PERFORM pg_temp.qmdr_put('cond_show', r.show_value);
END
$qmdr_catalog$;

-- ============================================================ 2. Fixtures (fresh UUIDs, rollback only)
DO $qmdr_fixtures$
DECLARE
  k text;
  v_company_cta uuid := gen_random_uuid();
  v_company_pre uuid := gen_random_uuid();
  v_company_post uuid := gen_random_uuid();
  v_company_other uuid := gen_random_uuid();
  v_report_cta uuid := gen_random_uuid();
  v_report_pre uuid := gen_random_uuid();
  v_report_post uuid := gen_random_uuid();
  v_report_other uuid := gen_random_uuid();
BEGIN
  FOREACH k IN ARRAY ARRAY['owner', 'admin', 'all_member', 'outsider'] LOOP
    PERFORM pg_temp.qmdr_put(k, gen_random_uuid()::text);
    INSERT INTO auth.users (id, email, aud, role)
    VALUES (pg_temp.qmdr_get(k)::uuid, 'qmdr-' || k || '-' || left(pg_temp.qmdr_get(k), 8) || '@example.invalid', 'authenticated', 'authenticated');
  END LOOP;

  -- company_pre and company_post carry identical profile values: prefill runs on
  -- company_pre before the change and on company_post after it.
  INSERT INTO public.company (id, name, country_code, address, city, postal_code) VALUES
    (v_company_cta, 'QMETA dry-run company', 'SK', NULL, NULL, NULL),
    (v_company_pre, 'QMETA dry-run prefill company', 'SK', 'Dry-run street 1', 'Bratislava', '81101'),
    (v_company_post, 'QMETA dry-run prefill company', 'SK', 'Dry-run street 1', 'Bratislava', '81101'),
    (v_company_other, 'QMETA dry-run other company', 'SK', NULL, NULL, NULL);
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode, framework) VALUES
    (v_report_cta, v_company_cta, 2099, 'core', 'VSME'),
    (v_report_pre, v_company_pre, 2099, 'core', 'VSME'),
    (v_report_post, v_company_post, 2099, 'core', 'VSME'),
    (v_report_other, v_company_other, 2099, 'core', 'VSME');
  IF EXISTS (SELECT 1 FROM public.report WHERE id IN (v_report_pre, v_report_post) AND coalesce(status, 'draft') = 'submitted') THEN
    RAISE EXCEPTION 'dry-run setup: fixture reports default to submitted; prefill would skip them';
  END IF;

  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES
    (v_company_cta, pg_temp.qmdr_get('owner')::uuid, 'owner', 'all'),
    (v_company_cta, pg_temp.qmdr_get('admin')::uuid, 'admin', 'all'),
    (v_company_cta, pg_temp.qmdr_get('all_member')::uuid, 'editor', 'all'),
    (v_company_pre, pg_temp.qmdr_get('owner')::uuid, 'owner', 'all'),
    (v_company_post, pg_temp.qmdr_get('owner')::uuid, 'owner', 'all'),
    (v_company_other, pg_temp.qmdr_get('outsider')::uuid, 'owner', 'all');

  PERFORM pg_temp.qmdr_put('company_pre', v_company_pre::text);
  PERFORM pg_temp.qmdr_put('company_post', v_company_post::text);
  PERFORM pg_temp.qmdr_put('report_cta', v_report_cta::text);
  PERFORM pg_temp.qmdr_put('report_pre', v_report_pre::text);
  PERFORM pg_temp.qmdr_put('report_post', v_report_post::text);
END
$qmdr_fixtures$;

-- ============================================================ 3. Pre-change capture (original state)
DO $qmdr_pre$
DECLARE
  v_name text;
  v_col text;
  v_owner text := pg_temp.qmdr_get('owner');
  v_cta text := pg_temp.qmdr_cta_sql(pg_temp.qmdr_get('report_cta'));
  v_answers text := format('SELECT count(*)::text FROM public.disclosure_answer WHERE report_id = %L::uuid', pg_temp.qmdr_get('report_cta'));
BEGIN
  FOREACH v_name IN ARRAY ARRAY['question_group', 'question_group_item', 'question_interaction_rule'] LOOP
    v_col := pg_temp.qmdr_get('col.' || v_name);
    -- Baseline exposure (non-destructive forms only; TRUNCATE / LOCK are not probed before the change).
    PERFORM pg_temp.qmdr_put('pre.anon.select.' || v_name, pg_temp.qmdr_probe('anon', NULL, pg_temp.qmdr_fp_sql(v_name)));
    PERFORM pg_temp.qmdr_put('pre.anon.insert.' || v_name, pg_temp.qmdr_probe('anon', NULL,
      format('INSERT INTO public.%1$I (%2$I) SELECT %2$I FROM public.%1$I WHERE false RETURNING 1', v_name, v_col)));
    PERFORM pg_temp.qmdr_put('pre.anon.update.' || v_name, pg_temp.qmdr_probe('anon', NULL,
      format('UPDATE public.%1$I SET %2$I = %2$I WHERE false RETURNING 1', v_name, v_col)));
    PERFORM pg_temp.qmdr_put('pre.anon.delete.' || v_name, pg_temp.qmdr_probe('anon', NULL,
      format('DELETE FROM public.%I WHERE false RETURNING 1', v_name)));
    PERFORM pg_temp.qmdr_put('pre.owner.select.' || v_name, pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_fp_sql(v_name)));
  END LOOP;

  PERFORM pg_temp.qmdr_put('pre.client', pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_client_sql()));
  PERFORM pg_temp.qmdr_put('pre.site_group', pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_site_sql()));

  PERFORM pg_temp.qmdr_cta_state('base');
  PERFORM pg_temp.qmdr_put('pre.cta.owner.base', pg_temp.qmdr_probe('authenticated', v_owner, v_cta));
  PERFORM pg_temp.qmdr_cta_state('off');
  PERFORM pg_temp.qmdr_put('pre.cta.owner.off', pg_temp.qmdr_probe('authenticated', v_owner, v_cta));
  PERFORM pg_temp.qmdr_cta_state('on');
  PERFORM pg_temp.qmdr_put('pre.cta.owner.on', pg_temp.qmdr_probe('authenticated', v_owner, v_cta));
  PERFORM pg_temp.qmdr_put('pre.cta.admin.on', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('admin'), v_cta));
  PERFORM pg_temp.qmdr_put('pre.cta.all_member.on', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('all_member'), v_cta));
  PERFORM pg_temp.qmdr_put('pre.cta.outsider.on', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('outsider'), v_cta));
  PERFORM pg_temp.qmdr_put('pre.cta.anon.on', pg_temp.qmdr_probe('anon', NULL, v_cta));
  PERFORM pg_temp.qmdr_put('pre.answers.owner', pg_temp.qmdr_probe('authenticated', v_owner, v_answers));
  PERFORM pg_temp.qmdr_put('pre.answers.outsider', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('outsider'), v_answers));

  PERFORM pg_temp.qmdr_put('pre.prefill', pg_temp.qmdr_probe('authenticated', v_owner,
    format('SELECT public.prefill_company_profile_into_open_reports(%L::uuid)::text', pg_temp.qmdr_get('company_pre'))));
  PERFORM pg_temp.qmdr_put('pre.prefill_rows', pg_temp.qmdr_report_snapshot(pg_temp.qmdr_get('report_pre')::uuid)::text);
END
$qmdr_pre$;

-- ============================================================ 4. MIGRATION (byte-identical body, without BEGIN / COMMIT)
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

-- ============================================================ 5. Post-change probes
DO $qmdr_post$
DECLARE
  v_name text;
  v_col text;
  v_who text;
  v_role text;
  v_sub text;
  v_owner text := pg_temp.qmdr_get('owner');
  v_cta text := pg_temp.qmdr_cta_sql(pg_temp.qmdr_get('report_cta'));
  v_answers text := format('SELECT count(*)::text FROM public.disclosure_answer WHERE report_id = %L::uuid', pg_temp.qmdr_get('report_cta'));
BEGIN
  IF current_setting('qmeta.applied', true) IS DISTINCT FROM 'S1.1B' THEN
    RAISE EXCEPTION 'migration body did not complete';
  END IF;

  FOREACH v_name IN ARRAY ARRAY['question_group', 'question_group_item', 'question_interaction_rule'] LOOP
    v_col := pg_temp.qmdr_get('col.' || v_name);
    FOREACH v_who IN ARRAY ARRAY['anon', 'owner', 'admin', 'service_role', 'postgres'] LOOP
      v_role := CASE WHEN v_who IN ('owner', 'admin') THEN 'authenticated' ELSE v_who END;
      v_sub := CASE WHEN v_who IN ('owner', 'admin') THEN pg_temp.qmdr_get(v_who) END;
      PERFORM pg_temp.qmdr_put(format('post.%s.select.%s', v_who, v_name), pg_temp.qmdr_probe(v_role, v_sub, pg_temp.qmdr_fp_sql(v_name)));
      PERFORM pg_temp.qmdr_put(format('post.%s.insert.%s', v_who, v_name), pg_temp.qmdr_probe(v_role, v_sub,
        format('INSERT INTO public.%1$I (%2$I) SELECT %2$I FROM public.%1$I WHERE false RETURNING 1', v_name, v_col)));
      PERFORM pg_temp.qmdr_put(format('post.%s.update.%s', v_who, v_name), pg_temp.qmdr_probe(v_role, v_sub,
        format('UPDATE public.%1$I SET %2$I = %2$I WHERE false RETURNING 1', v_name, v_col)));
      PERFORM pg_temp.qmdr_put(format('post.%s.delete.%s', v_who, v_name), pg_temp.qmdr_probe(v_role, v_sub,
        format('DELETE FROM public.%I WHERE false RETURNING 1', v_name)));
    END LOOP;
  END LOOP;

  PERFORM pg_temp.qmdr_put('post.client', pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_client_sql()));
  PERFORM pg_temp.qmdr_put('post.client.anon', pg_temp.qmdr_probe('anon', NULL, pg_temp.qmdr_client_sql()));
  PERFORM pg_temp.qmdr_put('post.site_group', pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_site_sql()));

  PERFORM pg_temp.qmdr_cta_state('base');
  PERFORM pg_temp.qmdr_put('post.cta.owner.base', pg_temp.qmdr_probe('authenticated', v_owner, v_cta));
  PERFORM pg_temp.qmdr_cta_state('off');
  PERFORM pg_temp.qmdr_put('post.cta.owner.off', pg_temp.qmdr_probe('authenticated', v_owner, v_cta));
  PERFORM pg_temp.qmdr_cta_state('on');
  PERFORM pg_temp.qmdr_put('post.cta.owner.on', pg_temp.qmdr_probe('authenticated', v_owner, v_cta));
  PERFORM pg_temp.qmdr_put('post.cta.admin.on', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('admin'), v_cta));
  PERFORM pg_temp.qmdr_put('post.cta.all_member.on', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('all_member'), v_cta));
  PERFORM pg_temp.qmdr_put('post.cta.outsider.on', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('outsider'), v_cta));
  PERFORM pg_temp.qmdr_put('post.cta.anon.on', pg_temp.qmdr_probe('anon', NULL, v_cta));
  PERFORM pg_temp.qmdr_put('post.answers.owner', pg_temp.qmdr_probe('authenticated', v_owner, v_answers));
  PERFORM pg_temp.qmdr_put('post.answers.outsider', pg_temp.qmdr_probe('authenticated', pg_temp.qmdr_get('outsider'), v_answers));

  PERFORM pg_temp.qmdr_put('post.prefill', pg_temp.qmdr_probe('authenticated', v_owner,
    format('SELECT public.prefill_company_profile_into_open_reports(%L::uuid)::text', pg_temp.qmdr_get('company_post'))));
  PERFORM pg_temp.qmdr_put('post.prefill_rows', pg_temp.qmdr_report_snapshot(pg_temp.qmdr_get('report_post')::uuid)::text);
END
$qmdr_post$;

-- ============================================================ 6. Negative controls (undone subtransaction)
-- With a catalog SELECT policy removed, the same regression checks must DIFFER from
-- the hardened results; otherwise they could not detect "RLS without policy".
DO $qmdr_controls$
DECLARE
  v_owner text := pg_temp.qmdr_get('owner');
  v_cta text := pg_temp.qmdr_cta_sql(pg_temp.qmdr_get('report_cta'));
  v_on text;
  v_off text;
  v_site text;
  v_client text;
BEGIN
  BEGIN
    DROP POLICY question_interaction_rule_select_authenticated ON public.question_interaction_rule;
    PERFORM pg_temp.qmdr_cta_state('on');
    v_on := pg_temp.qmdr_probe('authenticated', v_owner, v_cta);
    PERFORM pg_temp.qmdr_cta_state('off');
    v_off := pg_temp.qmdr_probe('authenticated', v_owner, v_cta);
    DROP POLICY question_group_select_authenticated ON public.question_group;
    v_site := pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_site_sql());
    v_client := pg_temp.qmdr_probe('authenticated', v_owner, pg_temp.qmdr_client_sql());
    RAISE EXCEPTION USING ERRCODE = 'QMU01', MESSAGE = 'qmdr: undo negative-control changes';
  EXCEPTION WHEN SQLSTATE 'QMU01' THEN
    NULL;
  END;
  IF (SELECT count(*) FROM pg_policy WHERE polname IN ('question_interaction_rule_select_authenticated', 'question_group_select_authenticated')) <> 2 THEN
    RAISE EXCEPTION 'negative control was not undone';
  END IF;
  PERFORM pg_temp.qmdr_put('ctl.cta.owner.on', v_on);
  PERFORM pg_temp.qmdr_put('ctl.cta.owner.off', v_off);
  PERFORM pg_temp.qmdr_put('ctl.site_group', v_site);
  PERFORM pg_temp.qmdr_put('ctl.client', v_client);
END
$qmdr_controls$;

-- ============================================================ 7. Prohibited-privilege probes (must be denied)
-- Last, so that an unexpected success could not influence earlier checks.
DO $qmdr_prohibited$
DECLARE
  v_name text;
  v_who text;
  v_role text;
  v_sub text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['question_group', 'question_group_item', 'question_interaction_rule'] LOOP
    FOREACH v_who IN ARRAY ARRAY['anon', 'owner', 'admin'] LOOP
      v_role := CASE WHEN v_who = 'anon' THEN 'anon' ELSE 'authenticated' END;
      v_sub := CASE WHEN v_who = 'anon' THEN NULL ELSE pg_temp.qmdr_get(v_who) END;
      -- LOCK beyond ACCESS SHARE requires UPDATE / DELETE / TRUNCATE / MAINTAIN.
      PERFORM pg_temp.qmdr_put(format('post.%s.lock.%s', v_who, v_name), pg_temp.qmdr_probe(v_role, v_sub,
        format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE NOWAIT', v_name), false));
      PERFORM pg_temp.qmdr_put(format('post.%s.truncate.%s', v_who, v_name), pg_temp.qmdr_probe(v_role, v_sub,
        format('TRUNCATE TABLE public.%I RESTRICT', v_name), false));
    END LOOP;
    PERFORM pg_temp.qmdr_put('post.service_role.lock.' || v_name, pg_temp.qmdr_probe('service_role', NULL,
      format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE NOWAIT', v_name), false));
  END LOOP;
END
$qmdr_prohibited$;

-- ============================================================ 8. Assertions (as postgres)
DO $qmdr_assert$
DECLARE
  v_name text;
  v_who text;
  v_op text;
  v_ref text;
  v text;
  st text;
  v_snap jsonb;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['question_group', 'question_group_item', 'question_interaction_rule'] LOOP
    v_ref := 'ok:' || pg_temp.qmdr_get('ref.' || v_name);

    -- Before: the probe observes the exposure (anon reads and writes allowed).
    IF pg_temp.qmdr_get('pre.anon.select.' || v_name) IS DISTINCT FROM v_ref THEN
      RAISE EXCEPTION '[pre anon select %] expected the baseline exposure %, got %', v_name, v_ref, pg_temp.qmdr_get('pre.anon.select.' || v_name);
    END IF;
    FOREACH v_op IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
      v := pg_temp.qmdr_get(format('pre.anon.%s.%s', v_op, v_name));
      IF v IS DISTINCT FROM 'ok:<null>' THEN
        RAISE EXCEPTION '[pre anon % %] expected the baseline exposure (allowed zero-row), got %', v_op, v_name, v;
      END IF;
    END LOOP;
    IF pg_temp.qmdr_get('pre.owner.select.' || v_name) IS DISTINCT FROM v_ref THEN
      RAISE EXCEPTION '[pre owner select %] %', v_name, pg_temp.qmdr_get('pre.owner.select.' || v_name);
    END IF;

    -- After: anon has nothing.
    FOREACH v_op IN ARRAY ARRAY['select', 'insert', 'update', 'delete', 'truncate', 'lock'] LOOP
      v := pg_temp.qmdr_get(format('post.anon.%s.%s', v_op, v_name));
      IF v NOT LIKE 'denied:%' THEN
        RAISE EXCEPTION '[post anon % %] expected 42501 denial, got %', v_op, v_name, v;
      END IF;
    END LOOP;

    -- After: company owner / admin read the complete shared catalog, nothing else.
    FOREACH v_who IN ARRAY ARRAY['owner', 'admin'] LOOP
      IF pg_temp.qmdr_get(format('post.%s.select.%s', v_who, v_name)) IS DISTINCT FROM v_ref THEN
        RAISE EXCEPTION '[post % select %] expected the complete catalog %, got %', v_who, v_name, v_ref, pg_temp.qmdr_get(format('post.%s.select.%s', v_who, v_name));
      END IF;
      FOREACH v_op IN ARRAY ARRAY['insert', 'update', 'delete', 'truncate', 'lock'] LOOP
        v := pg_temp.qmdr_get(format('post.%s.%s.%s', v_who, v_op, v_name));
        IF v NOT LIKE 'denied:%' THEN
          RAISE EXCEPTION '[post % % %] expected 42501 denial, got %', v_who, v_op, v_name, v;
        END IF;
      END LOOP;
    END LOOP;

    -- After: trusted roles keep full access.
    FOREACH v_who IN ARRAY ARRAY['service_role', 'postgres'] LOOP
      IF pg_temp.qmdr_get(format('post.%s.select.%s', v_who, v_name)) IS DISTINCT FROM v_ref THEN
        RAISE EXCEPTION '[post % select %] expected %, got %', v_who, v_name, v_ref, pg_temp.qmdr_get(format('post.%s.select.%s', v_who, v_name));
      END IF;
      FOREACH v_op IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
        v := pg_temp.qmdr_get(format('post.%s.%s.%s', v_who, v_op, v_name));
        IF v IS DISTINCT FROM 'ok:<null>' THEN
          RAISE EXCEPTION '[post % % %] expected allowed (zero-row), got %', v_who, v_op, v_name, v;
        END IF;
      END LOOP;
    END LOOP;
    IF pg_temp.qmdr_get('post.service_role.lock.' || v_name) IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION '[post service_role lock %] %', v_name, pg_temp.qmdr_get('post.service_role.lock.' || v_name);
    END IF;
  END LOOP;

  -- Questionnaire metadata loading (client queries) and B1 site-group resolution.
  v_ref := 'ok:' || pg_temp.qmdr_get('ref.client');
  IF pg_temp.qmdr_get('pre.client') IS DISTINCT FROM v_ref OR pg_temp.qmdr_get('post.client') IS DISTINCT FROM v_ref THEN
    RAISE EXCEPTION '[client load] reference %, before %, after %', v_ref, pg_temp.qmdr_get('pre.client'), pg_temp.qmdr_get('post.client');
  END IF;
  IF pg_temp.qmdr_get('post.client.anon') NOT LIKE 'denied:%' THEN
    RAISE EXCEPTION '[client load anon] expected 42501 denial, got %', pg_temp.qmdr_get('post.client.anon');
  END IF;
  v_ref := 'ok:' || pg_temp.qmdr_get('ref.site_group');
  IF pg_temp.qmdr_get('pre.site_group') IS DISTINCT FROM v_ref OR pg_temp.qmdr_get('post.site_group') IS DISTINCT FROM v_ref THEN
    RAISE EXCEPTION '[site group] reference %, before %, after %', v_ref, pg_temp.qmdr_get('pre.site_group'), pg_temp.qmdr_get('post.site_group');
  END IF;

  -- CTA v2: identical semantic results before / after.
  FOREACH st IN ARRAY ARRAY['owner.base', 'owner.off', 'owner.on', 'admin.on', 'all_member.on'] LOOP
    IF pg_temp.qmdr_cta('pre.cta.' || st) IS DISTINCT FROM pg_temp.qmdr_cta('post.cta.' || st) THEN
      RAISE EXCEPTION '[cta %] changed: before %, after %', st, pg_temp.qmdr_get('pre.cta.' || st), pg_temp.qmdr_get('post.cta.' || st);
    END IF;
    IF pg_temp.qmdr_get('pre.cta.' || st) IS DISTINCT FROM pg_temp.qmdr_get('post.cta.' || st) THEN
      RAISE NOTICE '[cta %] equal after removing last_updated_at only', st;
    END IF;
  END LOOP;
  IF pg_temp.qmdr_cta('pre.cta.owner.on') IS NOT DISTINCT FROM pg_temp.qmdr_cta('pre.cta.owner.off') THEN
    RAISE EXCEPTION '[cta activation] conditional parent on / off gives the same result; the conditional_child fixture is ineffective';
  END IF;
  FOREACH st IN ARRAY ARRAY['pre', 'post'] LOOP
    IF pg_temp.qmdr_get(st || '.cta.outsider.on') IS DISTINCT FROM 'denied:permission denied' THEN
      RAISE EXCEPTION '[cta outsider %] expected 42501 permission denied, got %', st, pg_temp.qmdr_get(st || '.cta.outsider.on');
    END IF;
    IF pg_temp.qmdr_get(st || '.cta.anon.on') NOT LIKE 'denied:%' THEN
      RAISE EXCEPTION '[cta anon %] expected 42501, got %', st, pg_temp.qmdr_get(st || '.cta.anon.on');
    END IF;
    IF pg_temp.qmdr_get(st || '.answers.outsider') IS DISTINCT FROM 'ok:0' THEN
      RAISE EXCEPTION '[tenant %] outsider sees answers of another company: %', st, pg_temp.qmdr_get(st || '.answers.outsider');
    END IF;
  END LOOP;
  IF pg_temp.qmdr_get('pre.answers.owner') IS DISTINCT FROM pg_temp.qmdr_get('post.answers.owner')
     OR pg_temp.qmdr_get('pre.answers.owner') IN ('ok:0', 'ok:<null>') OR pg_temp.qmdr_get('pre.answers.owner') NOT LIKE 'ok:%' THEN
    RAISE EXCEPTION '[tenant owner] before %, after %', pg_temp.qmdr_get('pre.answers.owner'), pg_temp.qmdr_get('post.answers.owner');
  END IF;

  -- Company-profile prefill: same return value and same normalized rows; a B1 site instance was created.
  v := pg_temp.qmdr_get('pre.prefill');
  IF v IS DISTINCT FROM pg_temp.qmdr_get('post.prefill')
     OR pg_temp.qmdr_get('pre.prefill_rows')::jsonb IS DISTINCT FROM pg_temp.qmdr_get('post.prefill_rows')::jsonb THEN
    RAISE EXCEPTION '[prefill] changed by the migration: return before %, after %; rows before %, after %',
      v, pg_temp.qmdr_get('post.prefill'), pg_temp.qmdr_get('pre.prefill_rows'), pg_temp.qmdr_get('post.prefill_rows');
  END IF;
  IF v NOT LIKE 'ok:%' THEN
    IF current_setting('qmdr.accept_preexisting_prefill_error') IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION '[prefill] PRE-EXISTING failure, identical before and after the migration (not caused by S1.1B): %', v;
    END IF;
    RAISE NOTICE '[prefill] accepted pre-existing failure, identical before and after (prefill NOT exercised): %', v;
  ELSE
    v_snap := pg_temp.qmdr_get('post.prefill_rows')::jsonb;
    IF v IN ('ok:0', 'ok:<null>')
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_snap->'instances') i
                      WHERE i->>'section' = 'B1' AND i->>'group' = pg_temp.qmdr_get('ref.site_group'))
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_snap->'answers') a
                      WHERE a->>'datapoint' = 'AddressOfSite' AND a->>'instance_group' = pg_temp.qmdr_get('ref.site_group')
                        AND a->>'value_text' = 'Dry-run street 1') THEN
      RAISE EXCEPTION '[prefill] fixture ineffective: return %, no B1 site instance / AddressOfSite answer in group %: %', v, pg_temp.qmdr_get('ref.site_group'), v_snap;
    END IF;
  END IF;

  -- Negative controls: without the policy the checks above would have failed.
  IF pg_temp.qmdr_get('ctl.cta.owner.on') IS NOT DISTINCT FROM pg_temp.qmdr_get('post.cta.owner.on')
     AND pg_temp.qmdr_get('ctl.cta.owner.off') IS NOT DISTINCT FROM pg_temp.qmdr_get('post.cta.owner.off') THEN
    RAISE EXCEPTION '[control cta] hiding question_interaction_rule did not change CTA results; the CTA regression check is not sensitive';
  END IF;
  IF pg_temp.qmdr_get('ctl.site_group') IS NOT DISTINCT FROM pg_temp.qmdr_get('post.site_group') THEN
    RAISE EXCEPTION '[control site group] hiding question_group did not change site-group resolution';
  END IF;
  IF pg_temp.qmdr_get('ctl.client') IS NOT DISTINCT FROM pg_temp.qmdr_get('post.client') THEN
    RAISE EXCEPTION '[control client load] hiding question_group did not change the client catalog load';
  END IF;

  RAISE NOTICE 'QMETA S1.1B dry-run: all assertions passed; rolling back.';
END
$qmdr_assert$;

ROLLBACK;

-- Reached only if every statement above succeeded (an error stops the script before this line).
SELECT 'PASSED: S1.1B dry-run, all security and regression assertions held; everything rolled back (no COMMIT in this file).' AS dry_run_result;
