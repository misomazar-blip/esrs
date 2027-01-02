-- expose_vsme_cta_v2_synthetic_completion_answer_states_dryrun.sql  (B8 Phase 3B.1) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the 3B.1 migration (embedded verbatim between the MIGRATION
-- markers) inside ONE transaction and verifies the new
-- synthetic_completion_answer_states projection with simulated authenticated
-- identities (role + request.jwt.claims; current_user and auth.uid() asserted
-- in every call). Ends with ROLLBACK; there is no COMMIT.
--
-- All fixtures are created in this transaction with fresh UUIDs; catalogue
-- questions are discovered read-only with fail-fast checks. Run as postgres
-- (e.g. Supabase SQL editor) as one script; any failed assertion aborts.
--
-- A. The complete CTA.2 output is captured for every Country scenario and
--    user before the replacement (same transaction, identical now()) and must
--    equal the new output with ONLY synthetic_completion_answer_states
--    removed (counters, progress, continue / suggested, completion_answer_states).
-- B. Country state: Missing (empty table, country-only row, employees-only
--    row), Answered (zero and fractional counts, allocation mismatch with the
--    B1 total), N/A, Omitted, both flags (existing N/A-before-Omitted precedence).
-- C. Authorization: owner, admin and a member with Country topic access see
--    exactly one 'b8_country' key; a topic-restricted member sees none (and
--    nothing that varies with the Country data); outsider, non-member
--    report, nonexistent report, no identity and anon remain denied.
-- D. B4 unchanged (its synthetic item counted, not exposed); '{}' in every
--    other emitted section; no additional completion item.
-- E. Function properties, ACL and comment are verified by the embedded pre-
--    and postconditions; the final SELECT reports the replaced body hash
--    (ROLLBACK restores CTA.2 -- see the post-run check at the end).

BEGIN;
SET LOCAL statement_timeout = '300s';

-- ============================================================ 0. Catalogue discovery (read-only, fail fast)
DO $catalog$
DECLARE
  v_soc uuid;
  v_env uuid;
  v_n bigint;
  v_b1 uuid;
BEGIN
  SELECT count(*), min(q.topic_id::text)::uuid INTO v_n, v_soc
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND q.vsme_datapoint_id IN ('CountryOfEmploymentContractAxis',
                                'NumberOfEmployeesForCountryOfEmploymentContract',
                                'NumberOfEmployeesForCountryOfEmploymentContractTable');
  IF v_n <> 3 OR (SELECT count(DISTINCT q.topic_id) FROM public.disclosure_question q
                  WHERE q.section_code = 'B8'
                    AND q.vsme_datapoint_id IN ('CountryOfEmploymentContractAxis',
                                                'NumberOfEmployeesForCountryOfEmploymentContract',
                                                'NumberOfEmployeesForCountryOfEmploymentContractTable')) <> 1 THEN
    RAISE EXCEPTION 'dry-run setup: the three B8 Country driver questions must exist in one topic';
  END IF;
  SELECT min(q.topic_id::text)::uuid INTO v_env
  FROM public.disclosure_question q
  WHERE q.section_code = 'B4' AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', 'AmountOfEmissionToWater', 'AmountOfEmissionToSoil');
  IF v_env IS NULL OR v_env = v_soc THEN
    RAISE EXCEPTION 'dry-run setup: the B4 medium topic must exist and differ from the B8 Country topic';
  END IF;
  SELECT q.id INTO v_b1 FROM public.disclosure_question q
  WHERE q.section_code = 'B1' AND q.vsme_datapoint_id = 'NumberOfEmployees' ORDER BY q.order_index NULLS LAST, q.id LIMIT 1;
  IF v_b1 IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: the B1 NumberOfEmployees question is required (allocation mismatch scenario)';
  END IF;
  PERFORM set_config('cta3b.soc_topic', v_soc::text, true);
  PERFORM set_config('cta3b.env_topic', v_env::text, true);
  PERFORM set_config('cta3b.q_b1_total', v_b1::text, true);
  PERFORM set_config('cta3b.q_axis', (SELECT q.id::text FROM public.disclosure_question q WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'CountryOfEmploymentContractAxis'), true);
  PERFORM set_config('cta3b.q_employees', (SELECT q.id::text FROM public.disclosure_question q WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract'), true);
  PERFORM set_config('cta3b.q_table', (SELECT q.id::text FROM public.disclosure_question q WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable'), true);
END
$catalog$;

-- ============================================================ 1. Fixtures (fresh UUIDs)
DO $fixtures$
DECLARE
  k text;
  v_company uuid := gen_random_uuid();
  v_other_company uuid := gen_random_uuid();
  v_report uuid := gen_random_uuid();
  v_other_report uuid := gen_random_uuid();
  v_member uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['owner', 'admin', 'editor_soc', 'restricted', 'outsider', 'no_member'] LOOP
    PERFORM set_config('cta3b.user.' || k, gen_random_uuid()::text, true);
    INSERT INTO auth.users (id, email, aud, role)
    VALUES (current_setting('cta3b.user.' || k)::uuid, 'cta3b-' || k || '-' || left(current_setting('cta3b.user.' || k), 8) || '@example.invalid', 'authenticated', 'authenticated');
  END LOOP;
  INSERT INTO public.company (id, name, country_code) VALUES (v_company, 'CTA3B dry-run company', 'SK'), (v_other_company, 'CTA3B dry-run other company', 'SK');
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode) VALUES (v_report, v_company, 2099, 'core'), (v_other_report, v_other_company, 2099, 'core');
  PERFORM set_config('cta3b.report', v_report::text, true);
  PERFORM set_config('cta3b.other_report', v_other_report::text, true);
  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES
    (v_company, current_setting('cta3b.user.owner')::uuid, 'owner', 'all'),
    (v_company, current_setting('cta3b.user.admin')::uuid, 'admin', 'all'),
    (v_company, current_setting('cta3b.user.editor_soc')::uuid, 'editor', 'selected'),
    (v_company, current_setting('cta3b.user.restricted')::uuid, 'editor', 'selected'),
    (v_other_company, current_setting('cta3b.user.outsider')::uuid, 'owner', 'all');
  -- editor_soc: explicit access to the Country topic; restricted: only the B4 topic.
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('cta3b.user.editor_soc')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit)
  VALUES (v_member, current_setting('cta3b.soc_topic')::uuid, true, true);
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('cta3b.user.restricted')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit)
  VALUES (v_member, current_setting('cta3b.env_topic')::uuid, true, true);
END
$fixtures$;

-- Country scenario of the fixture report (as postgres).
CREATE FUNCTION pg_temp.cta3b_state(p_state text) RETURNS void LANGUAGE plpgsql AS $state$
DECLARE
  v_report uuid := current_setting('cta3b.report')::uuid;
  v_inst uuid := gen_random_uuid();
BEGIN
  DELETE FROM public.disclosure_answer WHERE report_id = v_report
    AND question_id IN (current_setting('cta3b.q_axis')::uuid, current_setting('cta3b.q_employees')::uuid,
                        current_setting('cta3b.q_table')::uuid, current_setting('cta3b.q_b1_total')::uuid);
  DELETE FROM public.report_repeatable_instance WHERE report_id = v_report AND group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE';
  IF p_state = 'empty' THEN RETURN; END IF;
  INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order, label)
  VALUES (v_inst, v_report, 'B8', 'B8_COUNTRY_EMPLOYMENT_TABLE', 'country:SK', 1, 'Country SK');
  IF p_state <> 'employees_only' THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_text, value_jsonb)
    VALUES (v_report, current_setting('cta3b.q_axis')::uuid, v_inst, 'SK', '{}'::jsonb);
  END IF;
  IF p_state <> 'country_only' THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, value_jsonb)
    VALUES (v_report, current_setting('cta3b.q_employees')::uuid, v_inst,
            CASE p_state WHEN 'complete_zero' THEN 0 WHEN 'employees_only' THEN 5 ELSE 12.5 END, '{}'::jsonb);
  END IF;
  IF p_state = 'complete_fraction' THEN
    -- Allocation mismatch (B1 total 100 vs 12.5 allocated) stays informational.
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, value_jsonb)
    VALUES (v_report, current_setting('cta3b.q_b1_total')::uuid, NULL, 100, '{}'::jsonb);
  END IF;
  IF p_state IN ('na', 'omitted', 'both') THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_jsonb)
    VALUES (v_report, current_setting('cta3b.q_table')::uuid, NULL,
            CASE p_state WHEN 'na' THEN '{"na": true}'::jsonb
                         WHEN 'omitted' THEN '{"omitted_sensitive": true}'::jsonb
                         ELSE '{"na": true, "omitted_sensitive": true}'::jsonb END);
  END IF;
