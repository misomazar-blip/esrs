-- fix_b3_scope3_completion.sql
--
-- B3 Scope 3 completion consistency correction.
--
-- BASIS: this is a full CREATE OR REPLACE of get_vsme_ctas_for_report_v2,
-- built from the verified LIVE definition (retrieved via pg_get_functiondef
-- against the real Supabase instance and diffed byte-for-byte against
-- database/add_b8_country_completion_projection.sql -- confirmed identical,
-- not assumed). CREATE OR REPLACE is used specifically because it preserves
-- the function's existing identity (oid), owner, SECURITY DEFINER, grants
-- and ACL -- unlike DROP + CREATE, which would require explicitly
-- reproducing all of those (as add_detailed_guidance_text.sql had to do for
-- a different function, for comparison). The signature and RETURNS TABLE
-- shape are unchanged, so CREATE OR REPLACE is valid here.
--
-- CHANGE SUMMARY (everything else verbatim, matching the live definition):
--   A. The `scope_3_temp_exclusions` CTE is renamed to
--      `b3_unsupported_total_ghg_intensity_exclusions` and its VALUES list
--      shrinks from 5 rows to 2:
--        REMOVED (now eligible for normal completion):
--          GrossScope3GreenhouseGasEmissions
--          TotalGrossLocationBasedGHGEmissions
--          TotalGrossMarketBasedGHGEmissions
--        RETAINED (still unsupported -- no render/persistence exists for
--        these two total-GHG intensity metrics yet; see the prior B3 audit):
--          TotalLocationBasedGreenhouseGasEmissionsIntensityValue
--          TotalMarketBasedGreenhouseGasEmissionsIntensityValue
--   B. The one reference to the CTE (`q.vsme_datapoint_id not in (select
--      datapoint_id from scope_3_temp_exclusions)`) is updated to the new
--      name. No other reference to this CTE exists anywhere in the function.
--   C. COMMENT ON FUNCTION updated to describe the remaining unsupported
--      total-GHG-intensity exclusion instead of "temporary Scope 3
--      exclusions". Every other clause of the existing comment (xbrl
--      exclusions, B7 branch logic, TypeOfPollutant, B8 Country behaviour)
--      is preserved verbatim.
--
-- Nothing else changes: all other CTEs (energy_breakdown_completion_
-- exclusions, b7_*, b4_*, b8_country_*), in_scope_questions' other filters,
-- answer_rollup, answer_states, section_totals, sections_json,
-- continue_suggest, and the final return shape are byte-identical to the
-- live definition. No schema, RLS, answer value, or application code change.
--
-- Expected B3 effect for the user's test report: total 11, answered_count 11,
-- completed 11, missing_count 0, na_count 0, omitted_count 0,
-- progress_ratio 1 (per the approved acceptance criteria). No other
-- section's totals change, since no other section's exclusion CTEs or
-- filters are touched.

CREATE OR REPLACE FUNCTION public.get_vsme_ctas_for_report_v2(p_report_id uuid)
 RETURNS TABLE(continue_section_code text, suggested_section_code text, sections jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_result jsonb;
begin
  with report_cfg as (
    select
      r.id,
      lower(coalesce(r.vsme_mode, 'core')) as vsme_mode,
      coalesce(r.vsme_pack_codes, '{}'::text[]) as vsme_pack_codes
    from report r
    where r.id = p_report_id
  ),

  b3_unsupported_total_ghg_intensity_exclusions as (
    select *
    from (
      values
        ('TotalLocationBasedGreenhouseGasEmissionsIntensityValue'::text),
        ('TotalMarketBasedGreenhouseGasEmissionsIntensityValue'::text)
    ) as t(datapoint_id)
  ),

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
        join disclosure_answer da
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
    left join disclosure_answer da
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
    from disclosure_answer a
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
            from disclosure_answer a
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

  b4_table_empty_projection as (
    select
      'B4'::text as section_code,
      'missing'::text as answer_state
    where not (select all_three_na from b4_media_all_na)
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
    left join disclosure_answer da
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
    left join disclosure_answer da
      on da.question_id = q.id
     and da.report_id = p_report_id
     and da.repeatable_instance_id is null
    where q.section_code = 'B8'
      and q.vsme_datapoint_id = 'NumberOfEmployeesForCountryOfEmploymentContractTable'
    limit 1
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
        from b3_unsupported_total_ghg_intensity_exclusions
      )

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
        left join disclosure_answer pa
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
          join disclosure_answer parent_a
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

    from public.disclosure_answer da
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
    )
  into v_result
  from sections_json sj,
       continue_suggest cs;

  return query
  select
    (v_result->>'continue_section_code')::text,
    (v_result->>'suggested_section_code')::text,
    (v_result->'sections')::jsonb;
end;
$function$
;

COMMENT ON FUNCTION public.get_vsme_ctas_for_report_v2(uuid) IS
  'Authoritative CTA completion dataset v2. Excludes xbrl_technical datapoints, the two unsupported total-GHG-intensity datapoints (TotalLocationBasedGreenhouseGasEmissionsIntensityValue, TotalMarketBasedGreenhouseGasEmissionsIntensityValue -- no render/persistence exists for these yet), B7 repeatable branch internals/obsolete aggregates (with sibling-branch-aware inactive-branch exclusion), TypeOfPollutant, and B8 raw NumberOfEmployeesForCountryOfEmploymentContract; applies B4 medium-active gating and conditional_child/gate_parent_boolean activation filters. B4 (empty-table) and B8 Country each contribute one synthetic single-item completion state via answer_states in place of their raw repeatable-row datapoints. B8 Country is Answered when table state is not na/omitted and at least one persisted Country instance has both a Country and an employee count (existential, not all-row validation); additional empty/partial/orphaned instances do not affect this. It does not require or compare against B1 NumberOfEmployees (that remains a UI-only consistency warning).';

-- Verification (read-only, run after deploying, against a test report):
-- SELECT * FROM public.get_vsme_ctas_for_report_v2('<report_id>'::uuid);
-- Check the 'B3' entry in the returned sections array: total should be 11,
-- answered_count/completed should reflect however many of the 11 are
-- actually answered/na/omitted for that report.
-- Check the 'B8' entry: total should remain 8, unchanged by this migration.
