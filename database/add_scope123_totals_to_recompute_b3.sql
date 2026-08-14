-- ============================================================================
-- Extend recompute_b3_derived_values with combined Scope 1+2+3 totals.
-- ============================================================================
-- Based on the LIVE function definition (confirmed via pg_get_functiondef,
-- not the git migration file - the two are functionally identical for this
-- RPC, unlike get_vsme_questions_for_report_v2 which diverged materially).
--
-- Adds two new derived targets, computed with the exact same semantics as
-- the existing Scope 1+2 totals in this function:
--   - numeric only when every required source is numeric
--   - zero is a valid numeric value (no special-casing, same as Scope 1/2)
--   - missing / N/A / omitted on any required source => target is 'missing'
--   - an existing user N/A or Omitted state on the derived target itself is
--     preserved untouched (reuses the same has_user_na_or_omitted guard)
--   - result is written to value_numeric (target_text stays NULL, same as
--     the existing totals - only the intensity targets use target_text)
--
--   TotalGrossLocationBasedGHGEmissions = Scope1 + Scope2(location) + Scope3
--   TotalGrossMarketBasedGHGEmissions   = Scope1 + Scope2(market)   + Scope3
--
-- Not touched:
--   - Function signature (p_report_id UUID) and return shape
--     (updated_targets, preserved_targets) - unchanged.
--   - Existing Scope 1+2 totals (total_loc/total_mkt) - untouched.
--   - Existing intensity computation (int_loc/int_mkt) - untouched.
--   - The generic persist loop's logic - reused as-is, only 2 more VALUES
--     rows are added to it.
--   - Completion logic (get_vsme_ctas_for_report_v2) - not in this function.
--   - answer_state_policy - not read or written by this function.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.recompute_b3_derived_values(p_report_id uuid)
 RETURNS TABLE(updated_targets integer, preserved_targets integer)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  -- Question ids
  q_scope1 UUID;
  q_scope2_loc UUID;
  q_scope2_mkt UUID;
  q_scope3 UUID;
  q_turnover UUID;
  q_total_loc UUID;
  q_total_mkt UUID;
  q_total123_location UUID;
  q_total123_market UUID;
  q_int_loc UUID;
  q_int_mkt UUID;

  -- Source answer snapshots
  a_scope1_num NUMERIC;
  a_scope1_json JSONB;
  a_scope2_loc_num NUMERIC;
  a_scope2_loc_json JSONB;
  a_scope2_mkt_num NUMERIC;
  a_scope2_mkt_json JSONB;
  a_scope3_num NUMERIC;
  a_scope3_json JSONB;
  a_turnover_num NUMERIC;
  a_turnover_json JSONB;

  -- Derived branch states
  scope1_state TEXT;
  scope2_loc_state TEXT;
  scope2_mkt_state TEXT;
  scope3_state TEXT;
  turnover_state TEXT;

  total_loc_state TEXT;
  total_mkt_state TEXT;
  total_loc_val NUMERIC;
  total_mkt_val NUMERIC;

  total123_loc_state TEXT;
  total123_mkt_state TEXT;
  total123_loc_val NUMERIC;
  total123_mkt_val NUMERIC;

  int_loc_state TEXT;
  int_mkt_state TEXT;
  int_loc_val NUMERIC;
  int_mkt_val NUMERIC;

  -- Target update vars
  target_qid UUID;
  target_state TEXT;
  target_num NUMERIC;
  target_text TEXT;

  existing_json JSONB;
  merged_json JSONB;
  has_user_na_or_omitted BOOLEAN;
  existing_row_id UUID;

  v_updated_targets INTEGER := 0;
  v_preserved_targets INTEGER := 0;
