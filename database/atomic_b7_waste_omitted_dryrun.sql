-- atomic_b7_waste_omitted_dryrun.sql  (W2.1) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the W2.1 migration (embedded verbatim between the MIGRATION markers)
-- inside ONE transaction, verifies the behaviour of
--   recalculate_b7_waste_totals, save_b7_waste_row_omitted and
--   save_b7_waste_generated_table_na
-- with simulated authenticated identities (role authenticated / anon +
-- request.jwt.claims; current_user and auth.uid() asserted in every call) under
-- the real RLS policies, and ends with ROLLBACK. There is no COMMIT.
--
-- All fixtures (users, companies, reports, rows, answers) are created in this
-- transaction with fresh UUIDs; catalogue questions are discovered read-only.
-- The only catalogue write is the transaction-local answer_state_policy
-- override of section 7 (restored before the end, discarded by ROLLBACK).
-- No existing report data is read or modified. Run as postgres (e.g. Supabase
-- SQL editor) as one script; any failed assertion aborts the transaction.
--
-- 1. Before the replacement (same transaction): the baseline recompute and the
--    table N/A RPC are run for every non-Omitted scenario; afterwards the new
--    functions must produce identical returns and persisted states.
-- 2.-9. Omitted rule, atomic RPC, table N/A, authorization, isolation and the
--    common lock (see the section headers).
-- Concurrency between separate sessions cannot be exercised by one script; the
-- lock is verified per function and per report inside rolled-back
-- subtransactions (section 9).

BEGIN;
SET LOCAL statement_timeout = '300s';

-- ============================================================ 0. Catalogue discovery (read-only, fail fast)
DO $catalog$
DECLARE
  k text;
  v_id uuid;
  v_n bigint;
  v_topic uuid;
  v_other uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY[
    'WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass',
    'WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume',
    'TotalHazardousWasteGeneratedMass', 'TotalNonHazardousWasteGeneratedMass', 'TotalWasteGeneratedMass',
    'TotalHazardousWasteGeneratedVolume', 'TotalNonHazardousWasteGeneratedVolume', 'TotalWasteGeneratedVolume'
  ] LOOP
    SELECT count(*), min(q.id::text)::uuid INTO v_n, v_id
    FROM public.disclosure_question q
    WHERE lower(coalesce(q.vsme_datapoint_id, q.code, '')) = lower(k);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'dry-run setup: expected exactly one catalogue question for % (found %)', k, v_n;
    END IF;
    PERFORM set_config('w21.q.' || k, v_id::text, true);
  END LOOP;

  SELECT min(q.topic_id::text)::uuid, count(DISTINCT q.topic_id) INTO v_topic, v_n
  FROM public.disclosure_question q
  WHERE q.id::text IN (SELECT current_setting('w21.q.' || x) FROM unnest(ARRAY[
    'WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass', 'WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume',
    'TotalHazardousWasteGeneratedMass', 'TotalNonHazardousWasteGeneratedMass', 'TotalWasteGeneratedMass',
    'TotalHazardousWasteGeneratedVolume', 'TotalNonHazardousWasteGeneratedVolume', 'TotalWasteGeneratedVolume']) AS x);
  IF v_topic IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'dry-run setup: the Waste questions must share one topic (found %)', v_n;
  END IF;
  PERFORM set_config('w21.waste_topic', v_topic::text, true);

  SELECT q.topic_id INTO v_other
  FROM public.disclosure_question q
  WHERE q.topic_id IS NOT NULL AND q.topic_id <> v_topic AND q.framework = 'VSME'
  ORDER BY q.section_code, q.id
  LIMIT 1;
  IF v_other IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no VSME topic other than the Waste topic';
  END IF;
  PERFORM set_config('w21.other_topic', v_other::text, true);

  SELECT count(*), min(q.id::text)::uuid INTO v_n, v_id
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7' AND q.vsme_datapoint_id = 'WeightOfMaterialUsed';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'dry-run setup: expected one B7 WeightOfMaterialUsed question (found %)', v_n;
  END IF;
  PERFORM set_config('w21.q.WeightOfMaterialUsed', v_id::text, true);
END
$catalog$;

-- ============================================================ 1. Fixtures (fresh identities)
DO $fixtures$
DECLARE
  k text;
  v_company uuid := gen_random_uuid();
  v_other_company uuid := gen_random_uuid();
  v_member uuid;
  v_inst uuid := gen_random_uuid();
BEGIN
  FOREACH k IN ARRAY ARRAY['owner', 'admin', 'editor', 'editor_view_only', 'editor_edit_only', 'editor_other_topic',
                           'editor_all_no_grant', 'viewer', 'outsider'] LOOP
    PERFORM set_config('w21.user.' || k, gen_random_uuid()::text, true);
    INSERT INTO auth.users (id, email, aud, role)
    VALUES (current_setting('w21.user.' || k)::uuid, 'w21-' || replace(k, '_', '-') || '-' || left(current_setting('w21.user.' || k), 8) || '@example.invalid',
            'authenticated', 'authenticated');
  END LOOP;

  INSERT INTO public.company (id, name, country_code)
  VALUES (v_company, 'W21 dry-run company', 'SK'), (v_other_company, 'W21 dry-run other company', 'SK');
  PERFORM set_config('w21.company', v_company::text, true);

  FOREACH k IN ARRAY ARRAY['a', 'a2', 'submitted', 'lock1', 'lock2', 'lock3', 'other'] LOOP
    PERFORM set_config('w21.report.' || k, gen_random_uuid()::text, true);
  END LOOP;
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode, status) VALUES
    (current_setting('w21.report.a')::uuid, v_company, 2099, 'core', 'draft'),
    (current_setting('w21.report.a2')::uuid, v_company, 2098, 'core', 'draft'),
    (current_setting('w21.report.submitted')::uuid, v_company, 2097, 'core', 'submitted'),
    (current_setting('w21.report.lock1')::uuid, v_company, 2096, 'core', 'draft'),
    (current_setting('w21.report.lock2')::uuid, v_company, 2095, 'core', 'draft'),
    (current_setting('w21.report.lock3')::uuid, v_company, 2094, 'core', 'draft'),
    (current_setting('w21.report.other')::uuid, v_other_company, 2099, 'core', 'draft');

  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES
    (v_company, current_setting('w21.user.owner')::uuid, 'owner', 'all'),
    (v_company, current_setting('w21.user.admin')::uuid, 'admin', 'all'),
    (v_company, current_setting('w21.user.editor')::uuid, 'editor', 'selected'),
    (v_company, current_setting('w21.user.editor_view_only')::uuid, 'editor', 'selected'),
    (v_company, current_setting('w21.user.editor_edit_only')::uuid, 'editor', 'selected'),
    (v_company, current_setting('w21.user.editor_other_topic')::uuid, 'editor', 'selected'),
    (v_company, current_setting('w21.user.editor_all_no_grant')::uuid, 'editor', 'all'),
    (v_company, current_setting('w21.user.viewer')::uuid, 'viewer', 'selected'),
    (v_other_company, current_setting('w21.user.outsider')::uuid, 'owner', 'all');

  -- Topic grants: editor (view + edit Waste), view only, edit only, another
  -- topic only; the viewer even carries can_edit on the Waste topic.
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('w21.user.editor')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, current_setting('w21.waste_topic')::uuid, true, true);
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('w21.user.editor_view_only')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, current_setting('w21.waste_topic')::uuid, true, false);
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('w21.user.editor_edit_only')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, current_setting('w21.waste_topic')::uuid, false, true);
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('w21.user.editor_other_topic')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, current_setting('w21.other_topic')::uuid, true, true);
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('w21.user.viewer')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, current_setting('w21.waste_topic')::uuid, true, true);

  -- Relevant Materials row in report A (must never change).
  INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order, label)
  VALUES (v_inst, current_setting('w21.report.a')::uuid, 'B7', 'B7_RELEVANT_MATERIALS_TABLE', 'material_' || v_inst, 1, 'W21 material');
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
  VALUES (current_setting('w21.report.a')::uuid, current_setting('w21.q.WeightOfMaterialUsed')::uuid, v_inst, 5, 't', '{"omitted_sensitive": true}'::jsonb);
END
$fixtures$;

-- ============================================================ Helpers (pg_temp; dropped with the session)
CREATE FUNCTION pg_temp.w21_q(p_key text) RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('w21.q.' || p_key)::uuid $$;
CREATE FUNCTION pg_temp.w21_r(p_key text) RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('w21.report.' || p_key)::uuid $$;

CREATE FUNCTION pg_temp.w21_derived_keys() RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY['TotalHazardousWasteGeneratedMass', 'TotalNonHazardousWasteGeneratedMass', 'TotalWasteGeneratedMass',
               'TotalHazardousWasteGeneratedVolume', 'TotalNonHazardousWasteGeneratedVolume', 'TotalWasteGeneratedVolume']
$$;
CREATE FUNCTION pg_temp.w21_raw_keys() RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY['WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass', 'WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume']
$$;

-- One call as a simulated identity. p_role: 'authenticated' / 'anon'; p_user:
-- a fixture key, or NULL for a missing identity. Errors are returned (the
-- failed call is rolled back by its subtransaction), never swallowed silently.
CREATE FUNCTION pg_temp.w21_call(p_role text, p_user text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_uid text := CASE WHEN p_user IS NULL THEN NULL ELSE current_setting('w21.user.' || p_user) END;
  v jsonb;
  v_state text;
  v_msg text;
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN v_uid IS NULL THEN '' ELSE json_build_object('sub', v_uid, 'role', p_role)::text END, true);
  PERFORM set_config('request.jwt.claim.sub', coalesce(v_uid, ''), true);
  BEGIN
    PERFORM set_config('role', p_role, true);
    IF current_user <> p_role OR auth.uid() IS DISTINCT FROM v_uid::uuid THEN
      RAISE EXCEPTION 'identity simulation failed (% / %)', current_user, auth.uid() USING ERRCODE = 'P0W21';
    END IF;
    EXECUTE p_sql INTO v;
    PERFORM set_config('role', 'none', true);
    RETURN jsonb_build_object('ok', true, 'result', v);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    IF v_state = 'P0W21' THEN
      RAISE;
    END IF;
    RETURN jsonb_build_object('ok', false, 'sqlstate', v_state, 'message', v_msg);
  END;
END
$$;

