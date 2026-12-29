-- harden_vsme_ctas_v2_access_dryrun.sql  (CTA.1 / CTA.1a) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the migration (embedded verbatim between the MIGRATION markers,
-- generated from harden_vsme_ctas_v2_access.sql) inside ONE transaction, runs
-- the regression matrix with simulated authenticated identities
-- (SET LOCAL ROLE + request.jwt.claims; current_user and auth.uid() are
-- asserted in every call), and ends with ROLLBACK. There is no COMMIT.
-- All fixtures (auth users, companies, reports, memberships, topic grants,
-- answers) are created inside this transaction with fresh UUIDs; no existing
-- report or user UUID is assumed. Catalogue questions (B4 media, B7 Waste /
-- Relevant Materials, B8 Country, one VSME pack, one conditional_child rule,
-- one gate_parent_boolean question) are discovered read-only with fail-fast
-- checks. Run as postgres (e.g. Supabase SQL editor) as one script. Any failed
-- assertion aborts the transaction.
--
-- For every scenario, the ORIGINAL function's output is captured for the fully
-- authorized owner before the migration, in the same transaction (now() /
-- last_updated_at is identical), and compared with the post-change output.
-- Every expected success is validated fail-closed (non-null object, all
-- fields, typed sections) before any comparison.

BEGIN;
SET LOCAL statement_timeout = '300s';

-- ============================================================ 0. Catalogue discovery (read-only, fail fast)
DO $catalog$
DECLARE
  v_env uuid[];
  v_soc uuid;
  r record;
