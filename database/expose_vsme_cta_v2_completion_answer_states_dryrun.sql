-- expose_vsme_cta_v2_completion_answer_states_dryrun.sql  (CTA.2) -- ROLLBACK-ONLY DRY-RUN
--
-- Applies the CTA.2 migration (embedded verbatim between the MIGRATION
-- markers) inside ONE transaction, verifies the new completion_answer_states
-- projection with simulated authenticated identities (SET LOCAL ROLE +
-- request.jwt.claims; current_user and auth.uid() asserted in every call),
-- and ends with ROLLBACK. There is no COMMIT.
--
-- All fixtures are created in this transaction with fresh UUIDs; catalogue
-- questions are discovered read-only with fail-fast checks. Run as postgres
-- (e.g. Supabase SQL editor) as one script; any failed assertion aborts.
--
-- A. The complete CTA.1a output is captured for every scenario and user
--    before the replacement (same transaction, identical now()), and must
--    equal the new output with completion_answer_states removed.
-- B/C/D. Projection correctness, security and scopes (see section 4).
-- E. Payload size and execution time (20 comparable calls) are reported by
--    the final SELECT; informational only, never asserted.

BEGIN;
SET LOCAL statement_timeout = '300s';

-- ============================================================ 0. Catalogue discovery (read-only, fail fast)
DO $catalog$
DECLARE
  v_env uuid[];
  v_soc uuid;
  v_probes uuid[];
  v_kinds text[];
  v_editor uuid[];
  v_cond_parent uuid;
  v_cond_child uuid;
  v_gate_parent uuid;
  v_gate_child uuid;
  v_gate_parent_code text;
  r record;
