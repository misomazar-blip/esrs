-- harden_company_membership_access_dryrun.sql  (S2.0A.3) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the migration body (embedded byte-identical between the CMH MIGRATION BODY markers; see
-- harden_company_membership_access.sql for the check command) inside ONE transaction, runs the
-- security, legitimate-operation, multi-company and regression matrix with simulated identities, and
-- ends with ROLLBACK. There is no COMMIT anywhere in this file.
--
-- Run as postgres in the Supabase SQL Editor as ONE script. Success: the final result is a single row
-- 'PASSED ...'. Any failed assertion raises an error naming it (e.g. '[post.admin.promote_self] expected
-- rls, got ok:rows=1') and aborts the transaction; nothing persists. If the editor then reports an
-- aborted transaction on its connection, run: ROLLBACK;
-- Run it only while the discovery script reports BASELINE. On an already hardened database the first
-- control fails by design ('[pre.control.outsider_self_enroll_owner] expected changed, got denied ...').
--
-- Identities: every probe runs under SET LOCAL ROLE anon / authenticated / service_role with
-- request.jwt.claims (and request.jwt.claim.sub); current_user and auth.uid() are asserted before each
-- statement, and the role is reset and asserted afterwards. postgres is only used to build fixtures and
-- to read ground truth.
-- Outcome classes (asserted exactly, never "any error"):
--   changed   statement succeeded and affected exactly one row
--   filtered  statement succeeded and affected zero rows (RLS USING hid the row)
--   rls       SQLSTATE 42501 'new row violates row-level security policy ...' (WITH CHECK refused)
--   priv      SQLSTATE 42501 'permission denied ...' (table / column / function privilege missing)
--   authz     SQLSTATE 42501 'not authorized to list members of this company' (e-mail RPC caller check)
--   denied    any SQLSTATE 42501 (only used for the CTA v2 outsider regression probe)
-- After every batch of refused operations the fixture memberships and topic permissions are
-- re-fingerprinted as postgres and must be unchanged; individual rows are re-read where relevant.
-- Fixtures (auth users with @example.invalid addresses, companies, reports, memberships, topic
-- permissions) use fresh UUIDs. No existing user, company, membership or report is modified or used as an
-- actor; real data is fingerprinted at the start and compared at the end. No e-mail is sent: "new user"
-- invitations are simulated by inserting the auth user directly (what the server route obtains from
-- auth.admin.inviteUserByEmail) before the membership insert.
--
-- LOCKING: from the migration body until ROLLBACK this transaction holds ACCESS EXCLUSIVE on
-- public.company_member. Every membership-based RLS check of the live application waits until the
-- run ends (a few seconds). Run at a quiet time. statement_timeout 120s.
--
-- Coverage (see the S2.0A.3 report for the full matrix):
--   controls    before the change: outsider self-enrollment as owner, self-enrollment with explicitly
--               supplied id / created_at, admin self-promotion, admin demotion of an owner, membership
--               identity rewrite and anonymous / outsider e-mail listing
--               SUCCEED, and an owner adding another user is REFUSED -- proving the probes observe both
--               outcomes (each control is undone immediately).
--   security    anon on both tables and the RPC; outsider / editor / viewer / admin / owner insert, update,
--               delete, role assignment, owner protection, identity and provenance columns, cross-company
--               operations, TRUNCATE, topic-permission create / update / delete / reassignment, e-mail RPC
--               for outsider, unknown company, NULL company, missing identity, service_role and postgres;
--               explicitly supplied id / created_at on INSERT (owner and admin) and forged invited_by.
--   legitimate  create_company (new user, viewer of another company, existing owner), owner adds
--               owner / admin / editor / viewer (incl. the route's INSERT ... RETURNING of the full row, with
--               database-generated id and created_at), admin adds admin /
--               editor / viewer, existing and new auth users, owner promotes to owner, owner / admin update
--               role and access_type, admin self-demotion, owner / admin delete non-owners, topic
--               permission insert / PostgREST upsert / update / read / delete, member listing with e-mails.
--   isolation   a user who is admin in company B and viewer in company A: authority does not cross
--               companies; removing the A membership cascades only its own topic rows and leaves the B
--               membership, B topic rows, both companies and their reports intact.
--   regression  before vs after (same transaction and fixtures): e-mail RPC result for owner and viewer
--               (exact JSON text), company switching / membership discovery, same-company member and
--               topic-permission visibility, report visibility, CTA v2 result (owner, editor; outsider
--               refused). The migration body itself re-verifies every other relation, policy, function
--               definition and ACL, default privileges and schema ACLs (structural).

BEGIN;
SET LOCAL statement_timeout = '120s';

DO $cmhdr_guard$
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'dry-run must run as postgres (current_user = %)', current_user;
  END IF;
END
$cmhdr_guard$;

-- ============================================================ 0. Helpers (pg_temp, rollback-only)
-- Runs p_sql as p_role (JWT claims for p_sub) and classifies the outcome:
--   'ok:rows=<n>' (dml) / 'ok:<first value>' (query)   executed
--   'denied:42501:<message>'                          insufficient_privilege (RLS WITH CHECK, privilege, RPC check)
--   'error:<state>:<message>'                         any other error (never expected; assertions reject it)
-- p_undo: the statement's effects are rolled back immediately (subtransaction), the outcome is kept.
CREATE FUNCTION pg_temp.cmhdr_probe(p_role text, p_sub text, p_sql text, p_mode text DEFAULT 'dml', p_undo boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql AS $probe$
DECLARE
  v_val text;
  v_rows bigint;
  v_out text;
BEGIN
  IF p_role NOT IN ('anon', 'authenticated', 'service_role', 'postgres') THEN
    RAISE EXCEPTION 'unknown probe role %', p_role;
  END IF;
  IF p_role = 'authenticated' THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', nullif(p_sub, ''), 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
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
  IF p_role = 'authenticated' AND auth.uid() IS DISTINCT FROM nullif(p_sub, '')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %, expected %', auth.uid(), p_sub;
  ELSIF p_role <> 'authenticated' AND auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = % for %', auth.uid(), p_role;
  END IF;
  BEGIN
    BEGIN
      IF p_mode = 'query' THEN
        EXECUTE p_sql INTO v_val;
        v_out := 'ok:' || coalesce(v_val, '<null>');
      ELSE
        EXECUTE p_sql;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_out := 'ok:rows=' || v_rows;
      END IF;
      IF p_undo THEN
        RAISE EXCEPTION 'cmhdr undo' USING ERRCODE = 'CMHUN';
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'CMHUN' THEN NULL;  -- effects undone, outcome kept
    END;
  EXCEPTION
    WHEN insufficient_privilege THEN v_out := 'denied:' || SQLSTATE || ':' || SQLERRM;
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

CREATE FUNCTION pg_temp.cmhdr_expect(p_label text, p_actual text, p_expected text) RETURNS void LANGUAGE plpgsql AS $expect$
DECLARE
  v_ok boolean;
BEGIN
  v_ok := CASE p_expected
    WHEN 'changed'  THEN p_actual = 'ok:rows=1'
    WHEN 'filtered' THEN p_actual = 'ok:rows=0'
    WHEN 'rls'      THEN p_actual LIKE 'denied:42501:new row violates row-level security policy%'
    WHEN 'priv'     THEN p_actual LIKE 'denied:42501:permission denied%'
    WHEN 'authz'    THEN p_actual = 'denied:42501:not authorized to list members of this company'
    WHEN 'ok'       THEN p_actual LIKE 'ok:%' AND p_actual <> 'ok:<null>'
    WHEN 'denied'   THEN p_actual LIKE 'denied:42501:%'
    ELSE p_actual = p_expected END;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION '[%] expected %, got %', p_label, p_expected, p_actual;
  END IF;
  PERFORM set_config('cmhdr.n', (coalesce(nullif(current_setting('cmhdr.n', true), ''), '0')::int + 1)::text, true);
END
$expect$;

CREATE FUNCTION pg_temp.cmhdr_put(p_key text, p_val text) RETURNS void LANGUAGE plpgsql AS $put$
BEGIN
  PERFORM set_config('cmhdr.' || p_key, coalesce(p_val, '<null>'), true);
END
$put$;

CREATE FUNCTION pg_temp.cmhdr_get(p_key text) RETURNS text LANGUAGE plpgsql AS $get$
DECLARE
  v text := current_setting('cmhdr.' || p_key, true);
BEGIN
  IF v IS NULL OR v = '' THEN
    RAISE EXCEPTION '[%] no value recorded', p_key;
  END IF;
  RETURN v;
END
$get$;

CREATE FUNCTION pg_temp.cmhdr_u(p_key text) RETURNS uuid LANGUAGE sql AS $u$
  SELECT pg_temp.cmhdr_get('u.' || p_key)::uuid;
$u$;

CREATE FUNCTION pg_temp.cmhdr_c(p_key text) RETURNS uuid LANGUAGE sql AS $c$
  SELECT pg_temp.cmhdr_get('c.' || p_key)::uuid;
$c$;

CREATE FUNCTION pg_temp.cmhdr_t(p_key text) RETURNS uuid LANGUAGE sql AS $t$
  SELECT pg_temp.cmhdr_get('t.' || p_key)::uuid;
$t$;

-- Membership id (ground truth, as postgres); NULL if none.
CREATE FUNCTION pg_temp.cmhdr_m(p_company text, p_user text) RETURNS uuid LANGUAGE sql AS $m$
  SELECT m.id FROM public.company_member m WHERE m.company_id = pg_temp.cmhdr_c(p_company) AND m.user_id = pg_temp.cmhdr_u(p_user);
$m$;

-- Ground-truth membership state 'role/access_type' or '<none>'.
CREATE FUNCTION pg_temp.cmhdr_state(p_company text, p_user text) RETURNS text LANGUAGE sql AS $st$
  SELECT coalesce((SELECT m.role || '/' || m.access_type FROM public.company_member m
                   WHERE m.company_id = pg_temp.cmhdr_c(p_company) AND m.user_id = pg_temp.cmhdr_u(p_user)), '<none>');
$st$;

-- Ground-truth topic permission 'can_view/can_edit' or '<none>'.
CREATE FUNCTION pg_temp.cmhdr_ta_state(p_company text, p_user text, p_topic text) RETURNS text LANGUAGE sql AS $tst$
  SELECT coalesce((SELECT t.can_view || '/' || t.can_edit FROM public.company_member_topic_access t
                   WHERE t.company_member_id = pg_temp.cmhdr_m(p_company, p_user) AND t.topic_id = pg_temp.cmhdr_t(p_topic)), '<none>');
$tst$;

CREATE FUNCTION pg_temp.cmhdr_assert_eq(p_label text, p_actual text, p_expected text) RETURNS void LANGUAGE plpgsql AS $eq$
BEGIN
  IF p_actual IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION '[%] expected %, got %', p_label, p_expected, p_actual;
  END IF;
  PERFORM set_config('cmhdr.n', (coalesce(nullif(current_setting('cmhdr.n', true), ''), '0')::int + 1)::text, true);
END
$eq$;

-- Fixture companies as uuid[] (companies created by this run).
CREATE FUNCTION pg_temp.cmhdr_fx() RETURNS uuid[] LANGUAGE sql AS $fx$
  SELECT coalesce(string_to_array(nullif(current_setting('cmhdr.fixture_companies', true), ''), ',')::uuid[], '{}'::uuid[]);
$fx$;

CREATE FUNCTION pg_temp.cmhdr_add_fx(p_key text, p_company uuid) RETURNS void LANGUAGE plpgsql AS $afx$
BEGIN
  PERFORM pg_temp.cmhdr_put('c.' || p_key, p_company::text);
  PERFORM set_config('cmhdr.fixture_companies',
    concat_ws(',', nullif(current_setting('cmhdr.fixture_companies', true), ''), p_company::text), true);
END
$afx$;

-- Fingerprint of all fixture memberships and topic permissions (as postgres).
CREATE FUNCTION pg_temp.cmhdr_fp() RETURNS text LANGUAGE sql AS $fp$
  SELECT md5(coalesce((SELECT string_agg(to_jsonb(m)::text, E'\n' ORDER BY to_jsonb(m)::text COLLATE "C")
                       FROM public.company_member m WHERE m.company_id = ANY (pg_temp.cmhdr_fx())), '')
          || '|' ||
          coalesce((SELECT string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C")
                    FROM public.company_member_topic_access t
                    JOIN public.company_member m ON m.id = t.company_member_id
                    WHERE m.company_id = ANY (pg_temp.cmhdr_fx())), ''));
$fp$;

-- Fingerprint of all real (non-fixture) tenant data touched by this area (as postgres).
CREATE FUNCTION pg_temp.cmhdr_real_fp() RETURNS text LANGUAGE sql AS $rfp$
  SELECT concat_ws(';',
    (SELECT 'company:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
       FROM public.company t WHERE NOT (t.id = ANY (pg_temp.cmhdr_fx()))),
    (SELECT 'report:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
       FROM public.report t WHERE NOT (t.company_id = ANY (pg_temp.cmhdr_fx()))),
    (SELECT 'disclosure_answer:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
       FROM public.disclosure_answer t),
    (SELECT 'company_member:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
       FROM public.company_member t WHERE NOT (t.company_id = ANY (pg_temp.cmhdr_fx()))),
    (SELECT 'company_member_topic_access:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
       FROM public.company_member_topic_access t
       WHERE t.company_member_id IN (SELECT m.id FROM public.company_member m WHERE NOT (m.company_id = ANY (pg_temp.cmhdr_fx())))));
$rfp$;

-- SQL builders (ids resolved as postgres before the probe switches identity).
CREATE FUNCTION pg_temp.cmhdr_ins(p_company text, p_user text, p_role text, p_access text, p_inviter text) RETURNS text LANGUAGE sql AS $ins$
  SELECT format('INSERT INTO public.company_member (company_id, user_id, role, access_type, invited_by, invited_at) VALUES (%L::uuid, %L::uuid, %L, %L, %L::uuid, now())',
                pg_temp.cmhdr_c(p_company), pg_temp.cmhdr_u(p_user), p_role, p_access,
                CASE WHEN p_inviter IS NULL THEN NULL ELSE pg_temp.cmhdr_u(p_inviter) END);
$ins$;

CREATE FUNCTION pg_temp.cmhdr_upd(p_company text, p_user text, p_set text) RETURNS text LANGUAGE plpgsql AS $upd$
DECLARE
  v_id uuid := pg_temp.cmhdr_m(p_company, p_user);
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'fixture membership %/% missing', p_company, p_user; END IF;
  RETURN format('UPDATE public.company_member SET %s WHERE id = %L::uuid', p_set, v_id);
END
$upd$;

CREATE FUNCTION pg_temp.cmhdr_del(p_company text, p_user text) RETURNS text LANGUAGE plpgsql AS $del$
DECLARE
  v_id uuid := pg_temp.cmhdr_m(p_company, p_user);
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'fixture membership %/% missing', p_company, p_user; END IF;
  RETURN format('DELETE FROM public.company_member WHERE id = %L::uuid', v_id);
END
$del$;

CREATE FUNCTION pg_temp.cmhdr_ta_ins(p_company text, p_user text, p_topic text, p_view boolean, p_edit boolean) RETURNS text LANGUAGE sql AS $tai$
  SELECT format('INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (%L::uuid, %L::uuid, %L, %L)',
                pg_temp.cmhdr_m(p_company, p_user), pg_temp.cmhdr_t(p_topic), p_view, p_edit);
$tai$;

-- The statement PostgREST issues for supabase-js .upsert(..., { onConflict: 'company_member_id,topic_id' }).
CREATE FUNCTION pg_temp.cmhdr_ta_upsert(p_company text, p_user text, p_topic text, p_view boolean, p_edit boolean) RETURNS text LANGUAGE sql AS $tau$
  SELECT format('INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (%L::uuid, %L::uuid, %L, %L) '
                || 'ON CONFLICT (company_member_id, topic_id) DO UPDATE SET company_member_id = EXCLUDED.company_member_id, '
                || 'topic_id = EXCLUDED.topic_id, can_view = EXCLUDED.can_view, can_edit = EXCLUDED.can_edit',
                pg_temp.cmhdr_m(p_company, p_user), pg_temp.cmhdr_t(p_topic), p_view, p_edit);
$tau$;

CREATE FUNCTION pg_temp.cmhdr_ta_upd(p_company text, p_user text, p_topic text, p_set text) RETURNS text LANGUAGE plpgsql AS $tad$
DECLARE
  v_id uuid := pg_temp.cmhdr_m(p_company, p_user);
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'fixture membership %/% missing', p_company, p_user; END IF;
  RETURN format('UPDATE public.company_member_topic_access SET %s WHERE company_member_id = %L::uuid AND topic_id = %L::uuid',
                p_set, v_id, pg_temp.cmhdr_t(p_topic));
END
$tad$;

CREATE FUNCTION pg_temp.cmhdr_ta_del(p_company text, p_user text, p_topic text) RETURNS text LANGUAGE plpgsql AS $tdl$
DECLARE
  v_id uuid := pg_temp.cmhdr_m(p_company, p_user);
BEGIN
  IF v_id IS NULL THEN RAISE EXCEPTION 'fixture membership %/% missing', p_company, p_user; END IF;
  RETURN format('DELETE FROM public.company_member_topic_access WHERE company_member_id = %L::uuid AND topic_id = %L::uuid',
                v_id, pg_temp.cmhdr_t(p_topic));
END
$tdl$;

CREATE FUNCTION pg_temp.cmhdr_email_sql(p_company uuid) RETURNS text LANGUAGE sql AS $em$
  SELECT format('SELECT public.get_company_members_with_emails(%L::uuid)::text', p_company);
$em$;

-- Membership discovery as issued by the dashboard / company switcher (own memberships).
CREATE FUNCTION pg_temp.cmhdr_discovery_sql() RETURNS text LANGUAGE sql AS $disc$
  SELECT $q$SELECT coalesce(string_agg(m.company_id::text || ':' || m.role, ',' ORDER BY m.company_id::text COLLATE "C"), '<none>')
            FROM public.company_member m WHERE m.user_id = auth.uid()$q$;
$disc$;

CREATE FUNCTION pg_temp.cmhdr_cta_sql(p_report uuid) RETURNS text LANGUAGE sql AS $cta$
  SELECT format('SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(%L::uuid) c', p_report);
$cta$;

-- CTA result without sections[].last_updated_at; errors are returned unchanged.
CREATE FUNCTION pg_temp.cmhdr_cta_norm(p_raw text) RETURNS text LANGUAGE plpgsql AS $ctn$
DECLARE
  v jsonb;
BEGIN
  IF left(p_raw, 3) <> 'ok:' OR p_raw = 'ok:<null>' THEN
    RETURN p_raw;
  END IF;
  v := substr(p_raw, 4)::jsonb;
  IF jsonb_typeof(v->'sections') = 'array' THEN
    v := jsonb_set(v, '{sections}', coalesce(
      (SELECT jsonb_agg(CASE WHEN jsonb_typeof(e.s) = 'object' THEN e.s - 'last_updated_at' ELSE e.s END ORDER BY e.ord)
       FROM jsonb_array_elements(v->'sections') WITH ORDINALITY e(s, ord)), '[]'::jsonb));
  END IF;
  RETURN 'ok:' || v::text;
END
$ctn$;

CREATE FUNCTION pg_temp.cmhdr_try(p_label text, p_role text, p_actor text, p_sql text, p_expected text, p_mode text DEFAULT 'dml')
RETURNS text LANGUAGE plpgsql AS $try$
DECLARE
  v text;
BEGIN
  v := pg_temp.cmhdr_probe(p_role, CASE WHEN p_actor IS NULL THEN NULL ELSE pg_temp.cmhdr_u(p_actor)::text END, p_sql, p_mode, false);
  PERFORM pg_temp.cmhdr_expect(p_label, v, p_expected);
  RETURN v;
END
$try$;

-- ============================================================ 1. Real-data fingerprint (before any fixture)
SELECT pg_temp.cmhdr_put('real_fp.start', pg_temp.cmhdr_real_fp());

-- ============================================================ 2. Fixtures (fresh UUIDs)
DO $cmhdr_fixtures$
DECLARE
  k text;
  v_a uuid := gen_random_uuid();
  v_b uuid := gen_random_uuid();
  v_ra uuid := gen_random_uuid();
  v_rb uuid := gen_random_uuid();
  v_t1 uuid;
  v_t2 uuid;
BEGIN
  SELECT id INTO v_t1 FROM public.topic ORDER BY code COLLATE "C", id LIMIT 1;
  SELECT id INTO v_t2 FROM public.topic ORDER BY code COLLATE "C", id OFFSET 1 LIMIT 1;
  IF v_t1 IS NULL OR v_t2 IS NULL THEN
    RAISE EXCEPTION 'fixture setup: at least two public.topic rows are required';
  END IF;
  PERFORM pg_temp.cmhdr_put('t.t1', v_t1::text);
  PERFORM pg_temp.cmhdr_put('t.t2', v_t2::text);

  FOREACH k IN ARRAY ARRAY['owner_a', 'co_owner_a', 'admin_a', 'admin2_a', 'editor_a', 'viewer_a', 'multi', 'owner_b', 'outsider',
                           'new_creator', 'inv1', 'inv2', 'inv3', 'inv4', 'inv5', 'inv6', 'inv7', 'inv8'] LOOP
    PERFORM pg_temp.cmhdr_put('u.' || k, gen_random_uuid()::text);
    INSERT INTO auth.users (id, email, aud, role)
    VALUES (pg_temp.cmhdr_u(k), 'cmhdr-' || k || '-' || left(pg_temp.cmhdr_u(k)::text, 8) || '@example.invalid', 'authenticated', 'authenticated');
  END LOOP;

  INSERT INTO public.company (id, name, country_code) VALUES
    (v_a, 'CMH dry-run company A', 'SK'),
    (v_b, 'CMH dry-run company B', 'SK');
  PERFORM pg_temp.cmhdr_add_fx('a', v_a);
  PERFORM pg_temp.cmhdr_add_fx('b', v_b);
  INSERT INTO public.report (id, company_id, reporting_year, framework, vsme_mode) VALUES (v_ra, v_a, 2099, 'VSME', 'core'), (v_rb, v_b, 2099, 'VSME', 'core');
  PERFORM pg_temp.cmhdr_put('r.a', v_ra::text);
  PERFORM pg_temp.cmhdr_put('r.b', v_rb::text);

  -- Distinct created_at values make the e-mail RPC ordering observable.
  INSERT INTO public.company_member (company_id, user_id, role, access_type, invited_by, created_at) VALUES
    (v_a, pg_temp.cmhdr_u('owner_a'),    'owner',  'all',      NULL,                        localtimestamp - interval '60 minutes'),
    (v_a, pg_temp.cmhdr_u('co_owner_a'), 'owner',  'all',      pg_temp.cmhdr_u('owner_a'),  localtimestamp - interval '55 minutes'),
    (v_a, pg_temp.cmhdr_u('admin_a'),    'admin',  'all',      pg_temp.cmhdr_u('owner_a'),  localtimestamp - interval '50 minutes'),
    (v_a, pg_temp.cmhdr_u('admin2_a'),   'admin',  'all',      pg_temp.cmhdr_u('owner_a'),  localtimestamp - interval '45 minutes'),
    (v_a, pg_temp.cmhdr_u('editor_a'),   'editor', 'selected', pg_temp.cmhdr_u('owner_a'),  localtimestamp - interval '40 minutes'),
    (v_a, pg_temp.cmhdr_u('viewer_a'),   'viewer', 'all',      pg_temp.cmhdr_u('owner_a'),  localtimestamp - interval '35 minutes'),
    (v_a, pg_temp.cmhdr_u('multi'),      'viewer', 'selected', pg_temp.cmhdr_u('owner_a'),  localtimestamp - interval '30 minutes'),
    (v_b, pg_temp.cmhdr_u('owner_b'),    'owner',  'all',      NULL,                        localtimestamp - interval '60 minutes'),
    (v_b, pg_temp.cmhdr_u('multi'),      'admin',  'all',      pg_temp.cmhdr_u('owner_b'),  localtimestamp - interval '50 minutes');

  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES
    (pg_temp.cmhdr_m('a', 'editor_a'), v_t1, true, true),
    (pg_temp.cmhdr_m('a', 'multi'),    v_t1, true, false),
    (pg_temp.cmhdr_m('b', 'multi'),    v_t2, true, true);
END
$cmhdr_fixtures$;

-- ============================================================ 3. Before the change: controls and regression capture
DO $cmhdr_pre$
DECLARE
  v_fp text := pg_temp.cmhdr_fp();
  v_a uuid := pg_temp.cmhdr_c('a');
BEGIN
  -- Controls: the vulnerabilities are observable (each undone immediately) ...
  PERFORM pg_temp.cmhdr_expect('pre.control.outsider_self_enroll_owner',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text, pg_temp.cmhdr_ins('a', 'outsider', 'owner', 'all', 'outsider'), 'dml', true), 'changed');
  PERFORM pg_temp.cmhdr_expect('pre.control.explicit_metadata_insert',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
      format('INSERT INTO public.company_member (id, company_id, user_id, role, access_type, invited_by, invited_at, created_at) '
             || 'VALUES (gen_random_uuid(), %L::uuid, %L::uuid, ''viewer'', ''all'', %L::uuid, now(), now() - interval ''1 year'')',
             v_a, pg_temp.cmhdr_u('outsider'), pg_temp.cmhdr_u('outsider')), 'dml', true), 'changed');
  PERFORM pg_temp.cmhdr_expect('pre.control.admin_self_promote',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('admin_a')::text, pg_temp.cmhdr_upd('a', 'admin_a', 'role = ''owner'''), 'dml', true), 'changed');
  PERFORM pg_temp.cmhdr_expect('pre.control.admin_demote_owner',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('admin_a')::text, pg_temp.cmhdr_upd('a', 'owner_a', 'role = ''viewer'''), 'dml', true), 'changed');
  PERFORM pg_temp.cmhdr_expect('pre.control.identity_rewrite',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text,
      pg_temp.cmhdr_upd('a', 'viewer_a', format('user_id = %L::uuid', pg_temp.cmhdr_u('outsider'))), 'dml', true), 'changed');
  PERFORM pg_temp.cmhdr_expect('pre.control.email_anon',
    pg_temp.cmhdr_probe('anon', NULL, pg_temp.cmhdr_email_sql(v_a), 'query'), 'ok');
  PERFORM pg_temp.cmhdr_expect('pre.control.email_outsider',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text, pg_temp.cmhdr_email_sql(v_a), 'query'), 'ok');
  -- ... and the legitimate "owner adds another user" insert is refused by the baseline policy.
  PERFORM pg_temp.cmhdr_expect('pre.control.owner_add_member_refused',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text, pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'owner_a'), 'dml', true), 'rls');
  PERFORM pg_temp.cmhdr_assert_eq('pre.control.undo_left_no_trace', pg_temp.cmhdr_fp(), v_fp);

  -- Regression capture.
  PERFORM pg_temp.cmhdr_put('pre.email.owner',  pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text,  pg_temp.cmhdr_email_sql(v_a), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.email.viewer', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('viewer_a')::text, pg_temp.cmhdr_email_sql(v_a), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.discovery.multi',   pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('multi')::text,   pg_temp.cmhdr_discovery_sql(), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.discovery.owner_a', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text, pg_temp.cmhdr_discovery_sql(), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.visible_members.viewer', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('viewer_a')::text,
    format('SELECT count(*)::text FROM public.company_member WHERE company_id = %L::uuid', v_a), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.visible_members.outsider', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
    format('SELECT count(*)::text FROM public.company_member WHERE company_id = %L::uuid', v_a), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.visible_topics.viewer', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('viewer_a')::text,
    format('SELECT count(*)::text FROM public.company_member_topic_access t WHERE t.company_member_id IN (%L::uuid, %L::uuid)',
           pg_temp.cmhdr_m('a', 'editor_a'), pg_temp.cmhdr_m('a', 'multi')), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.visible_topics.outsider', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
    format('SELECT count(*)::text FROM public.company_member_topic_access t WHERE t.company_member_id IN (%L::uuid, %L::uuid)',
           pg_temp.cmhdr_m('a', 'editor_a'), pg_temp.cmhdr_m('a', 'multi')), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.reports.multi', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('multi')::text,
    format('SELECT coalesce(string_agg(id::text, '','' ORDER BY id::text COLLATE "C"), ''<none>'') FROM public.report WHERE id IN (%L::uuid, %L::uuid)',
           pg_temp.cmhdr_get('r.a'), pg_temp.cmhdr_get('r.b')), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.reports.outsider', pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
    format('SELECT coalesce(string_agg(id::text, '','' ORDER BY id::text COLLATE "C"), ''<none>'') FROM public.report WHERE id IN (%L::uuid, %L::uuid)',
           pg_temp.cmhdr_get('r.a'), pg_temp.cmhdr_get('r.b')), 'query'));
  PERFORM pg_temp.cmhdr_put('pre.cta.owner',    pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text,  pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')));
  PERFORM pg_temp.cmhdr_put('pre.cta.editor',   pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('editor_a')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')));
  PERFORM pg_temp.cmhdr_put('pre.cta.outsider', pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')));
  PERFORM pg_temp.cmhdr_put('pre.fx_core', (
    SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x COLLATE "C"), '')) FROM (
      SELECT to_jsonb(c)::text AS x FROM public.company c WHERE c.id IN (pg_temp.cmhdr_c('a'), pg_temp.cmhdr_c('b'))
      UNION ALL SELECT to_jsonb(r)::text FROM public.report r WHERE r.company_id IN (pg_temp.cmhdr_c('a'), pg_temp.cmhdr_c('b'))) s));

  PERFORM pg_temp.cmhdr_expect('pre.email.owner.ok', pg_temp.cmhdr_get('pre.email.owner'), 'ok');
  PERFORM pg_temp.cmhdr_expect('pre.cta.owner.ok', pg_temp.cmhdr_get('pre.cta.owner'), 'ok');
  -- The authorized editor's CTA v2 call must succeed with a non-null result (two identical errors must not pass).
  PERFORM pg_temp.cmhdr_expect('pre.cta.editor.ok', pg_temp.cmhdr_get('pre.cta.editor'), 'ok');
  -- The multi-company user (viewer in A, admin in B) sees both fixture reports.
  PERFORM pg_temp.cmhdr_assert_eq('pre.reports.multi.both', pg_temp.cmhdr_get('pre.reports.multi'),
    'ok:' || (SELECT string_agg(x, ',' ORDER BY x COLLATE "C") FROM (VALUES (pg_temp.cmhdr_get('r.a')), (pg_temp.cmhdr_get('r.b'))) v(x)));
  PERFORM pg_temp.cmhdr_expect('pre.cta.outsider.denied', pg_temp.cmhdr_get('pre.cta.outsider'), 'denied');