BEGIN
  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'p_report_id is required';
  END IF;

  -- Resolve question ids by datapoint id (prefer expected sections)
  SELECT q.id INTO q_scope1
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'GROSSSCOPE1GREENHOUSEGASEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_scope2_loc
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'GROSSLOCATIONBASEDSCOPE2GREENHOUSEGASEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_scope2_mkt
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'GROSSMARKETBASEDSCOPE2GREENHOUSEGASEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_scope3
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'GROSSSCOPE3GREENHOUSEGASEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_turnover
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TURNOVER'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B1' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_total_loc
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TOTALGROSSLOCATIONBASEDSCOPE1ANDSCOPE2GHGEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_total_mkt
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TOTALGROSSMARKETBASEDSCOPE1ANDSCOPE2GHGEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_total123_location
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TOTALGROSSLOCATIONBASEDGHGEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_total123_market
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TOTALGROSSMARKETBASEDGHGEMISSIONS'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_int_loc
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUELOCATIONBASED'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_int_mkt
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUEMARKETBASED'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  -- Load latest persisted source answers
  IF q_scope1 IS NOT NULL THEN
    SELECT da.value_numeric, COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_scope1_num, a_scope1_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_scope1
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_scope2_loc IS NOT NULL THEN
    SELECT da.value_numeric, COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_scope2_loc_num, a_scope2_loc_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_scope2_loc
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_scope2_mkt IS NOT NULL THEN
    SELECT da.value_numeric, COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_scope2_mkt_num, a_scope2_mkt_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_scope2_mkt
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_scope3 IS NOT NULL THEN
    SELECT da.value_numeric, COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_scope3_num, a_scope3_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_scope3
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_turnover IS NOT NULL THEN
    SELECT da.value_numeric, COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_turnover_num, a_turnover_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_turnover
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  -- Effective input states
  scope1_state := CASE
    WHEN COALESCE((a_scope1_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_scope1_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    WHEN a_scope1_num IS NOT NULL THEN 'numeric'
    ELSE 'missing'
  END;

  scope2_loc_state := CASE
    WHEN COALESCE((a_scope2_loc_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_scope2_loc_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    WHEN a_scope2_loc_num IS NOT NULL THEN 'numeric'
    ELSE 'missing'
  END;

  scope2_mkt_state := CASE
    WHEN COALESCE((a_scope2_mkt_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_scope2_mkt_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    WHEN a_scope2_mkt_num IS NOT NULL THEN 'numeric'
    ELSE 'missing'
  END;

  scope3_state := CASE
    WHEN COALESCE((a_scope3_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_scope3_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    WHEN a_scope3_num IS NOT NULL THEN 'numeric'
    ELSE 'missing'
  END;

  turnover_state := CASE
    WHEN COALESCE((a_turnover_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_turnover_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    WHEN a_turnover_num IS NOT NULL AND a_turnover_num > 0 THEN 'numeric'
    ELSE 'missing'
  END;

  -- Derived totals: location branch (Scope 1 + Scope 2 only - unchanged)
  total_loc_val := NULL;
  IF scope1_state = 'numeric' AND scope2_loc_state = 'numeric' THEN
    total_loc_state := 'numeric';
    total_loc_val := a_scope1_num + a_scope2_loc_num;
  ELSE
    total_loc_state := 'missing';
  END IF;

  -- Derived totals: market branch (Scope 1 + Scope 2 only - unchanged)
  total_mkt_val := NULL;
  IF scope1_state = 'numeric' AND scope2_mkt_state = 'numeric' THEN
    total_mkt_state := 'numeric';
    total_mkt_val := a_scope1_num + a_scope2_mkt_num;
  ELSE
    total_mkt_state := 'missing';
  END IF;

  -- Derived totals: combined Scope 1+2+3, location branch (new)
  total123_loc_val := NULL;
  IF scope1_state = 'numeric' AND scope2_loc_state = 'numeric' AND scope3_state = 'numeric' THEN
    total123_loc_state := 'numeric';
    total123_loc_val := a_scope1_num + a_scope2_loc_num + a_scope3_num;
  ELSE
    total123_loc_state := 'missing';
  END IF;

  -- Derived totals: combined Scope 1+2+3, market branch (new)
  total123_mkt_val := NULL;
  IF scope1_state = 'numeric' AND scope2_mkt_state = 'numeric' AND scope3_state = 'numeric' THEN
    total123_mkt_state := 'numeric';
    total123_mkt_val := a_scope1_num + a_scope2_mkt_num + a_scope3_num;
  ELSE
    total123_mkt_state := 'missing';
  END IF;

  -- Derived intensities (never auto-NA / never auto-omitted) - unchanged,
  -- still based on the Scope 1+2 totals only.
  int_loc_val := NULL;
  IF total_loc_state = 'numeric' AND turnover_state = 'numeric' THEN
    int_loc_state := 'numeric';
    int_loc_val := total_loc_val / a_turnover_num;
  ELSE
    int_loc_state := 'missing';
  END IF;

  int_mkt_val := NULL;
  IF total_mkt_state = 'numeric' AND turnover_state = 'numeric' THEN
    int_mkt_state := 'numeric';
    int_mkt_val := total_mkt_val / a_turnover_num;
  ELSE
    int_mkt_state := 'missing';
  END IF;

  -- Persist helper loop implemented inline for each target
  FOR target_qid, target_state, target_num, target_text IN
    SELECT
      v.target_qid,
      v.target_state,
      v.target_num,
      v.target_text
    FROM (
      VALUES
        (q_total_loc, total_loc_state, total_loc_val, NULL::TEXT),
        (q_total_mkt, total_mkt_state, total_mkt_val, NULL::TEXT),
        (q_total123_location, total123_loc_state, total123_loc_val, NULL::TEXT),
        (q_total123_market, total123_mkt_state, total123_mkt_val, NULL::TEXT),
        (q_int_loc, int_loc_state, int_loc_val, CASE WHEN int_loc_state = 'numeric' THEN int_loc_val::TEXT ELSE NULL END),
        (q_int_mkt, int_mkt_state, int_mkt_val, CASE WHEN int_mkt_state = 'numeric' THEN int_mkt_val::TEXT ELSE NULL END)
    ) AS v(target_qid, target_state, target_num, target_text)
  LOOP
    IF target_qid IS NULL THEN
      CONTINUE;
    END IF;

    SELECT da.id, COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO existing_row_id, existing_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = target_qid
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;

    has_user_na_or_omitted := COALESCE((existing_json->>'na')::BOOLEAN, FALSE)
                              OR COALESCE((existing_json->>'omitted_sensitive')::BOOLEAN, FALSE);

    IF has_user_na_or_omitted THEN
      v_preserved_targets := v_preserved_targets + 1;
      CONTINUE;
    END IF;

    IF target_state = 'na' THEN
      merged_json := (COALESCE(existing_json, '{}'::jsonb) - 'omitted_sensitive')
                     || jsonb_build_object('na', true, 'source', 'system');

      UPDATE public.disclosure_answer da
      SET value_text = NULL,
          value_numeric = NULL,
          value_integer = NULL,
          value_date = NULL,
          value_boolean = NULL,
          value_jsonb = merged_json,
          updated_at = NOW()
      WHERE da.report_id = p_report_id
        AND da.question_id = target_qid
        AND da.repeatable_instance_id IS NULL
      RETURNING da.id INTO existing_row_id;

      IF NOT FOUND THEN
        BEGIN
          INSERT INTO public.disclosure_answer (
            report_id,
            question_id,
            repeatable_instance_id,
            value_text,
            value_numeric,
            value_integer,
            value_date,
            value_boolean,
            value_jsonb
          ) VALUES (
            p_report_id,
            target_qid,
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            NULL,
            merged_json
          )
          RETURNING id INTO existing_row_id;
        EXCEPTION WHEN unique_violation THEN
          UPDATE public.disclosure_answer da
          SET value_text = NULL,
              value_numeric = NULL,
              value_integer = NULL,
              value_date = NULL,
              value_boolean = NULL,
              value_jsonb = merged_json,
              updated_at = NOW()
          WHERE da.report_id = p_report_id
            AND da.question_id = target_qid
            AND da.repeatable_instance_id IS NULL
          RETURNING da.id INTO existing_row_id;
        END;
      END IF;

      v_updated_targets := v_updated_targets + 1;
      CONTINUE;
    END IF;

    -- numeric or missing
    merged_json := COALESCE(existing_json, '{}'::jsonb) || jsonb_build_object('source', 'system');

    UPDATE public.disclosure_answer da
    SET value_text = CASE WHEN target_state = 'numeric' AND target_text IS NOT NULL THEN target_text ELSE NULL END,
        value_numeric = CASE
          WHEN target_state = 'numeric' AND target_text IS NULL THEN target_num
          ELSE NULL
        END,
        value_integer = NULL,
        value_date = NULL,
        value_boolean = NULL,
        value_jsonb = merged_json,
        updated_at = NOW()
    WHERE da.report_id = p_report_id
      AND da.question_id = target_qid
      AND da.repeatable_instance_id IS NULL
    RETURNING da.id INTO existing_row_id;

    IF NOT FOUND THEN
      BEGIN
        INSERT INTO public.disclosure_answer (
          report_id,
          question_id,
          repeatable_instance_id,
          value_text,
          value_numeric,
          value_integer,
          value_date,
          value_boolean,
          value_jsonb
        ) VALUES (
          p_report_id,
          target_qid,
          NULL,
          CASE WHEN target_state = 'numeric' AND target_text IS NOT NULL THEN target_text ELSE NULL END,
          CASE
            WHEN target_state = 'numeric' AND target_text IS NULL THEN target_num
            ELSE NULL
          END,
          NULL,
          NULL,
          NULL,
          merged_json
        )
        RETURNING id INTO existing_row_id;
      EXCEPTION WHEN unique_violation THEN
        UPDATE public.disclosure_answer da
        SET value_text = CASE WHEN target_state = 'numeric' AND target_text IS NOT NULL THEN target_text ELSE NULL END,
            value_numeric = CASE
              WHEN target_state = 'numeric' AND target_text IS NULL THEN target_num
              ELSE NULL
            END,
            value_integer = NULL,
            value_date = NULL,
            value_boolean = NULL,
            value_jsonb = merged_json,
            updated_at = NOW()
        WHERE da.report_id = p_report_id
          AND da.question_id = target_qid
          AND da.repeatable_instance_id IS NULL
        RETURNING da.id INTO existing_row_id;
      END;
    END IF;

    v_updated_targets := v_updated_targets + 1;
  END LOOP;

  updated_targets := v_updated_targets;
  preserved_targets := v_preserved_targets;
  RETURN NEXT;
END;
$function$
;

-- ============================================================================
-- Verification (read-only; run manually after applying)
-- ============================================================================
-- 1) Confirm the function still has the same signature and return shape:
-- SELECT pg_get_functiondef('public.recompute_b3_derived_values(uuid)'::regprocedure);
--
-- 2) Functional check against a real report_id that has Scope 1, Scope 2
--    (location and/or market), and Scope 3 answers saved:
-- SELECT * FROM recompute_b3_derived_values('<report_id>'::uuid);
--
-- 3) Inspect the written totals directly:
-- SELECT dq.vsme_datapoint_id, da.value_numeric, da.value_jsonb
-- FROM disclosure_answer da
-- JOIN disclosure_question dq ON dq.id = da.question_id
-- WHERE da.report_id = '<report_id>'::uuid
--   AND dq.vsme_datapoint_id IN (
--     'TotalGrossLocationBasedGHGEmissions',
--     'TotalGrossMarketBasedGHGEmissions'
--   );
-- Expect value_numeric = Scope1 + Scope2(loc/mkt) + Scope3 when all three
-- are numeric (including zero), NULL with value_jsonb.na/omitted_sensitive
-- unchanged otherwise.