BEGIN
  SELECT array_agg(DISTINCT q.topic_id) INTO v_env
  FROM public.disclosure_question q
  WHERE (q.section_code = 'B4' AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', 'AmountOfEmissionToWater', 'AmountOfEmissionToSoil'))
     OR (q.section_code = 'B7' AND q.vsme_datapoint_id IN ('WeightOfMaterialUsed', 'VolumeOfMaterialUsed', 'TotalMassOfMaterialUsed', 'TotalVolumeOfMaterialUsed'));
  SELECT min(q.topic_id::text)::uuid INTO v_soc
  FROM public.disclosure_question q
  WHERE q.section_code = 'B8' AND q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable';
  IF v_env IS NULL OR v_soc IS NULL OR v_soc = ANY (v_env) THEN
    RAISE EXCEPTION 'dry-run setup: B4/B7 and B8 catalogue topics must exist and differ';
  END IF;
  PERFORM set_config('cta2.env_topics', array_to_string(v_env, ','), true);
  PERFORM set_config('cta2.soc_topic', v_soc::text, true);

  -- conditional_child and gate_parent_boolean children (ordinary facts).
  SELECT ir.parent_question_id AS parent_id, ir.child_question_id AS child_id, ir.config_jsonb->>'show_when_parent_value' AS show_value INTO r
  FROM public.question_interaction_rule ir
  JOIN public.disclosure_question c ON c.id = ir.child_question_id
  LEFT JOIN public.vsme_datapoint dp ON dp.id = c.vsme_datapoint_id
  WHERE lower(coalesce(ir.rule_type, '')) = 'conditional_child'
    AND c.vsme_datapoint_id IS NOT NULL AND c.section_code LIKE 'B%' AND c.section_code NOT IN ('B4', 'B7', 'B8')
    AND coalesce(dp.kind, 'fact') = 'fact' AND coalesce(ir.config_jsonb->>'show_when_parent_value', '') <> ''
    AND coalesce(c.config_jsonb->'activation'->>'type', '') = ''
    AND (SELECT count(*) FROM public.question_interaction_rule x WHERE x.child_question_id = c.id) = 1
  ORDER BY c.section_code, c.code, c.id
  LIMIT 1;
  IF r.child_id IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no catalogue conditional_child rule with an ordinary fact child';
  END IF;
  v_cond_parent := r.parent_id;
  v_cond_child := r.child_id;
  PERFORM set_config('cta2.cond_parent', r.parent_id::text, true);
  PERFORM set_config('cta2.cond_child', r.child_id::text, true);
  PERFORM set_config('cta2.cond_show', r.show_value, true);

  SELECT c.id AS child_id, c.config_jsonb->'activation'->>'parent_code' AS parent_code,
         (SELECT p.id FROM public.disclosure_question p WHERE p.code = c.config_jsonb->'activation'->>'parent_code' ORDER BY p.id LIMIT 1) AS parent_id INTO r
  FROM public.disclosure_question c
  LEFT JOIN public.vsme_datapoint dp ON dp.id = c.vsme_datapoint_id
  WHERE coalesce(c.config_jsonb->'activation'->>'type', '') = 'gate_parent_boolean'
    AND c.vsme_datapoint_id IS NOT NULL AND c.section_code LIKE 'B%' AND c.section_code NOT IN ('B4', 'B7', 'B8')
    AND coalesce(dp.kind, 'fact') = 'fact'
    AND NOT EXISTS (SELECT 1 FROM public.question_interaction_rule x WHERE x.child_question_id = c.id)
    AND EXISTS (SELECT 1 FROM public.disclosure_question p WHERE p.code = c.config_jsonb->'activation'->>'parent_code')
  ORDER BY c.section_code, c.code, c.id
  LIMIT 1;
  IF r.child_id IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no catalogue gate_parent_boolean question with a resolvable parent';
  END IF;
  v_gate_parent := r.parent_id;
  v_gate_child := r.child_id;
  v_gate_parent_code := r.parent_code;
  PERFORM set_config('cta2.gate_parent', r.parent_id::text, true);
  PERFORM set_config('cta2.gate_child', r.child_id::text, true);

  -- A VSME pack question (non-B section preferred).
  SELECT vdp.pack_code, q.id AS question_id, q.section_code INTO r
  FROM public.vsme_datapoint_pack vdp
  JOIN public.disclosure_question q ON q.vsme_datapoint_id = vdp.datapoint_id AND coalesce(q.framework, 'VSME') = 'VSME'
  LEFT JOIN public.vsme_datapoint dp ON dp.id = q.vsme_datapoint_id
  WHERE coalesce(dp.kind, 'fact') = 'fact'
  ORDER BY (q.section_code LIKE 'B%'), vdp.pack_code, q.section_code, q.id
  LIMIT 1;
  IF r.pack_code IS NULL THEN
    RAISE EXCEPTION 'dry-run setup: no catalogue VSME pack maps to a fact question';
  END IF;
  PERFORM set_config('cta2.pack_code', r.pack_code, true);
  PERFORM set_config('cta2.pack_question', r.question_id::text, true);
  PERFORM set_config('cta2.pack_section', r.section_code, true);

  -- Five ordinary probe questions from the whole VSME catalogue: Core
  -- completion items under the CTA rules themselves (VSME, B section, fact,
  -- no completion exclusion, not a conditional_child child, not
  -- gate_parent_boolean), outside B4 / B7 / B8 and the restricted B8 Country
  -- topic, and not driven by the activation scenarios above. Topic is free:
  -- the editor is granted the probes' actual topics below. The value kind
  -- (question answer_type, else datapoint value_type, else data_type) is read
  -- through to_jsonb so an absent column cannot break discovery; the
  -- numeric-zero probe is the first numeric candidate.
  WITH candidates AS (
    SELECT q.id, q.section_code, q.code,
           lower(coalesce(nullif(btrim(to_jsonb(q)->>'answer_type'), ''), nullif(btrim(to_jsonb(dp)->>'value_type'), ''),
                          nullif(btrim(to_jsonb(q)->>'data_type'), ''), '')) AS value_kind
    FROM public.disclosure_question q
    LEFT JOIN public.vsme_datapoint dp ON dp.id = q.vsme_datapoint_id
    WHERE coalesce(q.framework, 'VSME') = 'VSME'
      AND q.vsme_datapoint_id IS NOT NULL
      AND q.section_code LIKE 'B%' AND q.section_code NOT IN ('B4', 'B7', 'B8')
      AND q.topic_id IS NOT NULL AND q.topic_id <> v_soc
      AND coalesce(dp.kind, 'fact') = 'fact'
      AND q.vsme_datapoint_id NOT IN ('EnergyConsumptionFromElectricity', 'EnergyConsumptionFromSelfGeneratedElectricity', 'EnergyConsumptionFromFuels',
        'TypeOfPollutant', 'WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass', 'WasteDivertedToRecycleOrReuseVolume',
        'WasteDirectedToDisposalVolume', 'TotalWasteRecycledReusedAndDirectedToDisposalMass', 'TotalWasteRecycledReusedAndDirectedToDisposalVolume',
        'NameOfMaterialUsed', 'WeightOfMaterialUsed', 'VolumeOfMaterialUsed')
      AND NOT EXISTS (SELECT 1 FROM public.question_interaction_rule ir
                      WHERE ir.child_question_id = q.id AND lower(coalesce(ir.rule_type, '')) = 'conditional_child')
      AND coalesce(q.config_jsonb->'activation'->>'type', '') <> 'gate_parent_boolean'
      AND q.id NOT IN (v_cond_parent, v_cond_child, v_gate_parent, v_gate_child)
      AND q.code IS DISTINCT FROM v_gate_parent_code
  ),
  zero AS (
    SELECT c.id, c.section_code, c.code, c.value_kind FROM candidates c
    WHERE c.value_kind IN ('number', 'numeric', 'integer', 'decimal', 'monetary', 'percent', 'percentage')
    ORDER BY c.section_code, c.code, c.id
    LIMIT 1
  ),
  others AS (
    SELECT c.id, c.section_code, c.code, c.value_kind FROM candidates c
    WHERE c.id NOT IN (SELECT z.id FROM zero z)
    ORDER BY c.section_code, c.code, c.id
    LIMIT 4
  ),
  picked AS (
    SELECT 2 AS slot, z.id, z.value_kind FROM zero z
    UNION ALL
    SELECT CASE WHEN ord = 1 THEN 1 ELSE ord + 1 END, o.id, o.value_kind
    FROM (SELECT o.*, row_number() OVER (ORDER BY o.section_code, o.code, o.id) AS ord FROM others o) o
  )
  SELECT array_agg(id ORDER BY slot), array_agg(value_kind ORDER BY slot) INTO v_probes, v_kinds FROM picked;
  IF coalesce(array_length(v_probes, 1), 0) <> 5 OR v_kinds[2] NOT IN ('number', 'numeric', 'integer', 'decimal', 'monetary', 'percent', 'percentage') THEN
    RAISE EXCEPTION 'dry-run setup: five ordinary completion probe questions incl. one numeric are required (found %, kinds %)', coalesce(array_length(v_probes, 1), 0), v_kinds;
  END IF;
  PERFORM set_config('cta2.q_answered', v_probes[1]::text, true);
  PERFORM set_config('cta2.q_answered_kind', v_kinds[1], true);
  PERFORM set_config('cta2.q_zero', v_probes[2]::text, true);
  PERFORM set_config('cta2.q_zero_kind', v_kinds[2], true);
  PERFORM set_config('cta2.q_na', v_probes[3]::text, true);
  PERFORM set_config('cta2.q_omitted', v_probes[4]::text, true);
  PERFORM set_config('cta2.q_missing', v_probes[5]::text, true);

  -- Editor topics: the B4 / B7 environment topics plus the probes' actual
  -- topics; the restricted B8 Country topic stays inaccessible.
  SELECT array_agg(DISTINCT t) INTO v_editor
  FROM (SELECT unnest(v_env) AS t UNION SELECT q.topic_id FROM public.disclosure_question q WHERE q.id = ANY (v_probes)) x;
  IF v_soc = ANY (v_editor) THEN
    RAISE EXCEPTION 'dry-run setup: the editor topic set must not include the B8 Country topic';
  END IF;
  PERFORM set_config('cta2.editor_topics', array_to_string(v_editor, ','), true);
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
  FOREACH k IN ARRAY ARRAY['owner', 'admin', 'editor_env', 'viewer_soc', 'outsider'] LOOP
    PERFORM set_config('cta2.' || k, gen_random_uuid()::text, true);
    INSERT INTO auth.users (id, email, aud, role)
    VALUES (current_setting('cta2.' || k)::uuid, 'cta2-' || k || '-' || left(current_setting('cta2.' || k), 8) || '@example.invalid', 'authenticated', 'authenticated');
  END LOOP;

  INSERT INTO public.company (id, name, country_code) VALUES (v_company, 'CTA2 dry-run company', 'SK'), (v_other_company, 'CTA2 dry-run other company', 'SK');
  INSERT INTO public.report (id, company_id, reporting_year, vsme_mode) VALUES (v_report, v_company, 2099, 'core'), (v_other_report, v_other_company, 2099, 'core');
  PERFORM set_config('cta2.report', v_report::text, true);
  PERFORM set_config('cta2.other_report', v_other_report::text, true);

  INSERT INTO public.company_member (company_id, user_id, role, access_type) VALUES
    (v_company, current_setting('cta2.owner')::uuid, 'owner', 'all'),
    (v_company, current_setting('cta2.admin')::uuid, 'admin', 'all'),
    (v_company, current_setting('cta2.editor_env')::uuid, 'editor', 'selected'),
    (v_company, current_setting('cta2.viewer_soc')::uuid, 'viewer', 'selected'),
    (v_other_company, current_setting('cta2.outsider')::uuid, 'owner', 'all');

  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('cta2.editor_env')::uuid;
  FOREACH v_t IN ARRAY string_to_array(current_setting('cta2.editor_topics'), ',')::uuid[] LOOP
    INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit) VALUES (v_member, v_t, true, true);
  END LOOP;
  SELECT id INTO v_member FROM public.company_member WHERE company_id = v_company AND user_id = current_setting('cta2.viewer_soc')::uuid;
  INSERT INTO public.company_member_topic_access (company_member_id, topic_id, can_view, can_edit)
  VALUES (v_member, current_setting('cta2.soc_topic')::uuid, true, false);

  -- Ordinary probes (constant across scenarios): answered, numeric zero, N/A, Omitted, Missing (no row).
  -- Answered / zero values are stored in the column matching the question's value kind.
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_text, value_numeric, value_integer, value_boolean, value_date, value_jsonb)
  SELECT v_report, current_setting('cta2.q_answered')::uuid, NULL,
         CASE WHEN p_kind NOT IN ('number', 'numeric', 'decimal', 'monetary', 'percent', 'percentage', 'integer', 'boolean', 'date') THEN 'cta2' END,
         CASE WHEN p_kind IN ('number', 'numeric', 'decimal', 'monetary', 'percent', 'percentage') THEN 7 END,
         CASE WHEN p_kind = 'integer' THEN 7 END,
         CASE WHEN p_kind = 'boolean' THEN true END,
         CASE WHEN p_kind = 'date' THEN DATE '2099-12-31' END,
         '{}'::jsonb
  FROM (SELECT current_setting('cta2.q_answered_kind') AS p_kind) x;
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, value_integer, value_jsonb)
  SELECT v_report, current_setting('cta2.q_zero')::uuid, NULL,
         CASE WHEN p_kind <> 'integer' THEN 0 END, CASE WHEN p_kind = 'integer' THEN 0 END, '{}'::jsonb
  FROM (SELECT current_setting('cta2.q_zero_kind') AS p_kind) x;
  INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_text, value_numeric, value_jsonb) VALUES
    (v_report, current_setting('cta2.q_na')::uuid, NULL, NULL, NULL, '{"na": true}'::jsonb),
    (v_report, current_setting('cta2.q_omitted')::uuid, NULL, 'withheld', NULL, '{"omitted_sensitive": true}'::jsonb);

  -- B8 Country: one complete row -> synthetic B8 item Answered.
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