END
$cmhdr_pre$;

-- ============================================================ 4. Migration body (byte-identical)
-- >>> CMH MIGRATION BODY BEGIN (S2.0A.3) -- byte-identical in harden_company_membership_access.sql and harden_company_membership_access_dryrun.sql
-- Do not wait behind long-running readers; fail instead (nothing is changed).
SET LOCAL lock_timeout = '5s';
-- Deterministic name resolution and policy deparsing for the rest of the transaction.
SET LOCAL search_path = public;

-- ---------------------------------------------------------------- preflight
DO $cmh_preflight$
DECLARE
  v_cm regclass := to_regclass('public.company_member');
  v_ta regclass := to_regclass('public.company_member_topic_access');
  v_fn regprocedure := to_regprocedure('public.get_company_members_with_emails(uuid)');
  v_cc oid;
  v_cm_cols CONSTANT text[] := ARRAY['access_type', 'company_id', 'created_at', 'id', 'invited_at', 'invited_by', 'role', 'user_id'];
  v_base_pol CONSTANT text :=
       'company_member_delete_owner_admin|d|permissive|authenticated|(has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text]) AND (role <> ''owner''::text))|'
    || ';company_member_insert_self|a|permissive|authenticated||(user_id = auth.uid())'
    || ';company_member_select_member_scope|r|permissive|authenticated|((user_id = auth.uid()) OR is_company_member(company_id))|'
    || ';company_member_update_owner_admin|w|permissive|authenticated|has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text])|has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text])';
  v_hard_pol CONSTANT text :=
       'company_member_delete_owner_admin|d|permissive|authenticated|(has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text]) AND (role <> ''owner''::text))|'
    || ';company_member_insert_owner_admin|a|permissive|authenticated||((invited_by = auth.uid()) AND (has_company_role(company_id, ARRAY[''owner''::text]) OR ((role <> ''owner''::text) AND has_company_role(company_id, ARRAY[''admin''::text]))))'
    || ';company_member_select_member_scope|r|permissive|authenticated|((user_id = auth.uid()) OR is_company_member(company_id))|'
    || ';company_member_update_owner_admin|w|permissive|authenticated|((role <> ''owner''::text) AND has_company_role(company_id, ARRAY[''owner''::text, ''admin''::text]))|(has_company_role(company_id, ARRAY[''owner''::text]) OR ((role <> ''owner''::text) AND has_company_role(company_id, ARRAY[''admin''::text])))';
  -- Exact verified live definitions of the seven company_member_topic_access policies (S2.0A.2 M2), canonical
  -- form name|cmd|mode|roles|USING|WITH CHECK (pg_get_expr under search_path = public), ';'-joined in C order of
  -- name -- identical to discovery section 2b. This migration never changes these policies.
  v_ta_pol CONSTANT text := 'Owners and admins can manage topic access|*|permissive|public|(EXISTS ( SELECT 1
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
  WHERE ((cm_target.id = company_member_topic_access.company_member_id) AND (cm_actor.user_id = auth.uid()) AND (cm_actor.role = ANY (ARRAY[''owner''::text, ''admin''::text])))))';
  v_ins_cols CONSTANT text :=
       'access_type:authenticated:INSERT,access_type:authenticated:UPDATE,company_id:authenticated:INSERT,invited_at:authenticated:INSERT'
    || ',invited_by:authenticated:INSERT,role:authenticated:INSERT,role:authenticated:UPDATE,user_id:authenticated:INSERT';
  -- md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) of the verified and of the hardened e-mail RPC body.
  v_fn_base_src CONSTANT text := '51281c41e2054557c880bd906063ae82';
  v_fn_hard_src CONSTANT text := '49257a5eed53c9c65de8d32be81c7978';
  v_privs text[];
  v_cols text[];
  v_pol text;
  v_list text;
  v_md5 text;
  v_rows text;
  v_p text;
  v_f pg_proc%ROWTYPE;
  v_state_pol text;
  v_state_acl text;
  v_state_fn text;
  r record;