BEGIN
  SELECT array_agg(DISTINCT q.topic_id) INTO v_env
  FROM public.disclosure_question q
  WHERE (q.section_code = 'B4' AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', 'AmountOfEmissionToWater', 'AmountOfEmissionToSoil'))
     OR (q.section_code = 'B7' AND q.vsme_datapoint_id IN ('WeightOfMaterialUsed', 'VolumeOfMaterialUsed', 'TotalMassOfMaterialUsed', 'TotalVolumeOfMaterialUsed',
          'WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass', 'WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume',
          'TotalHazardousWasteGeneratedMass', 'TotalNonHazardousWasteGeneratedMass', 'TotalWasteGeneratedMass',
          'TotalHazardousWasteGeneratedVolume', 'TotalNonHazardousWasteGeneratedVolume', 'TotalWasteGeneratedVolume'));
  SELECT min(q.topic_id::text)::uuid INTO v_soc
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable';
  IF v_env IS NULL OR v_soc IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: B4/B7 or B8 catalogue questions not found';
  END IF;
  IF v_soc = ANY (v_env) THEN
    RAISE EXCEPTION 'dry-run setup: B8 shares a topic with B4/B7; the restricted-topic matrix needs distinct topics';
  END IF;
  PERFORM set_config('cta1.env_topics', array_to_string(v_env, ','), true);
  PERFORM set_config('cta1.soc_topic', v_soc::text, true);

  -- One VSME pack mapped to a catalogue question (a non-B section preferred).
  SELECT vdp.pack_code, q.section_code INTO r
  FROM public.vsme_datapoint_pack vdp
  JOIN public.disclosure_question q ON q.vsme_datapoint_id = vdp.datapoint_id AND coalesce(q.framework, 'VSME') = 'VSME'
  ORDER BY (q.section_code LIKE 'B%'), vdp.pack_code, q.section_code
  LIMIT 1;
  IF r.pack_code IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no catalogue VSME pack maps to a question (Core Plus cannot be exercised)';
  END IF;
  PERFORM set_config('cta1.pack_code', r.pack_code, true);
  PERFORM set_config('cta1.pack_section', r.section_code, true);

  -- One conditional_child rule whose child is an ordinary in-scope fact.
  SELECT ir.parent_question_id AS parent_id, ir.child_question_id AS child_id, ir.config_jsonb->>'show_when_parent_value' AS show_value, p.topic_id AS parent_topic INTO r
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
  IF r.child_id IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no catalogue conditional_child rule with an ordinary fact child';
  END IF;
  PERFORM set_config('cta1.cond_parent', r.parent_id::text, true);
  PERFORM set_config('cta1.cond_show', r.show_value, true);
  PERFORM set_config('cta1.cond_parent_topic', r.parent_topic::text, true);

  -- One gate_parent_boolean question with a resolvable parent.
  SELECT c.id AS child_id, (SELECT p.id FROM public.disclosure_question p WHERE p.code = c.config_jsonb->'activation'->>'parent_code' ORDER BY p.id LIMIT 1) AS parent_id INTO r
  FROM public.disclosure_question c
  LEFT JOIN public.vsme_datapoint dp ON dp.id = c.vsme_datapoint_id
  WHERE coalesce(c.config_jsonb->'activation'->>'type', '') = 'gate_parent_boolean'
    AND c.vsme_datapoint_id IS NOT NULL AND c.section_code LIKE 'B%' AND c.section_code NOT IN ('B4', 'B7', 'B8')
    AND coalesce(dp.kind, 'fact') = 'fact'
    AND EXISTS (SELECT 1 FROM public.disclosure_question p WHERE p.code = c.config_jsonb->'activation'->>'parent_code')
  ORDER BY c.section_code, c.code, c.id
  LIMIT 1;
  IF r.child_id IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no catalogue gate_parent_boolean question with a resolvable parent';
  END IF;
  PERFORM set_config('cta1.gate_parent', r.parent_id::text, true);
  PERFORM set_config('cta1.gate_parent_topic', (SELECT topic_id::text FROM public.disclosure_question WHERE id = r.parent_id), true);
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
  v_inst uuid := gen_random_uuid();
  v_t uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['owner', 'admin', 'editor_env', 'viewer_soc', 'all_member', 'outsider'] LOOP
    PERFORM set_config('cta1.' || k, gen_random_uuid()::text, true);
    INSERT INTO auth.users (id, email, aud, role)
    VALUES (current_setting('cta1.' || k)::uuid, 'cta1-' || k || '-' || left(current_setting('cta1.' || k), 8) || '@example.invalid', 'authenticated', 'authenticated');
  END LOOP;

  INSERT INTO public.company (id, name, country_code) VALUES (v_company, 'CTA1 dry-run company', 'SK'), (v_other_company, 'CTA1 dry-run other company', 'SK');
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode) VALUES (v_report, v_company, 2099, 'core'), (v_other_report, v_other_company, 2099, 'core');
  PERFORM set_config('cta1.report', v_report::text, true);
  PERFORM set_config('cta1.other_report', v_other_report::text, true);

  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES
    (v_company, current_setting('cta1.owner')::uuid, 'owner', 'all'),
    (v_company, current_setting('cta1.admin')::uuid, 'admin', 'all'),
    (v_company, current_setting('cta1.editor_env')::uuid, 'editor', 'selected'),
    (v_company, current_setting('cta1.viewer_soc')::uuid, 'viewer', 'selected'),
    (v_company, current_setting('cta1.all_member')::uuid, 'editor', 'all'),
    (v_other_company, current_setting('cta1.outsider')::uuid, 'owner', 'all');

  -- editor_env: can_view on the B4/B7 topics; an explicit can_view = false row for B8.
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('cta1.editor_env')::uuid;
  FOREACH v_t IN ARRAY string_to_array(current_setting('cta1.env_topics'), ',')::uuid[] LOOP
    INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, v_t, true, true);
  END LOOP;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit)
  VALUES (v_member, current_setting('cta1.soc_topic')::uuid, false, false);

  -- viewer_soc: can_view on the B8 topic only.
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('cta1.viewer_soc')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit)
  VALUES (v_member, current_setting('cta1.soc_topic')::uuid, true, false);

  -- B8 Country: one complete row (Country + employees) -> existential Answered.
  INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order, label)
  VALUES (v_inst, v_report, 'B8', 'B8_COUNTRY_EMPLOYMENT_TABLE', 'SK', 1, 'SK');
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_text)
  SELECT v_report, q.id, v_inst, 'SK' FROM public.disclosure_question q
  WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'CountryOfEmploymentContractAxis';
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric)
  SELECT v_report, q.id, v_inst, 12 FROM public.disclosure_question q
  WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContract';
END
$fixtures$;

-- Scenario fixtures (rollback only). Each call resets every scenario-owned
-- answer / instance / report setting, then applies one scenario.
CREATE FUNCTION pg_temp.cta1_state(p_state text) RETURNS void LANGUAGE plpgsql AS $state$
DECLARE
  v_report uuid := current_setting('cta1.report')::uuid;
  v_m1 uuid := gen_random_uuid();
  v_m2 uuid := gen_random_uuid();
  v_w1 uuid := gen_random_uuid();
  v_cond_parent uuid := current_setting('cta1.cond_parent')::uuid;
  v_gate_parent uuid := current_setting('cta1.gate_parent')::uuid;
  v_show text := current_setting('cta1.cond_show');
  v_parent uuid;
  v_bool boolean;
  v_text text;
  q_b7 uuid[] := ARRAY(SELECT id FROM public.disclosure_question WHERE section_code = 'B7');
  q_b8_table uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B8' AND vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable' ORDER BY order_index, id LIMIT 1);
  q_w uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'WeightOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
  q_v uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'VolumeOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
  q_tm uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'TotalMassOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
  q_tv uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'TotalVolumeOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