CREATE FUNCTION pg_temp.w21_recalc(p_user text, p_report uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.w21_call('authenticated', p_user, format('SELECT public.recalculate_b7_waste_totals(%L::uuid)', p_report))
$$;
CREATE FUNCTION pg_temp.w21_omit(p_user text, p_report uuid, p_inst uuid, p_unit text, p_set boolean) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.w21_call('authenticated', p_user,
    format('SELECT to_jsonb(public.save_b7_waste_row_omitted(%L::uuid, %L::uuid, %L::text, %L::boolean))', p_report, p_inst, p_unit, p_set))
$$;
CREATE FUNCTION pg_temp.w21_na(p_user text, p_report uuid, p_set boolean) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.w21_call('authenticated', p_user,
    format('SELECT to_jsonb(public.save_b7_waste_generated_table_na(%L::uuid, %L::boolean))', p_report, p_set))
$$;

CREATE FUNCTION pg_temp.w21_ok(p_res jsonb, p_label text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  IF (p_res ->> 'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION '[%] expected success, got % %', p_label, p_res ->> 'sqlstate', p_res ->> 'message';
  END IF;
  RETURN p_res -> 'result';
END
$$;
CREATE FUNCTION pg_temp.w21_refused(p_res jsonb, p_sqlstate text, p_message text, p_label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF (p_res ->> 'ok')::boolean IS NOT FALSE OR p_res ->> 'sqlstate' IS DISTINCT FROM p_sqlstate
     OR (p_message IS NOT NULL AND position(p_message IN p_res ->> 'message') = 0) THEN
    RAISE EXCEPTION '[%] expected % "%", got %', p_label, p_sqlstate, p_message, p_res;
  END IF;
END
$$;

CREATE FUNCTION pg_temp.w21_row(p_report uuid, p_label text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order, label)
  VALUES (v, p_report, 'B7', 'B7_WASTE_GENERATED_TABLE', 'waste_' || v,
          (SELECT coalesce(max(sort_order), 0) + 1 FROM public.report_repeatable_instance
           WHERE report_id = p_report AND group_code = 'B7_WASTE_GENERATED_TABLE'), p_label);
  RETURN v;
END
$$;
CREATE FUNCTION pg_temp.w21_ans(p_report uuid, p_inst uuid, p_key text, p_value numeric, p_unit text, p_j jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
  VALUES (p_report, pg_temp.w21_q(p_key), p_inst, p_value, p_unit, p_j)
$$;
CREATE FUNCTION pg_temp.w21_clear(p_report uuid) RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.disclosure_answer
  WHERE report_id = p_report
    AND question_id IN (SELECT pg_temp.w21_q(k) FROM unnest(pg_temp.w21_raw_keys() || pg_temp.w21_derived_keys()) AS k);
  DELETE FROM public.report_repeatable_instance WHERE report_id = p_report AND group_code = 'B7_WASTE_GENERATED_TABLE';
$$;

-- Persisted Waste state of a report (ids and timestamps excluded unless asked).
CREATE FUNCTION pg_temp.w21_snap(p_report uuid, p_with_time boolean DEFAULT false) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'derived', (
      SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('v', da.value_numeric, 'u', da.unit, 'j', da.value_jsonb,
                                                             't', CASE WHEN p_with_time THEN da.updated_at::text END)), '{}'::jsonb)
      FROM unnest(pg_temp.w21_derived_keys()) AS k
      JOIN public.disclosure_answer da
        ON da.report_id = p_report AND da.repeatable_instance_id IS NULL AND da.question_id = pg_temp.w21_q(k)
    ),
    'raw', (
      SELECT coalesce(jsonb_object_agg(rri.label || ':' || k, jsonb_build_object('v', da.value_numeric, 'u', da.unit, 'j', da.value_jsonb,
                                                                                  't', CASE WHEN p_with_time THEN da.updated_at::text END)), '{}'::jsonb)
      FROM unnest(pg_temp.w21_raw_keys()) AS k
      JOIN public.disclosure_answer da ON da.report_id = p_report AND da.question_id = pg_temp.w21_q(k)
      JOIN public.report_repeatable_instance rri ON rri.id = da.repeatable_instance_id
    )
  )
$$;
-- Every answer and repeatable row of a report (isolation checks).
CREATE FUNCTION pg_temp.w21_all(p_report uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object(
    'answers', (SELECT coalesce(jsonb_agg(to_jsonb(da) ORDER BY da.id), '[]'::jsonb) FROM public.disclosure_answer da WHERE da.report_id = p_report),
    'rows', (SELECT coalesce(jsonb_agg(to_jsonb(rri) ORDER BY rri.id), '[]'::jsonb) FROM public.report_repeatable_instance rri WHERE rri.report_id = p_report)
  )
$$;
CREATE FUNCTION pg_temp.w21_materials(p_report uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(da) ORDER BY da.id), '[]'::jsonb)
  FROM public.disclosure_answer da
  JOIN public.report_repeatable_instance rri ON rri.id = da.repeatable_instance_id AND rri.group_code = 'B7_RELEVANT_MATERIALS_TABLE'
  WHERE da.report_id = p_report
$$;

-- Assert one derived total: value, Omitted flag, provenance, extra metadata kept.
CREATE FUNCTION pg_temp.w21_expect(p_report uuid, p_key text, p_value numeric, p_omitted boolean, p_label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  d record;
BEGIN
  SELECT da.value_numeric, da.unit, da.value_jsonb INTO d
  FROM public.disclosure_answer da
  WHERE da.report_id = p_report AND da.repeatable_instance_id IS NULL AND da.question_id = pg_temp.w21_q(p_key);
  IF NOT FOUND THEN
    RAISE EXCEPTION '[%] % not persisted', p_label, p_key;
  END IF;
  IF d.value_numeric IS DISTINCT FROM p_value
     OR (p_omitted AND d.value_jsonb -> 'omitted_sensitive' IS DISTINCT FROM 'true'::jsonb)
     OR (NOT p_omitted AND d.value_jsonb ? 'omitted_sensitive')
     OR d.value_jsonb ? 'na'
     OR d.value_jsonb ->> 'source' IS DISTINCT FROM 'system'
     OR d.value_jsonb ->> 'derived' IS DISTINCT FROM 'true'
     OR d.value_jsonb ->> 'derived_from' IS DISTINCT FROM 'B7_WASTE_GENERATED_TABLE'
     OR d.unit IS DISTINCT FROM (CASE WHEN p_key LIKE '%Mass' THEN 't' ELSE 'm3' END) THEN
    RAISE EXCEPTION '[%] % expected value % omitted %, got % %', p_label, p_key, p_value, p_omitted, d.value_numeric, d.value_jsonb;
  END IF;
END
$$;
CREATE FUNCTION pg_temp.w21_expect_branch(p_report uuid, p_branch text, p_haz numeric, p_nonhaz numeric, p_total numeric, p_omitted boolean, p_label text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_suffix text := CASE WHEN p_branch = 'mass' THEN 'Mass' ELSE 'Volume' END;
BEGIN
  PERFORM pg_temp.w21_expect(p_report, 'TotalHazardousWasteGenerated' || v_suffix, p_haz, p_omitted, p_label);
  PERFORM pg_temp.w21_expect(p_report, 'TotalNonHazardousWasteGenerated' || v_suffix, p_nonhaz, p_omitted, p_label);
  PERFORM pg_temp.w21_expect(p_report, 'TotalWasteGenerated' || v_suffix, p_total, p_omitted, p_label);
END
$$;
CREATE FUNCTION pg_temp.w21_raw_state(p_report uuid, p_inst uuid, p_key text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT to_jsonb(x) FROM (
    SELECT da.value_numeric, da.unit, da.value_jsonb FROM public.disclosure_answer da
    WHERE da.report_id = p_report AND da.repeatable_instance_id = p_inst AND da.question_id = pg_temp.w21_q(p_key)
  ) x
$$;

-- Non-Omitted scenarios on report A (identical before and after the replacement).
CREATE FUNCTION pg_temp.w21_state(p_state text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  a uuid := pg_temp.w21_r('a');
  h uuid;
  n uuid;
  o uuid;
BEGIN
  PERFORM pg_temp.w21_clear(a);
  IF p_state = 'empty' THEN RETURN; END IF;
  IF p_state = 'rows_without_answers' THEN
    PERFORM pg_temp.w21_row(a, 'Hazardous waste');
    PERFORM pg_temp.w21_row(a, 'Non-hazardous waste');
    RETURN;
  END IF;
  h := pg_temp.w21_row(a, 'Hazardous waste');
  n := pg_temp.w21_row(a, 'Non-hazardous waste');
  o := pg_temp.w21_row(a, 'Mixed construction waste');
  IF p_state = 'hazardous_only' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 2, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, h, 'WasteDirectedToDisposalMass', 500, 'kg', '{"source": "user"}');
  ELSIF p_state = 'non_hazardous_only' THEN
    PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseMass', 3, 't', '{"source": "user"}');
  ELSIF p_state = 'mixed_hazard' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 2, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalMass', 3, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, o, 'WasteDivertedToRecycleOrReuseMass', 1, 't', '{"source": "user"}');
  ELSIF p_state = 'volume_only' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseVolume', 4, 'm3', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalVolume', 6, 'm3', '{"source": "user"}');
  ELSIF p_state = 'mixed_branches' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 2, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalVolume', 6, 'm3', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, o, 'WasteDivertedToRecycleOrReuseVolume', 1.25, 'm3', '{"source": "user"}');
  ELSIF p_state = 'kg_t' THEN
    PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseMass', 1500, 'kg', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalMass', 2, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 250, 'KG', '{"source": "user"}');
  ELSIF p_state = 'zero_and_null' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 0, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalMass', NULL, NULL, '{}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseVolume', 0, 'm3', '{"source": "user"}');
  ELSIF p_state = 'raw_na_and_false_flags' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 9, 't', '{"na": true}');
    PERFORM pg_temp.w21_ans(a, h, 'WasteDirectedToDisposalMass', 4, 't', '{"na": false, "omitted_sensitive": "false"}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseMass', 5, 't', '{"omitted_sensitive": false}');
  ELSIF p_state = 'metadata' THEN
    PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseMass', 5, 't', '{"source": "user", "note": "raw keep"}');
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    VALUES (a, pg_temp.w21_q('TotalWasteGeneratedMass'), NULL, 99, 't', '{"note": "derived keep", "source": "user"}');
  ELSIF p_state = 'table_na_with_omitted' THEN
    PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 2, 't', '{"source": "user", "omitted_sensitive": true}');
    PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalVolume', 6, 'm3', '{"source": "user"}');
  ELSE
    RAISE EXCEPTION 'unknown scenario %', p_state;
  END IF;
END
$$;

-- ============================================================ 2. Baseline capture (before replacement)
DO $baseline$
DECLARE
  s text;
  v_ret jsonb;
BEGIN
  FOREACH s IN ARRAY ARRAY['empty', 'rows_without_answers', 'hazardous_only', 'non_hazardous_only', 'mixed_hazard', 'volume_only',
                           'mixed_branches', 'kg_t', 'zero_and_null', 'raw_na_and_false_flags', 'metadata'] LOOP
    PERFORM pg_temp.w21_state(s);
    v_ret := pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'baseline ' || s);
    PERFORM set_config('w21.pre.' || s, jsonb_build_object('ret', v_ret, 'snap', pg_temp.w21_snap(pg_temp.w21_r('a')))::text, true);
  END LOOP;

  -- Table N/A activation and removal with the baseline functions.
  PERFORM pg_temp.w21_state('table_na_with_omitted');
  PERFORM pg_temp.w21_ok(pg_temp.w21_na('owner', pg_temp.w21_r('a'), true), 'baseline N/A on');
  PERFORM set_config('w21.pre.na_on', pg_temp.w21_snap(pg_temp.w21_r('a'))::text, true);
  PERFORM pg_temp.w21_ok(pg_temp.w21_na('owner', pg_temp.w21_r('a'), false), 'baseline N/A off');
  PERFORM set_config('w21.pre.na_off', pg_temp.w21_snap(pg_temp.w21_r('a'))::text, true);
  PERFORM pg_temp.w21_clear(pg_temp.w21_r('a'));
END
$baseline$;

-- Isolation fixtures: report A2 (same company) and the other company's report.
DO $isolation$
DECLARE
  r text;
  v uuid;
BEGIN
  FOREACH r IN ARRAY ARRAY['a2', 'other'] LOOP
    v := pg_temp.w21_row(pg_temp.w21_r(r), 'Hazardous waste');
    PERFORM set_config('w21.row.' || r, v::text, true);
    PERFORM pg_temp.w21_ans(pg_temp.w21_r(r), v, 'WasteDivertedToRecycleOrReuseMass', 11, 't', '{"source": "user"}');
    PERFORM pg_temp.w21_ans(pg_temp.w21_r(r), v, 'WasteDirectedToDisposalVolume', 12, 'm3', '{"source": "user", "omitted_sensitive": true}');
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    SELECT pg_temp.w21_r(r), pg_temp.w21_q(k), NULL, 1, CASE WHEN k LIKE '%Mass' THEN 't' ELSE 'm3' END, '{"source": "system", "derived": true}'
    FROM unnest(pg_temp.w21_derived_keys()) AS k;
    PERFORM set_config('w21.iso.' || r, pg_temp.w21_all(pg_temp.w21_r(r))::text, true);
  END LOOP;
  PERFORM set_config('w21.iso.materials', pg_temp.w21_materials(pg_temp.w21_r('a'))::text, true);
END
$isolation$;