BEGIN
  IF current_user IS DISTINCT FROM 'postgres' THEN
    RAISE EXCEPTION 'CMH precondition failed: must run as postgres (current_user = %). No changes made.', current_user;
  END IF;

  -- Complete table privilege set of this server version (PG17: 8 incl. MAINTAIN).
  SELECT array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) INTO v_privs
  FROM aclexplode(acldefault('r', 'postgres'::regrole::oid)) a;

  -- Roles: existence, RLS bypass attributes, no path from application roles to trusted roles.
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('postgres', 'service_role', 'anon', 'authenticated')) <> 4 THEN
    RAISE EXCEPTION 'CMH precondition failed: one of postgres / service_role / anon / authenticated is missing. No changes made.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon', 'authenticated') AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'CMH precondition failed: anon or authenticated is superuser or has BYPASSRLS. No changes made.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('postgres', 'service_role') AND NOT rolbypassrls) THEN
    RAISE EXCEPTION 'CMH precondition failed: postgres or service_role lacks BYPASSRLS; trusted membership administration would become subject to RLS. No changes made.';
  END IF;
  IF pg_has_role('anon', 'authenticated', 'MEMBER') OR pg_has_role('anon', 'service_role', 'MEMBER') OR pg_has_role('anon', 'postgres', 'MEMBER')
     OR pg_has_role('authenticated', 'service_role', 'MEMBER') OR pg_has_role('authenticated', 'postgres', 'MEMBER') THEN
    RAISE EXCEPTION 'CMH precondition failed: anon / authenticated is a member of a more privileged role. No changes made.';
  END IF;

  -- Tables.
  IF v_cm IS NULL OR v_ta IS NULL THEN
    RAISE EXCEPTION 'CMH precondition failed: public.company_member or public.company_member_topic_access does not exist. No changes made.';
  END IF;
  FOR r IN SELECT c.oid, c.relname, c.relkind, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c WHERE c.oid IN (v_cm, v_ta) LOOP
    IF r.relkind <> 'r' OR r.owner <> 'postgres' OR NOT r.relrowsecurity OR r.relforcerowsecurity THEN
      RAISE EXCEPTION 'CMH precondition failed: public.% drift (relkind %, owner %, rls %, force_rls %). No changes made.',
        r.relname, r.relkind, r.owner, r.relrowsecurity, r.relforcerowsecurity;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = r.oid OR inhparent = r.oid) THEN
      RAISE EXCEPTION 'CMH precondition failed: public.% takes part in inheritance / partitioning. No changes made.', r.relname;
    END IF;
  END LOOP;

  SELECT array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C") INTO v_cols
  FROM pg_attribute a WHERE a.attrelid = v_cm AND a.attnum > 0 AND NOT a.attisdropped;
  IF v_cols IS DISTINCT FROM v_cm_cols THEN
    RAISE EXCEPTION 'CMH precondition failed: company_member columns are [%], expected [%]. No changes made.',
      array_to_string(v_cols, ','), array_to_string(v_cm_cols, ',');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = v_cm AND contype = 'u'
                   AND pg_get_constraintdef(oid) = 'UNIQUE (company_id, user_id)') THEN
    RAISE EXCEPTION 'CMH precondition failed: UNIQUE (company_id, user_id) on company_member is missing. No changes made.';
  END IF;
  -- id and created_at must be generated by the database once callers can no longer supply them.
  IF (SELECT count(*) FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = v_cm AND a.attname IN ('id', 'created_at') AND NOT a.attisdropped) <> 2 THEN
    RAISE EXCEPTION 'CMH precondition failed: company_member.id and company_member.created_at must both have column defaults. No changes made.';
  END IF;
  SELECT string_agg(con.conrelid::regclass::text || ':' || con.confdeltype::text, ',' ORDER BY con.conrelid::regclass::text COLLATE "C")
    INTO v_list
  FROM pg_constraint con WHERE con.contype = 'f' AND con.confrelid = v_cm;
  IF v_list IS DISTINCT FROM 'company_member_topic_access:c' THEN
    RAISE EXCEPTION 'CMH precondition failed: tables referencing company_member are [%], expected [company_member_topic_access:c]. No changes made.', v_list;
  END IF;

  -- Dependencies: triggers (incl. signup), views / rules, privileged writers.
  SELECT string_agg(t.tgrelid::regclass::text || '.' || t.tgname, ', ' ORDER BY t.tgrelid::regclass::text || '.' || t.tgname COLLATE "C") INTO v_list
  FROM pg_trigger t
  WHERE NOT t.tgisinternal
    AND t.tgrelid IN (v_cm, v_ta, coalesce(to_regclass('public.company'), 0::oid), coalesce(to_regclass('auth.users'), 0::oid));
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION 'CMH precondition failed: unexpected trigger(s): %. No changes made.', v_list;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid
             WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass
               AND d.refobjid IN (v_cm, v_ta) AND rw.ev_class <> d.refobjid)
     OR EXISTS (SELECT 1 FROM pg_rewrite rw WHERE rw.ev_class IN (v_cm, v_ta)) THEN
    RAISE EXCEPTION 'CMH precondition failed: a view or rule depends on the membership tables. No changes made.';
  END IF;

  SELECT min(p.oid) INTO v_cc FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_company';
  IF v_cc IS NULL OR (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'create_company') <> 1 THEN
    RAISE EXCEPTION 'CMH precondition failed: expected exactly one public.create_company function. No changes made.';
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text COLLATE "C") INTO v_list
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosecdef AND p.oid <> v_cc
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    AND (p.prosrc ~* '(insert\s+into|update|delete\s+from|truncate(\s+table)?|merge\s+into)\s+(only\s+)?("?public"?\s*\.\s*)?"?company_member(_topic_access)?\y'
         OR (p.prosrc ~* 'company_member' AND p.prosrc ~* '\yexecute\y'));
  IF v_list IS NOT NULL THEN
    RAISE EXCEPTION 'CMH precondition failed: SECURITY DEFINER function(s) executable by anon / authenticated write the membership tables or use dynamic SQL with them: %. No changes made.', v_list;
  END IF;

  -- company_member policies: exact verified baseline or exact hardened target.
  SELECT string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                    || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                               FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                    || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                    || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                    ';' ORDER BY p.polname COLLATE "C")
    INTO v_pol
  FROM pg_policy p WHERE p.polrelid = v_cm;
  IF v_pol = v_base_pol THEN
    v_state_pol := 'baseline';
  ELSIF v_pol = v_hard_pol THEN
    v_state_pol := 'hardened';
  ELSE
    RAISE EXCEPTION 'CMH precondition failed: company_member policies are neither the verified baseline nor the hardened target: [%]. No changes made.', coalesce(v_pol, '');
  END IF;

  -- company_member_topic_access policies: the exact verified live set (this migration does not change them;
  -- the dry-run tests their behavior). Canonical deparse: formatting is irrelevant, semantics are compared.
  SELECT string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                    || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                               FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                    || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                    || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                    ';' ORDER BY p.polname COLLATE "C")
    INTO v_pol
  FROM pg_policy p WHERE p.polrelid = v_ta;
  IF v_ta_pol = 'CMH_TA_POLICIES_UNPINNED' THEN
    RAISE EXCEPTION 'CMH precondition failed: the verified live company_member_topic_access policy definitions are not pinned in this script (see TOPIC-ACCESS PIN in the header). Live value: [%]. No changes made.', coalesce(v_pol, '');
  END IF;
  -- PostgreSQL's deparse never contains carriage returns; stripping them from the pinned literal keeps the
  -- comparison exact even if this file is checked out with CRLF line endings.
  IF v_pol IS DISTINCT FROM replace(v_ta_pol, E'\r', '') THEN
    RAISE EXCEPTION 'CMH precondition failed: company_member_topic_access policies differ from the verified definitions: [%]. No changes made.', coalesce(v_pol, '');
  END IF;

  -- Effective table privileges (membership and PUBLIC included).
  FOREACH v_p IN ARRAY v_privs LOOP
    IF has_table_privilege('public', v_cm, v_p) OR has_table_privilege('anon', v_cm, v_p)
       OR has_table_privilege('public', v_ta, v_p) OR has_table_privilege('anon', v_ta, v_p) THEN
      RAISE EXCEPTION 'CMH precondition failed: PUBLIC or anon effectively has % on a membership table. No changes made.', v_p;
    END IF;
    IF NOT (has_table_privilege('service_role', v_cm, v_p) AND has_table_privilege('postgres', v_cm, v_p)
            AND has_table_privilege('service_role', v_ta, v_p) AND has_table_privilege('postgres', v_ta, v_p)) THEN
      RAISE EXCEPTION 'CMH precondition failed: service_role / postgres lack % on a membership table. No changes made.', v_p;
    END IF;
    IF has_table_privilege('authenticated', v_ta, v_p) IS DISTINCT FROM (v_p IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) THEN
      RAISE EXCEPTION 'CMH precondition failed: authenticated effective % on company_member_topic_access is %. No changes made.',
        v_p, has_table_privilege('authenticated', v_ta, v_p);
    END IF;
    IF v_p NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE') AND has_table_privilege('authenticated', v_cm, v_p) THEN
      RAISE EXCEPTION 'CMH precondition failed: authenticated effectively has % on company_member. No changes made.', v_p;
    END IF;
  END LOOP;
  IF NOT (has_table_privilege('authenticated', v_cm, 'SELECT') AND has_table_privilege('authenticated', v_cm, 'DELETE')) THEN
    RAISE EXCEPTION 'CMH precondition failed: authenticated lacks SELECT / DELETE on company_member. No changes made.';
  END IF;
  FOREACH v_p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
    IF has_any_column_privilege('public', v_cm, v_p) OR has_any_column_privilege('anon', v_cm, v_p)
       OR has_any_column_privilege('public', v_ta, v_p) OR has_any_column_privilege('anon', v_ta, v_p) THEN
      RAISE EXCEPTION 'CMH precondition failed: PUBLIC or anon has column-level % on a membership table. No changes made.', v_p;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
             WHERE a.attrelid = v_ta AND a.attnum > 0 AND NOT a.attisdropped
               AND x.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)) THEN
    RAISE EXCEPTION 'CMH precondition failed: company_member_topic_access has application-role column grants. No changes made.';
  END IF;
  -- Every application-role grant on company_member (table and column level) must be revocable by postgres (RESTRICT).
  IF EXISTS (SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
             WHERE c.oid = v_cm AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
               AND (a.is_grantable OR a.grantor <> 'postgres'::regrole::oid))
     OR EXISTS (SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
                WHERE a.attrelid = v_cm AND a.attnum > 0 AND NOT a.attisdropped
                  AND x.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)
                  AND (x.is_grantable OR x.grantor <> 'postgres'::regrole::oid)) THEN
    RAISE EXCEPTION 'CMH precondition failed: company_member has an application-role grant WITH GRANT OPTION or from a grantor other than postgres. No changes made.';
  END IF;
  SELECT string_agg(a.attname || ':' || CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END || ':' || x.privilege_type, ','
                    ORDER BY a.attname || ':' || CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END || ':' || x.privilege_type COLLATE "C")
    INTO v_list
  FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
  WHERE a.attrelid = v_cm AND a.attnum > 0 AND NOT a.attisdropped
    AND x.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid);
  IF has_table_privilege('authenticated', v_cm, 'INSERT') AND has_table_privilege('authenticated', v_cm, 'UPDATE') THEN
    v_state_acl := 'baseline';
    IF v_list IS NOT NULL THEN
      RAISE NOTICE 'CMH: existing application-role column grants on company_member will be revoked: %', v_list;
    END IF;
  ELSIF NOT has_table_privilege('authenticated', v_cm, 'INSERT') AND NOT has_table_privilege('authenticated', v_cm, 'UPDATE')
        AND v_list = v_ins_cols THEN
    v_state_acl := 'hardened';
  ELSE
    RAISE EXCEPTION 'CMH precondition failed: authenticated table-level INSERT % / UPDATE % on company_member with column grants [%] is neither the baseline nor the hardened state. No changes made.',
      has_table_privilege('authenticated', v_cm, 'INSERT'), has_table_privilege('authenticated', v_cm, 'UPDATE'), coalesce(v_list, '');
  END IF;

  -- get_company_members_with_emails(uuid): verified definition or hardened target.
  IF v_fn IS NULL THEN
    RAISE EXCEPTION 'CMH precondition failed: public.get_company_members_with_emails(uuid) does not exist. No changes made.';
  END IF;
  SELECT * INTO v_f FROM pg_proc WHERE oid = v_fn;
  IF pg_get_userbyid(v_f.proowner) <> 'postgres' OR NOT v_f.prosecdef OR v_f.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
     OR v_f.prorettype <> 'jsonb'::regtype OR v_f.proretset OR v_f.provolatile <> 'v' OR v_f.prokind <> 'f'
     OR v_f.proargnames IS DISTINCT FROM ARRAY['p_company_id']::text[] THEN
    RAISE EXCEPTION 'CMH precondition failed: get_company_members_with_emails drift (owner %, definer %, returns %, volatility %, args %). No changes made.',
      pg_get_userbyid(v_f.proowner), v_f.prosecdef, v_f.prorettype::regtype, v_f.provolatile, v_f.proargnames;
  END IF;
  v_md5 := md5(btrim(regexp_replace(v_f.prosrc, '\s+', ' ', 'g')));
  IF v_md5 = v_fn_base_src AND v_f.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public']
     AND EXISTS (SELECT 1 FROM aclexplode(coalesce(v_f.proacl, acldefault('f', v_f.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
    v_state_fn := 'baseline';
  ELSIF v_md5 = v_fn_hard_src AND v_f.proconfig IS NOT DISTINCT FROM ARRAY['search_path=""']
        AND NOT has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    v_state_fn := 'hardened';
  ELSE
    RAISE EXCEPTION 'CMH precondition failed: get_company_members_with_emails differs from the verified definition (normalized source md5 %, config %). No changes made.',
      v_md5, v_f.proconfig;
  END IF;
  IF EXISTS (SELECT 1 FROM aclexplode(coalesce(v_f.proacl, acldefault('f', v_f.proowner))) a
             WHERE a.grantee IN (0, 'anon'::regrole::oid) AND (a.is_grantable OR a.grantor <> 'postgres'::regrole::oid)) THEN
    RAISE EXCEPTION 'CMH precondition failed: a PUBLIC / anon EXECUTE grant on get_company_members_with_emails is not revocable by postgres. No changes made.';
  END IF;

  -- Helper functions that must stay untouched: verified owner / mode / search_path.
  FOR r IN SELECT s.sig, to_regprocedure(s.sig) AS fn FROM (VALUES
      ('public.has_company_role(uuid,text[])'), ('public.is_company_member(uuid)'),
      ('public.user_has_company_access(uuid,uuid)'), ('public.user_can_edit_topic(uuid,uuid,uuid)'),
      ('public.user_can_view_topic(uuid,uuid,uuid)')) s(sig)
    UNION ALL SELECT 'public.create_company', v_cc::regprocedure LOOP
    IF r.fn IS NULL OR NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = r.fn AND pg_get_userbyid(p.proowner) = 'postgres' AND p.prosecdef
                                     AND p.proconfig IS NOT DISTINCT FROM ARRAY['search_path=public']) THEN
      RAISE EXCEPTION 'CMH precondition failed: % is missing or not a postgres-owned SECURITY DEFINER function with search_path=public. No changes made.', r.sig;
    END IF;
  END LOOP;

  -- State decision.
  IF v_state_pol = 'hardened' AND v_state_acl = 'hardened' AND v_state_fn = 'hardened' THEN
    RAISE EXCEPTION 'CMH already applied: company_member policies, grants and get_company_members_with_emails are already in the hardened target state. No changes made.';
  ELSIF NOT (v_state_pol = 'baseline' AND v_state_acl = 'baseline' AND v_state_fn = 'baseline') THEN
    RAISE EXCEPTION 'CMH precondition failed: mixed state (policies %, grants %, e-mail RPC %); a partial manual change is suspected. No changes made.',
      v_state_pol, v_state_acl, v_state_fn;
  END IF;

  -- Fingerprints carried to the postcondition (transaction-local).
  SELECT 'company_member:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
    INTO v_rows FROM public.company_member t;
  SELECT v_rows || ';company_member_topic_access:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
    INTO v_rows FROM public.company_member_topic_access t;
  PERFORM set_config('cmh.rows', v_rows, true);

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x COLLATE "C"), '')) INTO v_md5 FROM (
    SELECT 'col|' || a.attrelid::regclass || '|' || a.attnum || '|' || a.attname || '|' || format_type(a.atttypid, a.atttypmod)
           || '|' || a.attnotnull || '|' || a.attidentity::text || '|' || a.attgenerated::text || '|' || coalesce(pg_get_expr(ad.adbin, ad.adrelid), '') AS x
    FROM pg_attribute a LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE a.attrelid IN (v_cm, v_ta) AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'con|' || con.conrelid::regclass || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con WHERE con.conrelid IN (v_cm, v_ta) OR con.confrelid IN (v_cm, v_ta)
    UNION ALL
    SELECT 'idx|' || i.indexrelid::regclass || '|' || pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid IN (v_cm, v_ta)
    UNION ALL
    SELECT 'trg|' || t.tgrelid::regclass || '|' || t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid)
    FROM pg_trigger t WHERE t.tgrelid IN (v_cm, v_ta) AND NOT t.tgisinternal) s;
  PERFORM set_config('cmh.schema', v_md5, true);

  -- Everything this migration must not touch (company_member's own ACL / policies and the e-mail RPC excluded).
  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x COLLATE "C"), '')) INTO v_md5 FROM (
    SELECT 'rel|' || c.oid::regclass || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity || '|' || coalesce(c.relacl::text, '') AS x
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND c.oid <> v_cm
    UNION ALL
    SELECT 'att|' || a.attrelid::regclass || '|' || a.attname || '|' || a.attacl::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL AND c.oid <> v_cm
    UNION ALL
    SELECT 'pol|' || p.polrelid::regclass || '|' || p.polname || '|' || p.polcmd::text || '|' || p.polpermissive || '|' || p.polroles::text
           || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    WHERE c.relnamespace = 'public'::regnamespace AND p.polrelid <> v_cm
    UNION ALL
    SELECT 'fn|' || p.oid::regprocedure || '|' || md5(pg_get_functiondef(p.oid)) || '|' || coalesce(p.proacl::text, '') || '|' || pg_get_userbyid(p.proowner)
    FROM pg_proc p
    WHERE p.pronamespace IN ('public'::regnamespace, coalesce(to_regnamespace('auth'), 0::oid)) AND p.prokind IN ('f', 'p', 'w') AND p.oid <> v_fn
    UNION ALL
    SELECT 'defacl|' || pg_get_userbyid(d.defaclrole) || '|' || d.defaclnamespace || '|' || d.defaclobjtype::text || '|' || d.defaclacl::text
    FROM pg_default_acl d
    UNION ALL
    SELECT 'ns|' || n.nspname || '|' || coalesce(n.nspacl::text, '') FROM pg_namespace n WHERE n.nspname IN ('public', 'auth')) s;
  PERFORM set_config('cmh.other', v_md5, true);

  PERFORM set_config('cmh.oids', v_cm::oid || ',' || v_ta::oid || ',' || v_fn::oid, true);
  PERFORM set_config('cmh.privs', array_to_string(v_privs, ','), true);
  PERFORM set_config('cmh.hard_pol', v_hard_pol, true);
  PERFORM set_config('cmh.ta_pol', replace(v_ta_pol, E'\r', ''), true);
  PERFORM set_config('cmh.fn_hard_src', v_fn_hard_src, true);
