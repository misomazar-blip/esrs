-- expose_vsme_cta_v2_synthetic_completion_answer_states.sql  (B8 Phase 3B.1)
--
-- Additive output change of public.get_vsme_ctas_for_report_v2(uuid).
-- NOT YET APPROVED FOR EXECUTION. Run the rollback-only dry-run
-- (expose_vsme_cta_v2_synthetic_completion_answer_states_dryrun.sql) first.
--
-- BASIS: the verified deployed CTA.2 body = database/expose_vsme_cta_v2_completion_answer_states.sql
--   raw md5 1b64fee2e41bef8d4b50ca5492440b96 (CRLF as deployed), LF-normalized md5 bbaf291eb5f085877a318e0d1cfa9ce2.
-- That migration is not modified.
--
-- CHANGE (everything else verbatim, incl. all CTA.1 authorization and CTA.2 output):
--   Each section object gains one property, appended last:
--     "synthetic_completion_answer_states": { "b8_country": "answered" | "na" | "omitted" | "missing" }
--   '{}' for every emitted section without an exposed synthetic item.
--   - answer_states gains a nullable synthetic_key: 'b8_country' only on the
--     existing b8_country_projection row; NULL for every real item and for
--     the B4 synthetic item (counted, not exposed in this phase).
--   - section_totals aggregates it next to completion_answer_states:
--       coalesce(jsonb_object_agg(synthetic_key, answer_state)
--                filter (where synthetic_key is not null), '{}'::jsonb)
--   The Country state is the existing authoritative projection (same
--   authorization, row-presence, partial-row and precedence rules -- N/A before
--   Omitted); the key is absent whenever that projection is absent. No new
--   completion item, counter change, answer-table read, classification, RPC
--   or failure condition. completion_answer_states is unchanged.
--
-- New body md5: LF cf0b91ebe0f380c7e1d2ea496d30abc9 / CRLF a2df738be576390c3be5a88de9005f76.
--
-- CREATE OR REPLACE keeps identity (oid), signature, return shape, owner
-- postgres, SECURITY INVOKER, volatility, search_path=public, comment and ACL
-- (no GRANT / REVOKE / DROP / ALTER is issued).
--
-- SAFETY: one transaction; fail-fast preconditions (exact CTA.2 body, single
-- overload, signature, SECURITY INVOKER, owner, config, volatility, verified
-- ACL and comment, effective EXECUTE, B8 Country catalogue metadata);
-- postconditions re-verify body, identity, properties, unchanged comment,
-- ACL and effective EXECUTE before COMMIT. Not re-runnable after success (the
-- baseline precondition then fails, changing nothing).
--
-- RECOVERY: never restore SECURITY DEFINER or broaden EXECUTE. Fix forward
-- with a new guarded migration; the CTA.2 body (unchanged in the repository)
-- remains the fallback: restore it with CREATE OR REPLACE under the same guards.

BEGIN;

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

COMMIT;