BEGIN
  -- Reset.
  UPDATE public.report SET vsme_mode = 'core', vsme_pack_codes = '{}' WHERE id = v_report;
  DELETE FROM public.disclosure_answer WHERE report_id = v_report AND question_id = ANY (q_b7);
  DELETE FROM public.disclosure_answer WHERE report_id = v_report AND repeatable_instance_id IS NULL
    AND question_id IN (v_cond_parent, v_gate_parent, q_b8_table);
  DELETE FROM public.report_repeatable_instance WHERE report_id = v_report
    AND group_code IN ('B7_RELEVANT_MATERIALS_TABLE', 'B7_WASTE_GENERATED_TABLE');
  IF p_state = 'base' THEN RETURN; END IF;

  IF p_state = 'core_plus' THEN
    UPDATE public.report SET vsme_mode = 'core_plus', vsme_pack_codes = ARRAY[current_setting('cta1.pack_code')] WHERE id = v_report;
    RETURN;
  END IF;
  IF p_state = 'comprehensive' THEN
    UPDATE public.report SET vsme_mode = 'comprehensive' WHERE id = v_report;
    RETURN;
  END IF;

  IF p_state IN ('activation_on', 'activation_off') THEN
    -- One flat answer per distinct parent question (the two rules may share it).
    FOREACH v_parent IN ARRAY ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[v_cond_parent, v_gate_parent]) x) LOOP
      v_bool := NULL;
      v_text := NULL;
      IF v_parent = v_cond_parent THEN
        IF lower(v_show) IN ('true', 'false') THEN
          v_bool := CASE WHEN p_state = 'activation_on' THEN v_show::boolean ELSE NOT v_show::boolean END;
        ELSE
          v_text := CASE WHEN p_state = 'activation_on' THEN v_show ELSE 'cta1-no-match' END;
        END IF;
      END IF;
      IF v_parent = v_gate_parent THEN
        v_bool := (p_state = 'activation_on');
      END IF;
      INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_boolean, value_text, value_jsonb)
      VALUES (v_report, v_parent, NULL, v_bool, v_text, '{}'::jsonb);
    END LOOP;
    RETURN;
  END IF;

  IF p_state = 'soc_changed' THEN
    -- A forbidden-topic (B8) change for editor_env: the Country table marked N/A.
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_jsonb)
    VALUES (v_report, q_b8_table, NULL, '{"na": true}'::jsonb);
    RETURN;
  END IF;

  IF p_state = 'waste_mass_derived' THEN
    -- Waste Generated: Mass branch used (raw rows) with persisted derived Mass totals.
    INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order)
    VALUES (v_w1, v_report, 'B7', 'B7_WASTE_GENERATED_TABLE', 'waste_' || v_w1, 1);
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    SELECT v_report, q.id, v_w1, x.v, 't', '{}'::jsonb
    FROM (VALUES ('WasteDivertedToRecycleOrReuseMass', 4::numeric), ('WasteDirectedToDisposalMass', 1::numeric)) x(dp, v)
    JOIN LATERAL (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = x.dp ORDER BY order_index, id LIMIT 1) q ON true;
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    SELECT v_report, q.id, NULL, x.v, 't', '{"source": "system", "derived": true}'::jsonb
    FROM (VALUES ('TotalHazardousWasteGeneratedMass', 0::numeric), ('TotalNonHazardousWasteGeneratedMass', 5::numeric), ('TotalWasteGeneratedMass', 5::numeric)) x(dp, v)
    JOIN LATERAL (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = x.dp ORDER BY order_index, id LIMIT 1) q ON true;
    RETURN;
  END IF;

  -- Relevant Materials states. Raw answers carry the values; 'na' marks raw +
  -- derived na, 'omitted' marks the raw + derived Omit.
  INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order)
  VALUES (v_m1, v_report, 'B7', 'B7_RELEVANT_MATERIALS_TABLE', 'material_' || v_m1, 1),
         (v_m2, v_report, 'B7', 'B7_RELEVANT_MATERIALS_TABLE', 'material_' || v_m2, 2);
  IF p_state IN ('mass_only', 'mixed', 'na', 'omitted') THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    VALUES (v_report, q_w, v_m1, 5, 't', CASE p_state WHEN 'na' THEN '{"na": true}' WHEN 'omitted' THEN '{"omitted_sensitive": true}' ELSE '{}' END::jsonb);
  END IF;
  IF p_state = 'zero' THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    VALUES (v_report, q_w, v_m1, 0, 'kg', '{}'::jsonb);
  END IF;
  IF p_state IN ('volume_only', 'mixed', 'na') THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    VALUES (v_report, q_v, v_m2, 3, 'm3', CASE p_state WHEN 'na' THEN '{"na": true}' ELSE '{}' END::jsonb);
  END IF;
  IF p_state = 'na' THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_jsonb)
    VALUES (v_report, q_tm, NULL, '{"na": true}'::jsonb), (v_report, q_tv, NULL, '{"na": true}'::jsonb);
  END IF;
  IF p_state = 'omitted' THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit, value_jsonb)
    VALUES (v_report, q_tm, NULL, 5, 't', '{"omitted_sensitive": true, "derived": true}'::jsonb);
  END IF;