-- ============================================================ MIGRATION BEGIN (verbatim core of database/atomic_b7_waste_omitted.sql)
DO $preflight$
DECLARE
  r record;
  v_fn regprocedure;
  v_p pg_proc%ROWTYPE;
  v_n bigint;
  v_keys bigint;
  v_ok boolean;
  v_topics bigint;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('recalculate_b7_waste_totals', 'public.recalculate_b7_waste_totals(uuid)', 'p_report_id uuid', 'jsonb',
       'c6633364a64566cea6cba111324d0e8e', '07dd90000a32d44cecc1f8388a24b52f'),
      ('save_b7_waste_generated_table_na', 'public.save_b7_waste_generated_table_na(uuid, boolean)', 'p_report_id uuid, p_set_na boolean', 'boolean',
       '0e90d2c708880a8f2ceb9de65fea84de', '7cc78279d7d0402cfc1fb60c333d84c3'),
      ('create_b7_waste_row', 'public.create_b7_waste_row(uuid, integer, text, text)', 'p_report_id uuid, p_sort_order integer, p_axis_identifier text, p_label text', 'uuid',
       'c8b6315d11e01e3a93c2c0d64ff447d6', 'e2370bbbeb88eb7aea9034b848ccb9c5'),
      ('delete_b7_waste_row', 'public.delete_b7_waste_row(uuid, uuid)', 'p_report_id uuid, p_repeatable_instance_id uuid', 'boolean',
       'ff26c67f3a13d0fc8c274757d827243c', '9f1a778dd2196510a34d5faad0bd3747'),
      ('update_b7_waste_row_context', 'public.update_b7_waste_row_context(uuid, uuid, text, text, integer)', 'p_report_id uuid, p_repeatable_instance_id uuid, p_axis_identifier text, p_label text, p_sort_order integer', 'uuid',
       'f2f413e798154b4b8fb99a8899c24cbe', '4965e46c1ded6119e57206fdfb88f14b'),
      ('save_b7_waste_diverted_answer', 'public.save_b7_waste_diverted_answer(uuid, uuid, numeric, text, boolean)', 'p_report_id uuid, p_repeatable_instance_id uuid, p_value_numeric numeric, p_unit text, p_clear boolean', 'uuid',
       '74eff4579e57c46292684f9f25f02fb0', 'b5e4783083636fab51e8d669b1d384cf'),
      ('save_b7_waste_disposal_answer', 'public.save_b7_waste_disposal_answer(uuid, uuid, numeric, text, boolean)', 'p_report_id uuid, p_repeatable_instance_id uuid, p_value_numeric numeric, p_unit text, p_clear boolean', 'uuid',
       'd90229435b8849eabeac4a4b8f33fe4a', '5249c7687c81f6345ce108022b713854')
    ) AS t(name, sig, args, result, lf, crlf)
  LOOP
    v_fn := to_regprocedure(r.sig);
    SELECT count(*) INTO v_n
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = r.name;
    IF v_fn IS NULL OR v_n <> 1 THEN
      RAISE EXCEPTION 'Precondition failed: expected exactly one % (found %). No changes made.', r.sig, v_n;
    END IF;
    SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;
    IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM r.lf
       OR md5(v_p.prosrc) NOT IN (r.lf, r.crlf) THEN
      RAISE EXCEPTION 'Precondition failed: % body is not the verified baseline (raw %, LF %). No changes made.',
        r.sig, md5(v_p.prosrc), md5(replace(v_p.prosrc, E'\r\n', E'\n'));
    END IF;
    IF v_p.prosecdef IS NOT FALSE
       OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
       OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
       OR v_p.provolatile IS DISTINCT FROM 'v'
       OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
       OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM r.args
       OR pg_get_function_result(v_fn) IS DISTINCT FROM r.result THEN
      RAISE EXCEPTION 'Precondition failed: % signature / security / owner / config / volatility (secdef %, owner %, config %, volatile %, args %, result %).',
        r.sig, v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
        pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
    END IF;
    PERFORM set_config('w21.pre.' || r.name || '.oid', v_fn::oid::text, true);
    PERFORM set_config('w21.pre.' || r.name || '.acl', coalesce(v_p.proacl::text, ''), true);
    PERFORM set_config('w21.pre.' || r.name || '.comment', coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), ''), true);
  END LOOP;

  -- Expected grants: the recompute is executable by authenticated / service_role /
  -- postgres (anon / PUBLIC are revoked below); the table N/A RPC already has
  -- exactly the target privileges.
  v_fn := to_regprocedure('public.recalculate_b7_waste_totals(uuid)');
  IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Precondition failed: recalculate_b7_waste_totals must be executable by authenticated / service_role / postgres.';
  END IF;
  v_fn := to_regprocedure('public.save_b7_waste_generated_table_na(uuid, boolean)');
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = v_fn AND a.grantee = 0 AND a.privilege_type = 'EXECUTE')
     OR (SELECT p.proacl IS NULL FROM pg_proc p WHERE p.oid = v_fn)
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Precondition failed: save_b7_waste_generated_table_na effective EXECUTE must be authenticated / service_role / postgres only (anon %).',
      has_function_privilege('anon', v_fn, 'EXECUTE');
  END IF;

  -- The new RPC must not exist in any overload.
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'save_b7_waste_row_omitted';
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'Precondition failed: public.save_b7_waste_row_omitted already exists (% overloads). No changes made.', v_n;
  END IF;

  -- Catalogue: exactly one question per Waste datapoint (whole catalogue), all
  -- B7 / VSME, one shared topic, no answer_state_policy override.
  SELECT count(*), count(DISTINCT k.key),
         bool_and(q.section_code = 'B7' AND q.framework = 'VSME' AND q.topic_id IS NOT NULL
                  AND NOT (coalesce(q.config_jsonb, '{}'::jsonb) ? 'answer_state_policy')),
         count(DISTINCT q.topic_id)
    INTO v_n, v_keys, v_ok, v_topics
  FROM public.disclosure_question q
  JOIN (VALUES
    ('wastedivertedtorecycleorreusemass'), ('wastedirectedtodisposalmass'),
    ('wastedivertedtorecycleorreusevolume'), ('wastedirectedtodisposalvolume'),
    ('totalhazardouswastegeneratedmass'), ('totalnonhazardouswastegeneratedmass'), ('totalwastegeneratedmass'),
    ('totalhazardouswastegeneratedvolume'), ('totalnonhazardouswastegeneratedvolume'), ('totalwastegeneratedvolume')
  ) AS k(key) ON k.key = lower(coalesce(q.vsme_datapoint_id, q.code, ''));
  IF v_n <> 10 OR v_keys <> 10 OR v_ok IS NOT TRUE OR v_topics <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: B7 Waste catalogue (questions %, datapoints %, B7/VSME/topic/no policy %, topics %).', v_n, v_keys, v_ok, v_topics;
  END IF;

  -- Uniqueness contracts used by ON CONFLICT.
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'public.disclosure_answer'::regclass AND c.relname = 'uq_disclosure_answer_repeatable'
      AND i.indisunique AND i.indisvalid AND i.indnkeyatts = 3
      AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum ORDER BY k.ord)
          = ARRAY['report_id', 'question_id', 'repeatable_instance_id']
      AND pg_get_expr(i.indpred, i.indrelid) = '(repeatable_instance_id IS NOT NULL)'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = 'public.disclosure_answer'::regclass AND c.relname = 'uq_disclosure_answer_flat'
      AND i.indisunique AND i.indisvalid AND i.indnkeyatts = 2
      AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum ORDER BY k.ord)
          = ARRAY['report_id', 'question_id']
      AND pg_get_expr(i.indpred, i.indrelid) = '(repeatable_instance_id IS NULL)'
  ) THEN
    RAISE EXCEPTION 'Precondition failed: uq_disclosure_answer_repeatable / uq_disclosure_answer_flat do not match the expected unique contracts.';
  END IF;

  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.disclosure_answer'::regclass)
     OR to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'Precondition failed: disclosure_answer RLS must be enabled and auth.uid() must exist.';
  END IF;
END
$preflight$;