END
$cmh_preflight$;

-- ---------------------------------------------------------------- changes
-- A. INSERT: only owners / admins of the target company; owners alone may assign 'owner'; invited_by = caller.
DROP POLICY company_member_insert_self ON public.company_member;
CREATE POLICY company_member_insert_owner_admin
  ON public.company_member AS PERMISSIVE FOR INSERT TO authenticated
  WITH CHECK (
    invited_by = auth.uid()
    AND (
      public.has_company_role(company_id, ARRAY['owner'::text])
      OR (role <> 'owner'::text AND public.has_company_role(company_id, ARRAY['admin'::text]))
    )
  );

-- B. UPDATE: existing owner rows are immutable; only owners may set role = 'owner'.
ALTER POLICY company_member_update_owner_admin
  ON public.company_member TO authenticated
  USING (
    role <> 'owner'::text
    AND public.has_company_role(company_id, ARRAY['owner'::text, 'admin'::text])
  )
  WITH CHECK (
    public.has_company_role(company_id, ARRAY['owner'::text])
    OR (role <> 'owner'::text AND public.has_company_role(company_id, ARRAY['admin'::text]))
  );

-- C. Privileges: INSERT only of the invitation route's columns (id / created_at come from their defaults);
--    only role and access_type remain updatable. RESTRICT (the default) is explicit; the preflight has
--    excluded grant options and foreign grantors.
REVOKE INSERT, UPDATE ON TABLE public.company_member FROM authenticated RESTRICT;
REVOKE ALL PRIVILEGES (id, company_id, user_id, role, access_type, invited_by, invited_at, created_at)
  ON TABLE public.company_member FROM PUBLIC, anon, authenticated RESTRICT;
REVOKE ALL PRIVILEGES ON TABLE public.company_member FROM PUBLIC, anon RESTRICT;
GRANT INSERT (company_id, user_id, role, access_type, invited_by, invited_at) ON TABLE public.company_member TO authenticated;
GRANT UPDATE (role, access_type) ON TABLE public.company_member TO authenticated;

-- D. Member listing with e-mails: caller must be a member of the requested company.
CREATE OR REPLACE FUNCTION public.get_company_members_with_emails(p_company_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $cmh_members$
-- S2.0A.3: returns the members of p_company_id only to a member of that company (auth.uid()).
-- Unauthorized, anonymous, unknown-company and identity-less calls fail uniformly with SQLSTATE 42501.
DECLARE
  v_uid uuid := auth.uid();
  result jsonb;
BEGIN
  IF v_uid IS NULL
     OR p_company_id IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM public.company_member m
       WHERE m.company_id = p_company_id
         AND m.user_id = v_uid
     ) THEN
    RAISE EXCEPTION 'not authorized to list members of this company'
      USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_agg(row_to_json(t))
  INTO result
  FROM (
    SELECT
      cm.id,
      cm.company_id,
      cm.user_id,
      cm.role,
      cm.access_type,
      cm.invited_by,
      cm.invited_at,
      cm.created_at,
      au.email AS user_email
    FROM public.company_member cm
    LEFT JOIN auth.users au ON au.id = cm.user_id
    WHERE cm.company_id = p_company_id
    ORDER BY cm.created_at
  ) t;

  RETURN COALESCE(result, '[]'::jsonb);
END;
$cmh_members$;