END
$state$;

-- One RPC call as a simulated identity; returns the result or the denial.
-- The aborted sub-transaction of a denial also reverts the role / claims.
CREATE FUNCTION pg_temp.cta3b_call(p_user text, p_report uuid) RETURNS jsonb LANGUAGE plpgsql AS $call$
DECLARE
  v_uid text := CASE WHEN p_user IN ('anon', 'no_identity') THEN '' ELSE current_setting('cta3b.user.' || p_user) END;
  v_role text := CASE WHEN p_user = 'anon' THEN 'anon' ELSE 'authenticated' END;
  v jsonb;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', CASE WHEN v_uid = '' THEN '' ELSE json_build_object('sub', v_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', v_uid, true);
    PERFORM set_config('role', v_role, true);
    IF current_user <> v_role THEN
      RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
    END IF;
    IF v_uid = '' THEN
      IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid(); END IF;
    ELSIF auth.uid() IS DISTINCT FROM v_uid::uuid THEN
      RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
    END IF;
    SELECT to_jsonb(c) INTO v FROM public.get_vsme_ctas_for_report_v2(p_report) c;
    PERFORM set_config('role', 'none', true);
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    RETURN v;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN jsonb_build_object('sqlstate', SQLSTATE, 'message', SQLERRM);
  END;
END
$call$;

CREATE TEMP TABLE cta3b_results (phase text, scenario text, usr text, result jsonb, PRIMARY KEY (phase, scenario, usr));

CREATE FUNCTION pg_temp.cta3b_capture(p_phase text) RETURNS void LANGUAGE plpgsql AS $capture$
DECLARE
  st text;
  u text;
BEGIN
  FOREACH st IN ARRAY ARRAY['empty', 'country_only', 'employees_only', 'complete_zero', 'complete_fraction', 'na', 'omitted', 'both'] LOOP
    PERFORM pg_temp.cta3b_state(st);
    FOREACH u IN ARRAY ARRAY['owner', 'admin', 'editor_soc', 'restricted'] LOOP
      INSERT INTO cta3b_results VALUES (p_phase, st, u, pg_temp.cta3b_call(u, current_setting('cta3b.report')::uuid));
    END LOOP;
  END LOOP;
  PERFORM pg_temp.cta3b_state('complete_fraction');
  INSERT INTO cta3b_results VALUES
    (p_phase, 'deny', 'outsider_on_report', pg_temp.cta3b_call('outsider', current_setting('cta3b.report')::uuid)),
    (p_phase, 'deny', 'owner_on_other_report', pg_temp.cta3b_call('owner', current_setting('cta3b.other_report')::uuid)),
    (p_phase, 'deny', 'non_member', pg_temp.cta3b_call('no_member', current_setting('cta3b.report')::uuid)),
    (p_phase, 'deny', 'nonexistent_report', pg_temp.cta3b_call('owner', gen_random_uuid())),
    (p_phase, 'deny', 'no_identity', pg_temp.cta3b_call('no_identity', current_setting('cta3b.report')::uuid)),
    (p_phase, 'deny', 'anon', pg_temp.cta3b_call('anon', current_setting('cta3b.report')::uuid));
END
$capture$;