-- ============================================================ A. recompute
CREATE OR REPLACE FUNCTION public.recalculate_b7_waste_totals(
  p_report_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_company_id UUID;
  v_status TEXT;
  v_owner_admin BOOLEAN;
  v_n BIGINT;
  v_keys BIGINT;
  v_shape_ok BOOLEAN;
  v_topics UUID[];

  v_q_div_mass UUID;
  v_q_disp_mass UUID;
  v_q_div_volume UUID;
  v_q_disp_volume UUID;
  v_q_haz_mass UUID;
  v_q_nonhaz_mass UUID;
  v_q_total_mass UUID;
  v_q_haz_volume UUID;
  v_q_nonhaz_volume UUID;
  v_q_total_volume UUID;

  v_raw_invalid BIGINT;
  v_derived_invalid BIGINT;
  v_derived_na BIGINT;
  v_persisted JSONB;
  v_result JSONB;
  v_written BIGINT;
BEGIN
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'report_id is required';
  END IF;

  -- W2.1 report authorization (SECURITY INVOKER; RLS applies as well). Missing
  -- identity, unknown report and another company's report are one 42501.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT r.company_id,
         coalesce(r.status, 'draft'),
         EXISTS (
           SELECT 1 FROM public.company_member cm
           WHERE cm.company_id = r.company_id AND cm.user_id = v_uid AND cm.role IN ('owner', 'admin')
         )
    INTO v_company_id, v_status, v_owner_admin
  FROM public.report r
  WHERE r.id = p_report_id
    AND EXISTS (
      SELECT 1 FROM public.company_member cm
      WHERE cm.company_id = r.company_id AND cm.user_id = v_uid
    );

  IF v_company_id IS NULL THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  -- W2.1 common report-scoped B7 Waste transaction lock.
  PERFORM pg_advisory_xact_lock(720007, ('x' || substr(md5(p_report_id::text), 1, 8))::bit(32)::int);

  -- W2.1 complete ten-question Waste catalogue (exactly one question per datapoint).
  SELECT count(*),
         count(DISTINCT k.key),
         bool_and(q.section_code = 'B7' AND q.framework = 'VSME' AND q.topic_id IS NOT NULL),
         array_agg(DISTINCT q.topic_id),
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedivertedtorecycleorreusemass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedirectedtodisposalmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedivertedtorecycleorreusevolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedirectedtodisposalvolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalhazardouswastegeneratedmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalnonhazardouswastegeneratedmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalwastegeneratedmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalhazardouswastegeneratedvolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalnonhazardouswastegeneratedvolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalwastegeneratedvolume'))[1]
    INTO v_n, v_keys, v_shape_ok, v_topics,
         v_q_div_mass, v_q_disp_mass, v_q_div_volume, v_q_disp_volume,
         v_q_haz_mass, v_q_nonhaz_mass, v_q_total_mass,
         v_q_haz_volume, v_q_nonhaz_volume, v_q_total_volume
  FROM public.disclosure_question q
  JOIN (VALUES
    ('wastedivertedtorecycleorreusemass'), ('wastedirectedtodisposalmass'),
    ('wastedivertedtorecycleorreusevolume'), ('wastedirectedtodisposalvolume'),
    ('totalhazardouswastegeneratedmass'), ('totalnonhazardouswastegeneratedmass'), ('totalwastegeneratedmass'),
    ('totalhazardouswastegeneratedvolume'), ('totalnonhazardouswastegeneratedvolume'), ('totalwastegeneratedvolume')
  ) AS k(key) ON k.key = lower(coalesce(q.vsme_datapoint_id, q.code, ''));

  IF v_n <> 10 OR v_keys <> 10 OR v_shape_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'B7 Waste catalogue is incomplete or ambiguous (questions %, datapoints %)', v_n, v_keys
      USING ERRCODE = '55000';
  END IF;

  -- W2.1 topic authorization, mirroring the live answer policies: owner/admin,
  -- or an editor with can_view AND can_edit on every Waste topic.
  IF NOT v_owner_admin AND EXISTS (
    SELECT 1
    FROM unnest(v_topics) AS t(topic_id)
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.company_member cm
      JOIN public.company_member_topic_access cmta ON cmta.company_member_id = cm.id
      WHERE cm.company_id = v_company_id
        AND cm.user_id = v_uid
        AND cm.role = 'editor'
        AND cmta.topic_id = t.topic_id
        AND cmta.can_view IS TRUE
        AND cmta.can_edit IS TRUE
    )
  ) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  IF v_status = 'submitted' THEN
    RAISE EXCEPTION 'report % is submitted and cannot be changed', p_report_id USING ERRCODE = '55000';
  END IF;

  -- One statement: raw and derived state are read from the same snapshot and
  -- all six totals (values and confidentiality flags) are written together.
  -- Nothing is written under confirmed table N/A or with an invalid state.
  WITH derived (question_id, key, mode, unit) AS (
    VALUES
      (v_q_haz_mass, 'TotalHazardousWasteGeneratedMass', 'mass', 't'),
      (v_q_nonhaz_mass, 'TotalNonHazardousWasteGeneratedMass', 'mass', 't'),
      (v_q_total_mass, 'TotalWasteGeneratedMass', 'mass', 't'),
      (v_q_haz_volume, 'TotalHazardousWasteGeneratedVolume', 'volume', 'm3'),
      (v_q_nonhaz_volume, 'TotalNonHazardousWasteGeneratedVolume', 'volume', 'm3'),
      (v_q_total_volume, 'TotalWasteGeneratedVolume', 'volume', 'm3')
  ),
  derived_answers AS (
    SELECT d.key, da.id AS answer_id, da.value_numeric, coalesce(da.value_jsonb, '{}'::jsonb) AS j
    FROM derived d
    LEFT JOIN public.disclosure_answer da
      ON da.report_id = p_report_id
     AND da.question_id = d.question_id
     AND da.repeatable_instance_id IS NULL
  ),
  derived_state AS (
    SELECT
      count(*) FILTER (
        WHERE answer_id IS NOT NULL AND NOT (
          jsonb_typeof(j) = 'object'
          AND (NOT j ? 'na' OR jsonb_typeof(j -> 'na') = 'boolean'
               OR (jsonb_typeof(j -> 'na') = 'string' AND j ->> 'na' IN ('true', 'false')))
          AND (NOT j ? 'omitted_sensitive' OR jsonb_typeof(j -> 'omitted_sensitive') = 'boolean'
               OR (jsonb_typeof(j -> 'omitted_sensitive') = 'string' AND j ->> 'omitted_sensitive' IN ('true', 'false')))
        )
      ) AS invalid_count,
      count(*) FILTER (WHERE answer_id IS NOT NULL AND jsonb_typeof(j) = 'object' AND j ->> 'na' = 'true') AS na_count,
      jsonb_object_agg(key, value_numeric) AS persisted
    FROM derived_answers
  ),
  b7_rows AS (
    SELECT
      rri.id,
      lower(coalesce(rri.label, '')) AS label_lc
    FROM public.report_repeatable_instance rri
    WHERE rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ),
  raw AS (
    SELECT
      CASE
        WHEN da.question_id IN (v_q_div_mass, v_q_disp_mass) THEN 'mass'
        ELSE 'volume'
      END AS mode,
      CASE
        WHEN b7.label_lc ~ 'non[ -]?hazardous' THEN 'nonhaz'
        WHEN b7.label_lc ~ 'hazardous' THEN 'haz'
        ELSE 'other'
      END AS hazard_kind,
      CASE
        WHEN da.question_id IN (v_q_div_mass, v_q_disp_mass) THEN
          CASE
            WHEN lower(coalesce(da.unit, '')) = 'kg' THEN da.value_numeric / 1000.0
            ELSE da.value_numeric
          END
        ELSE da.value_numeric
      END AS value_numeric,
      coalesce(da.value_jsonb, '{}'::jsonb) AS j
    FROM public.disclosure_answer da
    JOIN b7_rows b7
      ON b7.id = da.repeatable_instance_id
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NOT NULL
      AND da.question_id IN (v_q_div_mass, v_q_disp_mass, v_q_div_volume, v_q_disp_volume)
  ),
  raw_flags AS (
    SELECT
      raw.mode,
      raw.hazard_kind,
      raw.value_numeric,
      (
        jsonb_typeof(raw.j) = 'object'
        AND (NOT raw.j ? 'na' OR jsonb_typeof(raw.j -> 'na') = 'boolean'
             OR (jsonb_typeof(raw.j -> 'na') = 'string' AND raw.j ->> 'na' IN ('true', 'false')))
        AND (NOT raw.j ? 'omitted_sensitive' OR jsonb_typeof(raw.j -> 'omitted_sensitive') = 'boolean'
             OR (jsonb_typeof(raw.j -> 'omitted_sensitive') = 'string' AND raw.j ->> 'omitted_sensitive' IN ('true', 'false')))
      ) AS well_formed,
      coalesce(raw.j ->> 'na' = 'true', false) AS is_na,
      coalesce(raw.j ->> 'omitted_sensitive' = 'true', false) AS is_omitted
    FROM raw
  ),
  raw_totals AS (
    SELECT
      count(*) FILTER (WHERE NOT well_formed OR (is_na AND is_omitted)) AS invalid_count,
      SUM(value_numeric) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'mass' AND hazard_kind = 'haz') AS haz_mass,
      SUM(value_numeric) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'mass' AND hazard_kind = 'nonhaz') AS nonhaz_mass,
      SUM(value_numeric) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'mass') AS total_mass,
      SUM(value_numeric) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'volume' AND hazard_kind = 'haz') AS haz_volume,
      SUM(value_numeric) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'volume' AND hazard_kind = 'nonhaz') AS nonhaz_volume,
      SUM(value_numeric) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'volume') AS total_volume,
      count(*) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'mass' AND hazard_kind = 'haz') > 0 AS has_haz_mass,
      count(*) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'mass' AND hazard_kind = 'nonhaz') > 0 AS has_nonhaz_mass,
      count(*) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'mass') > 0 AS has_total_mass,
      count(*) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'volume' AND hazard_kind = 'haz') > 0 AS has_haz_volume,
      count(*) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'volume' AND hazard_kind = 'nonhaz') > 0 AS has_nonhaz_volume,
      count(*) FILTER (WHERE value_numeric IS NOT NULL AND NOT is_na AND mode = 'volume') > 0 AS has_total_volume,
      coalesce(bool_or(is_omitted) FILTER (WHERE mode = 'mass'), false) AS mass_omitted,
      coalesce(bool_or(is_omitted AND value_numeric IS NULL) FILTER (WHERE mode = 'mass'), false) AS mass_unknown,
      coalesce(bool_or(is_omitted) FILTER (WHERE mode = 'volume'), false) AS volume_omitted,
      coalesce(bool_or(is_omitted AND value_numeric IS NULL) FILTER (WHERE mode = 'volume'), false) AS volume_unknown
    FROM raw_flags
  ),
  computed AS (
    SELECT
      d.question_id,
      d.key,
      d.unit,
      CASE
        WHEN (d.mode = 'mass' AND t.mass_unknown) OR (d.mode = 'volume' AND t.volume_unknown) THEN NULL
        ELSE CASE d.key
          WHEN 'TotalHazardousWasteGeneratedMass' THEN CASE
            WHEN t.has_haz_mass THEN t.haz_mass
            WHEN t.has_nonhaz_mass THEN 0
            ELSE NULL
          END
          WHEN 'TotalNonHazardousWasteGeneratedMass' THEN CASE WHEN t.has_nonhaz_mass THEN t.nonhaz_mass ELSE NULL END
          WHEN 'TotalWasteGeneratedMass' THEN CASE WHEN t.has_total_mass THEN t.total_mass ELSE NULL END
          WHEN 'TotalHazardousWasteGeneratedVolume' THEN CASE
            WHEN t.has_haz_volume THEN t.haz_volume
            WHEN t.has_nonhaz_volume THEN 0
            ELSE NULL
          END
          WHEN 'TotalNonHazardousWasteGeneratedVolume' THEN CASE WHEN t.has_nonhaz_volume THEN t.nonhaz_volume ELSE NULL END
          WHEN 'TotalWasteGeneratedVolume' THEN CASE WHEN t.has_total_volume THEN t.total_volume ELSE NULL END
        END
      END::NUMERIC AS value_numeric,
      CASE WHEN d.mode = 'mass' THEN t.mass_omitted ELSE t.volume_omitted END AS omitted
    FROM derived d
    CROSS JOIN raw_totals t
  ),
  upserted AS (
    INSERT INTO public.disclosure_answer (
      report_id,
      question_id,
      repeatable_instance_id,
      value_numeric,
      unit,
      value_jsonb
    )
    SELECT
      p_report_id,
      c.question_id,
      NULL,
      c.value_numeric,
      c.unit,
      jsonb_build_object('source', 'system', 'derived', true, 'derived_from', 'B7_WASTE_GENERATED_TABLE')
        || CASE WHEN c.omitted THEN '{"omitted_sensitive": true}'::jsonb ELSE '{}'::jsonb END
    FROM computed c
    CROSS JOIN raw_totals t
    CROSS JOIN derived_state s
    WHERE t.invalid_count = 0
      AND s.invalid_count = 0
      AND s.na_count = 0
    ON CONFLICT (report_id, question_id)
      WHERE repeatable_instance_id IS NULL
    DO UPDATE
      SET value_numeric = EXCLUDED.value_numeric,
          unit = EXCLUDED.unit,
          value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na' - 'omitted_sensitive')
            || EXCLUDED.value_jsonb,
          updated_at = now()
    RETURNING question_id, value_numeric
  )
  SELECT
    t.invalid_count,
    s.invalid_count,
    s.na_count,
    s.persisted,
    (SELECT jsonb_object_agg(d.key, u.value_numeric) FROM upserted u JOIN derived d ON d.question_id = u.question_id),
    (SELECT count(*) FROM upserted)
  INTO v_raw_invalid, v_derived_invalid, v_derived_na, v_persisted, v_result, v_written
  FROM raw_totals t
  CROSS JOIN derived_state s;

  IF v_raw_invalid > 0 THEN
    RAISE EXCEPTION 'B7 Waste raw answers carry % invalid or conflicting N/A / Omitted states; totals not recomputed', v_raw_invalid
      USING ERRCODE = '55000';
  END IF;

  IF v_derived_invalid > 0 THEN
    RAISE EXCEPTION 'B7 Waste derived totals carry % invalid N/A / Omitted states; totals not recomputed', v_derived_invalid
      USING ERRCODE = '55000';
  END IF;

  -- Confirmed table N/A: all six derived totals are N/A; nothing was written.
  IF v_derived_na = 6 THEN
    RETURN v_persisted;
  END IF;

  IF v_derived_na > 0 THEN
    RAISE EXCEPTION 'B7 Waste derived totals are partially N/A (% of 6); totals not recomputed', v_derived_na
      USING ERRCODE = '55000';
  END IF;

  IF v_written IS DISTINCT FROM 6 THEN
    RAISE EXCEPTION 'B7 Waste totals were not persisted (% of 6 written)', v_written;
  END IF;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.recalculate_b7_waste_totals(UUID)
IS 'W2.1: recomputes and persists the six B7 Waste Generated derived totals (mass/volume) with their Omitted confidentiality in one statement; an Omitted raw input protects all three totals of its branch (NULL totals when an Omitted quantity is unknown); confirmed table N/A is preserved; authorized owner/admin or Waste-topic editor only; submitted reports refused.';

