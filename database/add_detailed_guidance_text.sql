-- add_detailed_guidance_text.sql
--
-- Phase 5E.1 -- Detailed Guidance (Layer 2) schema + data flow.
-- Phase 5E.1 HOTFIX -- corrected to DROP + CREATE instead of
-- CREATE OR REPLACE, because PostgreSQL rejects changing the RETURNS TABLE
-- row shape of an existing function via CREATE OR REPLACE:
--
--   ERROR: 42P13: cannot change return type of existing function
--   DETAIL: Row type defined by OUT parameters is different.
--   HINT: Use DROP FUNCTION get_vsme_questions_for_report_v2(uuid) first.
--
-- Adding detailed_guidance_text to RETURNS TABLE is exactly such a change,
-- so the function must be dropped and recreated. See the repository-evidence
-- notes directly above the GRANT statement below for why that statement is
-- included, and the READ-ONLY CHECK BEFORE RUNNING THIS block further below
-- for what must be confirmed before this file is executed.
--
-- Adds a new, separate guidance field for the RightContextPanel:
--   detailed_guidance_text
--
-- This is intentionally NOT a repurposing of the legacy ESRS-era help_text
-- column (unused by any RPC/TS/UI path today, seeded only for
-- framework = 'ESRS' rows) and NOT a reuse of guidance_text (Layer 1,
-- inline, stays as-is and keeps its current meaning/visibility).
--
-- guidance_text        -> Layer 1, short inline help, shown on the card.
-- detailed_guidance_text -> Layer 2, longer curated help, shown only in
--                           RightContextPanel.
-- (A future Layer 3 AI knowledge source is explicitly out of scope here.)
--
-- This migration is additive/atomic:
--   - ADD COLUMN IF NOT EXISTS (no destructive change, re-run safe)
--   - DROP FUNCTION + CREATE FUNCTION reproduces the verified LIVE definition
--     of public.get_vsme_questions_for_report_v2(uuid) exactly, with exactly
--     one new output column added (detailed_guidance_text, placed right
--     after guidance_text). All eligibility logic (core/comprehensive/pack,
--     the six renewable/non-renewable member exceptions), joins, ordering,
--     and existing answer/unit fields are reproduced unchanged.
--   - The whole thing runs inside one transaction: if DROP or CREATE fails
--     for any reason (e.g. a dependent object that isn't visible in this
--     repository), the column addition rolls back too -- the DB is left
--     exactly as it was, never half-migrated.
--
-- No historical SQL file is modified. This file supersedes all of them as
-- the current definition going forward.
--
-- No detailed_guidance_text content is populated by this migration -- all
-- rows remain NULL until a later, separate content-authoring pass.

