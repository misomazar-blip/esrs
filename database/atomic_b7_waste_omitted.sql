-- atomic_b7_waste_omitted.sql  (W2.1)
--
-- B7 Waste Generated: server-side derived confidentiality and atomic row
-- Omit / unomit persistence.
-- NOT YET APPROVED FOR EXECUTION. Run the rollback-only dry-run
-- (atomic_b7_waste_omitted_dryrun.sql) first.
--
-- BASIS (verified against GitHub and the live database; LF-normalized body md5):
--   recalculate_b7_waste_totals       c6633364a64566cea6cba111324d0e8e (CRLF 07dd90000a32d44cecc1f8388a24b52f)
--   save_b7_waste_generated_table_na  0e90d2c708880a8f2ceb9de65fea84de (CRLF 7cc78279d7d0402cfc1fb60c333d84c3)
--   create_b7_waste_row               c8b6315d11e01e3a93c2c0d64ff447d6 (CRLF e2370bbbeb88eb7aea9034b848ccb9c5)
--   delete_b7_waste_row               ff26c67f3a13d0fc8c274757d827243c (CRLF 9f1a778dd2196510a34d5faad0bd3747)
--   update_b7_waste_row_context       f2f413e798154b4b8fb99a8899c24cbe (CRLF 4965e46c1ded6119e57206fdfb88f14b)
--   save_b7_waste_diverted_answer     74eff4579e57c46292684f9f25f02fb0 (CRLF b5e4783083636fab51e8d669b1d384cf)
--   save_b7_waste_disposal_answer     d90229435b8849eabeac4a4b8f33fe4a (CRLF 5249c7687c81f6345ce108022b713854)
-- = database/add_b7_recalculate_waste_totals.sql, save_b7_waste_generated_table_na.sql
--   and add_b7_repeatable_waste_row_context.sql (unchanged).
--
-- CHANGES (only these three functions):
--   A. recalculate_b7_waste_totals(uuid) -- same signature and six-key return.
--      * Authorization (SECURITY INVOKER, no bypass): auth.uid() set, caller a
--        member of the report's company, and owner/admin OR editor with an
--        explicit company_member_topic_access row (can_view AND can_edit) for
--        every Waste catalogue topic. access_type alone grants nothing.
--        Missing identity / unknown report / foreign company: one 42501.
--      * Submitted reports are refused (existing report-status contract).
--      * Complete ten-question catalogue (exactly one question per datapoint,
--        all B7 / VSME / with a topic) or the call fails.
--      * Unchanged non-Omitted mathematics (hazard classification by row
--        label, kg -> t, separate Mass / Volume branches, zero vs NULL rules,
--        raw N/A excluded).
--      * Omitted rule, per branch: any persisted Omitted raw input (boolean
--        true or legacy string "true", metadata-only answers included) puts
--        omitted_sensitive = true on all three derived totals of its branch.
--        Known Omitted values (zero included) are aggregated; one Omitted raw
--        input without a numeric value makes all three totals of its branch
--        NULL. The sibling branch is independent. Without Omitted inputs the
--        flags are removed.
--      * Confirmed table N/A (all six derived totals N/A): nothing is written,
--        the persisted values are returned. Partial derived N/A, malformed
--        answer-state flags and raw N/A + Omitted conflicts fail closed.
--      * One statement reads raw and derived state and writes all six totals
--        (values and flags) from the same snapshot.
--   B. save_b7_waste_row_omitted(uuid, uuid, text, boolean) -- NEW.
--      Validates parameters, report access (as A), report status, row
--      identity, unit (kg / t -> Mass, m3 -> Volume), catalogue, answer-state
--      policy (Omit only) and table N/A before any write; then changes both
--      raw answers of the branch and runs A once, in the same transaction.
--      Errors propagate (no exception handler): all or nothing.
--   C. save_b7_waste_generated_table_na(uuid, boolean) -- only the common lock
--      line is added; behaviour, signature, comment and ACL unchanged.
--   Common lock: pg_advisory_xact_lock(720007, <first 32 bits of md5(report id)>)
--   in A, B and C before their Waste state reads / writes. Re-entrant within a
--   transaction (B -> A, C -> A), released at COMMIT / ROLLBACK, per report.
--   The quantity saves, row deletion and Waste Type updates do not take it.
--
-- PRIVILEGES: A and B -- EXECUTE revoked from PUBLIC and anon; authenticated,
-- service_role and postgres keep it (aligned with C). C and the other five
-- Waste RPCs: unchanged (verified).
--
-- New body md5 (LF): A 6b79fa197ede2ce6155f9132b8ac8406 / B e3f1764fa76d02244597c7a4d66aacb5 / C 5b318e7d584b62b1e839cb22c01938b5
--
-- SAFETY: one transaction; fail-fast preconditions (exact baseline bodies,
-- signatures, security, owner, config, single overloads, grants, absent new
-- RPC, catalogue, unique indexes, RLS); postconditions re-verify all three
-- functions, privileges and the five untouched Waste RPCs before COMMIT. No
-- data is modified and no recompute is run. Not re-runnable after success
-- (the baseline precondition then fails, changing nothing).
--
-- RECOVERY: never add SECURITY DEFINER or broaden EXECUTE. Fix forward with a
-- new guarded migration. To fail closed in the meantime, revoke EXECUTE on
-- save_b7_waste_row_omitted from authenticated (the W1 client does not use it).

BEGIN;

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

COMMIT;