REVOKE EXECUTE ON FUNCTION public.recalculate_b7_waste_totals(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_b7_waste_totals(UUID) TO authenticated, service_role;

-- ============================================================ B. atomic row Omit / unomit
CREATE OR REPLACE FUNCTION public.save_b7_waste_row_omitted(
  p_report_id UUID,
  p_repeatable_instance_id UUID,
  p_unit TEXT,
  p_set_omitted BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_company_id UUID;
  v_status TEXT;
  v_owner_admin BOOLEAN;
  v_n BIGINT;
  v_keys BIGINT;
  v_shape_ok BOOLEAN;
  v_topics UUID[];
  v_unit TEXT;

  v_q_div_mass UUID;
  v_q_disp_mass UUID;
  v_q_div_volume UUID;
  v_q_disp_volume UUID;
  v_q_haz_mass UUID;
  v_q_nonhaz_mass UUID;
  v_q_total_mass UUID;
  v_q_haz_volume UUID;
  v_q_nonhaz_volume UUID;
  v_q_total_volume UUID;

  v_branch_raw UUID[];
  v_branch_derived UUID[];
  v_derived_invalid BIGINT;
  v_derived_na BIGINT;
  v_rows BIGINT;
  v_flagged BIGINT;
BEGIN
  IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL OR p_unit IS NULL OR p_set_omitted IS NULL THEN
    RAISE EXCEPTION 'report_id, repeatable_instance_id, unit and set_omitted are required' USING ERRCODE = '22023';
  END IF;

  v_unit := lower(btrim(p_unit));
  IF v_unit NOT IN ('kg', 't', 'm3') THEN
    RAISE EXCEPTION 'unit must be one of kg, t, m3' USING ERRCODE = '22023';
  END IF;

  -- W2.1 report authorization (SECURITY INVOKER; RLS applies as well). Missing
  -- identity, unknown report and another company's report are one 42501.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  SELECT r.company_id,
         coalesce(r.status, 'draft'),
         EXISTS (
           SELECT 1 FROM public.company_member cm
           WHERE cm.company_id = r.company_id AND cm.user_id = v_uid AND cm.role IN ('owner', 'admin')
         )
    INTO v_company_id, v_status, v_owner_admin
  FROM public.report r
  WHERE r.id = p_report_id
    AND EXISTS (
      SELECT 1 FROM public.company_member cm
      WHERE cm.company_id = r.company_id AND cm.user_id = v_uid
    );

  IF v_company_id IS NULL THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  -- W2.1 common report-scoped B7 Waste transaction lock.
  PERFORM pg_advisory_xact_lock(720007, ('x' || substr(md5(p_report_id::text), 1, 8))::bit(32)::int);

  -- W2.1 complete ten-question Waste catalogue (exactly one question per datapoint).
  SELECT count(*),
         count(DISTINCT k.key),
         bool_and(q.section_code = 'B7' AND q.framework = 'VSME' AND q.topic_id IS NOT NULL),
         array_agg(DISTINCT q.topic_id),
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedivertedtorecycleorreusemass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedirectedtodisposalmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedivertedtorecycleorreusevolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'wastedirectedtodisposalvolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalhazardouswastegeneratedmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalnonhazardouswastegeneratedmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalwastegeneratedmass'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalhazardouswastegeneratedvolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalnonhazardouswastegeneratedvolume'))[1],
         (array_agg(q.id) FILTER (WHERE k.key = 'totalwastegeneratedvolume'))[1]
    INTO v_n, v_keys, v_shape_ok, v_topics,
         v_q_div_mass, v_q_disp_mass, v_q_div_volume, v_q_disp_volume,
         v_q_haz_mass, v_q_nonhaz_mass, v_q_total_mass,
         v_q_haz_volume, v_q_nonhaz_volume, v_q_total_volume
  FROM public.disclosure_question q
  JOIN (VALUES
    ('wastedivertedtorecycleorreusemass'), ('wastedirectedtodisposalmass'),
    ('wastedivertedtorecycleorreusevolume'), ('wastedirectedtodisposalvolume'),
    ('totalhazardouswastegeneratedmass'), ('totalnonhazardouswastegeneratedmass'), ('totalwastegeneratedmass'),
    ('totalhazardouswastegeneratedvolume'), ('totalnonhazardouswastegeneratedvolume'), ('totalwastegeneratedvolume')
  ) AS k(key) ON k.key = lower(coalesce(q.vsme_datapoint_id, q.code, ''));

  IF v_n <> 10 OR v_keys <> 10 OR v_shape_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'B7 Waste catalogue is incomplete or ambiguous (questions %, datapoints %)', v_n, v_keys
      USING ERRCODE = '55000';
  END IF;

  -- W2.1 topic authorization, mirroring the live answer policies: owner/admin,
  -- or an editor with can_view AND can_edit on every Waste topic.
  IF NOT v_owner_admin AND EXISTS (
    SELECT 1
    FROM unnest(v_topics) AS t(topic_id)
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.company_member cm
      JOIN public.company_member_topic_access cmta ON cmta.company_member_id = cm.id
      WHERE cm.company_id = v_company_id
        AND cm.user_id = v_uid
        AND cm.role = 'editor'
        AND cmta.topic_id = t.topic_id
        AND cmta.can_view IS TRUE
        AND cmta.can_edit IS TRUE
    )
  ) THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;

  IF v_status = 'submitted' THEN
    RAISE EXCEPTION 'report % is submitted and cannot be changed', p_report_id USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.report_repeatable_instance rri
    WHERE rri.id = p_repeatable_instance_id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
  ) THEN
    RAISE EXCEPTION 'repeatable instance % is not a B7 waste row for report %', p_repeatable_instance_id, p_report_id
      USING ERRCODE = '22023';
  END IF;

  -- Unit routing: kg / t -> Mass, m3 -> Volume.
  IF v_unit = 'm3' THEN
    v_branch_raw := ARRAY[v_q_div_volume, v_q_disp_volume];
    v_branch_derived := ARRAY[v_q_haz_volume, v_q_nonhaz_volume, v_q_total_volume];
  ELSE
    v_branch_raw := ARRAY[v_q_div_mass, v_q_disp_mass];
    v_branch_derived := ARRAY[v_q_haz_mass, v_q_nonhaz_mass, v_q_total_mass];
  END IF;

  -- Answer-state policy: an explicit allow_omit = false on a raw question of
  -- the branch, or on a derived total the Omit would protect, refuses Omit.
  IF p_set_omitted AND EXISTS (
    SELECT 1
    FROM public.disclosure_question q
    WHERE q.id = ANY (v_branch_raw || v_branch_derived)
      AND q.config_jsonb -> 'answer_state_policy' -> 'allow_omit' = 'false'::jsonb
  ) THEN
    RAISE EXCEPTION 'Omitted is not permitted for this B7 Waste branch by the answer-state policy' USING ERRCODE = '55000';
  END IF;

  -- Table N/A (all six derived totals N/A) refuses Omit / unomit; partial or
  -- malformed derived states fail closed.
  SELECT
    count(*) FILTER (
      WHERE NOT (
        jsonb_typeof(coalesce(da.value_jsonb, '{}'::jsonb)) = 'object'
        AND (NOT coalesce(da.value_jsonb, '{}'::jsonb) ? 'na' OR jsonb_typeof(da.value_jsonb -> 'na') = 'boolean'
             OR (jsonb_typeof(da.value_jsonb -> 'na') = 'string' AND da.value_jsonb ->> 'na' IN ('true', 'false')))
        AND (NOT coalesce(da.value_jsonb, '{}'::jsonb) ? 'omitted_sensitive' OR jsonb_typeof(da.value_jsonb -> 'omitted_sensitive') = 'boolean'
             OR (jsonb_typeof(da.value_jsonb -> 'omitted_sensitive') = 'string' AND da.value_jsonb ->> 'omitted_sensitive' IN ('true', 'false')))
      )
    ),
    count(*) FILTER (WHERE jsonb_typeof(coalesce(da.value_jsonb, '{}'::jsonb)) = 'object' AND da.value_jsonb ->> 'na' = 'true')
    INTO v_derived_invalid, v_derived_na
  FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id IS NULL
    AND da.question_id IN (v_q_haz_mass, v_q_nonhaz_mass, v_q_total_mass, v_q_haz_volume, v_q_nonhaz_volume, v_q_total_volume);

  IF v_derived_invalid > 0 THEN
    RAISE EXCEPTION 'B7 Waste derived totals carry % invalid N/A / Omitted states', v_derived_invalid USING ERRCODE = '55000';
  END IF;

  IF v_derived_na = 6 THEN
    RAISE EXCEPTION 'B7 Waste Generated table is N/A; remove N/A before changing Omitted' USING ERRCODE = '55000';
  END IF;

  IF v_derived_na > 0 THEN
    RAISE EXCEPTION 'B7 Waste derived totals are partially N/A (% of 6)', v_derived_na USING ERRCODE = '55000';
  END IF;

  -- The row's existing raw answers of the branch must carry a valid state.
  IF EXISTS (
    SELECT 1
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
      AND da.question_id = ANY (v_branch_raw)
      AND NOT (
        jsonb_typeof(coalesce(da.value_jsonb, '{}'::jsonb)) = 'object'
        AND (NOT coalesce(da.value_jsonb, '{}'::jsonb) ? 'na' OR jsonb_typeof(da.value_jsonb -> 'na') = 'boolean'
             OR (jsonb_typeof(da.value_jsonb -> 'na') = 'string' AND da.value_jsonb ->> 'na' IN ('true', 'false')))
        AND (NOT coalesce(da.value_jsonb, '{}'::jsonb) ? 'omitted_sensitive' OR jsonb_typeof(da.value_jsonb -> 'omitted_sensitive') = 'boolean'
             OR (jsonb_typeof(da.value_jsonb -> 'omitted_sensitive') = 'string' AND da.value_jsonb ->> 'omitted_sensitive' IN ('true', 'false')))
        AND NOT (da.value_jsonb ->> 'na' = 'true' AND da.value_jsonb ->> 'omitted_sensitive' = 'true')
      )
  ) THEN
    RAISE EXCEPTION 'B7 Waste row % carries an invalid or conflicting N/A / Omitted state', p_repeatable_instance_id USING ERRCODE = '55000';
  END IF;

  IF p_set_omitted THEN
    -- Omit both raw answers of the branch; values, units and other metadata are
    -- kept; a missing answer becomes metadata-only (no invented quantity).
    INSERT INTO public.disclosure_answer (
      report_id,
      question_id,
      repeatable_instance_id,
      value_jsonb
    )
    SELECT p_report_id, b.question_id, p_repeatable_instance_id, '{"omitted_sensitive": true}'::jsonb
    FROM unnest(v_branch_raw) AS b(question_id)
    ON CONFLICT (report_id, question_id, repeatable_instance_id)
      WHERE repeatable_instance_id IS NOT NULL
    DO UPDATE
      SET value_jsonb = (coalesce(public.disclosure_answer.value_jsonb, '{}'::jsonb) - 'na') || '{"omitted_sensitive": true}'::jsonb,
          updated_at = now();
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 2 THEN
      RAISE EXCEPTION 'B7 Waste row Omit wrote % of 2 raw answers', v_rows;
    END IF;
  ELSE
    -- Unomit: only existing answers of the branch; nothing is created.
    UPDATE public.disclosure_answer da
    SET value_jsonb = da.value_jsonb - 'omitted_sensitive',
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = p_repeatable_instance_id
      AND da.question_id = ANY (v_branch_raw)
      AND da.value_jsonb ? 'omitted_sensitive';
  END IF;

  -- The persisted raw outcome must be exactly the requested state.
  SELECT count(*) FILTER (WHERE da.value_jsonb ->> 'omitted_sensitive' = 'true'),
         count(*) FILTER (WHERE da.value_jsonb ? 'omitted_sensitive')
    INTO v_flagged, v_rows
  FROM public.disclosure_answer da
  WHERE da.report_id = p_report_id
    AND da.repeatable_instance_id = p_repeatable_instance_id
    AND da.question_id = ANY (v_branch_raw);

  IF (p_set_omitted AND v_flagged <> 2) OR (NOT p_set_omitted AND v_rows <> 0) THEN
    RAISE EXCEPTION 'B7 Waste row Omitted state was not persisted (flagged %, keys %)', v_flagged, v_rows;
  END IF;

  -- Derived totals and their confidentiality, in the same transaction.
  PERFORM public.recalculate_b7_waste_totals(p_report_id);

  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION public.save_b7_waste_row_omitted(UUID, UUID, TEXT, BOOLEAN)
IS 'W2.1: atomically sets or clears Omitted on both raw answers of one B7 Waste Generated row branch (kg/t Mass, m3 Volume) and recomputes the six derived totals in the same transaction; refused under table N/A, by the answer-state policy, for submitted reports and for unauthorized callers.';

REVOKE EXECUTE ON FUNCTION public.save_b7_waste_row_omitted(UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_b7_waste_row_omitted(UUID, UUID, TEXT, BOOLEAN) TO authenticated, service_role;

-- ============================================================ C. table N/A (lock only)
CREATE OR REPLACE FUNCTION public.save_b7_waste_generated_table_na(
  p_report_id UUID,
  p_set_na BOOLEAN DEFAULT TRUE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_input_question_ids UUID[];
  v_total_question_ids UUID[];
  v_total_question_id UUID;
BEGIN
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'report_id is required';
  END IF;

  -- W2.1 common report-scoped B7 Waste transaction lock.
  PERFORM pg_advisory_xact_lock(720007, ('x' || substr(md5(p_report_id::text), 1, 8))::bit(32)::int);

  IF NOT EXISTS (
    SELECT 1
    FROM public.report r
    WHERE r.id = p_report_id
  ) THEN
    RAISE EXCEPTION 'report % does not exist', p_report_id;
  END IF;

  SELECT array_agg(q.id ORDER BY q.order_index NULLS LAST, q.id)
  INTO v_input_question_ids
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('WasteDivertedToRecycleOrReuseMass'),
      lower('WasteDirectedToDisposalMass'),
      lower('WasteDivertedToRecycleOrReuseVolume'),
      lower('WasteDirectedToDisposalVolume')
    );

  SELECT array_agg(q.id ORDER BY q.order_index NULLS LAST, q.id)
  INTO v_total_question_ids
  FROM public.disclosure_question q
  WHERE q.section_code = 'B7'
    AND lower(coalesce(q.vsme_datapoint_id, q.code, '')) IN (
      lower('TotalHazardousWasteGeneratedMass'),
      lower('TotalNonHazardousWasteGeneratedMass'),
      lower('TotalWasteGeneratedMass'),
      lower('TotalHazardousWasteGeneratedVolume'),
      lower('TotalNonHazardousWasteGeneratedVolume'),
      lower('TotalWasteGeneratedVolume')
    );

  IF v_input_question_ids IS NULL OR array_length(v_input_question_ids, 1) <> 4
    OR v_total_question_ids IS NULL OR array_length(v_total_question_ids, 1) <> 6 THEN
    RAISE EXCEPTION 'Missing one or more B7 table N/A questions';
  END IF;

  IF p_set_na IS TRUE THEN
    -- Update only existing repeatable input answers (do not create fake row datapoints).
    UPDATE public.disclosure_answer da
    SET value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'omitted_sensitive') || '{"na": true}'::jsonb,
        updated_at = now()
    FROM public.report_repeatable_instance rri
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = rri.id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
      AND da.question_id = ANY(v_input_question_ids);

    -- Derived totals are flat datapoints: ensure each row exists and is NA-marked.
    FOREACH v_total_question_id IN ARRAY v_total_question_ids LOOP
      UPDATE public.disclosure_answer da
      SET value_jsonb = (coalesce(da.value_jsonb, '{}'::jsonb) - 'omitted_sensitive') || '{"na": true}'::jsonb,
          updated_at = now()
      WHERE da.report_id = p_report_id
        AND da.repeatable_instance_id IS NULL
        AND da.question_id = v_total_question_id;

      IF NOT FOUND THEN
        INSERT INTO public.disclosure_answer (
          report_id,
          question_id,
          repeatable_instance_id,
          value_jsonb,
          updated_at
        ) VALUES (
          p_report_id,
          v_total_question_id,
          NULL,
          '{"na": true}'::jsonb,
          now()
        );
      END IF;
    END LOOP;
  ELSE
    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'na',
        updated_at = now()
    FROM public.report_repeatable_instance rri
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id = rri.id
      AND rri.report_id = p_report_id
      AND rri.section_code = 'B7'
      AND rri.group_code = 'B7_WASTE_GENERATED_TABLE'
      AND da.question_id = ANY(v_input_question_ids);

    UPDATE public.disclosure_answer da
    SET value_jsonb = coalesce(da.value_jsonb, '{}'::jsonb) - 'na',
        updated_at = now()
    WHERE da.report_id = p_report_id
      AND da.repeatable_instance_id IS NULL
      AND da.question_id = ANY(v_total_question_ids);

    PERFORM public.recalculate_b7_waste_totals(p_report_id);
  END IF;

  RETURN TRUE;
END;
$$;

DO $postcondition$
DECLARE
  r record;
  v_fn regprocedure;
  v_p pg_proc%ROWTYPE;
  v_n bigint;