END
$state$;

-- Fail-closed validation of an expected-success CTA result (never NULL, never
-- an error object, all fields present and typed, every section complete).
CREATE FUNCTION pg_temp.cta1_ok(p_key text) RETURNS jsonb LANGUAGE plpgsql AS $ok$
DECLARE
  v_raw text := current_setting('cta1.out.' || p_key, true);
  v jsonb;
BEGIN
  IF v_raw IS NULL OR v_raw = '' THEN
    RAISE EXCEPTION '[%] no CTA result recorded', p_key;
  END IF;
  v := v_raw::jsonb;
  IF v IS NULL OR jsonb_typeof(v) <> 'object' OR v ? 'sqlstate'
     OR NOT (v ?& ARRAY['continue_section_code', 'suggested_section_code', 'sections'])
     OR jsonb_typeof(v->'continue_section_code') <> 'string'
     OR jsonb_typeof(v->'suggested_section_code') <> 'string'
     OR jsonb_typeof(v->'sections') <> 'array'
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(v->'sections') s
       WHERE jsonb_typeof(s) <> 'object'
          OR NOT (s ?& ARRAY['section_code', 'total', 'completed', 'answered_count', 'na_count', 'omitted_count', 'missing_count', 'progress_ratio', 'last_updated_at'])
          OR jsonb_typeof(s->'section_code') <> 'string'
          OR jsonb_typeof(s->'total') <> 'number'
     ) THEN
    RAISE EXCEPTION '[%] not a successful CTA result: %', p_key, v_raw;
  END IF;
  RETURN v;
END
$ok$;

CREATE FUNCTION pg_temp.cta1_section(p jsonb, p_code text) RETURNS jsonb LANGUAGE sql AS $sec$
  SELECT s FROM jsonb_array_elements(p->'sections') s WHERE s->>'section_code' = p_code
$sec$;
CREATE FUNCTION pg_temp.cta1_codes(p jsonb) RETURNS text[] LANGUAGE sql AS $codes$
  SELECT coalesce(array_agg(s->>'section_code'), '{}') FROM jsonb_array_elements(p->'sections') s
$codes$;
CREATE FUNCTION pg_temp.cta1_total(p jsonb) RETURNS bigint LANGUAGE sql AS $tot$
  SELECT coalesce(sum((s->>'total')::bigint), 0) FROM jsonb_array_elements(p->'sections') s
$tot$;