REVOKE ALL PRIVILEGES ON FUNCTION public.get_company_members_with_emails(uuid) FROM PUBLIC, anon RESTRICT;
GRANT EXECUTE ON FUNCTION public.get_company_members_with_emails(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------- postcondition
DO $cmh_postcondition$
DECLARE
  v_oids oid[] := string_to_array(current_setting('cmh.oids'), ',')::oid[];
  v_privs text[] := string_to_array(current_setting('cmh.privs'), ',');
  v_cm regclass := to_regclass('public.company_member');
  v_ta regclass := to_regclass('public.company_member_topic_access');
  v_fn regprocedure := to_regprocedure('public.get_company_members_with_emails(uuid)');
  v_cm_cols CONSTANT text[] := ARRAY['access_type', 'company_id', 'created_at', 'id', 'invited_at', 'invited_by', 'role', 'user_id'];
  v_pol text;
  v_list text;
  v_md5 text;
  v_rows text;
  v_p text;
  v_col text;
  v_f pg_proc%ROWTYPE;
  r record;
BEGIN
  IF v_cm IS NULL OR v_ta IS NULL OR v_fn IS NULL
     OR v_cm::oid <> v_oids[1] OR v_ta::oid <> v_oids[2] OR v_fn::oid <> v_oids[3] THEN
    RAISE EXCEPTION 'CMH postcondition failed: identity (oid) of a membership table or of the e-mail RPC changed.';
  END IF;
  FOR r IN SELECT c.relname, c.relkind, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c WHERE c.oid IN (v_cm, v_ta) LOOP
    IF r.relkind <> 'r' OR r.owner <> 'postgres' OR NOT r.relrowsecurity OR r.relforcerowsecurity THEN
      RAISE EXCEPTION 'CMH postcondition failed: public.% (relkind %, owner %, rls %, force_rls %).', r.relname, r.relkind, r.owner, r.relrowsecurity, r.relforcerowsecurity;
    END IF;
  END LOOP;

  SELECT string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                    || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                               FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                    || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                    || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                    ';' ORDER BY p.polname COLLATE "C")
    INTO v_pol
  FROM pg_policy p WHERE p.polrelid = v_cm;
  IF v_pol IS DISTINCT FROM current_setting('cmh.hard_pol') THEN
    RAISE EXCEPTION 'CMH postcondition failed: company_member policies are [%], expected [%].', v_pol, current_setting('cmh.hard_pol');
  END IF;
  SELECT string_agg(p.polname || '|' || p.polcmd::text || '|' || CASE WHEN p.polpermissive THEN 'permissive' ELSE 'restrictive' END
                    || '|' || (SELECT string_agg(rn, ',' ORDER BY rn COLLATE "C")
                               FROM (SELECT CASE WHEN ro = 0 THEN 'public' ELSE pg_get_userbyid(ro) END AS rn FROM unnest(p.polroles) ro) x)
                    || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '')
                    || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''),
                    ';' ORDER BY p.polname COLLATE "C")
    INTO v_pol
  FROM pg_policy p WHERE p.polrelid = v_ta;
  IF v_pol IS DISTINCT FROM current_setting('cmh.ta_pol') THEN
    RAISE EXCEPTION 'CMH postcondition failed: company_member_topic_access policies changed: [%].', v_pol;
  END IF;

  -- Effective table privileges.
  FOREACH v_p IN ARRAY v_privs LOOP
    IF has_table_privilege('public', v_cm, v_p) OR has_table_privilege('anon', v_cm, v_p)
       OR has_table_privilege('public', v_ta, v_p) OR has_table_privilege('anon', v_ta, v_p) THEN
      RAISE EXCEPTION 'CMH postcondition failed: PUBLIC or anon effectively has % on a membership table.', v_p;
    END IF;
    IF has_table_privilege('authenticated', v_cm, v_p) IS DISTINCT FROM (v_p IN ('SELECT', 'DELETE')) THEN
      RAISE EXCEPTION 'CMH postcondition failed: authenticated table-level % on company_member is %.', v_p, has_table_privilege('authenticated', v_cm, v_p);
    END IF;
    IF has_table_privilege('authenticated', v_ta, v_p) IS DISTINCT FROM (v_p IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')) THEN
      RAISE EXCEPTION 'CMH postcondition failed: authenticated % on company_member_topic_access is %.', v_p, has_table_privilege('authenticated', v_ta, v_p);
    END IF;
    IF NOT (has_table_privilege('service_role', v_cm, v_p) AND has_table_privilege('postgres', v_cm, v_p)
            AND has_table_privilege('service_role', v_ta, v_p) AND has_table_privilege('postgres', v_ta, v_p)) THEN
      RAISE EXCEPTION 'CMH postcondition failed: service_role / postgres lost % on a membership table.', v_p;
    END IF;
  END LOOP;

  -- Effective per-column privileges on company_member.
  FOREACH v_col IN ARRAY v_cm_cols LOOP
    FOREACH v_p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
      IF has_column_privilege('public', v_cm, v_col, v_p) OR has_column_privilege('anon', v_cm, v_col, v_p) THEN
        RAISE EXCEPTION 'CMH postcondition failed: PUBLIC or anon has % on company_member.%.', v_p, v_col;
      END IF;
      IF has_column_privilege('authenticated', v_cm, v_col, v_p) IS DISTINCT FROM
         (v_p = 'SELECT'
          OR (v_p = 'INSERT' AND v_col IN ('company_id', 'user_id', 'role', 'access_type', 'invited_by', 'invited_at'))
          OR (v_p = 'UPDATE' AND v_col IN ('role', 'access_type'))) THEN
        RAISE EXCEPTION 'CMH postcondition failed: authenticated % on company_member.% is %.', v_p, v_col, has_column_privilege('authenticated', v_cm, v_col, v_p);
      END IF;
      IF NOT (has_column_privilege('service_role', v_cm, v_col, v_p) AND has_column_privilege('postgres', v_cm, v_col, v_p)) THEN
        RAISE EXCEPTION 'CMH postcondition failed: service_role / postgres lost % on company_member.%.', v_p, v_col;
      END IF;
    END LOOP;
  END LOOP;
  FOREACH v_p IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] LOOP
    IF has_any_column_privilege('public', v_ta, v_p) OR has_any_column_privilege('anon', v_ta, v_p) THEN
      RAISE EXCEPTION 'CMH postcondition failed: PUBLIC or anon has column-level % on company_member_topic_access.', v_p;
    END IF;
  END LOOP;

  -- Exact application-role ACL of company_member: table level and column level.
  SELECT string_agg(e, ',' ORDER BY e COLLATE "C") INTO v_list FROM (
    SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type
           || ':' || pg_get_userbyid(a.grantor) || ':' || a.is_grantable AS e
    FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
    WHERE c.oid = v_cm AND a.grantee IN (0, 'anon'::regrole::oid, 'authenticated'::regrole::oid)) s;
  IF v_list IS DISTINCT FROM 'authenticated:DELETE:postgres:false,authenticated:SELECT:postgres:false' THEN
    RAISE EXCEPTION 'CMH postcondition failed: application-role table ACL of company_member is [%].', v_list;
  END IF;
  SELECT string_agg(e, ',' ORDER BY e COLLATE "C") INTO v_list FROM (
    SELECT a.attname || ':' || CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END || ':' || x.privilege_type
           || ':' || pg_get_userbyid(x.grantor) || ':' || x.is_grantable AS e
    FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) x
    WHERE a.attrelid = v_cm AND a.attnum > 0 AND NOT a.attisdropped) s;
  IF v_list IS DISTINCT FROM 'access_type:authenticated:INSERT:postgres:false,access_type:authenticated:UPDATE:postgres:false,'
                             || 'company_id:authenticated:INSERT:postgres:false,invited_at:authenticated:INSERT:postgres:false,'
                             || 'invited_by:authenticated:INSERT:postgres:false,role:authenticated:INSERT:postgres:false,'
                             || 'role:authenticated:UPDATE:postgres:false,user_id:authenticated:INSERT:postgres:false' THEN
    RAISE EXCEPTION 'CMH postcondition failed: column ACL of company_member is [%].', v_list;
  END IF;

  -- get_company_members_with_emails(uuid).
  SELECT * INTO v_f FROM pg_proc WHERE oid = v_fn;
  IF pg_get_userbyid(v_f.proowner) <> 'postgres' OR NOT v_f.prosecdef OR v_f.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
     OR v_f.prorettype <> 'jsonb'::regtype OR v_f.proretset OR v_f.provolatile <> 'v' OR v_f.prokind <> 'f'
     OR v_f.proargnames IS DISTINCT FROM ARRAY['p_company_id']::text[]
     OR v_f.proconfig IS DISTINCT FROM ARRAY['search_path=""']
     OR md5(btrim(regexp_replace(v_f.prosrc, '\s+', ' ', 'g'))) IS DISTINCT FROM current_setting('cmh.fn_hard_src') THEN
    RAISE EXCEPTION 'CMH postcondition failed: get_company_members_with_emails (owner %, definer %, config %, source md5 %).',
      pg_get_userbyid(v_f.proowner), v_f.prosecdef, v_f.proconfig, md5(btrim(regexp_replace(v_f.prosrc, '\s+', ' ', 'g')));
  END IF;
  IF EXISTS (SELECT 1 FROM aclexplode(coalesce(v_f.proacl, acldefault('f', v_f.proowner))) a WHERE a.grantee IN (0, 'anon'::regrole::oid))
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE')
     OR EXISTS (SELECT 1 FROM aclexplode(coalesce(v_f.proacl, acldefault('f', v_f.proowner))) a
                WHERE a.grantee <> v_f.proowner AND a.is_grantable) THEN
    RAISE EXCEPTION 'CMH postcondition failed: get_company_members_with_emails EXECUTE grants are [%].', v_f.proacl;
  END IF;

  -- Fingerprints.
  SELECT 'company_member:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
    INTO v_rows FROM public.company_member t;
  SELECT v_rows || ';company_member_topic_access:' || count(*) || ':' || md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"), ''))
    INTO v_rows FROM public.company_member_topic_access t;
  IF v_rows IS DISTINCT FROM current_setting('cmh.rows') THEN
    RAISE EXCEPTION 'CMH postcondition failed: membership data changed (% -> %).', current_setting('cmh.rows'), v_rows;
  END IF;

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x COLLATE "C"), '')) INTO v_md5 FROM (
    SELECT 'col|' || a.attrelid::regclass || '|' || a.attnum || '|' || a.attname || '|' || format_type(a.atttypid, a.atttypmod)
           || '|' || a.attnotnull || '|' || a.attidentity::text || '|' || a.attgenerated::text || '|' || coalesce(pg_get_expr(ad.adbin, ad.adrelid), '') AS x
    FROM pg_attribute a LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE a.attrelid IN (v_cm, v_ta) AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'con|' || con.conrelid::regclass || '|' || con.conname || '|' || pg_get_constraintdef(con.oid)
    FROM pg_constraint con WHERE con.conrelid IN (v_cm, v_ta) OR con.confrelid IN (v_cm, v_ta)
    UNION ALL
    SELECT 'idx|' || i.indexrelid::regclass || '|' || pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid IN (v_cm, v_ta)
    UNION ALL
    SELECT 'trg|' || t.tgrelid::regclass || '|' || t.tgname || '|' || t.tgenabled::text || '|' || pg_get_triggerdef(t.oid)
    FROM pg_trigger t WHERE t.tgrelid IN (v_cm, v_ta) AND NOT t.tgisinternal) s;
  IF v_md5 IS DISTINCT FROM current_setting('cmh.schema') THEN
    RAISE EXCEPTION 'CMH postcondition failed: membership table columns / constraints / indexes / triggers changed.';
  END IF;

  SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x COLLATE "C"), '')) INTO v_md5 FROM (
    SELECT 'rel|' || c.oid::regclass || '|' || c.relrowsecurity || '|' || c.relforcerowsecurity || '|' || coalesce(c.relacl::text, '') AS x
    FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND c.oid <> v_cm
    UNION ALL
    SELECT 'att|' || a.attrelid::regclass || '|' || a.attname || '|' || a.attacl::text
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relnamespace = 'public'::regnamespace AND a.attacl IS NOT NULL AND c.oid <> v_cm
    UNION ALL
    SELECT 'pol|' || p.polrelid::regclass || '|' || p.polname || '|' || p.polcmd::text || '|' || p.polpermissive || '|' || p.polroles::text
           || '|' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    WHERE c.relnamespace = 'public'::regnamespace AND p.polrelid <> v_cm
    UNION ALL
    SELECT 'fn|' || p.oid::regprocedure || '|' || md5(pg_get_functiondef(p.oid)) || '|' || coalesce(p.proacl::text, '') || '|' || pg_get_userbyid(p.proowner)
    FROM pg_proc p
    WHERE p.pronamespace IN ('public'::regnamespace, coalesce(to_regnamespace('auth'), 0::oid)) AND p.prokind IN ('f', 'p', 'w') AND p.oid <> v_fn
    UNION ALL
    SELECT 'defacl|' || pg_get_userbyid(d.defaclrole) || '|' || d.defaclnamespace || '|' || d.defaclobjtype::text || '|' || d.defaclacl::text
    FROM pg_default_acl d
    UNION ALL
    SELECT 'ns|' || n.nspname || '|' || coalesce(n.nspacl::text, '') FROM pg_namespace n WHERE n.nspname IN ('public', 'auth')) s;
  IF v_md5 IS DISTINCT FROM current_setting('cmh.other') THEN
    RAISE EXCEPTION 'CMH postcondition failed: a relation, policy (incl. topic access), function, default privilege or schema ACL outside the approved changes changed.';
  END IF;

  PERFORM set_config('cmh.applied', 'S2.0A.3', true);
  RAISE NOTICE 'CMH S2.0A.3: preconditions and postconditions passed for company_member, company_member_topic_access and get_company_members_with_emails.';
END
$cmh_postcondition$;
-- <<< CMH MIGRATION BODY END (S2.0A.3)

-- ============================================================ 5. Regression: before vs after (same fixtures)
DO $cmhdr_regression$
DECLARE
  v_a uuid := pg_temp.cmhdr_c('a');
  v_post text;
  v_json jsonb;
  v_expected_ids text;