-- Fail-closed shape check; p_with_synthetic demands the new property on every
-- section (post-change) or its absence (CTA.2).
CREATE FUNCTION pg_temp.cta3b_ok(v jsonb, p_label text, p_with_synthetic boolean) RETURNS jsonb LANGUAGE plpgsql AS $ok$
BEGIN
  IF v IS NULL OR jsonb_typeof(v) <> 'object' OR v ? 'sqlstate'
     OR NOT (v ?& ARRAY['continue_section_code', 'suggested_section_code', 'sections'])
     OR jsonb_typeof(v->'sections') <> 'array'
     OR jsonb_array_length(v->'sections') = 0
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v->'sections') s
       WHERE jsonb_typeof(s) <> 'object'
          OR NOT (s ?& ARRAY['section_code', 'total', 'completed', 'answered_count', 'na_count', 'omitted_count', 'missing_count', 'progress_ratio', 'last_updated_at'])
          OR jsonb_typeof(s->'completion_answer_states') IS DISTINCT FROM 'object'
          OR (p_with_synthetic AND jsonb_typeof(s->'synthetic_completion_answer_states') IS DISTINCT FROM 'object')
          OR (NOT p_with_synthetic AND s ? 'synthetic_completion_answer_states')
     ) THEN
    RAISE EXCEPTION '[%] not a valid CTA result: %', p_label, v;
  END IF;
  RETURN v;
END
$ok$;

CREATE FUNCTION pg_temp.cta3b_strip(p jsonb) RETURNS jsonb LANGUAGE sql AS $strip$
  SELECT jsonb_set(p, '{sections}', coalesce(
    (SELECT jsonb_agg(s - 'synthetic_completion_answer_states' ORDER BY ord) FROM jsonb_array_elements(p->'sections') WITH ORDINALITY e(s, ord)),
    '[]'::jsonb))
$strip$;
CREATE FUNCTION pg_temp.cta3b_section(p jsonb, p_code text) RETURNS jsonb LANGUAGE sql AS $sec$
  SELECT s FROM jsonb_array_elements(p->'sections') s WHERE s->>'section_code' = p_code
$sec$;

-- ============================================================ 2. CTA.2 capture (before replacement)
SELECT pg_temp.cta3b_capture('pre');

-- ============================================================ MIGRATION (verbatim, without BEGIN / COMMIT)
DO $preflight$
DECLARE
  v_stage text := 'Precondition failed';
  v_fn regprocedure := to_regprocedure('public.get_vsme_ctas_for_report_v2(uuid)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
  v_n_dp bigint;
  v_n_topic bigint;
  v_kinds text;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'get_vsme_ctas_for_report_v2';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: expected exactly one public.get_vsme_ctas_for_report_v2(uuid) (found %). No changes made.', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Deployed CTA.2 body (database/expose_vsme_cta_v2_completion_answer_states.sql):
  -- raw 1b64fee2e41bef8d4b50ca5492440b96 (CRLF as deployed) / LF-normalized bbaf291eb5f085877a318e0d1cfa9ce2.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM 'bbaf291eb5f085877a318e0d1cfa9ce2'
     OR md5(v_p.prosrc) NOT IN ('1b64fee2e41bef8d4b50ca5492440b96', 'bbaf291eb5f085877a318e0d1cfa9ce2') THEN
    RAISE EXCEPTION 'Precondition failed: installed body is not the deployed CTA.2 body (raw %, LF %). No changes made.',
      md5(v_p.prosrc), md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR v_p.prokind IS DISTINCT FROM 'f'
     OR v_p.proretset IS NOT TRUE
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'TABLE(continue_section_code text, suggested_section_code text, sections jsonb)' THEN
    RAISE EXCEPTION '%: signature / security / owner / config / volatility (secdef %, owner %, config %, volatile %, args %, result %).', v_stage,
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  IF EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '%: effective EXECUTE must be authenticated / service_role / postgres only (anon %, authenticated %, service_role %).', v_stage,
      has_function_privilege('anon', v_fn, 'EXECUTE'), has_function_privilege('authenticated', v_fn, 'EXECUTE'),
      has_function_privilege('service_role', v_fn, 'EXECUTE');
  END IF;

  -- Verified ACL and comment (preserved exactly; this migration grants / revokes nothing).
  IF coalesce(v_p.proacl::text, '') IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'Precondition failed: ACL is % (expected {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}). No changes made.', v_p.proacl;
  END IF;
  IF coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '') IS DISTINCT FROM '5bbe1b643be383e86df6b844714ee953' THEN
    RAISE EXCEPTION 'Precondition failed: function comment md5 is % (expected 5bbe1b643be383e86df6b844714ee953). No changes made.',
      coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '<none>');
  END IF;

  -- B8 Country driver questions: exactly one per datapoint, one shared topic;
  -- axis and table carrier are xbrl_technical, the employees member is a fact.
  SELECT count(*), count(DISTINCT q.vsme_datapoint_id), count(DISTINCT q.topic_id)
    INTO v_n, v_n_dp, v_n_topic
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND q.vsme_datapoint_id IN ('CountryOfEmploymentContractAxis',
                                'NumberOfEmployeesForCountryOfEmploymentContract',
                                'NumberOfEmployeesForCountryOfEmploymentContractTable');
  IF v_n <> 3 OR v_n_dp <> 3 OR v_n_topic <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: B8 Country driver questions must resolve to exactly 3 questions in one topic (rows %, datapoints %, topics %). No changes made.', v_n, v_n_dp, v_n_topic;
  END IF;
  SELECT string_agg(d.id || '=' || coalesce(d.kind, '<null>'), ',' ORDER BY d.id) INTO v_kinds
  FROM public.vsme_datapoint d
  WHERE d.id IN ('CountryOfEmploymentContractAxis',
                 'NumberOfEmployeesForCountryOfEmploymentContract',
                 'NumberOfEmployeesForCountryOfEmploymentContractTable');
  IF v_kinds IS DISTINCT FROM 'CountryOfEmploymentContractAxis=xbrl_technical,NumberOfEmployeesForCountryOfEmploymentContract=fact,NumberOfEmployeesForCountryOfEmploymentContractTable=xbrl_technical' THEN
    RAISE EXCEPTION 'Precondition failed: B8 Country datapoint kinds drifted (%). No changes made.', v_kinds;
  END IF;

  PERFORM set_config('cta3b.preflight_oid', v_fn::oid::text, true);
  PERFORM set_config('cta3b.preflight_comment_md5', coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), ''), true);
  PERFORM set_config('cta3b.preflight_acl', coalesce(v_p.proacl::text, ''), true);