BEGIN
  -- The three approved functions: new bodies and unchanged security properties.
  FOR r IN
    SELECT * FROM (VALUES
      ('recalculate_b7_waste_totals', 'public.recalculate_b7_waste_totals(uuid)', 'p_report_id uuid', 'jsonb',
       '6b79fa197ede2ce6155f9132b8ac8406'),
      ('save_b7_waste_row_omitted', 'public.save_b7_waste_row_omitted(uuid, uuid, text, boolean)',
       'p_report_id uuid, p_repeatable_instance_id uuid, p_unit text, p_set_omitted boolean', 'boolean',
       'e3f1764fa76d02244597c7a4d66aacb5'),
      ('save_b7_waste_generated_table_na', 'public.save_b7_waste_generated_table_na(uuid, boolean)', 'p_report_id uuid, p_set_na boolean', 'boolean',
       '5b318e7d584b62b1e839cb22c01938b5')
    ) AS t(name, sig, args, result, lf)
  LOOP
    v_fn := to_regprocedure(r.sig);
    SELECT count(*) INTO v_n
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = r.name;
    IF v_fn IS NULL OR v_n <> 1 THEN
      RAISE EXCEPTION 'Postcondition failed: expected exactly one % (found %).', r.sig, v_n;
    END IF;
    SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;
    IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM r.lf THEN
      RAISE EXCEPTION 'Postcondition failed: % body LF md5 is %, expected %.', r.sig, md5(replace(v_p.prosrc, E'\r\n', E'\n')), r.lf;
    END IF;
    IF v_p.prosecdef IS NOT FALSE
       OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
       OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
       OR v_p.provolatile IS DISTINCT FROM 'v'
       OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
       OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM r.args
       OR pg_get_function_result(v_fn) IS DISTINCT FROM r.result THEN
      RAISE EXCEPTION 'Postcondition failed: % signature / security / owner / config / volatility (secdef %, owner %, config %, volatile %, args %, result %).',
        r.sig, v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
        pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
    END IF;
    IF r.name <> 'save_b7_waste_row_omitted'
       AND v_fn::oid::text IS DISTINCT FROM current_setting('w21.pre.' || r.name || '.oid', true) THEN
      RAISE EXCEPTION 'Postcondition failed: % identity (oid) changed.', r.sig;
    END IF;
    -- Effective EXECUTE: exactly postgres / authenticated / service_role.
    IF v_p.proacl IS NULL
       OR EXISTS (
         SELECT 1 FROM aclexplode(v_p.proacl) a
         WHERE a.privilege_type = 'EXECUTE'
           AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) NOT IN ('postgres', 'authenticated', 'service_role'))
       )
       OR has_function_privilege('anon', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
       OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Postcondition failed: % effective EXECUTE must be postgres / authenticated / service_role only (acl %).', r.sig, v_p.proacl;
    END IF;
  END LOOP;

  -- The table N/A RPC keeps its ACL and comment.
  v_fn := to_regprocedure('public.save_b7_waste_generated_table_na(uuid, boolean)');
  IF coalesce((SELECT p.proacl::text FROM pg_proc p WHERE p.oid = v_fn), '') IS DISTINCT FROM current_setting('w21.pre.save_b7_waste_generated_table_na.acl', true)
     OR coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '') IS DISTINCT FROM current_setting('w21.pre.save_b7_waste_generated_table_na.comment', true) THEN
    RAISE EXCEPTION 'Postcondition failed: save_b7_waste_generated_table_na ACL or comment changed.';
  END IF;

  -- The five other Waste RPCs are untouched.
  FOR r IN
    SELECT * FROM (VALUES
      ('create_b7_waste_row', 'public.create_b7_waste_row(uuid, integer, text, text)', 'c8b6315d11e01e3a93c2c0d64ff447d6'),
      ('delete_b7_waste_row', 'public.delete_b7_waste_row(uuid, uuid)', 'ff26c67f3a13d0fc8c274757d827243c'),
      ('update_b7_waste_row_context', 'public.update_b7_waste_row_context(uuid, uuid, text, text, integer)', 'f2f413e798154b4b8fb99a8899c24cbe'),
      ('save_b7_waste_diverted_answer', 'public.save_b7_waste_diverted_answer(uuid, uuid, numeric, text, boolean)', '74eff4579e57c46292684f9f25f02fb0'),
      ('save_b7_waste_disposal_answer', 'public.save_b7_waste_disposal_answer(uuid, uuid, numeric, text, boolean)', 'd90229435b8849eabeac4a4b8f33fe4a')
    ) AS t(name, sig, lf)
  LOOP
    v_fn := to_regprocedure(r.sig);
    SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;
    IF v_fn IS NULL
       OR v_fn::oid::text IS DISTINCT FROM current_setting('w21.pre.' || r.name || '.oid', true)
       OR md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM r.lf
       OR coalesce(v_p.proacl::text, '') IS DISTINCT FROM current_setting('w21.pre.' || r.name || '.acl', true)
       OR coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '') IS DISTINCT FROM current_setting('w21.pre.' || r.name || '.comment', true)
       OR v_p.prosecdef IS NOT FALSE
       OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public'] THEN
      RAISE EXCEPTION 'Postcondition failed: % changed.', r.sig;
    END IF;
  END LOOP;
END
$postcondition$;
-- ============================================================ MIGRATION END

-- ============================================================ 3. Non-Omitted equivalence (after replacement)
DO $equivalence$
DECLARE
  s text;
  v_pre jsonb;
  v_ret jsonb;
BEGIN
  FOREACH s IN ARRAY ARRAY['empty', 'rows_without_answers', 'hazardous_only', 'non_hazardous_only', 'mixed_hazard', 'volume_only',
                           'mixed_branches', 'kg_t', 'zero_and_null', 'raw_na_and_false_flags', 'metadata'] LOOP
    PERFORM pg_temp.w21_state(s);
    v_pre := current_setting('w21.pre.' || s)::jsonb;
    v_ret := pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'equivalence ' || s);
    IF v_ret IS DISTINCT FROM v_pre -> 'ret' OR pg_temp.w21_snap(pg_temp.w21_r('a')) IS DISTINCT FROM v_pre -> 'snap' THEN
      RAISE EXCEPTION '[equivalence %] baseline % / %, new % / %', s, v_pre -> 'ret', v_pre -> 'snap', v_ret, pg_temp.w21_snap(pg_temp.w21_r('a'));
    END IF;
  END LOOP;

  -- Explicit expectations for the reference scenarios (not only equivalence).
  PERFORM pg_temp.w21_state('empty');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'expect empty');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'mass', NULL, NULL, NULL, false, 'empty table');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'volume', NULL, NULL, NULL, false, 'empty table');
  PERFORM pg_temp.w21_state('mixed_hazard');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'expect mixed_hazard');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'mass', 2, 3, 6, false, 'mixed hazard categories');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'volume', NULL, NULL, NULL, false, 'mixed hazard categories');
  PERFORM pg_temp.w21_state('kg_t');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'expect kg_t');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'mass', 0.25, 3.5, 3.75, false, 'kg/t normalization');
  PERFORM pg_temp.w21_state('non_hazardous_only');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'expect non_hazardous_only');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'mass', 0, 3, 3, false, 'non-hazardous only: hazardous total 0');
  PERFORM pg_temp.w21_state('zero_and_null');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'expect zero_and_null');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'mass', 0, NULL, 0, false, 'zero and ordinary NULL (mass)');
  PERFORM pg_temp.w21_expect_branch(pg_temp.w21_r('a'), 'volume', 0, 0, 0, false, 'zero (volume)');
  PERFORM pg_temp.w21_state('metadata');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', pg_temp.w21_r('a')), 'expect metadata');
  IF (SELECT value_jsonb ->> 'note' FROM public.disclosure_answer WHERE report_id = pg_temp.w21_r('a') AND repeatable_instance_id IS NULL
        AND question_id = pg_temp.w21_q('TotalWasteGeneratedMass')) IS DISTINCT FROM 'derived keep' THEN
    RAISE EXCEPTION '[metadata] unrelated derived metadata not preserved';
  END IF;
END
$equivalence$;

-- ============================================================ 4. Omitted rule (recompute)
DO $omitted$
DECLARE
  a uuid := pg_temp.w21_r('a');
  h uuid;
  n uuid;
BEGIN
  -- Known Omitted value included; all three Mass totals Omitted; Volume independent.
  PERFORM pg_temp.w21_clear(a);
  h := pg_temp.w21_row(a, 'Hazardous waste');
  n := pg_temp.w21_row(a, 'Non-hazardous waste');
  PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 100, 't', '{"source": "user"}');
  PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseMass', 50, 't', '{"source": "user", "omitted_sensitive": true}');
  PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalVolume', 7, 'm3', '{"source": "user"}');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'known omitted');
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 100, 50, 150, true, 'known Omitted value 100 + 50 -> 150 Omitted');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 0, 7, 7, false, 'sibling Volume independent');

  -- Omitted zero is a known value.
  PERFORM pg_temp.w21_clear(a);
  h := pg_temp.w21_row(a, 'Hazardous waste');
  n := pg_temp.w21_row(a, 'Non-hazardous waste');
  PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 10, 't', '{}');
  PERFORM pg_temp.w21_ans(a, n, 'WasteDivertedToRecycleOrReuseMass', 0, 't', '{"omitted_sensitive": true}');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'omitted zero');
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 10, 0, 10, true, 'Omitted zero treated as known');

  -- Omitted without a value: all three Mass totals NULL and Omitted; Volume unaffected.
  PERFORM pg_temp.w21_clear(a);
  h := pg_temp.w21_row(a, 'Hazardous waste');
  n := pg_temp.w21_row(a, 'Non-hazardous waste');
  PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseMass', 100, 't', '{}');
  PERFORM pg_temp.w21_ans(a, n, 'WasteDirectedToDisposalMass', NULL, NULL, '{"omitted_sensitive": true}');
  PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseVolume', 4, 'm3', '{}');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'omitted null');
  PERFORM pg_temp.w21_expect_branch(a, 'mass', NULL, NULL, NULL, true, '100 + NULL (Omitted) -> NULL Omitted');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 4, NULL, 4, false, 'Volume unaffected by an unknown Omitted Mass input');

  -- Legacy string "true" (Volume) and a known Omitted kg value (Mass).
  PERFORM pg_temp.w21_clear(a);
  h := pg_temp.w21_row(a, 'Hazardous waste');
  PERFORM pg_temp.w21_ans(a, h, 'WasteDivertedToRecycleOrReuseVolume', 3, 'm3', '{"omitted_sensitive": "true"}');
  PERFORM pg_temp.w21_ans(a, h, 'WasteDirectedToDisposalMass', 500, 'kg', '{"omitted_sensitive": true, "note": "raw keep"}');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'legacy string');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 3, NULL, 3, true, 'legacy string "true" protects the Volume branch');
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 0.5, NULL, 0.5, true, 'Omitted 500 kg -> 0.5 t');
  IF pg_temp.w21_raw_state(a, h, 'WasteDirectedToDisposalMass') -> 'value_jsonb' IS DISTINCT FROM '{"omitted_sensitive": true, "note": "raw keep"}'::jsonb THEN
    RAISE EXCEPTION '[omitted] raw metadata changed by the recompute';
  END IF;

  -- Last Omitted input removed (as the quantity save would): flags removed, totals normal.
  UPDATE public.disclosure_answer SET value_jsonb = value_jsonb - 'omitted_sensitive'
  WHERE report_id = a AND repeatable_instance_id = h AND question_id = pg_temp.w21_q('WasteDirectedToDisposalMass');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'last mass omitted removed');
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 0.5, NULL, 0.5, false, 'last Omitted input removed restores Mass');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 3, NULL, 3, true, 'Volume still Omitted');

  -- Unrelated derived metadata preserved with the flag.
  UPDATE public.disclosure_answer SET value_jsonb = value_jsonb || '{"note": "derived keep"}'
  WHERE report_id = a AND repeatable_instance_id IS NULL AND question_id = pg_temp.w21_q('TotalWasteGeneratedVolume');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'derived metadata');
  IF (SELECT value_jsonb FROM public.disclosure_answer WHERE report_id = a AND repeatable_instance_id IS NULL
        AND question_id = pg_temp.w21_q('TotalWasteGeneratedVolume'))
     IS DISTINCT FROM '{"note": "derived keep", "source": "system", "derived": true, "derived_from": "B7_WASTE_GENERATED_TABLE", "omitted_sensitive": true}'::jsonb THEN
    RAISE EXCEPTION '[omitted] derived metadata not preserved with the flag';
  END IF;

  -- Malformed / conflicting states fail closed (nothing written).
  UPDATE public.disclosure_answer SET value_jsonb = '{"omitted_sensitive": "yes"}'
  WHERE report_id = a AND repeatable_instance_id = h AND question_id = pg_temp.w21_q('WasteDirectedToDisposalMass');
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc('owner', a), '55000', 'invalid or conflicting', 'malformed raw flag');
  UPDATE public.disclosure_answer SET value_jsonb = '{"omitted_sensitive": true, "na": true}'
  WHERE report_id = a AND repeatable_instance_id = h AND question_id = pg_temp.w21_q('WasteDirectedToDisposalMass');
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc('owner', a), '55000', 'invalid or conflicting', 'raw N/A + Omitted conflict');
  UPDATE public.disclosure_answer SET value_jsonb = '{"note": "raw keep"}'
  WHERE report_id = a AND repeatable_instance_id = h AND question_id = pg_temp.w21_q('WasteDirectedToDisposalMass');
  UPDATE public.disclosure_answer SET value_jsonb = value_jsonb || '{"na": 1}'
  WHERE report_id = a AND repeatable_instance_id IS NULL AND question_id = pg_temp.w21_q('TotalWasteGeneratedMass');
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc('owner', a), '55000', 'derived totals carry', 'malformed derived flag');
  UPDATE public.disclosure_answer SET value_jsonb = value_jsonb - 'na'
  WHERE report_id = a AND repeatable_instance_id IS NULL AND question_id = pg_temp.w21_q('TotalWasteGeneratedMass');