BEGIN
  PERFORM pg_temp.cmhdr_assert_eq('regression.email.owner',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text, pg_temp.cmhdr_email_sql(v_a), 'query'), pg_temp.cmhdr_get('pre.email.owner'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.email.viewer',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('viewer_a')::text, pg_temp.cmhdr_email_sql(v_a), 'query'), pg_temp.cmhdr_get('pre.email.viewer'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.discovery.multi',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('multi')::text, pg_temp.cmhdr_discovery_sql(), 'query'), pg_temp.cmhdr_get('pre.discovery.multi'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.discovery.owner_a',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text, pg_temp.cmhdr_discovery_sql(), 'query'), pg_temp.cmhdr_get('pre.discovery.owner_a'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_members.viewer',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('viewer_a')::text,
      format('SELECT count(*)::text FROM public.company_member WHERE company_id = %L::uuid', v_a), 'query'), pg_temp.cmhdr_get('pre.visible_members.viewer'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_members.outsider',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
      format('SELECT count(*)::text FROM public.company_member WHERE company_id = %L::uuid', v_a), 'query'), pg_temp.cmhdr_get('pre.visible_members.outsider'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_topics.viewer',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('viewer_a')::text,
      format('SELECT count(*)::text FROM public.company_member_topic_access t WHERE t.company_member_id IN (%L::uuid, %L::uuid)',
             pg_temp.cmhdr_m('a', 'editor_a'), pg_temp.cmhdr_m('a', 'multi')), 'query'), pg_temp.cmhdr_get('pre.visible_topics.viewer'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_topics.outsider',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
      format('SELECT count(*)::text FROM public.company_member_topic_access t WHERE t.company_member_id IN (%L::uuid, %L::uuid)',
             pg_temp.cmhdr_m('a', 'editor_a'), pg_temp.cmhdr_m('a', 'multi')), 'query'), pg_temp.cmhdr_get('pre.visible_topics.outsider'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.reports.multi',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('multi')::text,
      format('SELECT coalesce(string_agg(id::text, '','' ORDER BY id::text COLLATE "C"), ''<none>'') FROM public.report WHERE id IN (%L::uuid, %L::uuid)',
             pg_temp.cmhdr_get('r.a'), pg_temp.cmhdr_get('r.b')), 'query'), pg_temp.cmhdr_get('pre.reports.multi'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.reports.outsider',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text,
      format('SELECT coalesce(string_agg(id::text, '','' ORDER BY id::text COLLATE "C"), ''<none>'') FROM public.report WHERE id IN (%L::uuid, %L::uuid)',
             pg_temp.cmhdr_get('r.a'), pg_temp.cmhdr_get('r.b')), 'query'), pg_temp.cmhdr_get('pre.reports.outsider'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.cta.owner',
    pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')),
    pg_temp.cmhdr_get('pre.cta.owner'));
  PERFORM pg_temp.cmhdr_assert_eq('regression.cta.editor',
    pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('editor_a')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')),
    pg_temp.cmhdr_get('pre.cta.editor'));
  -- After the change: owner and editor CTA v2 calls succeed with non-null results, and the multi-company user
  -- still sees both fixture reports (explicit, in addition to the before/after equality above).
  PERFORM pg_temp.cmhdr_expect('post.cta.owner.ok',
    pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('owner_a')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')), 'ok');
  PERFORM pg_temp.cmhdr_expect('post.cta.editor.ok',
    pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('editor_a')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')), 'ok');
  PERFORM pg_temp.cmhdr_assert_eq('post.reports.multi.both',
    pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('multi')::text,
      format('SELECT coalesce(string_agg(id::text, '','' ORDER BY id::text COLLATE "C"), ''<none>'') FROM public.report WHERE id IN (%L::uuid, %L::uuid)',
             pg_temp.cmhdr_get('r.a'), pg_temp.cmhdr_get('r.b')), 'query'),
    'ok:' || (SELECT string_agg(x, ',' ORDER BY x COLLATE "C") FROM (VALUES (pg_temp.cmhdr_get('r.a')), (pg_temp.cmhdr_get('r.b'))) v(x)));
  PERFORM pg_temp.cmhdr_assert_eq('regression.cta.outsider',
    pg_temp.cmhdr_cta_norm(pg_temp.cmhdr_probe('authenticated', pg_temp.cmhdr_u('outsider')::text, pg_temp.cmhdr_cta_sql(pg_temp.cmhdr_get('r.a')::uuid), 'query')),
    pg_temp.cmhdr_get('pre.cta.outsider'));

  -- Sanity of the compared values (so that equality is meaningful).
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_members.viewer.value', pg_temp.cmhdr_get('pre.visible_members.viewer'), 'ok:7');
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_members.outsider.value', pg_temp.cmhdr_get('pre.visible_members.outsider'), 'ok:0');
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_topics.viewer.value', pg_temp.cmhdr_get('pre.visible_topics.viewer'), 'ok:2');
  PERFORM pg_temp.cmhdr_assert_eq('regression.visible_topics.outsider.value', pg_temp.cmhdr_get('pre.visible_topics.outsider'), 'ok:0');
  PERFORM pg_temp.cmhdr_assert_eq('regression.reports.outsider.value', pg_temp.cmhdr_get('pre.reports.outsider'), 'ok:<none>');
  PERFORM pg_temp.cmhdr_assert_eq('regression.discovery.multi.value', pg_temp.cmhdr_get('pre.discovery.multi'),
    'ok:' || (SELECT string_agg(x, ',' ORDER BY x COLLATE "C") FROM (VALUES (pg_temp.cmhdr_c('a')::text || ':viewer'), (pg_temp.cmhdr_c('b')::text || ':admin')) v(x)));

  -- Authorized e-mail listing: JSON shape, completeness and created_at ordering.
  v_post := pg_temp.cmhdr_get('pre.email.owner');
  v_json := substr(v_post, 4)::jsonb;
  IF jsonb_typeof(v_json) <> 'array' OR jsonb_array_length(v_json) <> 7
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_json) e
                WHERE (SELECT array_agg(k ORDER BY k COLLATE "C") FROM jsonb_object_keys(e) k)
                      IS DISTINCT FROM ARRAY['access_type', 'company_id', 'created_at', 'id', 'invited_at', 'invited_by', 'role', 'user_email', 'user_id'])
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_json) e WHERE e->>'user_email' IS NULL OR (e->>'company_id')::uuid <> v_a) THEN
    RAISE EXCEPTION '[regression.email.shape] unexpected member listing: %', v_post;
  END IF;
  SELECT string_agg(m.id::text, ',' ORDER BY m.created_at) INTO v_expected_ids FROM public.company_member m WHERE m.company_id = v_a;
  PERFORM pg_temp.cmhdr_assert_eq('regression.email.order',
    (SELECT string_agg(e->>'id', ',' ORDER BY o) FROM jsonb_array_elements(v_json) WITH ORDINALITY x(e, o)), v_expected_ids);
END
$cmhdr_regression$;

-- ============================================================ 6. Security: unauthorized operations
DO $cmhdr_security$
DECLARE
  v_fp text;
  v_a uuid := pg_temp.cmhdr_c('a');