-- ============================================================================
-- REPOSITORY EVIDENCE ON GRANTS / OWNERSHIP / DEPENDENCIES (read before running)
-- ============================================================================
-- Searched: every database/*.sql and docs/*.sql file.
--
-- - No GRANT, REVOKE, ALTER FUNCTION ... OWNER TO, or COMMENT ON FUNCTION
--   statement for get_vsme_questions_for_report_v2 exists anywhere in this
--   repository's committed history. All three historical CREATE OR REPLACE
--   definitions (add_vsme_questions_rpc_v2_activation_v1.sql,
--   activate_scope3_ghg_emissions.sql, move_other_disclosures_to_b_sections.sql)
--   omit any GRANT for this specific function.
-- - However, the repository has a strong, consistent convention: at least 15
--   other RPC-creation files (e.g. add_save_repeatable_site_answer_rpc.sql,
--   add_save_repeatable_subsidiary_answer_rpc.sql,
--   add_recompute_b3_derived_values_rpc.sql, add_b9_recalculate_accident_rate.sql)
--   each end with an explicit `GRANT EXECUTE ON FUNCTION ... TO authenticated;`
--   immediately after creating the function. get_vsme_questions_for_report_v2
--   is called from the browser via supabase.rpc(...) by a logged-in user
--   (VsmeSectionClient.tsx, ReportSettingsClient.tsx) -- i.e. exactly the
--   "authenticated" role pattern every other client-called RPC in this repo
--   explicitly grants.
-- - No other committed SQL function or view calls
--   get_vsme_questions_for_report_v2 from within its own body anywhere in
--   this repository -- i.e. no committed dependent object that a plain
--   (non-CASCADE) DROP FUNCTION would need to contend with.
-- - The verified LIVE definition supplied for this phase has no
--   SECURITY DEFINER / SECURITY INVOKER clause (default = INVOKER) and no
--   SET search_path clause -- consistent with every historical committed
--   version, so nothing there needs to be restored.
--
-- GAP CLOSED -- LIVE PRIVILEGES VERIFIED (manually, by the user, against the
-- real Supabase instance, via the read-only pg_proc query this file
-- previously asked for):
--
--   owner:               postgres
--   is_security_definer: false  (SECURITY INVOKER -- matches the verified
--                                live function body, which has no
--                                SECURITY DEFINER clause; do NOT add one)
--   acl:                 {=X/postgres,postgres=X/postgres,anon=X/postgres,
--                          authenticated=X/postgres,service_role=X/postgres}
--
-- Decoded: EXECUTE is live-granted to PUBLIC (the bare "=X" entry), and
-- explicitly to postgres, anon, authenticated, and service_role, all
-- granted by postgres. DROP FUNCTION + CREATE FUNCTION produces a brand-new
-- function object with only the Postgres *default* ACL (EXECUTE to PUBLIC
-- only, nothing explicit for the other four roles) -- so without
-- normalization below, this migration would silently narrow access even
-- though CREATE FUNCTION itself would succeed. The REVOKE-then-GRANT block
-- after CREATE FUNCTION exists specifically to reproduce the verified ACL
-- above exactly, deterministically, rather than relying on whatever the
-- Postgres default happens to be in this environment.
-- ============================================================================

BEGIN;

ALTER TABLE public.disclosure_question
ADD COLUMN IF NOT EXISTS detailed_guidance_text TEXT;

DROP FUNCTION public.get_vsme_questions_for_report_v2(uuid);

CREATE FUNCTION public.get_vsme_questions_for_report_v2(p_report_id uuid)
RETURNS TABLE(
  question_id uuid,
  code text,
  question_text text,
  guidance_text text,
  detailed_guidance_text text,
  example_answer text,
  answer_type text,
  order_index integer,
  section_code text,
  vsme_level text,
  vsme_datapoint_id text,
  datapoint_kind text,
  config_jsonb jsonb,
  value_boolean boolean,
  value_text text,
  value_number numeric,
  value_integer integer,
  value_numeric numeric,
  value_date date,
  value_jsonb jsonb,
  unit text,
  updated_at timestamp with time zone
)
LANGUAGE sql
STABLE
AS $function$
with r as (
  select id, vsme_mode, vsme_pack_codes
  from public.report
  where id = p_report_id
    and framework = 'VSME'
),
core_questions as (
  select q.id
  from public.disclosure_question q
  join public.vsme_datapoint dp
    on dp.id = q.vsme_datapoint_id
  where q.framework = 'VSME'
    and q.section_code like 'B%'
    and (
      dp.kind = 'fact'
      or q.vsme_datapoint_id in (
        'EnergyConsumptionFromElectricity_RenewableEnergyMember',
        'EnergyConsumptionFromElectricity_NonRenewableEnergyMember',
        'EnergyConsumptionFromFuels_RenewableEnergyMember',
        'EnergyConsumptionFromFuels_NonRenewableEnergyMember',
        'EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember',
        'EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember'
      )
    )
),
comprehensive_questions as (
  select q.id
  from public.disclosure_question q
  join public.vsme_datapoint dp
    on dp.id = q.vsme_datapoint_id
  where q.framework = 'VSME'
    and q.section_code like 'C%'
    and dp.kind = 'fact'
),
pack_questions as (
  select q.id
  from public.disclosure_question q
  join public.vsme_datapoint dp
    on dp.id = q.vsme_datapoint_id
  join public.vsme_datapoint_pack vdp
    on vdp.datapoint_id = q.vsme_datapoint_id
  join r on true
  where q.framework = 'VSME'
    and r.vsme_mode = 'core_plus'
    and vdp.pack_code = any(r.vsme_pack_codes)
    and dp.kind = 'fact'
),
eligible_questions as (
  select id from core_questions
  union
  select id from pack_questions
  union
  select cq.id
  from comprehensive_questions cq
  join r on true
  where r.vsme_mode = 'comprehensive'
)
select
  q.id as question_id,
  q.code,
  q.question_text,
  q.guidance_text,
  q.detailed_guidance_text,
  q.example_answer,
  q.answer_type,
  q.order_index,
  q.section_code,
  q.vsme_level,
  q.vsme_datapoint_id,
  dp.kind as datapoint_kind,
  q.config_jsonb,
  a.value_boolean,
  a.value_text,
  a.value_number,
  a.value_integer,
  a.value_numeric,
  a.value_date,
  a.value_jsonb,
  coalesce(a.unit, dp.unit, q.unit) as unit,
  a.updated_at
from public.disclosure_question q
join eligible_questions eq
  on eq.id = q.id
left join public.disclosure_answer a
  on a.report_id = p_report_id
 and a.question_id = q.id
left join public.vsme_datapoint dp
  on dp.id = q.vsme_datapoint_id
where q.framework = 'VSME'
order by q.order_index nulls last, q.code;
$function$;

COMMENT ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) IS
  'Preferred render/question-loading RPC for VSME reports. Returns the deterministic in-scope VSME question list for a report (core B%/C% fact datapoints, pack-expanded core_plus datapoints, comprehensive C% fact datapoints, plus six named renewable/non-renewable Energy member exceptions), joined to any existing disclosure_answer row and resolved unit. Includes guidance_text (Layer 1, inline) and detailed_guidance_text (Layer 2, RightContextPanel only, added Phase 5E.1) as separate, independent fields -- neither is a fallback for the other.';

-- Ownership: CREATE FUNCTION assigns ownership to the role executing this
-- statement, which is the live owner (postgres) when run through the normal
-- Supabase SQL Editor context. This ALTER is a deterministic no-op in that
-- case, and an explicit safety net if this file is ever run through a
-- different execution context where that would not otherwise hold.
ALTER FUNCTION public.get_vsme_questions_for_report_v2(uuid) OWNER TO postgres;

-- Explicit privilege normalization: DROP + CREATE produces a brand-new
-- function object with only the Postgres default ACL (EXECUTE to PUBLIC,
-- nothing explicit for anon/authenticated/service_role). REVOKE-then-GRANT
-- here reproduces the verified LIVE ACL exactly and deterministically,
-- rather than relying on this environment's current defaults:
--   {=X/postgres,postgres=X/postgres,anon=X/postgres,
--    authenticated=X/postgres,service_role=X/postgres}
REVOKE ALL ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) FROM authenticated;
REVOKE ALL ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) FROM service_role;

GRANT EXECUTE ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) TO postgres;
GRANT EXECUTE ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_vsme_questions_for_report_v2(uuid) TO service_role;

COMMIT;

-- ============================================================================
-- POST-MIGRATION VERIFICATION (read-only -- run all five after applying)
-- ============================================================================

-- 1. detailed_guidance_text column exists on disclosure_question
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'disclosure_question'
  AND column_name = 'detailed_guidance_text';

-- 2. the function definition contains detailed_guidance_text
SELECT pg_get_functiondef(p.oid) LIKE '%detailed_guidance_text%' AS has_detailed_guidance_text
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'get_vsme_questions_for_report_v2';

-- 3 + 4 + 5. owner = postgres, prosecdef = false, ACL covers all five roles
SELECT
  p.proname AS function_name,
  pg_get_userbyid(p.proowner) AS owner,            -- expect: postgres
  p.prosecdef AS is_security_definer,              -- expect: false
  p.proacl AS acl                                  -- expect to list PUBLIC
                                                    -- (as "="), postgres,
                                                    -- anon, authenticated,
                                                    -- service_role, each
                                                    -- granted by postgres
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'get_vsme_questions_for_report_v2';