END
$preflight$;

CREATE OR REPLACE FUNCTION public.get_vsme_ctas_for_report_v2(p_report_id uuid)
 RETURNS TABLE(continue_section_code text, suggested_section_code text, sections jsonb)
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public'
AS $function$
declare
  v_result jsonb;
  v_uid uuid := auth.uid();
  v_company_id uuid;
  v_bound boolean;
  v_duplicate_items boolean;
begin
  -- CTA.1 report authorization (SECURITY INVOKER; RLS applies as well).
  -- A missing identity, a nonexistent report and a report of a company the
  -- caller does not belong to are indistinguishable: one generic 42501.
  if v_uid is null then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  select r.company_id
    into v_company_id
  from report r
  where r.id = p_report_id
    and exists (
      select 1
      from company_member cm
      where cm.company_id = r.company_id
        and cm.user_id = v_uid
    );

  if v_company_id is null then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  with report_cfg as (
    select
      r.id,
      r.company_id,
      lower(coalesce(r.vsme_mode, 'core')) as vsme_mode,
      coalesce(r.vsme_pack_codes, '{}'::text[]) as vsme_pack_codes
    from report r
    where r.id = p_report_id
      -- CTA.1a: bound to the company authorized above; report_member is
      -- derived from THIS row within the same statement (one snapshot).
      and r.company_id = v_company_id
  ),

  -- =============================
  -- CTA.1 AUTHORIZATION PROJECTION
  -- Mirrors the live disclosure_answer SELECT policy for the TARGET report's
  -- company: owner/admin, or an explicit company_member_topic_access row
  -- with can_view = true for the question's topic. access_type alone grants
  -- nothing. EXISTS / IN never multiply question or answer rows.
  -- =============================
  report_member as (
    select cm.id, cm.role
    from report_cfg rc
    join company_member cm
      on cm.company_id = rc.company_id
     and cm.user_id = v_uid
  ),

  authorized_questions as (
    select q.id as question_id
    from disclosure_question q
    where exists (
      select 1
      from report_member m
      where m.role in ('owner', 'admin')
         or exists (
           select 1
           from company_member_topic_access cmta
           where cmta.company_member_id = m.id
             and cmta.topic_id = q.topic_id
             and cmta.can_view is true
         )
    )
  ),

  authorized_answers as not materialized (
    select da.*
    from disclosure_answer da
    where da.report_id = p_report_id
      and da.question_id in (
        select aq.question_id
        from authorized_questions aq
      )
  ),
  -- =============================
  -- END CTA.1 AUTHORIZATION PROJECTION
  -- =============================

  energy_breakdown_completion_exclusions as (
    select *
    from (
      values
        ('EnergyConsumptionFromElectricity'::text),
        ('EnergyConsumptionFromSelfGeneratedElectricity'::text),
        ('EnergyConsumptionFromFuels'::text)
    ) as t(datapoint_id)
  ),

  b7_completion_exclusions as (
    select *
    from (
      values
        ('WasteDivertedToRecycleOrReuseMass'::text),
        ('WasteDirectedToDisposalMass'::text),
        ('WasteDivertedToRecycleOrReuseVolume'::text),
        ('WasteDirectedToDisposalVolume'::text),
        ('TotalWasteRecycledReusedAndDirectedToDisposalMass'::text),
        ('TotalWasteRecycledReusedAndDirectedToDisposalVolume'::text),
        ('NameOfMaterialUsed'::text),
        ('WeightOfMaterialUsed'::text),
        ('VolumeOfMaterialUsed'::text)
    ) as t(datapoint_id)
  ),

  b7_branches as (
    select *
    from (
      values
        ('waste', 'mass'),
        ('waste', 'volume'),
        ('materials', 'mass'),
        ('materials', 'volume')
    ) as t(table_key, branch)
  ),

  b7_branch_datapoints as (
    select *
    from (
      values
        ('waste', 'mass', 'WasteDivertedToRecycleOrReuseMass'::text),
        ('waste', 'mass', 'WasteDirectedToDisposalMass'::text),
        ('waste', 'volume', 'WasteDivertedToRecycleOrReuseVolume'::text),
        ('waste', 'volume', 'WasteDirectedToDisposalVolume'::text),
        ('materials', 'mass', 'WeightOfMaterialUsed'::text),
        ('materials', 'volume', 'VolumeOfMaterialUsed'::text)
    ) as t(table_key, branch, vsme_datapoint_id)
  ),

  b7_branch_activity as (
    select
      b.table_key,
      b.branch,
      exists (
        select 1
        from b7_branch_datapoints bd
        join disclosure_question q
          on q.vsme_datapoint_id = bd.vsme_datapoint_id
         and q.section_code = 'B7'
        join authorized_answers da
          on da.question_id = q.id
         and da.report_id = p_report_id
         and da.repeatable_instance_id is not null
        where bd.table_key = b.table_key
          and bd.branch = b.branch
          and da.value_numeric is not null
      ) as is_active
    from b7_branches b
  ),

  b7_derived_branch_map as (
    select *
    from (
      values
        ('waste', 'mass', 'TotalHazardousWasteGeneratedMass'::text),
        ('waste', 'mass', 'TotalNonHazardousWasteGeneratedMass'::text),
        ('waste', 'mass', 'TotalWasteGeneratedMass'::text),
        ('waste', 'volume', 'TotalHazardousWasteGeneratedVolume'::text),
        ('waste', 'volume', 'TotalNonHazardousWasteGeneratedVolume'::text),
        ('waste', 'volume', 'TotalWasteGeneratedVolume'::text),
        ('materials', 'mass', 'TotalMassOfMaterialUsed'::text),
        ('materials', 'volume', 'TotalVolumeOfMaterialUsed'::text)
    ) as t(table_key, branch, vsme_datapoint_id)
  ),

  b7_inactive_branch_exclusions as (
    select dbm.vsme_datapoint_id as datapoint_id
    from b7_derived_branch_map dbm
    join b7_branch_activity ba
      on ba.table_key = dbm.table_key
     and ba.branch = dbm.branch
    join disclosure_question q
      on q.vsme_datapoint_id = dbm.vsme_datapoint_id
     and q.section_code = 'B7'
    left join authorized_answers da
      on da.question_id = q.id
     and da.report_id = p_report_id
     and da.repeatable_instance_id is null
    where ba.is_active = false
      and exists (
    select 1
    from b7_branch_activity sibling
    where sibling.table_key = ba.table_key
      and sibling.branch <> ba.branch
      and sibling.is_active = true
  )
      and coalesce(lower(da.value_jsonb->>'na'), 'false') <> 'true'
      and coalesce(lower(da.value_jsonb->>'omitted_sensitive'), 'false') <> 'true'
  ),

  b4_medium_questions as (
    select
      q.id as question_id,
      q.vsme_datapoint_id
    from disclosure_question q
    where q.section_code = 'B4'
      and q.vsme_datapoint_id in (
        'AmountOfEmissionToAir',
        'AmountOfEmissionToWater',
        'AmountOfEmissionToSoil'
      )
  ),

  b4_active_media as (
    select distinct
      q.vsme_datapoint_id
    from authorized_answers a
    join disclosure_question q
      on q.id = a.question_id
    where a.report_id = p_report_id
      and a.repeatable_instance_id is not null
      and q.section_code = 'B4'
      and q.vsme_datapoint_id in (
        'AmountOfEmissionToAir',
        'AmountOfEmissionToWater',
        'AmountOfEmissionToSoil'
      )
      and (
        nullif(btrim(a.value_text), '') is not null
        or a.value_numeric is not null
        or a.value_integer is not null
        or a.value_date is not null
        or a.value_boolean is not null
        or a.value_number is not null
      )
  ),

  b4_media_all_na as (
    select
      count(
        case
          when exists (
            select 1
            from authorized_answers a
            where a.question_id = bq.question_id
              and a.report_id = p_report_id
              and a.repeatable_instance_id is null
              and coalesce(lower(a.value_jsonb->>'na'), 'false') = 'true'
          )
          then 1
        end
      ) = 3 as all_three_na
    from b4_medium_questions bq
  ),

  -- CTA.1: the synthetic B4 item exists only when every B4 medium driver
  -- question is authorized (never for an inaccessible topic).
  b4_projection_authorized as (
    select
      exists (select 1 from b4_medium_questions)
      and not exists (
        select 1
        from b4_medium_questions bq
        where bq.question_id not in (
          select aq.question_id
          from authorized_questions aq
        )
      ) as is_authorized
  ),

  b4_table_empty_projection as (
    select
      'B4'::text as section_code,
      'missing'::text as answer_state
    where (select is_authorized from b4_projection_authorized)
      and not (select all_three_na from b4_media_all_na)
      and not exists (
        select 1
        from b4_active_media
      )
  ),

  -- =============================
  -- B8 COUNTRY CTA PROJECTION CTEs
  -- =============================
  b8_country_instances as (
    select rri.id
    from report_repeatable_instance rri
    where rri.report_id = p_report_id
      and rri.section_code = 'B8'
      and rri.group_code = 'B8_COUNTRY_EMPLOYMENT_TABLE'
  ),

  b8_country_row_state as (
    select
      bi.id as instance_id,
      bool_or(q.vsme_datapoint_id = 'CountryOfEmploymentContractAxis' and nullif(btrim(da.value_text), '') is not null) as has_country,
      bool_or(q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract' and da.value_numeric is not null) as has_employees
    from b8_country_instances bi
    left join authorized_answers da
      on da.repeatable_instance_id = bi.id
     and da.report_id = p_report_id
    left join disclosure_question q
      on q.id = da.question_id
     and q.section_code = 'B8'
    group by bi.id
  ),

  b8_country_table_state as (
    select
      coalesce((da.value_jsonb->>'na')::boolean, false) as is_na,
      coalesce((da.value_jsonb->>'omitted_sensitive')::boolean, false) as is_omitted
    from disclosure_question q
    left join authorized_answers da
      on da.question_id = q.id
     and da.report_id = p_report_id
     and da.repeatable_instance_id is null
    where q.section_code = 'B8'
      and q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable'
    limit 1
  ),

  -- CTA.1: the synthetic B8 Country item exists only when its table question
  -- and both row member questions resolve and are all authorized.
  b8_country_driver_questions as (
    select
      q.id as question_id,
      q.vsme_datapoint_id
    from disclosure_question q
    where q.section_code = 'B8'
      and q.vsme_datapoint_id in (
        'CountryOfEmploymentContractAxis',
        'NumberOfEmployeesForCountryOfEmploymentContract',
        'NumberOfEmployeesForCountryOfEmploymentContractTable'
      )
  ),

  b8_projection_authorized as (
    select
      (select count(distinct d.vsme_datapoint_id) from b8_country_driver_questions d) = 3
      and not exists (
        select 1
        from b8_country_driver_questions d
        where d.question_id not in (
          select aq.question_id
          from authorized_questions aq
        )
      ) as is_authorized
  ),

  b8_country_projection as (
    select
      'B8'::text as section_code,
      case
        when coalesce((select is_na from b8_country_table_state), false) then 'na'
        when coalesce((select is_omitted from b8_country_table_state), false) then 'omitted'
        when exists (
          select 1
          from b8_country_row_state rs
          where rs.has_country is true
            and rs.has_employees is true
        ) then 'answered'
        else 'missing'
      end as answer_state
    where (select is_authorized from b8_projection_authorized)
  ),
  -- =============================
  -- END B8 COUNTRY CTA PROJECTION CTEs
  -- =============================

  in_scope_questions as (
    select
      q.id as question_id,
      q.section_code,
      q.vsme_datapoint_id,
      dp.kind as datapoint_kind
    from report_cfg rc
    join disclosure_question q
      on coalesce(q.framework, 'VSME') = 'VSME'
    left join vsme_datapoint dp
      on dp.id = q.vsme_datapoint_id
    where
      q.vsme_datapoint_id is not null

      -- CTA.1: authorized questions of the target report only.
      and q.id in (
        select aq.question_id
        from authorized_questions aq
      )

      and (
        (
          rc.vsme_mode = 'core'
          and q.section_code like 'B%'
        )
        or
        (
          rc.vsme_mode = 'core_plus'
          and (
            q.section_code like 'B%'
            or exists (
              select 1
              from vsme_datapoint_pack vdp
              where vdp.datapoint_id = q.vsme_datapoint_id
                and vdp.pack_code = any(rc.vsme_pack_codes)
            )
          )
        )
        or
        (
          rc.vsme_mode = 'comprehensive'
          and (
            q.section_code like 'B%'
            or q.section_code like 'C%'
          )
        )
      )

      and coalesce(dp.kind, 'fact') = 'fact'

      and q.vsme_datapoint_id not in (
        select datapoint_id
        from energy_breakdown_completion_exclusions
      )

      and q.vsme_datapoint_id not in (
        select datapoint_id
        from b7_completion_exclusions
      )

      and q.vsme_datapoint_id not in (
        select datapoint_id
        from b7_inactive_branch_exclusions
      )

      and not q.vsme_datapoint_id = 'TypeOfPollutant'

      and not (
        q.section_code = 'B8'
        and q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract'
      )

      and not (
        q.section_code = 'B4'
        and q.vsme_datapoint_id in (
          'AmountOfEmissionToAir',
          'AmountOfEmissionToWater',
          'AmountOfEmissionToSoil'
        )
        and not exists (
          select 1
          from b4_active_media
          where vsme_datapoint_id = q.vsme_datapoint_id
        )
        and not (select all_three_na from b4_media_all_na)
      )

      and not exists (
        select 1
        from question_interaction_rule ir
        left join authorized_answers pa
          on pa.question_id = ir.parent_question_id
         and pa.report_id = rc.id
         and pa.repeatable_instance_id is null
        where
          ir.child_question_id = q.id
          and lower(coalesce(ir.rule_type, '')) = 'conditional_child'
          and (
            pa.id is null
            or coalesce(lower(pa.value_jsonb->>'na'), 'false') = 'true'
            or coalesce(lower(pa.value_jsonb->>'omitted_sensitive'), 'false') = 'true'
            or coalesce(
              pa.value_boolean::text,
              pa.value_text,
              ''
            ) not ilike coalesce(
              ir.config_jsonb->>'show_when_parent_value',
              ''
            )
          )
      )

      and not (
        coalesce(
          q.config_jsonb->'activation'->>'type',
          ''
        ) = 'gate_parent_boolean'
        and not exists (
          select 1
          from disclosure_question parent_q
          join authorized_answers parent_a
            on parent_a.question_id = parent_q.id
           and parent_a.report_id = rc.id
          where parent_q.code =
            q.config_jsonb->'activation'->>'parent_code'
            and parent_a.value_boolean is true
            and coalesce(
              (parent_a.value_jsonb->>'na')::boolean,
              false
            ) is false
            and coalesce(
              (parent_a.value_jsonb->>'omitted_sensitive')::boolean,
              false
            ) is false
        )
      )
  ),

  answer_rollup as (
    select
      da.question_id,

      bool_or(
        coalesce(
          lower(da.value_jsonb->>'omitted_sensitive') = 'true',
          false
        )
      ) as has_omitted,

      bool_or(
        coalesce(
          lower(da.value_jsonb->>'na') = 'true',
          false
        )
      ) as has_na,

      bool_or(
        nullif(btrim(da.value_text), '') is not null
        or da.value_numeric is not null
        or da.value_integer is not null
        or da.value_date is not null
        or da.value_boolean is not null
        or da.value_number is not null
      ) as has_answered

    from authorized_answers da
    where da.report_id = p_report_id
    group by da.question_id
  ),

  answer_states as (
    select
      q.question_id,
      q.section_code,
      case
        when coalesce(ar.has_omitted, false) then 'omitted'
        when coalesce(ar.has_na, false) then 'na'
        when coalesce(ar.has_answered, false) then 'answered'
        else 'missing'
      end as answer_state,
      -- Phase 3B.1: exposed synthetic item key; NULL for every real item.
      null::text as synthetic_key
    from in_scope_questions q
    left join answer_rollup ar
      on ar.question_id = q.question_id

    union all

    select
      null::uuid,
      section_code,
      answer_state,
      -- Phase 3B.1: the B4 synthetic item is counted but not exposed.
      null::text
    from b4_table_empty_projection

    union all

    select
      null::uuid,
      b8_country_projection.section_code,
      b8_country_projection.answer_state,
      -- Phase 3B.1: the existing (at most one, authorized-only) Country row.
      'b8_country'::text
    from b8_country_projection
  ),

  section_totals as (
    select
      section_code,
      count(*) as total,

      count(
        case
          when answer_state in (
            'answered',
            'na',
            'omitted'
          )
          then 1
        end
      ) as completed,

      count(
        case
          when answer_state = 'answered'
          then 1
        end
      ) as answered_count,

      count(
        case
          when answer_state = 'na'
          then 1
        end
      ) as na_count,

      count(
        case
          when answer_state = 'omitted'
          then 1
        end
      ) as omitted_count,

      count(
        case
          when answer_state = 'missing'
          then 1
        end
      ) as missing_count,

      -- CTA.2: the authoritative state of every REAL completion item of the
      -- section, keyed by disclosure_question.id. Synthetic B4 / B8 Country
      -- items carry no question_id and are counted above but not mapped.
      coalesce(
        jsonb_object_agg(question_id::text, answer_state)
          filter (where question_id is not null),
        '{}'::jsonb
      ) as completion_answer_states,

      -- CTA.2: a real question must never be a completion item twice
      -- (never silently deduplicated by the object aggregation).
      count(question_id) <> count(distinct question_id) as has_duplicate_question_items,

      -- Phase 3B.1: the authoritative state of each exposed SYNTHETIC item of
      -- the section (only 'b8_country'), in a separate map so no key can
      -- collide with a question id; '{}' when the section has none. The
      -- Country row is structurally single (b8_country_projection has no
      -- FROM-driven multiplicity), so no new failure condition is added.
      coalesce(
        jsonb_object_agg(synthetic_key, answer_state)
          filter (where synthetic_key is not null),
        '{}'::jsonb
      ) as synthetic_completion_answer_states,

      now() as last_updated_at

    from answer_states
    group by section_code
  ),

  sections_json as (
    select
      json_agg(
        json_build_object(
          'section_code', section_code,
          'total', total,
          'completed', completed,
          'answered_count', answered_count,
          'na_count', na_count,
          'omitted_count', omitted_count,
          'missing_count', missing_count,
          'progress_ratio',
            case
              when total > 0
              then round((completed::numeric / total), 10)
              else 1.0
            end,
          'last_updated_at', last_updated_at,
          'completion_answer_states', completion_answer_states,
          'synthetic_completion_answer_states', synthetic_completion_answer_states
        )
        order by section_code
      ) as sections_array
    from section_totals
  ),

  continue_suggest as (
    select
      (
        select section_code
        from section_totals
        where missing_count > 0
        order by section_code
        limit 1
      ) as continue_section,

      (
        select section_code
        from section_totals
        where completed < total
        order by missing_count desc, section_code
        limit 1
      ) as suggested_section
  )

  select
    json_build_object(
      'continue_section_code',
        coalesce(cs.continue_section, ''),
      'suggested_section_code',
        coalesce(cs.suggested_section, ''),
      'sections',
        coalesce(sj.sections_array, '[]'::json)
    ),
    exists (select 1 from report_member),
    exists (select 1 from section_totals where has_duplicate_question_items)
  into v_result, v_bound, v_duplicate_items
  from sections_json sj,
       continue_suggest cs;

  -- CTA.1a: the report changed company or became inaccessible after the
  -- preliminary check -> the same generic denial, never an empty result.
  if v_bound is not true then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  -- CTA.2: fail loudly instead of returning an ambiguous state map.
  if v_duplicate_items then
    raise exception 'CTA completion dataset contains a duplicate question item' using errcode = 'XX000';
  end if;

  return query
  select
    (v_result->>'continue_section_code')::text,
    (v_result->>'suggested_section_code')::text,
    (v_result->'sections')::jsonb;
end;
$function$
;

DO $postcondition$
DECLARE
  v_stage text := 'Postcondition failed';
  v_fn regprocedure := to_regprocedure('public.get_vsme_ctas_for_report_v2(uuid)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'get_vsme_ctas_for_report_v2';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Postcondition failed: expected exactly one public.get_vsme_ctas_for_report_v2(uuid) (found %).', v_n;
  END IF;
  IF v_fn::oid::text IS DISTINCT FROM current_setting('cta3b.preflight_oid', true) THEN
    RAISE EXCEPTION 'Postcondition failed: function identity (oid) changed.';
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Expected new body: LF cf0b91ebe0f380c7e1d2ea496d30abc9 / CRLF a2df738be576390c3be5a88de9005f76.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM 'cf0b91ebe0f380c7e1d2ea496d30abc9' THEN
    RAISE EXCEPTION 'Postcondition failed: new body LF md5 is %, expected cf0b91ebe0f380c7e1d2ea496d30abc9.', md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR v_p.prokind IS DISTINCT FROM 'f'
     OR v_p.proretset IS NOT TRUE
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'TABLE(continue_section_code text, suggested_section_code text, sections jsonb)' THEN
    RAISE EXCEPTION '%: signature / security / owner / config / volatility (secdef %, owner %, config %, volatile %, args %, result %).', v_stage,
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  IF EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION '%: effective EXECUTE must be authenticated / service_role / postgres only (anon %, authenticated %, service_role %).', v_stage,
      has_function_privilege('anon', v_fn, 'EXECUTE'), has_function_privilege('authenticated', v_fn, 'EXECUTE'),
      has_function_privilege('service_role', v_fn, 'EXECUTE');
  END IF;

  IF coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '') IS DISTINCT FROM current_setting('cta3b.preflight_comment_md5', true) THEN
    RAISE EXCEPTION 'Postcondition failed: function comment changed.';
  END IF;
  IF coalesce(v_p.proacl::text, '') IS DISTINCT FROM current_setting('cta3b.preflight_acl', true) THEN
    RAISE EXCEPTION 'Postcondition failed: ACL changed (% vs %).', v_p.proacl, current_setting('cta3b.preflight_acl', true);
  END IF;
END
$postcondition$;
-- ============================================================ END MIGRATION

-- ============================================================ 3. 3B.1 calls (after replacement)
SELECT pg_temp.cta3b_capture('post');

-- ============================================================ 4. Assertions (as postgres)
DO $assert$
DECLARE
  r record;
  pre jsonb;
  post jsonb;
  s jsonb;
  b8 jsonb;
  v_expected text;
  v_keys bigint;
  v_restricted_b8 jsonb;
  v_restricted_syn jsonb;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM cta3b_results;
  IF v_n <> 2 * (8 * 4 + 6) THEN
    RAISE EXCEPTION 'unexpected number of recorded calls: %', v_n;
  END IF;

  FOR r IN SELECT p.scenario, p.usr, p.result AS pre, q.result AS post
           FROM cta3b_results p JOIN cta3b_results q ON q.phase = 'post' AND q.scenario = p.scenario AND q.usr = p.usr
           WHERE p.phase = 'pre' AND p.scenario <> 'deny'
           ORDER BY p.scenario, p.usr LOOP
    pre := pg_temp.cta3b_ok(r.pre, 'pre/' || r.scenario || '/' || r.usr, false);
    post := pg_temp.cta3b_ok(r.post, 'post/' || r.scenario || '/' || r.usr, true);

    -- A. Only the new property differs: counters, progress, continue /
    --    suggested and completion_answer_states are identical.
    IF pg_temp.cta3b_strip(post) IS DISTINCT FROM pre THEN
      RAISE EXCEPTION '[%/%] CTA.2 output changed beyond synthetic_completion_answer_states', r.scenario, r.usr;
    END IF;

    -- D. '{}' in every emitted section except B8; B4 never exposed.
    FOR s IN SELECT x FROM jsonb_array_elements(post->'sections') x LOOP
      IF s->>'section_code' <> 'B8' AND s->'synthetic_completion_answer_states' <> '{}'::jsonb THEN
        RAISE EXCEPTION '[%/%] section % exposes synthetic states %', r.scenario, r.usr, s->>'section_code', s->'synthetic_completion_answer_states';
      END IF;
    END LOOP;
    SELECT count(*) INTO v_keys FROM jsonb_array_elements(post->'sections') x, jsonb_object_keys(x->'synthetic_completion_answer_states') k;
    b8 := pg_temp.cta3b_section(post, 'B8');

    IF r.usr = 'restricted' THEN
      -- C. No Country synthetic key or Country-derived information.
      IF v_keys <> 0 THEN
        RAISE EXCEPTION '[%/restricted] synthetic key exposed', r.scenario;
      END IF;
      IF v_restricted_b8 IS NULL THEN
        v_restricted_b8 := coalesce(b8, 'null'::jsonb);
        v_restricted_syn := (SELECT jsonb_agg(x->'synthetic_completion_answer_states') FROM jsonb_array_elements(post->'sections') x);
      ELSIF coalesce(b8, 'null'::jsonb) IS DISTINCT FROM v_restricted_b8
         OR (SELECT jsonb_agg(x->'synthetic_completion_answer_states') FROM jsonb_array_elements(post->'sections') x) IS DISTINCT FROM v_restricted_syn THEN
        RAISE EXCEPTION '[%/restricted] B8 projection varies with Country data', r.scenario;
      END IF;
      CONTINUE;
    END IF;

    -- B / C. Exactly one 'b8_country' key, in B8, with the expected state.
    v_expected := CASE r.scenario
      WHEN 'empty' THEN 'missing' WHEN 'country_only' THEN 'missing' WHEN 'employees_only' THEN 'missing'
      WHEN 'complete_zero' THEN 'answered' WHEN 'complete_fraction' THEN 'answered'
      WHEN 'na' THEN 'na' WHEN 'omitted' THEN 'omitted' WHEN 'both' THEN 'na' END;
    IF b8 IS NULL OR v_keys <> 1
       OR b8->'synthetic_completion_answer_states' IS DISTINCT FROM jsonb_build_object('b8_country', v_expected) THEN
      RAISE EXCEPTION '[%/%] expected B8 synthetic {"b8_country": "%"}, got % (keys %)', r.scenario, r.usr, v_expected, b8->'synthetic_completion_answer_states', v_keys;
    END IF;
    -- No additional completion item: B8 total = real items + the one synthetic item,
    -- and the synthetic state is one of the counted states.
    IF (b8->>'total')::int <> (SELECT count(*) FROM jsonb_object_keys(b8->'completion_answer_states')) + 1 THEN
      RAISE EXCEPTION '[%/%] B8 total % is not real items + 1 synthetic item', r.scenario, r.usr, b8->>'total';
    END IF;
    IF b8->'completion_answer_states' ?| ARRAY[current_setting('cta3b.q_axis'), current_setting('cta3b.q_employees'), current_setting('cta3b.q_table')] THEN
      RAISE EXCEPTION '[%/%] a Country driver question became a real completion item', r.scenario, r.usr;
    END IF;
  END LOOP;

  -- Cross-user: owner, admin and editor_soc see the same B8 projection.
  FOR r IN SELECT scenario FROM cta3b_results WHERE phase = 'post' AND scenario <> 'deny' GROUP BY scenario LOOP
    IF (SELECT count(DISTINCT pg_temp.cta3b_section(result, 'B8')->'synthetic_completion_answer_states')
        FROM cta3b_results WHERE phase = 'post' AND scenario = r.scenario AND usr IN ('owner', 'admin', 'editor_soc')) <> 1 THEN
      RAISE EXCEPTION '[%] authorized users disagree on the Country synthetic state', r.scenario;
    END IF;
  END LOOP;

  -- Denials unchanged (generic 42501) before and after.
  FOR r IN SELECT phase, usr, result FROM cta3b_results WHERE scenario = 'deny' LOOP
    IF r.result->>'sqlstate' IS DISTINCT FROM '42501' THEN
      RAISE EXCEPTION '[%/%] expected 42501, got %', r.phase, r.usr, r.result;
    END IF;
    IF r.usr <> 'anon' AND r.result->>'message' IS DISTINCT FROM 'permission denied' THEN
      RAISE EXCEPTION '[%/%] expected the generic permission denied, got %', r.phase, r.usr, r.result;
    END IF;
  END LOOP;

  RAISE NOTICE 'B8 Phase 3B.1 dry-run: all assertions passed.';
END
$assert$;

SELECT 'B8 Phase 3B.1 dry-run: all assertions passed; rolling back' AS result,
       md5(replace(p.prosrc, E'\r\n', E'\n')) AS replaced_body_lf_md5
FROM pg_proc p WHERE p.oid = to_regprocedure('public.get_vsme_ctas_for_report_v2(uuid)');

ROLLBACK;

-- ============================================================ 5. Post-run check (read-only; run separately AFTER the script)
-- The deployed function is CTA.2 again and the fixtures are gone:
--   SELECT md5(replace(p.prosrc, E'\r\n', E'\n')) FROM pg_proc p
--   WHERE p.oid = to_regprocedure('public.get_vsme_ctas_for_report_v2(uuid)');   -- expected bbaf291eb5f085877a318e0d1cfa9ce2
--   SELECT count(*) FROM auth.users WHERE email LIKE 'cta3b-%@example.invalid';    -- expected 0
--   SELECT count(*) FROM public.company WHERE name LIKE 'CTA3B dry-run%';          -- expected 0