CREATE FUNCTION pg_temp.cta2_state(p_state text) RETURNS void LANGUAGE plpgsql AS $state$
DECLARE
  v_report uuid := current_setting('cta2.report')::uuid;
  v_m1 uuid := gen_random_uuid();
  v_m2 uuid := gen_random_uuid();
  v_cond_parent uuid := current_setting('cta2.cond_parent')::uuid;
  v_gate_parent uuid := current_setting('cta2.gate_parent')::uuid;
  v_show text := current_setting('cta2.cond_show');
  v_parent uuid;
  v_bool boolean;
  v_text text;
  q_b8_table uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B8' AND vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable' ORDER BY order_index, id LIMIT 1);
  q_w uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'WeightOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
  q_v uuid := (SELECT id FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'VolumeOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
BEGIN
  UPDATE public.report SET vsme_mode = 'core', vsme_pack_codes = '{}' WHERE id = v_report;
  DELETE FROM public.disclosure_answer WHERE report_id = v_report AND question_id IN (q_w, q_v);
  DELETE FROM public.report_repeatable_instance WHERE report_id = v_report AND group_code = 'B7_RELEVANT_MATERIALS_TABLE';
  DELETE FROM public.disclosure_answer WHERE report_id = v_report AND repeatable_instance_id IS NULL
    AND question_id IN (v_cond_parent, v_gate_parent, q_b8_table);
  IF p_state = 'base' THEN RETURN; END IF;
  IF p_state = 'core_plus' THEN
    UPDATE public.report SET vsme_mode = 'core_plus', vsme_pack_codes = ARRAY[current_setting('cta2.pack_code')] WHERE id = v_report;
    RETURN;
  END IF;
  IF p_state = 'comprehensive' THEN
    UPDATE public.report SET vsme_mode = 'comprehensive' WHERE id = v_report;
    RETURN;
  END IF;
  IF p_state = 'soc_changed' THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_jsonb) VALUES (v_report, q_b8_table, NULL, '{"na": true}'::jsonb);
    RETURN;
  END IF;
  IF p_state IN ('activation_on', 'activation_off') THEN
    FOREACH v_parent IN ARRAY ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[v_cond_parent, v_gate_parent]) x) LOOP
      v_bool := NULL;
      v_text := NULL;
      IF v_parent = v_cond_parent THEN
        IF lower(v_show) IN ('true', 'false') THEN
          v_bool := CASE WHEN p_state = 'activation_on' THEN v_show::boolean ELSE NOT v_show::boolean END;
        ELSE
          v_text := CASE WHEN p_state = 'activation_on' THEN v_show ELSE 'cta2-no-match' END;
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
  -- Relevant Materials branches.
  INSERT INTO public.report_repeatable_instance (id, report_id, section_code, group_code, axis_identifier, sort_order)
  VALUES (v_m1, v_report, 'B7', 'B7_RELEVANT_MATERIALS_TABLE', 'material_' || v_m1, 1),
         (v_m2, v_report, 'B7', 'B7_RELEVANT_MATERIALS_TABLE', 'material_' || v_m2, 2);
  IF p_state IN ('mass_only', 'mixed') THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit) VALUES (v_report, q_w, v_m1, 5, 't');
  END IF;
  IF p_state IN ('volume_only', 'mixed') THEN
    INSERT INTO public.disclosure_answer (report_id, question_id, repeatable_instance_id, value_numeric, unit) VALUES (v_report, q_v, v_m2, 3, 'm3');
  END IF;