END
$omitted$;

-- ============================================================ 5. Atomic row Omit / unomit
DO $atomic$
DECLARE
  a uuid := pg_temp.w21_r('a');
  r1 uuid;
  r2 uuid;
  r3 uuid;
  v jsonb;
  v_before jsonb;
BEGIN
  PERFORM pg_temp.w21_clear(a);
  r1 := pg_temp.w21_row(a, 'Hazardous waste');
  r2 := pg_temp.w21_row(a, 'Non-hazardous waste');
  r3 := pg_temp.w21_row(a, 'Mixed construction waste');
  PERFORM pg_temp.w21_ans(a, r1, 'WasteDivertedToRecycleOrReuseMass', 5, 't', '{"source": "user", "note": "keep"}');
  PERFORM pg_temp.w21_ans(a, r1, 'WasteDirectedToDisposalMass', 2000, 'kg', '{"source": "user", "na": true}');
  PERFORM pg_temp.w21_ans(a, r2, 'WasteDivertedToRecycleOrReuseMass', 3, 't', '{"source": "user"}');
  PERFORM pg_temp.w21_ans(a, r2, 'WasteDivertedToRecycleOrReuseVolume', 8, 'm3', '{"source": "user"}');
  PERFORM pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'atomic setup');

  -- Omit both raw answers of r1's Mass branch: values, units and metadata kept, na removed.
  v := pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, ' KG ', true), 'omit r1 mass');
  IF v IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION '[omit] returned %', v; END IF;
  IF pg_temp.w21_raw_state(a, r1, 'WasteDivertedToRecycleOrReuseMass')
       IS DISTINCT FROM '{"value_numeric": 5, "unit": "t", "value_jsonb": {"source": "user", "note": "keep", "omitted_sensitive": true}}'::jsonb
     OR pg_temp.w21_raw_state(a, r1, 'WasteDirectedToDisposalMass')
       IS DISTINCT FROM '{"value_numeric": 2000, "unit": "kg", "value_jsonb": {"source": "user", "omitted_sensitive": true}}'::jsonb THEN
    RAISE EXCEPTION '[omit] raw answers not as expected: % / %', pg_temp.w21_raw_state(a, r1, 'WasteDivertedToRecycleOrReuseMass'),
      pg_temp.w21_raw_state(a, r1, 'WasteDirectedToDisposalMass');
  END IF;
  IF pg_temp.w21_raw_state(a, r1, 'WasteDivertedToRecycleOrReuseVolume') IS NOT NULL
     OR pg_temp.w21_raw_state(a, r1, 'WasteDirectedToDisposalVolume') IS NOT NULL THEN
    RAISE EXCEPTION '[omit] the sibling Volume branch of the row was written';
  END IF;
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 7, 3, 10, true, 'row Omit protects Mass (5 t + 2000 kg + 3 t)');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 0, 8, 8, false, 'row Omit leaves Volume');

  -- Idempotent Omit.
  v_before := pg_temp.w21_snap(a);
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 'kg', true), 'omit r1 again');
  IF pg_temp.w21_snap(a) IS DISTINCT FROM v_before THEN RAISE EXCEPTION '[omit] repeated Omit changed the state'; END IF;

  -- Missing raw answer: Omit (t) on r2 creates a metadata-only disposal answer; totals NULL.
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r2, 't', true), 'omit r2 mass');
  IF pg_temp.w21_raw_state(a, r2, 'WasteDirectedToDisposalMass')
       IS DISTINCT FROM '{"value_numeric": null, "unit": null, "value_jsonb": {"omitted_sensitive": true}}'::jsonb THEN
    RAISE EXCEPTION '[omit] metadata-only answer not as expected: %', pg_temp.w21_raw_state(a, r2, 'WasteDirectedToDisposalMass');
  END IF;
  PERFORM pg_temp.w21_expect_branch(a, 'mass', NULL, NULL, NULL, true, 'metadata-only Omitted -> Mass NULL');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 0, 8, 8, false, 'Volume still independent');

  -- Unomit never creates answers; idempotent.
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r3, 'm3', false), 'unomit empty row');
  IF EXISTS (SELECT 1 FROM public.disclosure_answer WHERE report_id = a AND repeatable_instance_id = r3) THEN
    RAISE EXCEPTION '[unomit] created an answer';
  END IF;

  -- Unomit one of two Omitted rows: still Omitted; unomit the last: normal totals.
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r2, 'kg', false), 'unomit r2 mass');
  IF pg_temp.w21_raw_state(a, r2, 'WasteDirectedToDisposalMass') -> 'value_jsonb' IS DISTINCT FROM '{}'::jsonb
     OR pg_temp.w21_raw_state(a, r2, 'WasteDivertedToRecycleOrReuseMass') -> 'value_jsonb' IS DISTINCT FROM '{"source": "user"}'::jsonb THEN
    RAISE EXCEPTION '[unomit] raw answers of r2 not as expected';
  END IF;
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 7, 3, 10, true, 'one Omitted row left');
  v_before := pg_temp.w21_snap(a);
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r2, 'kg', false), 'unomit r2 again');
  IF pg_temp.w21_snap(a) IS DISTINCT FROM v_before THEN RAISE EXCEPTION '[unomit] repeated unomit changed the state'; END IF;

  -- Sibling independence on one row: Omit r1 Volume, unomit r1 Mass.
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 'm3', true), 'omit r1 volume');
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 't', false), 'unomit r1 mass');
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 7, 3, 10, false, 'last Mass Omitted removed');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', NULL, NULL, NULL, true, 'r1 Volume Omitted (metadata-only) -> Volume NULL');
  IF pg_temp.w21_raw_state(a, r1, 'WasteDivertedToRecycleOrReuseVolume') -> 'value_jsonb' IS DISTINCT FROM '{"omitted_sensitive": true}'::jsonb THEN
    RAISE EXCEPTION '[sibling] unomit Mass changed the Volume branch';
  END IF;
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 'm3', false), 'unomit r1 volume');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 0, 8, 8, false, 'Volume restored');

  -- Database failure after the raw writes (the recompute rejects a malformed
  -- state on another row): raw and derived changes roll back together.
  UPDATE public.disclosure_answer SET value_jsonb = '{"omitted_sensitive": "yes"}'
  WHERE report_id = a AND repeatable_instance_id = r2 AND question_id = pg_temp.w21_q('WasteDivertedToRecycleOrReuseVolume');
  v_before := pg_temp.w21_snap(a, true);
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'kg', true), '55000', 'raw answers carry 1 invalid', 'failure after raw writes');
  IF pg_temp.w21_snap(a, true) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '[rollback] state changed after a failed Omit: % -> %', v_before, pg_temp.w21_snap(a, true);
  END IF;
  UPDATE public.disclosure_answer SET value_jsonb = '{"source": "user"}'
  WHERE report_id = a AND repeatable_instance_id = r2 AND question_id = pg_temp.w21_q('WasteDivertedToRecycleOrReuseVolume');

  -- Invalid requests are refused before any write.
  v_before := pg_temp.w21_snap(a, true);
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, current_setting('w21.row.a2')::uuid, 'kg', true), '22023', 'is not a B7 waste row', 'row of another report');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a,
    (SELECT id FROM public.report_repeatable_instance WHERE report_id = a AND group_code = 'B7_RELEVANT_MATERIALS_TABLE'), 'kg', true),
    '22023', 'is not a B7 waste row', 'row of another repeatable group');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, gen_random_uuid(), 'kg', true), '22023', 'is not a B7 waste row', 'unknown row');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'lb', true), '22023', 'unit must be', 'invalid unit');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, '', true), '22023', 'unit must be', 'empty unit');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, NULL, true), '22023', 'are required', 'NULL unit');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'kg', NULL), '22023', 'are required', 'NULL target state');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', NULL::uuid, r1, 'kg', true), '22023', 'are required', 'NULL report');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', pg_temp.w21_r('submitted'), r1, 'kg', true), '55000', 'is submitted', 'submitted report (RPC)');
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc('owner', pg_temp.w21_r('submitted')), '55000', 'is submitted', 'submitted report (recompute)');
  IF pg_temp.w21_snap(a, true) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '[validation] a refused request wrote data';
  END IF;
END
$atomic$;

-- ============================================================ 6. Table N/A
DO $table_na$
DECLARE
  a uuid := pg_temp.w21_r('a');
  r1 uuid;
  v jsonb;
  v_before jsonb;
  v_calls_before bigint;
  v_calls_after bigint;
  v_tracked boolean := true;
BEGIN
  -- Activation and removal: identical to the baseline functions.
  PERFORM pg_temp.w21_state('table_na_with_omitted');
  PERFORM pg_temp.w21_ok(pg_temp.w21_na('owner', a, true), 'N/A on');
  IF pg_temp.w21_snap(a) IS DISTINCT FROM current_setting('w21.pre.na_on')::jsonb THEN
    RAISE EXCEPTION '[N/A on] differs from the baseline: % vs %', pg_temp.w21_snap(a), current_setting('w21.pre.na_on');
  END IF;

  -- Recompute under confirmed table N/A: no write (timestamps included), persisted values returned.
  v_before := pg_temp.w21_snap(a, true);
  v := pg_temp.w21_ok(pg_temp.w21_recalc('owner', a), 'recompute under N/A');
  IF pg_temp.w21_snap(a, true) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '[N/A] recompute wrote under table N/A';
  END IF;
  IF v IS DISTINCT FROM (SELECT jsonb_object_agg(k, (v_before -> 'derived' -> k -> 'v')) FROM unnest(pg_temp.w21_derived_keys()) AS k) THEN
    RAISE EXCEPTION '[N/A] recompute return % is not the persisted values', v;
  END IF;

  -- Omit / unomit refused under table N/A.
  r1 := (SELECT id FROM public.report_repeatable_instance WHERE report_id = a AND label = 'Hazardous waste');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'kg', true), '55000', 'table is N/A', 'Omit under N/A');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'kg', false), '55000', 'table is N/A', 'unomit under N/A');
  IF pg_temp.w21_snap(a, true) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '[N/A] refused Omit wrote data';
  END IF;

  -- Removal: one recompute (counted when function statistics are available).
  BEGIN
    SET LOCAL track_functions = 'pl';
  EXCEPTION WHEN OTHERS THEN
    v_tracked := false;
  END;
  SELECT coalesce(sum(calls), 0) INTO v_calls_before FROM pg_stat_xact_user_functions
  WHERE schemaname = 'public' AND funcname = 'recalculate_b7_waste_totals';
  PERFORM pg_temp.w21_ok(pg_temp.w21_na('owner', a, false), 'N/A off');
  SELECT coalesce(sum(calls), 0) INTO v_calls_after FROM pg_stat_xact_user_functions
  WHERE schemaname = 'public' AND funcname = 'recalculate_b7_waste_totals';
  IF v_tracked AND v_calls_after - v_calls_before <> 1 THEN
    RAISE EXCEPTION '[N/A off] expected exactly one recompute, counted %', v_calls_after - v_calls_before;
  END IF;
  PERFORM set_config('w21.result.na_off_recompute_calls',
    CASE WHEN v_tracked THEN (v_calls_after - v_calls_before)::text ELSE 'not measurable (track_functions not settable)' END, true);
  IF pg_temp.w21_snap(a) IS DISTINCT FROM current_setting('w21.pre.na_off')::jsonb THEN
    RAISE EXCEPTION '[N/A off] differs from the baseline: % vs %', pg_temp.w21_snap(a), current_setting('w21.pre.na_off');
  END IF;
  -- The Omit removed by N/A activation is not restored.
  IF EXISTS (SELECT 1 FROM public.disclosure_answer WHERE report_id = a AND value_jsonb ? 'omitted_sensitive'
             AND question_id IN (SELECT pg_temp.w21_q(k) FROM unnest(pg_temp.w21_raw_keys() || pg_temp.w21_derived_keys()) AS k)) THEN
    RAISE EXCEPTION '[N/A off] an Omitted state was restored';
  END IF;
  PERFORM pg_temp.w21_expect_branch(a, 'mass', 2, NULL, 2, false, 'after N/A removal (Mass)');
  PERFORM pg_temp.w21_expect_branch(a, 'volume', 0, 6, 6, false, 'after N/A removal (Volume)');

  -- Partial derived N/A fails closed (recompute and Omit) without writing.
  UPDATE public.disclosure_answer SET value_jsonb = value_jsonb || '{"na": true}'
  WHERE report_id = a AND repeatable_instance_id IS NULL AND question_id = pg_temp.w21_q('TotalWasteGeneratedVolume');
  v_before := pg_temp.w21_snap(a, true);
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc('owner', a), '55000', 'partially N/A', 'partial N/A recompute');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'kg', true), '55000', 'partially N/A', 'partial N/A Omit');
  IF pg_temp.w21_snap(a, true) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '[partial N/A] data was written';
  END IF;
  UPDATE public.disclosure_answer SET value_jsonb = value_jsonb - 'na'
  WHERE report_id = a AND repeatable_instance_id IS NULL AND question_id = pg_temp.w21_q('TotalWasteGeneratedVolume');
