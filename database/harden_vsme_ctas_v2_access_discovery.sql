-- harden_vsme_ctas_v2_access_discovery.sql  (CTA.1) -- READ ONLY
--
-- Run before the dry-run / migration (e.g. Supabase SQL editor as postgres).
-- Only SELECT statements and a validating DO block that RAISEs; no writes.
-- Ends with ROLLBACK so nothing can persist even if edited.

BEGIN READ ONLY;

-- 1. Installed function: fingerprints, properties, ACL.
SELECT p.oid::regprocedure AS function,
       md5(p.prosrc) AS body_md5_raw,
       md5(replace(p.prosrc, E'\r\n', E'\n')) AS body_md5_lf,
       p.prosecdef AS security_definer,
       pg_get_userbyid(p.proowner) AS owner,
       p.proconfig, p.provolatile, p.proacl,
       pg_get_function_result(p.oid) AS result
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'get_vsme_ctas_for_report_v2';

SELECT r.rolname,
       has_function_privilege(r.rolname, 'public.get_vsme_ctas_for_report_v2(uuid)', 'EXECUTE') AS can_execute
FROM pg_roles r
WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'postgres')
ORDER BY r.rolname;

-- 2. Topic layout of the completion driver groups (B4 medium, B7, B8 Country).
SELECT q.section_code, q.vsme_datapoint_id, q.topic_id, q.id AS question_id
FROM public.disclosure_question q
WHERE (q.section_code = 'B4' AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', 'AmountOfEmissionToWater', 'AmountOfEmissionToSoil'))
   OR (q.section_code = 'B8' AND q.vsme_datapoint_id IN ('CountryOfEmploymentContractAxis', 'NumberOfEmployeesForCountryOfEmploymentContract', 'NumberOfEmployeesForCountryOfEmploymentContractTable'))
   OR (q.section_code = 'B7' AND q.vsme_datapoint_id IN ('WasteDivertedToRecycleOrReuseMass', 'WasteDirectedToDisposalMass', 'WasteDivertedToRecycleOrReuseVolume', 'WasteDirectedToDisposalVolume',
        'WeightOfMaterialUsed', 'VolumeOfMaterialUsed', 'TotalHazardousWasteGeneratedMass', 'TotalNonHazardousWasteGeneratedMass', 'TotalWasteGeneratedMass',
        'TotalHazardousWasteGeneratedVolume', 'TotalNonHazardousWasteGeneratedVolume', 'TotalWasteGeneratedVolume', 'TotalMassOfMaterialUsed', 'TotalVolumeOfMaterialUsed'))
ORDER BY q.section_code, q.vsme_datapoint_id;

-- 3. Cross-topic activation dependencies (parent and child in different topics):
--    for a user who may see the child but not the parent, the child is treated
--    as INACTIVE (its activation can no longer depend on the hidden parent).
SELECT 'conditional_child' AS rule, c.section_code AS child_section, c.vsme_datapoint_id AS child,
       p.section_code AS parent_section, p.vsme_datapoint_id AS parent, c.topic_id AS child_topic, p.topic_id AS parent_topic
FROM public.question_interaction_rule ir
JOIN public.disclosure_question c ON c.id = ir.child_question_id
JOIN public.disclosure_question p ON p.id = ir.parent_question_id
WHERE lower(coalesce(ir.rule_type, '')) = 'conditional_child' AND c.topic_id IS DISTINCT FROM p.topic_id
UNION ALL
SELECT 'gate_parent_boolean', c.section_code, c.vsme_datapoint_id, p.section_code, p.vsme_datapoint_id, c.topic_id, p.topic_id
FROM public.disclosure_question c
JOIN public.disclosure_question p ON p.code = c.config_jsonb->'activation'->>'parent_code'
WHERE coalesce(c.config_jsonb->'activation'->>'type', '') = 'gate_parent_boolean' AND c.topic_id IS DISTINCT FROM p.topic_id
ORDER BY 1, 2, 3;

-- 4. RLS readability of every relation read under SECURITY INVOKER.
SELECT c.oid::regclass AS relation, c.relrowsecurity AS rls_enabled,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select,
       (SELECT string_agg(p.policyname || ' [' || p.cmd || '; ' || array_to_string(p.roles, ',') || ']', '; ')
          FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname
            AND p.cmd IN ('SELECT', 'ALL')) AS select_policies
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('report', 'disclosure_question', 'disclosure_answer', 'vsme_datapoint', 'vsme_datapoint_pack',
                    'question_interaction_rule', 'report_repeatable_instance', 'company_member', 'company_member_topic_access')
ORDER BY 1;

-- 5. Fail-fast validation of the migration preconditions (raises on failure).
DO $discovery$
DECLARE
  v_n bigint;
  v_n_dp bigint;
  v_n_topic bigint;
  v_rel text;
BEGIN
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
  RAISE NOTICE 'CTA.1 discovery: catalogue / RLS / column preconditions satisfied.';
END
$discovery$;

ROLLBACK;