END
$state$;

-- Fail-closed validation of a successful CTA result; p_with_states demands
-- completion_answer_states (post-change) or its absence (CTA.1a).
CREATE FUNCTION pg_temp.cta2_ok(p_key text, p_with_states boolean) RETURNS jsonb LANGUAGE plpgsql AS $ok$
DECLARE
  v_raw text := current_setting('cta2.out.' || p_key, true);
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
          OR jsonb_typeof(s->'total') <> 'number'
          OR (p_with_states AND jsonb_typeof(s->'completion_answer_states') IS DISTINCT FROM 'object')
          OR (NOT p_with_states AND s ? 'completion_answer_states')
     ) THEN
    RAISE EXCEPTION '[%] not a valid CTA result: %', p_key, v_raw;
  END IF;
  RETURN v;
END
$ok$;

CREATE FUNCTION pg_temp.cta2_strip(p jsonb) RETURNS jsonb LANGUAGE sql AS $strip$
  SELECT jsonb_set(p, '{sections}', coalesce(
    (SELECT jsonb_agg(s - 'completion_answer_states' ORDER BY ord) FROM jsonb_array_elements(p->'sections') WITH ORDINALITY e(s, ord)),
    '[]'::jsonb))
$strip$;
CREATE FUNCTION pg_temp.cta2_map(p jsonb, p_code text) RETURNS jsonb LANGUAGE sql AS $map$
  SELECT s->'completion_answer_states' FROM jsonb_array_elements(p->'sections') s WHERE s->>'section_code' = p_code
$map$;
CREATE FUNCTION pg_temp.cta2_all_keys(p jsonb) RETURNS text[] LANGUAGE sql AS $keys$
  SELECT coalesce(array_agg(k), '{}') FROM jsonb_array_elements(p->'sections') s, jsonb_object_keys(s->'completion_answer_states') k
$keys$;
CREATE FUNCTION pg_temp.cta2_state_of(p jsonb, p_question text) RETURNS text LANGUAGE sql AS $st$
  SELECT s->'completion_answer_states'->>p_question FROM jsonb_array_elements(p->'sections') s
  WHERE s->'completion_answer_states' ? p_question
$st$;

-- ============================================================ 2. CTA.1a capture (before replacement)
-- [perf before] 20 comparable owner calls (base scenario); informational only
SELECT pg_temp.cta2_state('base');
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $perf$
DECLARE
  t0 timestamptz;
  i int;
  v text;
BEGIN
  IF current_user <> 'authenticated' OR auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed (perf)';
  END IF;
  PERFORM 1 FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid); -- warm-up
  t0 := clock_timestamp();
  FOR i IN 1..20 LOOP
    SELECT to_jsonb(c)::text INTO v FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c;
  END LOOP;
  PERFORM set_config('cta2.perf.before_ms', round(extract(epoch FROM clock_timestamp() - t0) * 1000 / 20, 3)::text, true);
  PERFORM set_config('cta2.perf.before_bytes', octet_length(v)::text, true);
END
$perf$;
RESET ROLE;