-- ============================================================ 2. Pre-change capture (ORIGINAL function)
SELECT pg_temp.cta1_state('base');
-- [pre_owner_base] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('mass_only');
-- [pre_owner_mass_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('volume_only');
-- [pre_owner_volume_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('mixed');
-- [pre_owner_mixed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('zero');
-- [pre_owner_zero] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_zero', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_zero', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('na');
-- [pre_owner_na] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_na', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_na', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('omitted');
-- [pre_owner_omitted] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_omitted', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_omitted', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('core_plus');
-- [pre_owner_core_plus] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('comprehensive');
-- [pre_owner_comprehensive] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('activation_on');
-- [pre_owner_activation_on] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('activation_off');
-- [pre_owner_activation_off] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('waste_mass_derived');
-- [pre_owner_waste_mass_derived] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_waste_mass_derived', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_waste_mass_derived', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('soc_changed');
-- [pre_owner_soc_changed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.pre_owner_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.pre_owner_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- ============================================================ MIGRATION (verbatim, without BEGIN / COMMIT)
DO $preflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public.get_vsme_ctas_for_report_v2(uuid)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
  v_n_dp bigint;
  v_n_topic bigint;
  v_rel text;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'get_vsme_ctas_for_report_v2';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: expected exactly one public.get_vsme_ctas_for_report_v2(uuid) (found % overload(s)). No changes made.', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Verified baseline (database/enable_b3_total_ghg_intensity_completion.sql):
  -- raw 78b026738a502ffff5cfb1833021feb3 (CRLF as deployed) / LF-normalized cc9627b92223ec4151e09921aab5c03d.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM 'cc9627b92223ec4151e09921aab5c03d'
     OR md5(v_p.prosrc) NOT IN ('78b026738a502ffff5cfb1833021feb3', 'cc9627b92223ec4151e09921aab5c03d') THEN
    RAISE EXCEPTION 'Precondition failed: installed body differs from the verified baseline (raw %, LF %). No changes made.',
      md5(v_p.prosrc), md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT TRUE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'TABLE(continue_section_code text, suggested_section_code text, sections jsonb)' THEN
    RAISE EXCEPTION 'Precondition failed: signature / security / owner / config / volatility drift (secdef %, owner %, config %, volatile %, args %, result %). No changes made.',
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  -- B4 medium driver questions: exactly one per medium, one shared topic.
  SELECT count(*), count(DISTINCT q.vsme_datapoint_id), count(DISTINCT q.topic_id)
    INTO v_n, v_n_dp, v_n_topic
  FROM public.disclosure_question q
  WHERE q.section_code = 'B4'
    AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', 'AmountOfEmissionToWater', 'AmountOfEmissionToSoil');
  IF v_n <> 3 OR v_n_dp <> 3 OR v_n_topic <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: B4 medium driver questions must resolve to exactly 3 questions in one topic (rows %, datapoints %, topics %). Synthetic B4 authorization would be ambiguous.', v_n, v_n_dp, v_n_topic;
  END IF;

  -- B8 Country driver questions (table + both row members): exactly one each, one shared topic.
  SELECT count(*), count(DISTINCT q.vsme_datapoint_id), count(DISTINCT q.topic_id)
    INTO v_n, v_n_dp, v_n_topic
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8'
    AND q.vsme_datapoint_id IN ('CountryOfEmploymentContractAxis',
                                'NumberOfEmployeesForCountryOfEmploymentContract',
                                'NumberOfEmployeesForCountryOfEmploymentContractTable');
  IF v_n <> 3 OR v_n_dp <> 3 OR v_n_topic <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: B8 Country driver questions must resolve to exactly 3 questions in one topic (rows %, datapoints %, topics %). Synthetic B8 authorization would be ambiguous.', v_n, v_n_dp, v_n_topic;
  END IF;

  -- Under SECURITY INVOKER the catalogue relations become subject to RLS:
  -- each must be readable by authenticated (grant), and either have RLS
  -- disabled or a permissive SELECT/ALL policy for authenticated / public.
  FOREACH v_rel IN ARRAY ARRAY['public.report', 'public.disclosure_question', 'public.disclosure_answer',
                               'public.vsme_datapoint', 'public.vsme_datapoint_pack',
                               'public.question_interaction_rule', 'public.report_repeatable_instance',
                               'public.company_member', 'public.company_member_topic_access'] LOOP
    IF to_regclass(v_rel) IS NULL THEN
      RAISE EXCEPTION 'Precondition failed: relation % does not exist.', v_rel;
    END IF;
    IF NOT has_table_privilege('authenticated', v_rel, 'SELECT') THEN
      RAISE EXCEPTION 'Precondition failed: authenticated has no SELECT on %.', v_rel;
    END IF;
    IF (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass(v_rel))
       AND NOT EXISTS (
         SELECT 1 FROM pg_policies p
         WHERE p.schemaname || '.' || p.tablename = v_rel
           AND p.permissive = 'PERMISSIVE'
           AND p.cmd IN ('SELECT', 'ALL')
           AND (p.roles && ARRAY['authenticated', 'public']::name[])
       ) THEN
      RAISE EXCEPTION 'Precondition failed: % has RLS enabled but no SELECT policy for authenticated; SECURITY INVOKER would silently hide rows from the completion calculation.', v_rel;
    END IF;
  END LOOP;

  -- Columns the authorization projection reads.
  IF (SELECT count(*) FROM pg_attribute a
      WHERE NOT a.attisdropped AND a.attnum > 0
        AND ((a.attrelid = 'public.company_member'::regclass AND a.attname IN ('id', 'company_id', 'user_id', 'role'))
          OR (a.attrelid = 'public.company_member_topic_access'::regclass AND a.attname IN ('company_member_id', 'topic_id', 'can_view'))
          OR (a.attrelid = 'public.disclosure_question'::regclass AND a.attname = 'topic_id')
          OR (a.attrelid = 'public.report'::regclass AND a.attname = 'company_id'))) <> 9 THEN
    RAISE EXCEPTION 'Precondition failed: authorization columns missing on company_member / company_member_topic_access / disclosure_question / report.';
  END IF;

  IF to_regprocedure('auth.uid()') IS NULL THEN
    RAISE EXCEPTION 'Precondition failed: auth.uid() does not exist.';
  END IF;

  -- Carried to the postcondition (transaction-local).
  PERFORM set_config('cta1.preflight_oid', v_fn::oid::text, true);
  PERFORM set_config('cta1.preflight_comment_md5', coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), ''), true);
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
      end as answer_state
    from in_scope_questions q
    left join answer_rollup ar
      on ar.question_id = q.question_id

    union all

    select
      null::uuid,
      section_code,
      answer_state
    from b4_table_empty_projection

    union all

    select
      null::uuid,
      b8_country_projection.section_code,
      b8_country_projection.answer_state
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
          'last_updated_at', last_updated_at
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
    exists (select 1 from report_member)
  into v_result, v_bound
  from sections_json sj,
       continue_suggest cs;

  -- CTA.1a: the report changed company or became inaccessible after the
  -- preliminary check -> the same generic denial, never an empty result.
  if v_bound is not true then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  return query
  select
    (v_result->>'continue_section_code')::text,
    (v_result->>'suggested_section_code')::text,
    (v_result->'sections')::jsonb;
end;
$function$
;

-- Narrow EXECUTE: no PUBLIC / anon. authenticated and service_role keep their
-- explicit grants (re-stated, idempotent); the owner (postgres) keeps its own.
REVOKE EXECUTE ON FUNCTION public.get_vsme_ctas_for_report_v2(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_vsme_ctas_for_report_v2(uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_vsme_ctas_for_report_v2(uuid) TO authenticated, service_role;

DO $postcondition$
DECLARE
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
  IF v_fn::oid::text IS DISTINCT FROM current_setting('cta1.preflight_oid', true) THEN
    RAISE EXCEPTION 'Postcondition failed: function identity (oid) changed.';
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM '5856337edd7858a92522fbc1be40d095' THEN
    RAISE EXCEPTION 'Postcondition failed: new body LF md5 is %, expected 5856337edd7858a92522fbc1be40d095.', md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'TABLE(continue_section_code text, suggested_section_code text, sections jsonb)' THEN
    RAISE EXCEPTION 'Postcondition failed: security / owner / config / volatility / signature (secdef %, owner %, config %, volatile %).',
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile;
  END IF;

  IF coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '') IS DISTINCT FROM current_setting('cta1.preflight_comment_md5', true) THEN
    RAISE EXCEPTION 'Postcondition failed: function comment changed.';
  END IF;

  -- Effective privileges (not only ACL text).
  IF EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
    RAISE EXCEPTION 'Postcondition failed: PUBLIC still has EXECUTE.';
  END IF;
  IF has_function_privilege('anon', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Postcondition failed: anon can still execute.';
  END IF;
  IF NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Postcondition failed: authenticated / service_role / postgres lost EXECUTE.';
  END IF;
END
$postcondition$;
-- ============================================================ END MIGRATION

-- ============================================================ 3. Post-change calls
SELECT pg_temp.cta1_state('base');
-- [post_owner_base] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_base] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_base] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_base] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('mass_only');
-- [post_owner_mass_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_mass_only] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_mass_only] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_mass_only] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('volume_only');
-- [post_owner_volume_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_volume_only] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_volume_only] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_volume_only] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('mixed');
-- [post_owner_mixed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_mixed] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_mixed] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_mixed] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('zero');
-- [post_owner_zero] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_zero', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_zero', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_zero] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_zero', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_zero', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_zero] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_zero', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_zero', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_zero] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_zero', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_zero', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('na');
-- [post_owner_na] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_na', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_na', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_na] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_na', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_na', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_na] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_na', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_na', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_na] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_na', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_na', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('omitted');
-- [post_owner_omitted] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_omitted', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_omitted', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_omitted] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_omitted', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_omitted', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_omitted] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_omitted', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_omitted', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_omitted] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_omitted', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_omitted', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('core_plus');
-- [post_owner_core_plus] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_core_plus] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_core_plus] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_core_plus] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('comprehensive');
-- [post_owner_comprehensive] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_comprehensive] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_comprehensive] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_comprehensive] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('activation_on');
-- [post_owner_activation_on] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_activation_on] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_activation_on] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_activation_on] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('activation_off');
-- [post_owner_activation_off] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_activation_off] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_activation_off] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_activation_off] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('waste_mass_derived');
-- [post_owner_waste_mass_derived] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_waste_mass_derived', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_waste_mass_derived', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_waste_mass_derived] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_waste_mass_derived', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_waste_mass_derived', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_waste_mass_derived] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_waste_mass_derived', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_waste_mass_derived', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_waste_mass_derived] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_waste_mass_derived', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_waste_mass_derived', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('soc_changed');
-- [post_owner_soc_changed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_owner_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_owner_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_soc_changed] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_admin_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_admin_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_soc_changed] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_editor_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_editor_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_changed] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.post_viewer_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.post_viewer_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta1_state('mixed');
-- [all_member] as all_member (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.all_member'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.all_member'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.all_member')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.all_member', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.all_member', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [outsider_on_report] as outsider (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.outsider'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.outsider'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.outsider')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.outsider_on_report', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.outsider_on_report', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [editor_other_report] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.editor_other_report', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.other_report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.editor_other_report', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [editor_nonexistent] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta1.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta1.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta1.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.editor_nonexistent', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(gen_random_uuid()) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.editor_nonexistent', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [no_identity] as no identity (authenticated)
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.no_identity', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.no_identity', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [anon] as no identity (anon)
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;
DO $call$
BEGIN
  IF current_user <> 'anon' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta1.out.anon', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.anon', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE service_role;