END
$table_na$;

-- ============================================================ 7. Answer-state policy (transaction-local override)
DO $policy$
DECLARE
  a uuid := pg_temp.w21_r('a');
  r1 uuid := (SELECT id FROM public.report_repeatable_instance WHERE report_id = a AND label = 'Hazardous waste');
  v_original jsonb;
  v_before jsonb;
BEGIN
  SELECT config_jsonb INTO v_original FROM public.disclosure_question WHERE id = pg_temp.w21_q('WasteDirectedToDisposalMass');
  UPDATE public.disclosure_question
  SET config_jsonb = coalesce(config_jsonb, '{}'::jsonb) || '{"answer_state_policy": {"allow_omit": false}}'
  WHERE id = pg_temp.w21_q('WasteDirectedToDisposalMass');
  v_before := pg_temp.w21_snap(a, true);
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit('owner', a, r1, 'kg', true), '55000', 'answer-state policy', 'policy refuses Omit');
  IF pg_temp.w21_snap(a, true) IS DISTINCT FROM v_before THEN RAISE EXCEPTION '[policy] refused Omit wrote data'; END IF;
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 'kg', false), 'policy allows unomit');
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 'm3', true), 'policy does not affect the other branch');
  PERFORM pg_temp.w21_ok(pg_temp.w21_omit('owner', a, r1, 'm3', false), 'unomit other branch');
  UPDATE public.disclosure_question SET config_jsonb = v_original WHERE id = pg_temp.w21_q('WasteDirectedToDisposalMass');
END
$policy$;

-- ============================================================ 8. Authorization and isolation
DO $authorization$
DECLARE
  a uuid := pg_temp.w21_r('a');
  r1 uuid := (SELECT id FROM public.report_repeatable_instance WHERE report_id = a AND label = 'Hazardous waste');
  u text;
  v_before jsonb;
BEGIN
  FOREACH u IN ARRAY ARRAY['owner', 'admin', 'editor'] LOOP
    PERFORM pg_temp.w21_ok(pg_temp.w21_recalc(u, a), 'recompute as ' || u);
    PERFORM pg_temp.w21_ok(pg_temp.w21_omit(u, a, r1, 'kg', true), 'Omit as ' || u);
    -- The row has no disposal quantity: a metadata-only Omitted answer -> Mass NULL.
    PERFORM pg_temp.w21_expect(a, 'TotalWasteGeneratedMass', NULL, true, 'Omit as ' || u);
    PERFORM pg_temp.w21_ok(pg_temp.w21_omit(u, a, r1, 'kg', false), 'unomit as ' || u);
    PERFORM pg_temp.w21_expect(a, 'TotalWasteGeneratedMass', 2, false, 'unomit as ' || u);
  END LOOP;

  v_before := pg_temp.w21_all(a);
  FOREACH u IN ARRAY ARRAY['viewer', 'editor_view_only', 'editor_edit_only', 'editor_other_topic', 'editor_all_no_grant', 'outsider'] LOOP
    PERFORM pg_temp.w21_refused(pg_temp.w21_recalc(u, a), '42501', 'permission denied', 'recompute as ' || u);
    PERFORM pg_temp.w21_refused(pg_temp.w21_omit(u, a, r1, 'kg', true), '42501', 'permission denied', 'Omit as ' || u);
    -- The unchanged N/A RPC reports an invisible report itself (P0001); otherwise
    -- its internal recompute denies the caller.
    PERFORM pg_temp.w21_refused(pg_temp.w21_na(u, a, false), CASE WHEN u = 'outsider' THEN 'P0001' ELSE '42501' END,
      CASE WHEN u = 'outsider' THEN 'does not exist' ELSE 'permission denied' END, 'N/A removal as ' || u);
  END LOOP;
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc(NULL, a), '42501', 'permission denied', 'missing identity (recompute)');
  PERFORM pg_temp.w21_refused(pg_temp.w21_omit(NULL, a, r1, 'kg', true), '42501', 'permission denied', 'missing identity (Omit)');
  PERFORM pg_temp.w21_refused(pg_temp.w21_recalc('owner', gen_random_uuid()), '42501', 'permission denied', 'unknown report');
  -- anon cannot execute either function (even with the owner's claims).
  PERFORM pg_temp.w21_refused(pg_temp.w21_call('anon', 'owner', format('SELECT public.recalculate_b7_waste_totals(%L::uuid)', a)),
    '42501', 'permission denied for function', 'anon recompute');
  PERFORM pg_temp.w21_refused(pg_temp.w21_call('anon', 'owner',
    format('SELECT to_jsonb(public.save_b7_waste_row_omitted(%L::uuid, %L::uuid, %L, true))', a, r1, 'kg')),
    '42501', 'permission denied for function', 'anon Omit');
  IF pg_temp.w21_all(a) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION '[authorization] a denied call changed report A';
  END IF;

  -- No cross-report mutations; Relevant Materials untouched.
  IF pg_temp.w21_all(pg_temp.w21_r('a2')) IS DISTINCT FROM current_setting('w21.iso.a2')::jsonb
     OR pg_temp.w21_all(pg_temp.w21_r('other')) IS DISTINCT FROM current_setting('w21.iso.other')::jsonb THEN
    RAISE EXCEPTION '[isolation] another report changed';
  END IF;
  IF pg_temp.w21_materials(a) IS DISTINCT FROM current_setting('w21.iso.materials')::jsonb THEN
    RAISE EXCEPTION '[isolation] Relevant Materials changed';
  END IF;
END
$authorization$;

-- ============================================================ 9. Common transaction lock
-- Each function (the table N/A RPC through its activation path, which does not
-- recompute), called for a fresh report, holds the Waste lock of that report
-- (and of no other report) while its transaction is open; the lock disappears
-- when the (sub)transaction rolls back. Separate-session blocking is not
-- exercised here.
CREATE FUNCTION pg_temp.w21_lock_held(p_report uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
      AND l.classid::text::bigint = 720007
      AND l.objid::text::bigint = (('x' || substr(md5(p_report::text), 1, 8))::bit(32)::int::bigint & 4294967295)
  )
$$;

DO $locks$
DECLARE
  k text;
  v_report uuid;
  v_inst uuid;
  v_other text;
  v_res jsonb;
BEGIN
  FOREACH k IN ARRAY ARRAY['lock1', 'lock2', 'lock3'] LOOP
    v_report := pg_temp.w21_r(k);
    IF pg_temp.w21_lock_held(v_report) THEN
      RAISE EXCEPTION '[lock] % held before the call', k;
    END IF;
    BEGIN
      IF k = 'lock1' THEN
        v_res := pg_temp.w21_recalc('owner', v_report);
      ELSIF k = 'lock2' THEN
        v_inst := pg_temp.w21_row(v_report, 'Hazardous waste');
        v_res := pg_temp.w21_omit('owner', v_report, v_inst, 'kg', true);
      ELSE
        -- N/A activation never recomputes: the lock must be the RPC's own.
        v_res := pg_temp.w21_na('owner', v_report, true);
      END IF;
      PERFORM pg_temp.w21_ok(v_res, 'lock probe ' || k);
      IF NOT pg_temp.w21_lock_held(v_report) THEN
        RAISE EXCEPTION '[lock] % does not hold the Waste lock of its report', k;
      END IF;
      FOREACH v_other IN ARRAY ARRAY['lock1', 'lock2', 'lock3'] LOOP
        IF v_other <> k AND pg_temp.w21_lock_held(pg_temp.w21_r(v_other)) THEN
          RAISE EXCEPTION '[lock] % also holds the lock of %', k, v_other;
        END IF;
      END LOOP;
      RAISE EXCEPTION 'lock probe rollback' USING ERRCODE = 'P0W2L';
    EXCEPTION WHEN SQLSTATE 'P0W2L' THEN
      NULL;
    END;
    IF pg_temp.w21_lock_held(v_report) THEN
      RAISE EXCEPTION '[lock] % still held after rollback', k;
    END IF;
  END LOOP;
  IF ('x' || substr(md5(pg_temp.w21_r('lock1')::text), 1, 8))::bit(32)::int
     = ('x' || substr(md5(pg_temp.w21_r('lock2')::text), 1, 8))::bit(32)::int THEN
    RAISE NOTICE 'lock keys of the probe reports collide (harmless: serialization only)';
  END IF;
END
$locks$;

-- ============================================================ Summary (informational)
-- fail_closed_reports: existing reports (fixtures excluded; aggregated count
-- only, read-only) whose persisted Waste states would make the new recompute
-- fail closed (malformed N/A / Omitted values, raw N/A + Omitted conflicts,
-- partial derived N/A). Expected 0 per the verified data profile.
SELECT
  'W2.1 dry-run passed' AS result,
  (SELECT count(DISTINCT x.report_id) FROM (
     SELECT da.report_id
     FROM public.disclosure_answer da
     WHERE da.question_id IN (SELECT pg_temp.w21_q(k) FROM unnest(pg_temp.w21_raw_keys() || pg_temp.w21_derived_keys()) AS k)
       AND da.report_id NOT IN (SELECT pg_temp.w21_r(k) FROM unnest(ARRAY['a', 'a2', 'submitted', 'lock1', 'lock2', 'lock3', 'other']) AS k)
       AND NOT (
         jsonb_typeof(da.value_jsonb) = 'object'
         AND (NOT da.value_jsonb ? 'na' OR jsonb_typeof(da.value_jsonb -> 'na') = 'boolean'
              OR (jsonb_typeof(da.value_jsonb -> 'na') = 'string' AND da.value_jsonb ->> 'na' IN ('true', 'false')))
         AND (NOT da.value_jsonb ? 'omitted_sensitive' OR jsonb_typeof(da.value_jsonb -> 'omitted_sensitive') = 'boolean'
              OR (jsonb_typeof(da.value_jsonb -> 'omitted_sensitive') = 'string' AND da.value_jsonb ->> 'omitted_sensitive' IN ('true', 'false')))
         AND NOT (da.repeatable_instance_id IS NOT NULL AND da.value_jsonb ->> 'na' = 'true' AND da.value_jsonb ->> 'omitted_sensitive' = 'true')
       )
     UNION ALL
     SELECT da.report_id
     FROM public.disclosure_answer da
     WHERE da.repeatable_instance_id IS NULL
       AND da.question_id IN (SELECT pg_temp.w21_q(k) FROM unnest(pg_temp.w21_derived_keys()) AS k)
       AND da.report_id NOT IN (SELECT pg_temp.w21_r(k) FROM unnest(ARRAY['a', 'a2', 'submitted', 'lock1', 'lock2', 'lock3', 'other']) AS k)
     GROUP BY da.report_id
     HAVING count(*) FILTER (WHERE da.value_jsonb ->> 'na' = 'true') BETWEEN 1 AND 5
   ) x) AS fail_closed_reports,
  current_setting('w21.result.na_off_recompute_calls') AS na_removal_recompute_calls,
  (SELECT md5(replace(prosrc, E'\r\n', E'\n')) FROM pg_proc WHERE oid = 'public.recalculate_b7_waste_totals(uuid)'::regprocedure) AS recompute_body_md5,
  (SELECT md5(replace(prosrc, E'\r\n', E'\n')) FROM pg_proc WHERE oid = 'public.save_b7_waste_row_omitted(uuid, uuid, text, boolean)'::regprocedure) AS row_omitted_body_md5,
  (SELECT md5(replace(prosrc, E'\r\n', E'\n')) FROM pg_proc WHERE oid = 'public.save_b7_waste_generated_table_na(uuid, boolean)'::regprocedure) AS table_na_body_md5;

ROLLBACK;