BEGIN
  -- 6.1 Anonymous: no table or RPC access at all.
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('anon.cm.select',   'anon', NULL, 'SELECT count(*)::text FROM public.company_member', 'priv', 'query');
  PERFORM pg_temp.cmhdr_try('anon.cm.insert',   'anon', NULL, pg_temp.cmhdr_ins('a', 'outsider', 'owner', 'all', NULL), 'priv');
  PERFORM pg_temp.cmhdr_try('anon.cm.update',   'anon', NULL, pg_temp.cmhdr_upd('a', 'viewer_a', 'role = ''owner'''), 'priv');
  PERFORM pg_temp.cmhdr_try('anon.cm.delete',   'anon', NULL, pg_temp.cmhdr_del('a', 'viewer_a'), 'priv');
  PERFORM pg_temp.cmhdr_try('anon.cm.truncate', 'anon', NULL, 'TRUNCATE public.company_member CASCADE', 'priv');
  PERFORM pg_temp.cmhdr_try('anon.ta.select',   'anon', NULL, 'SELECT count(*)::text FROM public.company_member_topic_access', 'priv', 'query');
  PERFORM pg_temp.cmhdr_try('anon.ta.insert',   'anon', NULL, pg_temp.cmhdr_ta_ins('a', 'viewer_a', 't2', true, true), 'priv');
  PERFORM pg_temp.cmhdr_try('anon.ta.update',   'anon', NULL, pg_temp.cmhdr_ta_upd('a', 'editor_a', 't1', 'can_edit = false'), 'priv');
  PERFORM pg_temp.cmhdr_try('anon.ta.delete',   'anon', NULL, pg_temp.cmhdr_ta_del('a', 'editor_a', 't1'), 'priv');
  PERFORM pg_temp.cmhdr_try('anon.ta.truncate', 'anon', NULL, 'TRUNCATE public.company_member_topic_access', 'priv');
  PERFORM pg_temp.cmhdr_try('anon.email',       'anon', NULL, pg_temp.cmhdr_email_sql(v_a), 'priv', 'query');
  PERFORM pg_temp.cmhdr_assert_eq('anon.no_change', pg_temp.cmhdr_fp(), v_fp);

  -- 6.2 Unauthorized membership creation.
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('ins.outsider.self_viewer',        'authenticated', 'outsider', pg_temp.cmhdr_ins('a', 'outsider', 'viewer', 'all', 'outsider'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.outsider.self_owner',         'authenticated', 'outsider', pg_temp.cmhdr_ins('a', 'outsider', 'owner', 'all', 'outsider'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.outsider.self_admin',         'authenticated', 'outsider', pg_temp.cmhdr_ins('a', 'outsider', 'admin', 'all', 'outsider'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.outsider.self_no_inviter',    'authenticated', 'outsider', pg_temp.cmhdr_ins('a', 'outsider', 'viewer', 'all', NULL), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.outsider.other_user',         'authenticated', 'outsider', pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'outsider'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.editor.adds_member',          'authenticated', 'editor_a', pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'editor_a'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.viewer.adds_member',          'authenticated', 'viewer_a', pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'viewer_a'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.admin.assigns_owner',         'authenticated', 'admin_a',  pg_temp.cmhdr_ins('a', 'inv1', 'owner', 'all', 'admin_a'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.admin.spoofed_inviter',       'authenticated', 'admin_a',  pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'owner_a'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.owner.null_inviter',          'authenticated', 'owner_a',  pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', NULL), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.other_company_admin.into_a',  'authenticated', 'multi',    pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'multi'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.other_company_owner.into_a',  'authenticated', 'owner_b',  pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'owner_b'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.other_company_owner.self_a',  'authenticated', 'owner_b',  pg_temp.cmhdr_ins('a', 'owner_b', 'owner', 'all', 'owner_b'), 'rls');
  PERFORM pg_temp.cmhdr_try('ins.no_identity',                 'authenticated', NULL,       pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', NULL), 'rls');
  PERFORM pg_temp.cmhdr_assert_eq('ins.no_change', pg_temp.cmhdr_fp(), v_fp);
  PERFORM pg_temp.cmhdr_assert_eq('ins.outsider_absent', pg_temp.cmhdr_state('a', 'outsider'), '<none>');

  -- 6.3 Role escalation, owner protection, editor / viewer management.
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('upd.admin.promote_other_admin', 'authenticated', 'admin_a',    pg_temp.cmhdr_upd('a', 'admin2_a', 'role = ''owner'''), 'rls');
  PERFORM pg_temp.cmhdr_try('upd.admin.promote_self',        'authenticated', 'admin_a',    pg_temp.cmhdr_upd('a', 'admin_a', 'role = ''owner'''), 'rls');
  PERFORM pg_temp.cmhdr_try('upd.admin.promote_editor',      'authenticated', 'admin_a',    pg_temp.cmhdr_upd('a', 'editor_a', 'role = ''owner'''), 'rls');
  PERFORM pg_temp.cmhdr_try('upd.admin.demote_owner',        'authenticated', 'admin_a',    pg_temp.cmhdr_upd('a', 'owner_a', 'role = ''viewer'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('del.admin.owner',               'authenticated', 'admin_a',    pg_temp.cmhdr_del('a', 'owner_a'), 'filtered');
  PERFORM pg_temp.cmhdr_try('upd.owner.modify_co_owner',     'authenticated', 'owner_a',    pg_temp.cmhdr_upd('a', 'co_owner_a', 'role = ''admin'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('upd.owner.co_owner_access',     'authenticated', 'owner_a',    pg_temp.cmhdr_upd('a', 'co_owner_a', 'access_type = ''selected'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('del.owner.co_owner',            'authenticated', 'owner_a',    pg_temp.cmhdr_del('a', 'co_owner_a'), 'filtered');
  PERFORM pg_temp.cmhdr_try('upd.owner.self_demote',         'authenticated', 'owner_a',    pg_temp.cmhdr_upd('a', 'owner_a', 'role = ''admin'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('del.owner.self',                'authenticated', 'owner_a',    pg_temp.cmhdr_del('a', 'owner_a'), 'filtered');
  PERFORM pg_temp.cmhdr_try('upd.editor.other_role',         'authenticated', 'editor_a',   pg_temp.cmhdr_upd('a', 'viewer_a', 'role = ''editor'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('upd.editor.self_access',        'authenticated', 'editor_a',   pg_temp.cmhdr_upd('a', 'editor_a', 'access_type = ''all'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('upd.viewer.self_role',          'authenticated', 'viewer_a',   pg_temp.cmhdr_upd('a', 'viewer_a', 'role = ''admin'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('del.viewer.editor',             'authenticated', 'viewer_a',   pg_temp.cmhdr_del('a', 'editor_a'), 'filtered');
  PERFORM pg_temp.cmhdr_try('del.editor.self',               'authenticated', 'editor_a',   pg_temp.cmhdr_del('a', 'editor_a'), 'filtered');
  PERFORM pg_temp.cmhdr_assert_eq('upd.no_change', pg_temp.cmhdr_fp(), v_fp);
  PERFORM pg_temp.cmhdr_assert_eq('upd.owner_a_intact', pg_temp.cmhdr_state('a', 'owner_a'), 'owner/all');
  PERFORM pg_temp.cmhdr_assert_eq('upd.co_owner_intact', pg_temp.cmhdr_state('a', 'co_owner_a'), 'owner/all');
  PERFORM pg_temp.cmhdr_assert_eq('upd.admin_a_intact', pg_temp.cmhdr_state('a', 'admin_a'), 'admin/all');

  -- 6.4 Membership identity and invitation provenance (column privileges; owners included).
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('ident.owner.user_id',      'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', format('user_id = %L::uuid', pg_temp.cmhdr_u('outsider'))), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.owner.company_id',   'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', format('company_id = %L::uuid', pg_temp.cmhdr_c('b'))), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.owner.invited_by',   'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', format('invited_by = %L::uuid', pg_temp.cmhdr_u('admin_a'))), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.owner.invited_at',   'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', 'invited_at = now()'), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.owner.created_at',   'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', 'created_at = now()'), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.owner.id',           'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', 'id = gen_random_uuid()'), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.owner.role_and_user','authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'viewer_a', format('role = ''editor'', user_id = %L::uuid', pg_temp.cmhdr_u('inv1'))), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.admin.user_id',      'authenticated', 'admin_a', pg_temp.cmhdr_upd('a', 'editor_a', format('user_id = %L::uuid', pg_temp.cmhdr_u('inv1'))), 'priv');
  PERFORM pg_temp.cmhdr_try('ident.admin.company_id',   'authenticated', 'multi',   pg_temp.cmhdr_upd('b', 'owner_b', format('company_id = %L::uuid', pg_temp.cmhdr_c('a'))), 'priv');
  PERFORM pg_temp.cmhdr_assert_eq('ident.no_change', pg_temp.cmhdr_fp(), v_fp);

  -- 6.5 Cross-company update / delete.
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('xco.owner_b.update_a',     'authenticated', 'owner_b', pg_temp.cmhdr_upd('a', 'viewer_a', 'role = ''editor'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.owner_b.delete_a',     'authenticated', 'owner_b', pg_temp.cmhdr_del('a', 'viewer_a'), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.admin_b.update_a',     'authenticated', 'multi',   pg_temp.cmhdr_upd('a', 'editor_a', 'role = ''viewer'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.admin_b.delete_a',     'authenticated', 'multi',   pg_temp.cmhdr_del('a', 'editor_a'), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.admin_a.update_b',     'authenticated', 'admin_a', pg_temp.cmhdr_upd('b', 'multi', 'role = ''viewer'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.admin_a.delete_b',     'authenticated', 'admin_a', pg_temp.cmhdr_del('b', 'multi'), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.outsider.update_a',    'authenticated', 'outsider', pg_temp.cmhdr_upd('a', 'viewer_a', 'role = ''admin'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('xco.outsider.delete_a',    'authenticated', 'outsider', pg_temp.cmhdr_del('a', 'viewer_a'), 'filtered');
  PERFORM pg_temp.cmhdr_assert_eq('xco.no_change', pg_temp.cmhdr_fp(), v_fp);

  -- 6.6 Non-RLS privileges.
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('priv.owner.truncate_cm', 'authenticated', 'owner_a', 'TRUNCATE public.company_member CASCADE', 'priv');
  PERFORM pg_temp.cmhdr_try('priv.owner.truncate_ta', 'authenticated', 'owner_a', 'TRUNCATE public.company_member_topic_access', 'priv');
  PERFORM pg_temp.cmhdr_assert_eq('priv.no_change', pg_temp.cmhdr_fp(), v_fp);

  -- 6.7 E-mail RPC: uniform 42501, no privileged bypass.
  PERFORM pg_temp.cmhdr_try('email.outsider',        'authenticated', 'outsider', pg_temp.cmhdr_email_sql(v_a), 'authz', 'query');
  PERFORM pg_temp.cmhdr_try('email.other_company',   'authenticated', 'owner_b',  pg_temp.cmhdr_email_sql(v_a), 'authz', 'query');
  PERFORM pg_temp.cmhdr_try('email.unknown_company', 'authenticated', 'owner_a',  pg_temp.cmhdr_email_sql(gen_random_uuid()), 'authz', 'query');
  PERFORM pg_temp.cmhdr_try('email.null_company',    'authenticated', 'owner_a',  'SELECT public.get_company_members_with_emails(NULL::uuid)::text', 'authz', 'query');
  PERFORM pg_temp.cmhdr_try('email.no_identity',     'authenticated', NULL,       pg_temp.cmhdr_email_sql(v_a), 'authz', 'query');
  PERFORM pg_temp.cmhdr_try('email.service_role',    'service_role',  NULL,       pg_temp.cmhdr_email_sql(v_a), 'authz', 'query');
  PERFORM pg_temp.cmhdr_try('email.postgres',        'postgres',      NULL,       pg_temp.cmhdr_email_sql(v_a), 'authz', 'query');

  -- 6.8 Topic permissions (policies not changed by this migration; failures here are pre-existing).
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('ta.editor.insert_self',        'authenticated', 'editor_a', pg_temp.cmhdr_ta_ins('a', 'editor_a', 't2', true, true), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.viewer.insert_other',       'authenticated', 'viewer_a', pg_temp.cmhdr_ta_ins('a', 'editor_a', 't2', true, true), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.owner_b.insert_a',          'authenticated', 'owner_b',  pg_temp.cmhdr_ta_ins('a', 'editor_a', 't2', true, true), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.admin_b.insert_a',          'authenticated', 'multi',    pg_temp.cmhdr_ta_ins('a', 'editor_a', 't2', true, true), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.editor.update_self',        'authenticated', 'editor_a', pg_temp.cmhdr_ta_upd('a', 'editor_a', 't1', 'can_view = false'), 'filtered');
  PERFORM pg_temp.cmhdr_try('ta.viewer.update_other',       'authenticated', 'viewer_a', pg_temp.cmhdr_ta_upd('a', 'editor_a', 't1', 'can_edit = false'), 'filtered');
  PERFORM pg_temp.cmhdr_try('ta.owner_b.update_a',          'authenticated', 'owner_b',  pg_temp.cmhdr_ta_upd('a', 'editor_a', 't1', 'can_edit = false'), 'filtered');
  PERFORM pg_temp.cmhdr_try('ta.owner_b.delete_a',          'authenticated', 'owner_b',  pg_temp.cmhdr_ta_del('a', 'editor_a', 't1'), 'filtered');
  PERFORM pg_temp.cmhdr_try('ta.admin_b.upsert_a',          'authenticated', 'multi',    pg_temp.cmhdr_ta_upsert('a', 'editor_a', 't1', true, false), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.admin_a.reassign_to_b',     'authenticated', 'admin_a',
    pg_temp.cmhdr_ta_upd('a', 'editor_a', 't1', format('company_member_id = %L::uuid', pg_temp.cmhdr_m('b', 'owner_b'))), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.owner_b.reassign_to_a',     'authenticated', 'owner_b',
    pg_temp.cmhdr_ta_upd('b', 'multi', 't2', format('company_member_id = %L::uuid', pg_temp.cmhdr_m('a', 'editor_a'))), 'rls');
  PERFORM pg_temp.cmhdr_try('ta.outsider.read_a',           'authenticated', 'outsider',
    format('SELECT count(*)::text FROM public.company_member_topic_access WHERE company_member_id = %L::uuid', pg_temp.cmhdr_m('a', 'editor_a')), 'ok:0', 'query');
  PERFORM pg_temp.cmhdr_try('ta.owner_b.read_a',            'authenticated', 'owner_b',
    format('SELECT count(*)::text FROM public.company_member_topic_access WHERE company_member_id = %L::uuid', pg_temp.cmhdr_m('a', 'editor_a')), 'ok:0', 'query');
  PERFORM pg_temp.cmhdr_assert_eq('ta.no_change', pg_temp.cmhdr_fp(), v_fp);
  PERFORM pg_temp.cmhdr_assert_eq('ta.editor_t1_intact', pg_temp.cmhdr_ta_state('a', 'editor_a', 't1'), 'true/true');

  -- 6.9 Membership creation metadata: id / created_at only from the database, invited_by = caller.
  v_fp := pg_temp.cmhdr_fp();
  PERFORM pg_temp.cmhdr_try('c1.owner.explicit_id', 'authenticated', 'owner_a',
    format('INSERT INTO public.company_member (id, company_id, user_id, role, access_type, invited_by, invited_at) VALUES (gen_random_uuid(), %L::uuid, %L::uuid, ''viewer'', ''all'', %L::uuid, now())',
           v_a, pg_temp.cmhdr_u('inv1'), pg_temp.cmhdr_u('owner_a')), 'priv');
  PERFORM pg_temp.cmhdr_try('c1.owner.explicit_created_at', 'authenticated', 'owner_a',
    format('INSERT INTO public.company_member (company_id, user_id, role, access_type, invited_by, invited_at, created_at) VALUES (%L::uuid, %L::uuid, ''viewer'', ''all'', %L::uuid, now(), now() - interval ''1 year'')',
           v_a, pg_temp.cmhdr_u('inv1'), pg_temp.cmhdr_u('owner_a')), 'priv');
  PERFORM pg_temp.cmhdr_try('c1.owner.explicit_id_and_created_at', 'authenticated', 'owner_a',
    format('INSERT INTO public.company_member (id, company_id, user_id, role, access_type, invited_by, invited_at, created_at) VALUES (gen_random_uuid(), %L::uuid, %L::uuid, ''viewer'', ''all'', %L::uuid, now(), now())',
           v_a, pg_temp.cmhdr_u('inv1'), pg_temp.cmhdr_u('owner_a')), 'priv');
  PERFORM pg_temp.cmhdr_try('c1.admin.explicit_id', 'authenticated', 'admin_a',
    format('INSERT INTO public.company_member (id, company_id, user_id, role, access_type, invited_by, invited_at) VALUES (gen_random_uuid(), %L::uuid, %L::uuid, ''viewer'', ''all'', %L::uuid, now())',
           v_a, pg_temp.cmhdr_u('inv1'), pg_temp.cmhdr_u('admin_a')), 'priv');
  PERFORM pg_temp.cmhdr_try('c1.admin.explicit_created_at', 'authenticated', 'admin_a',
    format('INSERT INTO public.company_member (company_id, user_id, role, access_type, invited_by, invited_at, created_at) VALUES (%L::uuid, %L::uuid, ''viewer'', ''all'', %L::uuid, now(), now())',
           v_a, pg_temp.cmhdr_u('inv1'), pg_temp.cmhdr_u('admin_a')), 'priv');
  PERFORM pg_temp.cmhdr_try('c1.owner.forged_invited_by', 'authenticated', 'owner_a', pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'co_owner_a'), 'rls');
  PERFORM pg_temp.cmhdr_try('c1.admin.forged_invited_by', 'authenticated', 'admin_a', pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'admin2_a'), 'rls');
  PERFORM pg_temp.cmhdr_try('c1.owner.invited_by_invitee', 'authenticated', 'owner_a', pg_temp.cmhdr_ins('a', 'inv1', 'viewer', 'all', 'inv1'), 'rls');
  PERFORM pg_temp.cmhdr_assert_eq('c1.no_change', pg_temp.cmhdr_fp(), v_fp);
  PERFORM pg_temp.cmhdr_assert_eq('c1.inv1_absent', pg_temp.cmhdr_state('a', 'inv1'), '<none>');
END
$cmhdr_security$;

-- ============================================================ 7. Legitimate operations
DO $cmhdr_legit$
DECLARE
  v text;
  v_json jsonb;
  v_a uuid := pg_temp.cmhdr_c('a');
BEGIN
  -- 7.1 Company bootstrap through create_company (atomic company + initial owner).
  v := pg_temp.cmhdr_try('legit.create_company.new_user', 'authenticated', 'new_creator',
         'SELECT (public.create_company(''CMH dry-run company D'', ''SK''))->>''company_id''', 'ok', 'query');
  PERFORM pg_temp.cmhdr_add_fx('d', substr(v, 4)::uuid);
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.new_user.owner', pg_temp.cmhdr_state('d', 'new_creator'), 'owner/all');
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.new_user.single_member',
    (SELECT count(*)::text FROM public.company_member WHERE company_id = pg_temp.cmhdr_c('d')), '1');
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.new_user.company',
    (SELECT c.name || '|' || c.user_id FROM public.company c WHERE c.id = pg_temp.cmhdr_c('d')), 'CMH dry-run company D|' || pg_temp.cmhdr_u('new_creator'));

  v := pg_temp.cmhdr_try('legit.create_company.viewer_elsewhere', 'authenticated', 'viewer_a',
         'SELECT (public.create_company(''CMH dry-run company C'', ''SK''))->>''company_id''', 'ok', 'query');
  PERFORM pg_temp.cmhdr_add_fx('c', substr(v, 4)::uuid);
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.viewer_elsewhere.owner_c', pg_temp.cmhdr_state('c', 'viewer_a'), 'owner/all');
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.viewer_elsewhere.still_viewer_a', pg_temp.cmhdr_state('a', 'viewer_a'), 'viewer/all');

  v := pg_temp.cmhdr_try('legit.create_company.existing_owner', 'authenticated', 'owner_a',
         'SELECT (public.create_company(''CMH dry-run company E'', ''SK''))->>''company_id''', 'ok', 'query');
  PERFORM pg_temp.cmhdr_add_fx('e', substr(v, 4)::uuid);
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.existing_owner.owner_e', pg_temp.cmhdr_state('e', 'owner_a'), 'owner/all');
  PERFORM pg_temp.cmhdr_assert_eq('legit.create_company.existing_owner.still_owner_a', pg_temp.cmhdr_state('a', 'owner_a'), 'owner/all');

  -- 7.2 Owner adds owner / admin / editor / viewer. inv1 uses the invitation route's exact column list and
  --     returns the full row (supabase-js .insert(...).select()); id and created_at come from the database.
  v := pg_temp.cmhdr_try('legit.owner.add_owner_returning', 'authenticated', 'owner_a',
    pg_temp.cmhdr_ins('a', 'inv1', 'owner', 'all', 'owner_a')
      || ' RETURNING concat_ws(''|'', id, company_id, user_id, role, access_type, invited_by, invited_at, created_at)', 'ok', 'query');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.add_owner_returning.full_row', substr(v, 4),
    (SELECT concat_ws('|', m.id, m.company_id, m.user_id, m.role, m.access_type, m.invited_by, m.invited_at, m.created_at)
       FROM public.company_member m WHERE m.id = pg_temp.cmhdr_m('a', 'inv1')));
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.add_owner.db_generated_id',
    (SELECT (m.id IS NOT NULL AND m.id::text = split_part(substr(v, 4), '|', 1))::text FROM public.company_member m WHERE m.id = pg_temp.cmhdr_m('a', 'inv1')), 'true');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.add_owner.db_generated_created_at',
    (SELECT (m.created_at IS NOT NULL
             AND abs(extract(epoch FROM (m.created_at::timestamptz - now()))) < 300
             AND m.created_at > (SELECT max(f.created_at) FROM public.company_member f
                                  WHERE f.company_id = pg_temp.cmhdr_c('a') AND f.id <> m.id))::text
       FROM public.company_member m WHERE m.id = pg_temp.cmhdr_m('a', 'inv1')), 'true');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.add_owner.state', pg_temp.cmhdr_state('a', 'inv1'), 'owner/all');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.add_owner.provenance',
    (SELECT invited_by::text FROM public.company_member WHERE id = pg_temp.cmhdr_m('a', 'inv1')), pg_temp.cmhdr_u('owner_a')::text);
  -- invited_at is still caller-supplied (documented S2.0A.4 limitation): a back-dated value is accepted.
  PERFORM pg_temp.cmhdr_try('legit.owner.add_admin',  'authenticated', 'owner_a',
    replace(pg_temp.cmhdr_ins('a', 'inv2', 'admin', 'all', 'owner_a'), ', now())', ', ''2000-01-01 00:00:00'')'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('limitation.invited_at_caller_supplied',
    (SELECT invited_at::date::text FROM public.company_member WHERE id = pg_temp.cmhdr_m('a', 'inv2')), '2000-01-01');
  PERFORM pg_temp.cmhdr_try('legit.owner.add_editor', 'authenticated', 'owner_a', pg_temp.cmhdr_ins('a', 'inv3', 'editor', 'selected', 'owner_a'), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.owner.add_viewer_existing_user', 'authenticated', 'owner_a', pg_temp.cmhdr_ins('a', 'inv4', 'viewer', 'all', 'owner_a'), 'changed');

  -- 7.3 Admin adds admin / editor / viewer.
  PERFORM pg_temp.cmhdr_try('legit.admin.add_admin',  'authenticated', 'admin_a', pg_temp.cmhdr_ins('a', 'inv5', 'admin', 'all', 'admin_a'), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.admin.add_editor', 'authenticated', 'admin_a', pg_temp.cmhdr_ins('a', 'inv6', 'editor', 'selected', 'admin_a'), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.admin.add_viewer', 'authenticated', 'admin_a', pg_temp.cmhdr_ins('a', 'inv7', 'viewer', 'all', 'admin_a'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.admin.adds.state',
    pg_temp.cmhdr_state('a', 'inv5') || ',' || pg_temp.cmhdr_state('a', 'inv6') || ',' || pg_temp.cmhdr_state('a', 'inv7'), 'admin/all,editor/selected,viewer/all');

  -- 7.4 New user: the server route obtains the auth user from inviteUserByEmail (simulated here, no e-mail), then inserts.
  PERFORM pg_temp.cmhdr_put('u.inv_new', gen_random_uuid()::text);
  INSERT INTO auth.users (id, email, aud, role)
  VALUES (pg_temp.cmhdr_u('inv_new'), 'cmhdr-inv_new-' || left(pg_temp.cmhdr_u('inv_new')::text, 8) || '@example.invalid', 'authenticated', 'authenticated');
  PERFORM pg_temp.cmhdr_try('legit.owner.add_new_user', 'authenticated', 'owner_a', pg_temp.cmhdr_ins('a', 'inv_new', 'viewer', 'all', 'owner_a'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.add_new_user.state', pg_temp.cmhdr_state('a', 'inv_new'), 'viewer/all');

  -- 7.5 Owner promotes a non-owner to owner; the new owner row is then protected.
  PERFORM pg_temp.cmhdr_try('legit.owner.promote_to_owner', 'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'inv4', 'role = ''owner'''), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.promote_to_owner.state', pg_temp.cmhdr_state('a', 'inv4'), 'owner/all');
  PERFORM pg_temp.cmhdr_try('legit.owner.promoted_owner_protected', 'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'inv4', 'role = ''viewer'''), 'filtered');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.promoted_owner_protected.state', pg_temp.cmhdr_state('a', 'inv4'), 'owner/all');

  -- 7.6 Owner / admin update role and access_type of non-owners (incl. another admin).
  PERFORM pg_temp.cmhdr_try('legit.owner.update_access', 'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'inv3', 'access_type = ''all'''), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.owner.update_role',   'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'inv3', 'role = ''viewer'''), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.owner.update.state', pg_temp.cmhdr_state('a', 'inv3'), 'viewer/all');
  PERFORM pg_temp.cmhdr_try('legit.admin.update_both',   'authenticated', 'admin_a', pg_temp.cmhdr_upd('a', 'inv7', 'role = ''editor'', access_type = ''selected'''), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.admin.update_both.state', pg_temp.cmhdr_state('a', 'inv7'), 'editor/selected');
  PERFORM pg_temp.cmhdr_try('legit.admin.demote_other_admin', 'authenticated', 'admin_a', pg_temp.cmhdr_upd('a', 'inv5', 'role = ''editor'''), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.admin.demote_other_admin.state', pg_temp.cmhdr_state('a', 'inv5'), 'editor/all');
  PERFORM pg_temp.cmhdr_try('legit.owner.promote_to_admin', 'authenticated', 'owner_a', pg_temp.cmhdr_upd('a', 'inv6', 'role = ''admin'''), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.admin.adjust_admin_back', 'authenticated', 'admin_a', pg_temp.cmhdr_upd('a', 'inv6', 'role = ''editor'''), 'changed');

  -- 7.7 Admin self-demotion; afterwards no management rights remain.
  PERFORM pg_temp.cmhdr_try('legit.admin.self_demote', 'authenticated', 'admin2_a', pg_temp.cmhdr_upd('a', 'admin2_a', 'role = ''viewer'''), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.admin.self_demote.state', pg_temp.cmhdr_state('a', 'admin2_a'), 'viewer/all');
  PERFORM pg_temp.cmhdr_try('legit.admin.self_demote.no_rights_left', 'authenticated', 'admin2_a', pg_temp.cmhdr_upd('a', 'inv6', 'role = ''viewer'''), 'filtered');

  -- 7.8 Owner / admin delete non-owner memberships.
  PERFORM pg_temp.cmhdr_try('legit.owner.delete_member', 'authenticated', 'owner_a', pg_temp.cmhdr_del('a', 'inv7'), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.admin.delete_member', 'authenticated', 'admin_a', pg_temp.cmhdr_del('a', 'inv6'), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.admin.delete_former_admin', 'authenticated', 'admin_a', pg_temp.cmhdr_del('a', 'inv5'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.delete.state',
    pg_temp.cmhdr_state('a', 'inv5') || ',' || pg_temp.cmhdr_state('a', 'inv6') || ',' || pg_temp.cmhdr_state('a', 'inv7'), '<none>,<none>,<none>');

  -- 7.9 Topic permissions: insert, PostgREST upsert (update and insert paths), update, read, delete.
  PERFORM pg_temp.cmhdr_try('legit.ta.owner.insert', 'authenticated', 'owner_a', pg_temp.cmhdr_ta_ins('a', 'inv3', 't1', true, false), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.ta.admin.upsert_existing', 'authenticated', 'admin_a', pg_temp.cmhdr_ta_upsert('a', 'inv3', 't1', true, true), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.ta.admin.upsert_existing.state', pg_temp.cmhdr_ta_state('a', 'inv3', 't1'), 'true/true');
  PERFORM pg_temp.cmhdr_try('legit.ta.admin.upsert_new', 'authenticated', 'admin_a', pg_temp.cmhdr_ta_upsert('a', 'inv3', 't2', true, false), 'changed');
  PERFORM pg_temp.cmhdr_try('legit.ta.admin.update', 'authenticated', 'admin_a', pg_temp.cmhdr_ta_upd('a', 'inv3', 't2', 'can_view = false'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.ta.admin.update.state', pg_temp.cmhdr_ta_state('a', 'inv3', 't2'), 'false/false');
  PERFORM pg_temp.cmhdr_try('legit.ta.viewer.reads_company', 'authenticated', 'viewer_a',
    format('SELECT count(*)::text FROM public.company_member_topic_access t WHERE t.company_member_id IN (SELECT m.id FROM public.company_member m WHERE m.company_id = %L::uuid)', v_a),
    'ok:' || (SELECT count(*) FROM public.company_member_topic_access t JOIN public.company_member m ON m.id = t.company_member_id WHERE m.company_id = v_a), 'query');
  PERFORM pg_temp.cmhdr_try('legit.ta.editor.reads_own', 'authenticated', 'editor_a',
    format('SELECT count(*)::text FROM public.company_member_topic_access WHERE company_member_id = %L::uuid', pg_temp.cmhdr_m('a', 'editor_a')), 'ok:1', 'query');
  PERFORM pg_temp.cmhdr_try('legit.ta.admin.delete', 'authenticated', 'admin_a', pg_temp.cmhdr_ta_del('a', 'inv3', 't2'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('legit.ta.admin.delete.state', pg_temp.cmhdr_ta_state('a', 'inv3', 't2'), '<none>');

  -- 7.10 Authorized member listing with e-mails.
  v := pg_temp.cmhdr_try('legit.email.owner', 'authenticated', 'owner_a', pg_temp.cmhdr_email_sql(v_a), 'ok', 'query');
  v_json := substr(v, 4)::jsonb;
  PERFORM pg_temp.cmhdr_assert_eq('legit.email.owner.complete', jsonb_array_length(v_json)::text,
    (SELECT count(*)::text FROM public.company_member WHERE company_id = v_a));
  PERFORM pg_temp.cmhdr_assert_eq('legit.email.owner.emails_present',
    (SELECT count(*)::text FROM jsonb_array_elements(v_json) e WHERE e->>'user_email' LIKE 'cmhdr-%@example.invalid'), jsonb_array_length(v_json)::text);
  PERFORM pg_temp.cmhdr_try('legit.email.viewer_same_result', 'authenticated', 'viewer_a', pg_temp.cmhdr_email_sql(v_a), v, 'query');
  v := pg_temp.cmhdr_try('legit.email.new_company', 'authenticated', 'new_creator', pg_temp.cmhdr_email_sql(pg_temp.cmhdr_c('d')), 'ok', 'query');
  PERFORM pg_temp.cmhdr_assert_eq('legit.email.new_company.value',
    (SELECT string_agg(e->>'user_id' || ':' || (e->>'role'), ',') FROM jsonb_array_elements(substr(v, 4)::jsonb) e),
    pg_temp.cmhdr_u('new_creator')::text || ':owner');
END
$cmhdr_legit$;

-- ============================================================ 8. Multi-company isolation
DO $cmhdr_isolation$
DECLARE
  v_multi_a uuid := pg_temp.cmhdr_m('a', 'multi');
BEGIN
  -- multi: viewer in A, admin in B.
  PERFORM pg_temp.cmhdr_try('iso.admin_b.add_to_b',     'authenticated', 'multi', pg_temp.cmhdr_ins('b', 'inv8', 'viewer', 'all', 'multi'), 'changed');
  PERFORM pg_temp.cmhdr_try('iso.admin_b.add_to_a',     'authenticated', 'multi', pg_temp.cmhdr_ins('a', 'inv8', 'viewer', 'all', 'multi'), 'rls');
  PERFORM pg_temp.cmhdr_try('iso.admin_b.update_b',     'authenticated', 'multi', pg_temp.cmhdr_upd('b', 'inv8', 'access_type = ''selected'''), 'changed');
  PERFORM pg_temp.cmhdr_try('iso.admin_b.update_a',     'authenticated', 'multi', pg_temp.cmhdr_upd('a', 'viewer_a', 'role = ''editor'''), 'filtered');
  PERFORM pg_temp.cmhdr_try('iso.admin_b.topic_b',      'authenticated', 'multi', pg_temp.cmhdr_ta_ins('b', 'inv8', 't1', true, false), 'changed');
  PERFORM pg_temp.cmhdr_try('iso.admin_b.topic_a',      'authenticated', 'multi', pg_temp.cmhdr_ta_ins('a', 'viewer_a', 't1', true, false), 'rls');
  PERFORM pg_temp.cmhdr_assert_eq('iso.states_before_removal',
    pg_temp.cmhdr_state('a', 'multi') || ',' || pg_temp.cmhdr_state('b', 'multi') || ',' || pg_temp.cmhdr_ta_state('a', 'multi', 't1') || ',' || pg_temp.cmhdr_ta_state('b', 'multi', 't2'),
    'viewer/selected,admin/all,true/false,true/true');

  -- Removing the A membership affects nothing else.
  PERFORM pg_temp.cmhdr_try('iso.owner_a.remove_multi_from_a', 'authenticated', 'owner_a', pg_temp.cmhdr_del('a', 'multi'), 'changed');
  PERFORM pg_temp.cmhdr_assert_eq('iso.a_membership_gone', pg_temp.cmhdr_state('a', 'multi'), '<none>');
  PERFORM pg_temp.cmhdr_assert_eq('iso.a_topic_rows_cascaded',
    (SELECT count(*)::text FROM public.company_member_topic_access WHERE company_member_id = v_multi_a), '0');
  PERFORM pg_temp.cmhdr_assert_eq('iso.b_membership_kept', pg_temp.cmhdr_state('b', 'multi'), 'admin/all');
  PERFORM pg_temp.cmhdr_assert_eq('iso.b_topic_kept', pg_temp.cmhdr_ta_state('b', 'multi', 't2'), 'true/true');
  PERFORM pg_temp.cmhdr_assert_eq('iso.other_topic_rows_kept', pg_temp.cmhdr_ta_state('a', 'editor_a', 't1') || ',' || pg_temp.cmhdr_ta_state('b', 'inv8', 't1'), 'true/true,true/false');
  PERFORM pg_temp.cmhdr_try('iso.discovery_after_removal', 'authenticated', 'multi', pg_temp.cmhdr_discovery_sql(),
    'ok:' || pg_temp.cmhdr_c('b')::text || ':admin', 'query');
  PERFORM pg_temp.cmhdr_try('iso.admin_b_rights_kept', 'authenticated', 'multi', pg_temp.cmhdr_upd('b', 'inv8', 'role = ''editor'''), 'changed');
  PERFORM pg_temp.cmhdr_try('iso.reports_after_removal', 'authenticated', 'multi',
    format('SELECT coalesce(string_agg(id::text, '','' ORDER BY id::text COLLATE "C"), ''<none>'') FROM public.report WHERE id IN (%L::uuid, %L::uuid)',
           pg_temp.cmhdr_get('r.a'), pg_temp.cmhdr_get('r.b')), 'ok:' || pg_temp.cmhdr_get('r.b'), 'query');
  PERFORM pg_temp.cmhdr_assert_eq('iso.companies_and_reports_intact', (
    SELECT md5(coalesce(string_agg(x, E'\n' ORDER BY x COLLATE "C"), '')) FROM (
      SELECT to_jsonb(c)::text AS x FROM public.company c WHERE c.id IN (pg_temp.cmhdr_c('a'), pg_temp.cmhdr_c('b'))
      UNION ALL SELECT to_jsonb(r)::text FROM public.report r WHERE r.company_id IN (pg_temp.cmhdr_c('a'), pg_temp.cmhdr_c('b'))) s),
    pg_temp.cmhdr_get('pre.fx_core'));
END
$cmhdr_isolation$;

-- ============================================================ 9. Real data untouched, summary
DO $cmhdr_final$
BEGIN
  PERFORM pg_temp.cmhdr_assert_eq('final.real_data_unchanged', pg_temp.cmhdr_real_fp(), pg_temp.cmhdr_get('real_fp.start'));
  IF current_setting('cmh.applied', true) IS DISTINCT FROM 'S2.0A.3' THEN
    RAISE EXCEPTION '[final] the migration body did not complete';
  END IF;
  IF current_setting('cmhdr.n')::int < 200 THEN
    RAISE EXCEPTION '[final] only % assertions executed; the matrix is incomplete', current_setting('cmhdr.n');
  END IF;
  RAISE NOTICE 'CMH S2.0A.3 dry-run: % assertions passed; rolling back.', current_setting('cmhdr.n');
END
$cmhdr_final$;

ROLLBACK;

-- Reached only if every statement above succeeded (an error stops the script before this line).
SELECT 'PASSED: S2.0A.3 dry-run, all security, legitimate-operation, isolation and regression assertions held; everything rolled back (no COMMIT in this file).' AS dry_run_result;