DO $call$
BEGIN
  PERFORM set_config('cta1.out.service_role_no_identity', (SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta1.report')::uuid) c), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta1.out.service_role_no_identity', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- ============================================================ 4. Assertions (as postgres)
DO $assert$
DECLARE
  st text;
  o jsonb;
  a jsonb;
  e jsonb;
  v jsonb;
  x jsonb;
  y jsonb;
  v_env uuid[] := string_to_array(current_setting('cta1.env_topics'), ',')::uuid[];
  v_soc uuid := current_setting('cta1.soc_topic')::uuid;
  v_codes text[];
  v_allowed text[];
  v_code text;
BEGIN
  FOREACH st IN ARRAY ARRAY['base', 'mass_only', 'volume_only', 'mixed', 'zero', 'na', 'omitted', 'core_plus', 'comprehensive', 'activation_on', 'activation_off', 'waste_mass_derived', 'soc_changed'] LOOP
    o := pg_temp.cta1_ok('post_owner_' || st);
    -- 1/13. Fully authorized owner: complete pre/post equivalence for every scenario.
    IF o IS DISTINCT FROM pg_temp.cta1_ok('pre_owner_' || st) THEN
      RAISE EXCEPTION '[%] owner pre/post CTA differ: pre % post %', st, current_setting('cta1.out.pre_owner_' || st), o;
    END IF;
    -- 2. Fully authorized admin = owner.
    a := pg_temp.cta1_ok('post_admin_' || st);
    IF a IS DISTINCT FROM o THEN RAISE EXCEPTION '[%] admin CTA differs from owner: % vs %', st, a, o; END IF;

    -- 3/10/11/12/14. Restricted editor (B4/B7 topics): only permitted sections; no leaked codes;
    -- B4 / B7 sections equal the owner's when those sections are entirely in permitted topics.
    e := pg_temp.cta1_ok('post_editor_' || st);
    SELECT coalesce(array_agg(DISTINCT q.section_code), '{}') INTO v_allowed FROM public.disclosure_question q WHERE q.topic_id = ANY (v_env);
    v_codes := pg_temp.cta1_codes(e);
    IF NOT v_codes <@ v_allowed THEN RAISE EXCEPTION '[%] editor sees sections outside permitted topics: %', st, v_codes; END IF;
    IF e->>'continue_section_code' <> '' AND NOT (e->>'continue_section_code') = ANY (v_codes) THEN RAISE EXCEPTION '[%] editor continue leaks %', st, e->>'continue_section_code'; END IF;
    IF e->>'suggested_section_code' <> '' AND NOT (e->>'suggested_section_code') = ANY (v_codes) THEN RAISE EXCEPTION '[%] editor suggested leaks %', st, e->>'suggested_section_code'; END IF;
    FOREACH v_code IN ARRAY ARRAY['B4', 'B7'] LOOP
      IF NOT EXISTS (SELECT 1 FROM public.disclosure_question q WHERE q.section_code = v_code AND NOT (q.topic_id = ANY (v_env))) THEN
        IF pg_temp.cta1_section(o, v_code) IS NULL OR pg_temp.cta1_section(e, v_code) IS DISTINCT FROM pg_temp.cta1_section(o, v_code) THEN
          RAISE EXCEPTION '[%] editor % section differs from owner (or missing): editor % owner %', st, v_code, pg_temp.cta1_section(e, v_code), pg_temp.cta1_section(o, v_code);
        END IF;
      END IF;
    END LOOP;

    -- 4/10/11. Restricted viewer (B8 topic): only B8-topic sections (no B4 synthetic);
    -- B8 equals the owner's when B8 is one topic.
    v := pg_temp.cta1_ok('post_viewer_' || st);
    v_codes := pg_temp.cta1_codes(v);
    SELECT coalesce(array_agg(DISTINCT q.section_code), '{}') INTO v_allowed FROM public.disclosure_question q WHERE q.topic_id = v_soc;
    IF NOT v_codes <@ v_allowed THEN RAISE EXCEPTION '[%] viewer sees sections outside the B8 topic: %', st, v_codes; END IF;
    IF v->>'continue_section_code' <> '' AND NOT (v->>'continue_section_code') = ANY (v_codes) THEN RAISE EXCEPTION '[%] viewer continue leaks', st; END IF;
    IF v->>'suggested_section_code' <> '' AND NOT (v->>'suggested_section_code') = ANY (v_codes) THEN RAISE EXCEPTION '[%] viewer suggested leaks', st; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.disclosure_question q WHERE q.section_code = 'B8' AND q.topic_id <> v_soc)
       AND (pg_temp.cta1_section(o, 'B8') IS NULL OR pg_temp.cta1_section(v, 'B8') IS DISTINCT FROM pg_temp.cta1_section(o, 'B8')) THEN
      RAISE EXCEPTION '[%] viewer B8 section differs from owner (or missing)', st;
    END IF;
  END LOOP;

  -- Fixtures really exercise what they claim (so the equivalence above is not vacuous).
  -- Core Plus with an actual catalogue pack.
  IF current_setting('cta1.pack_section') NOT LIKE 'B%' THEN
    IF NOT current_setting('cta1.pack_section') = ANY (pg_temp.cta1_codes(pg_temp.cta1_ok('post_owner_core_plus')))
       OR current_setting('cta1.pack_section') = ANY (pg_temp.cta1_codes(pg_temp.cta1_ok('post_owner_base'))) THEN
      RAISE EXCEPTION 'core_plus: the selected pack (section %) did not change scope as expected', current_setting('cta1.pack_section');
    END IF;
  END IF;
  -- Comprehensive scope is a superset of Core.
  IF pg_temp.cta1_total(pg_temp.cta1_ok('post_owner_comprehensive')) < pg_temp.cta1_total(pg_temp.cta1_ok('post_owner_base')) THEN
    RAISE EXCEPTION 'comprehensive: total below core';
  END IF;
  -- conditional_child / gate_parent_boolean activation is exercised.
  IF pg_temp.cta1_total(pg_temp.cta1_ok('post_owner_activation_on')) <= pg_temp.cta1_total(pg_temp.cta1_ok('post_owner_activation_off')) THEN
    RAISE EXCEPTION 'activation: activating the parents did not add completion items';
  END IF;
  -- Waste Generated: Mass branch used -> inactive Volume derived totals excluded; persisted Mass totals answered.
  x := pg_temp.cta1_section(pg_temp.cta1_ok('post_owner_waste_mass_derived'), 'B7');
  y := pg_temp.cta1_section(pg_temp.cta1_ok('post_owner_base'), 'B7');
  IF x IS NULL OR y IS NULL
     OR (x->>'total')::int >= (y->>'total')::int
     OR (x->>'answered_count')::int <= (y->>'answered_count')::int THEN
    RAISE EXCEPTION 'waste_mass_derived: B7 branch behaviour not exercised: waste % base %', x, y;
  END IF;

  -- Restricted-user invariance when a forbidden-topic answer changes.
  IF pg_temp.cta1_ok('post_owner_soc_changed') IS NOT DISTINCT FROM pg_temp.cta1_ok('post_owner_base') THEN
    RAISE EXCEPTION 'soc_changed: the forbidden-topic change is not visible to the owner (fixture ineffective)';
  END IF;
  IF pg_temp.cta1_ok('post_editor_soc_changed') IS DISTINCT FROM pg_temp.cta1_ok('post_editor_base') THEN
    RAISE EXCEPTION 'editor CTA changed with a forbidden-topic (B8) answer';
  END IF;
  FOREACH st IN ARRAY ARRAY['base', 'mass_only', 'volume_only', 'mixed', 'zero', 'na', 'omitted', 'waste_mass_derived'] LOOP
    IF pg_temp.cta1_ok('post_viewer_' || st) IS DISTINCT FROM pg_temp.cta1_ok('post_viewer_base') THEN
      RAISE EXCEPTION '[%] viewer CTA changed with forbidden-topic (B4/B7) answers', st;
    END IF;
  END LOOP;
  IF NOT (current_setting('cta1.cond_parent_topic')::uuid = ANY (v_env))
     AND NOT (current_setting('cta1.gate_parent_topic')::uuid = ANY (v_env))
     AND pg_temp.cta1_ok('post_editor_activation_on') IS DISTINCT FROM pg_temp.cta1_ok('post_editor_activation_off') THEN
    RAISE EXCEPTION 'editor CTA depends on forbidden-topic activation parents';
  END IF;

  -- 5. access_type = 'all' without any topic grant: a successful, empty result.
  x := pg_temp.cta1_ok('all_member');
  IF x->'sections' <> '[]'::jsonb OR x->>'continue_section_code' <> '' OR x->>'suggested_section_code' <> '' THEN
    RAISE EXCEPTION 'access_type=all without grants must see no items: %', x;
  END IF;

  -- 6/7/9. Other-company member, other company's report, nonexistent report, no identity: identical generic 42501.
  FOREACH st IN ARRAY ARRAY['outsider_on_report', 'editor_other_report', 'editor_nonexistent', 'no_identity', 'service_role_no_identity'] LOOP
    x := current_setting('cta1.out.' || st)::jsonb;
    IF x IS NULL OR x->>'sqlstate' IS DISTINCT FROM '42501' OR x->>'message' IS DISTINCT FROM 'permission denied' THEN
      RAISE EXCEPTION '[%] expected 42501 permission denied, got %', st, x;
    END IF;
  END LOOP;

  -- 8. Anonymous: EXECUTE revoked.
  x := current_setting('cta1.out.anon')::jsonb;
  IF x IS NULL OR x->>'sqlstate' IS DISTINCT FROM '42501' THEN RAISE EXCEPTION 'anon must be denied: %', x; END IF;

  RAISE NOTICE 'CTA.1 dry-run: all assertions passed.';
END
$assert$;

ROLLBACK;