SELECT pg_temp.cta2_state('base');
-- [pre_owner_base] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_base] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_base] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_base] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('mass_only');
-- [pre_owner_mass_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_mass_only] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_mass_only] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_mass_only] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('volume_only');
-- [pre_owner_volume_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_volume_only] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_volume_only] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_volume_only] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('mixed');
-- [pre_owner_mixed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_mixed] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_mixed] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_mixed] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('activation_on');
-- [pre_owner_activation_on] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_activation_on] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_activation_on] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_activation_on] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('activation_off');
-- [pre_owner_activation_off] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_activation_off] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_activation_off] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_activation_off] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('core_plus');
-- [pre_owner_core_plus] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_core_plus] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_core_plus] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_core_plus] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('comprehensive');
-- [pre_owner_comprehensive] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_comprehensive] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_comprehensive] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_comprehensive] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('soc_changed');
-- [pre_owner_soc_changed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_owner_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_owner_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_admin_soc_changed] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_admin_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_admin_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_editor_env_soc_changed] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_editor_env_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_editor_env_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [pre_viewer_soc_soc_changed] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.pre_viewer_soc_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.pre_viewer_soc_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- ============================================================ MIGRATION (verbatim, without BEGIN / COMMIT)
DO $preflight$
DECLARE
  v_fn regprocedure := to_regprocedure('public.get_vsme_ctas_for_report_v2(uuid)');
  v_p pg_proc%ROWTYPE;
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'get_vsme_ctas_for_report_v2';
  IF v_fn IS NULL OR v_n <> 1 THEN
    RAISE EXCEPTION 'Precondition failed: expected exactly one public.get_vsme_ctas_for_report_v2(uuid) (found %).', v_n;
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  -- Deployed CTA.1a body (database/harden_vsme_ctas_v2_access.sql):
  -- LF-normalized 5856337edd7858a92522fbc1be40d095 / CRLF 5e3d23e70284f4ab4957230ccce537e0.
  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM '5856337edd7858a92522fbc1be40d095'
     OR md5(v_p.prosrc) NOT IN ('5856337edd7858a92522fbc1be40d095', '5e3d23e70284f4ab4957230ccce537e0') THEN
    RAISE EXCEPTION 'Precondition failed: installed body is not the deployed CTA.1a body (raw %, LF %). No changes made.',
      md5(v_p.prosrc), md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'TABLE(continue_section_code text, suggested_section_code text, sections jsonb)' THEN
    RAISE EXCEPTION 'Precondition failed: signature / security / owner / config / volatility (secdef %, owner %, config %, volatile %, args %, result %).',
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  IF EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Precondition failed: effective EXECUTE must be authenticated / service_role / postgres only (anon %, authenticated %, service_role %).',
      has_function_privilege('anon', v_fn, 'EXECUTE'), has_function_privilege('authenticated', v_fn, 'EXECUTE'),
      has_function_privilege('service_role', v_fn, 'EXECUTE');
  END IF;

  PERFORM set_config('cta2.preflight_oid', v_fn::oid::text, true);
  PERFORM set_config('cta2.preflight_comment_md5', coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), ''), true);
  PERFORM set_config('cta2.preflight_acl', coalesce(v_p.proacl::text, ''), true);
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
          'completion_answer_states', completion_answer_states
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
  IF v_fn::oid::text IS DISTINCT FROM current_setting('cta2.preflight_oid', true) THEN
    RAISE EXCEPTION 'Postcondition failed: function identity (oid) changed.';
  END IF;

  SELECT * INTO v_p FROM pg_proc WHERE oid = v_fn;

  IF md5(replace(v_p.prosrc, E'\r\n', E'\n')) IS DISTINCT FROM 'bbaf291eb5f085877a318e0d1cfa9ce2' THEN
    RAISE EXCEPTION 'Postcondition failed: new body LF md5 is %, expected bbaf291eb5f085877a318e0d1cfa9ce2.', md5(replace(v_p.prosrc, E'\r\n', E'\n'));
  END IF;

  IF v_p.prosecdef IS NOT FALSE
     OR pg_get_userbyid(v_p.proowner) IS DISTINCT FROM 'postgres'
     OR v_p.proconfig IS DISTINCT FROM ARRAY['search_path=public']
     OR v_p.provolatile IS DISTINCT FROM 'v'
     OR (SELECT l.lanname FROM pg_language l WHERE l.oid = v_p.prolang) IS DISTINCT FROM 'plpgsql'
     OR pg_get_function_identity_arguments(v_fn) IS DISTINCT FROM 'p_report_id uuid'
     OR pg_get_function_result(v_fn) IS DISTINCT FROM 'TABLE(continue_section_code text, suggested_section_code text, sections jsonb)' THEN
    RAISE EXCEPTION 'Postcondition failed: signature / security / owner / config / volatility (secdef %, owner %, config %, volatile %, args %, result %).',
      v_p.prosecdef, pg_get_userbyid(v_p.proowner), v_p.proconfig, v_p.provolatile,
      pg_get_function_identity_arguments(v_fn), pg_get_function_result(v_fn);
  END IF;

  IF coalesce(md5(obj_description(v_fn::oid, 'pg_proc')), '') IS DISTINCT FROM current_setting('cta2.preflight_comment_md5', true) THEN
    RAISE EXCEPTION 'Postcondition failed: function comment changed.';
  END IF;
  IF coalesce(v_p.proacl::text, '') IS DISTINCT FROM current_setting('cta2.preflight_acl', true) THEN
    RAISE EXCEPTION 'Postcondition failed: ACL changed (% vs %).', v_p.proacl, current_setting('cta2.preflight_acl', true);
  END IF;

  IF EXISTS (SELECT 1 FROM aclexplode(v_p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
     OR has_function_privilege('anon', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_fn, 'EXECUTE')
     OR NOT has_function_privilege('postgres', v_fn, 'EXECUTE') THEN
    RAISE EXCEPTION 'Postcondition failed: effective EXECUTE must be authenticated / service_role / postgres only (anon %, authenticated %, service_role %).',
      has_function_privilege('anon', v_fn, 'EXECUTE'), has_function_privilege('authenticated', v_fn, 'EXECUTE'),
      has_function_privilege('service_role', v_fn, 'EXECUTE');
  END IF;
END
$postcondition$;
-- ============================================================ END MIGRATION

-- ============================================================ 3. CTA.2 calls
-- [perf after] 20 comparable owner calls (base scenario); informational only
SELECT pg_temp.cta2_state('base');
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $perf$
DECLARE
  t0 timestamptz;
  i int;
  v text;
BEGIN
  IF current_user <> 'authenticated' OR auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed (perf)';
  END IF;
  PERFORM 1 FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid); -- warm-up
  t0 := clock_timestamp();
  FOR i IN 1..20 LOOP
    SELECT to_jsonb(c)::text INTO v FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c;
  END LOOP;
  PERFORM set_config('cta2.perf.after_ms', round(extract(epoch FROM clock_timestamp() - t0) * 1000 / 20, 3)::text, true);
  PERFORM set_config('cta2.perf.after_bytes', octet_length(v)::text, true);
END
$perf$;
RESET ROLE;

SELECT pg_temp.cta2_state('base');
-- [post_owner_base] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_base] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_base] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_base] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_base', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_base', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('mass_only');
-- [post_owner_mass_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_mass_only] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_mass_only] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_mass_only] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_mass_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_mass_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('volume_only');
-- [post_owner_volume_only] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_volume_only] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_volume_only] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_volume_only] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_volume_only', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_volume_only', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('mixed');
-- [post_owner_mixed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_mixed] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_mixed] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_mixed] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_mixed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_mixed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('activation_on');
-- [post_owner_activation_on] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_activation_on] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_activation_on] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_activation_on] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_activation_on', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_activation_on', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('activation_off');
-- [post_owner_activation_off] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_activation_off] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_activation_off] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_activation_off] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_activation_off', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_activation_off', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('core_plus');
-- [post_owner_core_plus] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_core_plus] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_core_plus] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_core_plus] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_core_plus', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_core_plus', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('comprehensive');
-- [post_owner_comprehensive] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_comprehensive] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_comprehensive] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_comprehensive] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_comprehensive', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_comprehensive', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('soc_changed');
-- [post_owner_soc_changed] as owner (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.owner'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.owner'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.owner')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_owner_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_owner_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_admin_soc_changed] as admin (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.admin'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.admin'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.admin')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_admin_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_admin_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_editor_env_soc_changed] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_editor_env_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_editor_env_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [post_viewer_soc_soc_changed] as viewer_soc (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.viewer_soc'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.viewer_soc'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.viewer_soc')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.post_viewer_soc_soc_changed', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.post_viewer_soc_soc_changed', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

SELECT pg_temp.cta2_state('base');
-- [outsider_on_report] as outsider (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.outsider'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.outsider'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.outsider')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.outsider_on_report', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.outsider_on_report', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [editor_other_report] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.editor_other_report', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.other_report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.editor_other_report', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;

-- [editor_nonexistent] as editor_env (authenticated)
SELECT set_config('request.jwt.claims', json_build_object('sub', current_setting('cta2.editor_env'), 'role', 'authenticated')::text, true);
SELECT set_config('request.jwt.claim.sub', current_setting('cta2.editor_env'), true);
SET LOCAL ROLE authenticated;
DO $call$
BEGIN
  IF current_user <> 'authenticated' THEN
    RAISE EXCEPTION 'identity simulation failed: current_user = %', current_user;
  END IF;
  IF auth.uid() IS DISTINCT FROM current_setting('cta2.editor_env')::uuid THEN
    RAISE EXCEPTION 'identity simulation failed: auth.uid() = %', auth.uid();
  END IF;
  PERFORM set_config('cta2.out.editor_nonexistent', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(gen_random_uuid()) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.editor_nonexistent', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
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
  PERFORM set_config('cta2.out.no_identity', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.no_identity', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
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
  PERFORM set_config('cta2.out.anon', (
    SELECT to_jsonb(c)::text FROM public.get_vsme_ctas_for_report_v2(current_setting('cta2.report')::uuid) c
  ), true);
EXCEPTION WHEN insufficient_privilege THEN
  PERFORM set_config('cta2.out.anon', json_build_object('sqlstate', SQLSTATE, 'message', SQLERRM)::text, true);
END
$call$;
RESET ROLE;


-- ============================================================ 4. Assertions (as postgres)
DO $assert$
DECLARE
  st text;
  u text;
  pre jsonb;
  post jsonb;
  s jsonb;
  m jsonb;
  k text;
  v_editor uuid[] := string_to_array(current_setting('cta2.editor_topics'), ',')::uuid[];
  v_soc uuid := current_setting('cta2.soc_topic')::uuid;
  v_topics uuid[];
  d_answered int; d_na int; d_omitted int; d_missing int; v_keys int;
  v_expect_b8 text;
  v_q record;
  x jsonb;
  v_tm text := (SELECT id::text FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'TotalMassOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
  v_tv text := (SELECT id::text FROM public.disclosure_question WHERE section_code = 'B7' AND vsme_datapoint_id = 'TotalVolumeOfMaterialUsed' ORDER BY order_index, id LIMIT 1);
BEGIN
  FOREACH st IN ARRAY ARRAY['base', 'mass_only', 'volume_only', 'mixed', 'activation_on', 'activation_off', 'core_plus', 'comprehensive', 'soc_changed'] LOOP
    FOREACH u IN ARRAY ARRAY['owner', 'admin', 'editor_env', 'viewer_soc'] LOOP
      pre := pg_temp.cta2_ok('pre_' || u || '_' || st, false);
      post := pg_temp.cta2_ok('post_' || u || '_' || st, true);

      -- A. Backward compatibility: identical once the new property is removed.
      IF pg_temp.cta2_strip(post) IS DISTINCT FROM pre THEN
        RAISE EXCEPTION '[%/%] CTA output changed beyond completion_answer_states: pre % post %', u, st, pre, pg_temp.cta2_strip(post);
      END IF;

      v_topics := CASE u WHEN 'editor_env' THEN v_editor WHEN 'viewer_soc' THEN ARRAY[v_soc] ELSE NULL END;
      FOR s IN SELECT e FROM jsonb_array_elements(post->'sections') e LOOP
        m := s->'completion_answer_states';
        -- B/C. Keys are real questions of this section, valid states, authorized topics, never excluded.
        FOR k IN SELECT jsonb_object_keys(m) LOOP
          SELECT q.section_code, q.topic_id, q.vsme_datapoint_id, coalesce(dp.kind, 'fact') AS kind INTO v_q
          FROM public.disclosure_question q LEFT JOIN public.vsme_datapoint dp ON dp.id = q.vsme_datapoint_id
          WHERE q.id::text = k;
          IF NOT FOUND OR v_q.section_code IS DISTINCT FROM s->>'section_code' THEN
            RAISE EXCEPTION '[%/%] key % is not a question of section %', u, st, k, s->>'section_code';
          END IF;
          IF NOT (m->>k) = ANY (ARRAY['answered', 'na', 'omitted', 'missing']) THEN
            RAISE EXCEPTION '[%/%] invalid state % for %', u, st, m->>k, k;
          END IF;
          IF v_topics IS NOT NULL AND NOT (v_q.topic_id = ANY (v_topics)) THEN
            RAISE EXCEPTION '[%/%] unauthorized question % (topic %) in the map', u, st, k, v_q.topic_id;
          END IF;
          IF v_q.kind <> 'fact' OR v_q.vsme_datapoint_id IN ('EnergyConsumptionFromElectricity', 'EnergyConsumptionFromSelfGeneratedElectricity', 'EnergyConsumptionFromFuels',
               'TypeOfPollutant', 'WeightOfMaterialUsed', 'VolumeOfMaterialUsed', 'NameOfMaterialUsed', 'WasteDivertedToRecycleOrReuseMass',
               'WasteDirectedToDisposalMass', 'WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume',
               'NumberOfEmployeesForCountryOfEmploymentContract') THEN
            RAISE EXCEPTION '[%/%] excluded / technical datapoint % in the map', u, st, v_q.vsme_datapoint_id;
          END IF;
        END LOOP;

        -- B. Counter reconciliation: map counts == counters, except one synthetic item for B4 / B8.
        SELECT count(*) FILTER (WHERE value = 'answered'), count(*) FILTER (WHERE value = 'na'),
               count(*) FILTER (WHERE value = 'omitted'), count(*) FILTER (WHERE value = 'missing'), count(*)
          INTO d_answered, d_na, d_omitted, d_missing, v_keys
        FROM jsonb_each_text(m);
        d_answered := (s->>'answered_count')::int - d_answered;
        d_na := (s->>'na_count')::int - d_na;
        d_omitted := (s->>'omitted_count')::int - d_omitted;
        d_missing := (s->>'missing_count')::int - d_missing;
        IF (s->>'total')::int - v_keys <> d_answered + d_na + d_omitted + d_missing THEN
          RAISE EXCEPTION '[%/%] % total/counter mismatch', u, st, s->>'section_code';
        END IF;
        IF s->>'section_code' = 'B4' THEN
          -- Synthetic B4 item: always 'missing' (empty table here), only for users authorized for all B4 media.
          IF ROW(d_answered, d_na, d_omitted, d_missing) IS DISTINCT FROM ROW(0, 0, 0, CASE WHEN u = 'viewer_soc' THEN 0 ELSE 1 END) THEN
            RAISE EXCEPTION '[%/%] B4 synthetic reconciliation failed: deltas % % % %', u, st, d_answered, d_na, d_omitted, d_missing;
          END IF;
        ELSIF s->>'section_code' = 'B8' THEN
          -- Synthetic B8 Country item: 'answered' (base) or 'na' (soc_changed); never for editor_env.
          v_expect_b8 := CASE WHEN u = 'editor_env' THEN 'none' WHEN st = 'soc_changed' THEN 'na' ELSE 'answered' END;
          IF ROW(d_answered, d_na, d_omitted, d_missing) IS DISTINCT FROM
             (CASE v_expect_b8 WHEN 'answered' THEN ROW(1, 0, 0, 0) WHEN 'na' THEN ROW(0, 1, 0, 0) ELSE ROW(0, 0, 0, 0) END) THEN
            RAISE EXCEPTION '[%/%] B8 synthetic reconciliation failed (expected %): deltas % % % %', u, st, v_expect_b8, d_answered, d_na, d_omitted, d_missing;
          END IF;
        ELSIF ROW(d_answered, d_na, d_omitted, d_missing) IS DISTINCT FROM ROW(0, 0, 0, 0) THEN
          RAISE EXCEPTION '[%/%] % map does not reconcile with its counters: deltas % % % %', u, st, s->>'section_code', d_answered, d_na, d_omitted, d_missing;
        END IF;
      END LOOP;

      -- B. Probe states (users authorized for the environment topics); absent otherwise.
      IF u <> 'viewer_soc' THEN
        IF pg_temp.cta2_state_of(post, current_setting('cta2.q_answered')) IS DISTINCT FROM 'answered'
           OR pg_temp.cta2_state_of(post, current_setting('cta2.q_zero')) IS DISTINCT FROM 'answered'
           OR pg_temp.cta2_state_of(post, current_setting('cta2.q_na')) IS DISTINCT FROM 'na'
           OR pg_temp.cta2_state_of(post, current_setting('cta2.q_omitted')) IS DISTINCT FROM 'omitted'
           OR pg_temp.cta2_state_of(post, current_setting('cta2.q_missing')) IS DISTINCT FROM 'missing' THEN
          RAISE EXCEPTION '[%/%] probe states wrong: %', u, st, post;
        END IF;
      ELSIF pg_temp.cta2_all_keys(post) && ARRAY[current_setting('cta2.q_answered'), current_setting('cta2.q_zero'), current_setting('cta2.q_na'),
                                                    current_setting('cta2.q_omitted'), current_setting('cta2.q_missing')] THEN
        RAISE EXCEPTION '[%/%] forbidden probe questions appear in the viewer map', u, st;
      END IF;
    END LOOP;
  END LOOP;

  -- B. B7 Relevant Materials branches (owner).
  IF NOT (pg_temp.cta2_all_keys(pg_temp.cta2_ok('post_owner_base', true)) @> ARRAY[v_tm, v_tv]) THEN
    RAISE EXCEPTION 'B7 base: both material totals must be in scope (no branch used)';
  END IF;
  x := pg_temp.cta2_ok('post_owner_mass_only', true);
  IF NOT (v_tm = ANY (pg_temp.cta2_all_keys(x))) OR v_tv = ANY (pg_temp.cta2_all_keys(x)) THEN
    RAISE EXCEPTION 'B7 mass_only: mass total in, inactive volume total absent (not missing) expected';
  END IF;
  x := pg_temp.cta2_ok('post_owner_volume_only', true);
  IF NOT (v_tv = ANY (pg_temp.cta2_all_keys(x))) OR v_tm = ANY (pg_temp.cta2_all_keys(x)) THEN
    RAISE EXCEPTION 'B7 volume_only: volume total in, inactive mass total absent expected';
  END IF;
  IF NOT (pg_temp.cta2_all_keys(pg_temp.cta2_ok('post_owner_mixed', true)) @> ARRAY[v_tm, v_tv]) THEN
    RAISE EXCEPTION 'B7 mixed: both material totals in scope expected';
  END IF;

  -- D. Activation: inactive children absent (not missing); active children present.
  x := pg_temp.cta2_ok('post_owner_activation_off', true);
  IF pg_temp.cta2_all_keys(x) && ARRAY[current_setting('cta2.cond_child'), current_setting('cta2.gate_child')] THEN
    RAISE EXCEPTION 'activation_off: inactive children must be absent from the map';
  END IF;
  x := pg_temp.cta2_ok('post_owner_activation_on', true);
  IF NOT (pg_temp.cta2_all_keys(x) @> ARRAY[current_setting('cta2.cond_child'), current_setting('cta2.gate_child')]) THEN
    RAISE EXCEPTION 'activation_on: active children must be in the map';
  END IF;

  -- D. Core Plus pack question / Comprehensive superset.
  IF current_setting('cta2.pack_section') NOT LIKE 'B%' THEN
    IF NOT (current_setting('cta2.pack_question') = ANY (pg_temp.cta2_all_keys(pg_temp.cta2_ok('post_owner_core_plus', true))))
       OR current_setting('cta2.pack_question') = ANY (pg_temp.cta2_all_keys(pg_temp.cta2_ok('post_owner_base', true))) THEN
      RAISE EXCEPTION 'core_plus: pack question must be mapped only with the pack selected';
    END IF;
  END IF;
  IF NOT (pg_temp.cta2_all_keys(pg_temp.cta2_ok('post_owner_comprehensive', true)) @> pg_temp.cta2_all_keys(pg_temp.cta2_ok('post_owner_base', true))) THEN
    RAISE EXCEPTION 'comprehensive: map must be a superset of Core';
  END IF;

  -- C. A forbidden-topic change cannot change the restricted user's projection.
  IF pg_temp.cta2_ok('post_owner_soc_changed', true) IS NOT DISTINCT FROM pg_temp.cta2_ok('post_owner_base', true) THEN
    RAISE EXCEPTION 'soc_changed: fixture ineffective for the owner';
  END IF;
  IF pg_temp.cta2_ok('post_editor_env_soc_changed', true) IS DISTINCT FROM pg_temp.cta2_ok('post_editor_env_base', true) THEN
    RAISE EXCEPTION 'editor projection changed with a forbidden-topic (B8) answer';
  END IF;
  FOREACH st IN ARRAY ARRAY['mass_only', 'volume_only', 'mixed'] LOOP
    IF pg_temp.cta2_ok('post_viewer_soc_' || st, true) IS DISTINCT FROM pg_temp.cta2_ok('post_viewer_soc_base', true) THEN
      RAISE EXCEPTION '[%] viewer projection changed with forbidden-topic (B7) answers', st;
    END IF;
  END LOOP;

  -- C. Denials unchanged (generic 42501).
  FOREACH st IN ARRAY ARRAY['outsider_on_report', 'editor_other_report', 'editor_nonexistent', 'no_identity'] LOOP
    x := current_setting('cta2.out.' || st)::jsonb;
    IF x IS NULL OR x->>'sqlstate' IS DISTINCT FROM '42501' OR x->>'message' IS DISTINCT FROM 'permission denied' THEN
      RAISE EXCEPTION '[%] expected 42501 permission denied, got %', st, x;
    END IF;
  END LOOP;
  x := current_setting('cta2.out.anon')::jsonb;
  IF x IS NULL OR x->>'sqlstate' IS DISTINCT FROM '42501' THEN
    RAISE EXCEPTION 'anon must remain unable to execute: %', x;
  END IF;

  RAISE NOTICE 'CTA.2 dry-run: all assertions passed.';
END
$assert$;

-- ============================================================ 5. Performance report (informational, not asserted)
SELECT current_setting('cta2.perf.before_bytes')::int AS payload_bytes_before,
       current_setting('cta2.perf.after_bytes')::int AS payload_bytes_after,
       current_setting('cta2.perf.before_ms')::numeric AS avg_ms_before,
       current_setting('cta2.perf.after_ms')::numeric AS avg_ms_after;

ROLLBACK;
