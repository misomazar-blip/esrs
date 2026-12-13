-- ============================================================================
-- Extend recompute_b3_derived_values with combined Scope 1+2+3 GHG
-- intensity, and correct effective total-state handling for ALL FOUR
-- intensity calculations (the two existing Scope 1+2 intensities and the
-- two new Scope 1+2+3 intensities).
-- ============================================================================
-- BASIS: built from the LIVE function definition, retrieved via
-- pg_get_functiondef and diffed byte-for-byte against the repository's
-- database/add_scope123_totals_to_recompute_b3.sql -- confirmed identical,
-- not assumed.
--
-- CHANGE SUMMARY:
--
--   A. Two new derived targets (approved target #7 and #8):
--        TotalLocationBasedGreenhouseGasEmissionsIntensityValue
--          = TotalGrossLocationBasedGHGEmissions / Turnover
--        TotalMarketBasedGreenhouseGasEmissionsIntensityValue
--          = TotalGrossMarketBasedGHGEmissions / Turnover
--      Resolved via the existing question-lookup pattern (q_int123_loc,
--      q_int123_mkt), same semantics as the existing two intensities:
--      numeric only when the corresponding total is numeric and Turnover
--      is numeric and > 0; missing/N/A/omitted on either dependency =>
--      Missing; never auto-set to N/A or Omitted; stored in value_text
--      (same compatibility reason as the existing two intensities).
--
--   B. Effective total-state correction (applies to all four intensities):
--      Previously, all intensity calculations used the total's freshly
--      source-computed state/value directly (total_loc_state / total_mkt_
--      state, now also total123_loc_state / total123_mkt_state), without
--      checking whether the user had manually marked the corresponding
--      TOTAL target itself as N/A or Omitted. The persist loop already
--      preserves a manually-overridden total (has_user_na_or_omitted),
--      but the pre-existing intensity calculation ignored that override:
--      if a user manually marked a total as Omitted while its own source
--      inputs remained fully numeric, the intensity would still silently
--      compute and persist a numeric value derived from the hidden total
--      -- an indirect disclosure of sensitive data the Omitted flag was
--      meant to prevent (docs/03_rpc_contracts.md, "Omitted Input Rule").
--
--      Fix: four new "effective state" variables (total_loc_effective_
--      state, total_mkt_effective_state, total123_loc_effective_state,
--      total123_mkt_effective_state) are derived from the total's own
--      persisted value_jsonb (na / omitted_sensitive) BEFORE computing any
--      intensity. When no override exists on the total, the effective
--      state is simply the freshly-computed source-derived state --
--      identical to prior behavior. When an override exists, the
--      effective state is 'na' or 'omitted', which blocks the
--      corresponding intensity computation (intensity becomes Missing,
--      and is never auto-set to N/A/Omitted, consistent with the existing
--      intensity contract).
--
--      This is a narrowly-scoped correction: it only changes behavior in
--      the specific case where a user has manually overridden one of the
--      four totals while its sources remain numeric. It does not change
--      additive-total computation itself (total_loc_val / total_mkt_val /
--      total123_loc_val / total123_mkt_val are computed exactly as
--      before), and does not change the already-correct behavior for
--      Missing/N/A/Omitted *source* inputs (scope1_state / scope2_*_state
--      / scope3_state / turnover_state -- untouched).
--
-- Not touched:
--   - Function signature (p_report_id UUID) and return shape
--     (updated_targets, preserved_targets) - unchanged.
--   - SECURITY INVOKER behavior (no SECURITY clause; Postgres default),
--     volatility, search_path - unchanged.
--   - Additive total computation (total_loc_val/total_mkt_val/
--     total123_loc_val/total123_mkt_val) - unchanged.
--   - The generic persist loop's logic and User Intent Preservation
--     (has_user_na_or_omitted) guard - reused as-is; only 2 more VALUES
--     rows are added to it for the two new intensity targets.
--   - Completion logic (get_vsme_ctas_for_report_v2) - not in this
--     function; the two new intensity datapoints remain excluded from CTA
--     completion (database/fix_b3_scope3_completion.sql,
--     b3_unsupported_total_ghg_intensity_exclusions) until their
--     functional implementation, including this phase, is reviewed and
--     the exclusion is separately lifted.
--   - value_number - never written by this function; a pre-existing stale
--     legacy value in that column (unrelated to this RPC) is a separate,
--     out-of-scope risk (see the final report's storage-contract section).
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
  q_int123_loc UUID;
  q_int123_mkt UUID;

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

  -- Existing persisted override state of the four total targets, read
  -- before any intensity is computed (see Change Summary B above).
  a_total_loc_existing_json JSONB;
  a_total_mkt_existing_json JSONB;
  a_total123_loc_existing_json JSONB;
  a_total123_mkt_existing_json JSONB;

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

  -- Effective total states (freshly-computed state, overridden by a
  -- manually-set na/omitted_sensitive flag on the total's own persisted
  -- answer row, when present). Used only to gate intensity computation.
  total_loc_effective_state TEXT;
  total_mkt_effective_state TEXT;
  total123_loc_effective_state TEXT;
  total123_mkt_effective_state TEXT;

  int_loc_state TEXT;
  int_mkt_state TEXT;
  int_loc_val NUMERIC;
  int_mkt_val NUMERIC;

  int123_loc_state TEXT;
  int123_mkt_state TEXT;
  int123_loc_val NUMERIC;
  int123_mkt_val NUMERIC;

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

  SELECT q.id INTO q_int123_loc
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TOTALLOCATIONBASEDGREENHOUSEGASEMISSIONSINTENSITYVALUE'
  ORDER BY CASE WHEN UPPER(COALESCE(q.section_code, '')) = 'B3' THEN 0 ELSE 1 END,
           q.order_index NULLS LAST,
           q.id
  LIMIT 1;

  SELECT q.id INTO q_int123_mkt
  FROM public.disclosure_question q
  WHERE COALESCE(q.framework, 'VSME') = 'VSME'
    AND UPPER(COALESCE(q.vsme_datapoint_id, '')) = 'TOTALMARKETBASEDGREENHOUSEGASEMISSIONSINTENSITYVALUE'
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

  -- Load existing persisted override state (na / omitted_sensitive only)
  -- of the four total targets. Read before any intensity is computed, so
  -- a manual override on a total can gate the corresponding intensity.
  IF q_total_loc IS NOT NULL THEN
    SELECT COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_total_loc_existing_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_total_loc
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_total_mkt IS NOT NULL THEN
    SELECT COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_total_mkt_existing_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_total_mkt
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_total123_location IS NOT NULL THEN
    SELECT COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_total123_loc_existing_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_total123_location
      AND da.repeatable_instance_id IS NULL
    ORDER BY da.updated_at DESC
    LIMIT 1;
  END IF;

  IF q_total123_market IS NOT NULL THEN
    SELECT COALESCE(da.value_jsonb, '{}'::jsonb)
      INTO a_total123_mkt_existing_json
    FROM public.disclosure_answer da
    WHERE da.report_id = p_report_id
      AND da.question_id = q_total123_market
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

  -- Derived totals: combined Scope 1+2+3, location branch
  total123_loc_val := NULL;
  IF scope1_state = 'numeric' AND scope2_loc_state = 'numeric' AND scope3_state = 'numeric' THEN
    total123_loc_state := 'numeric';
    total123_loc_val := a_scope1_num + a_scope2_loc_num + a_scope3_num;
  ELSE
    total123_loc_state := 'missing';
  END IF;

  -- Derived totals: combined Scope 1+2+3, market branch
  total123_mkt_val := NULL;
  IF scope1_state = 'numeric' AND scope2_mkt_state = 'numeric' AND scope3_state = 'numeric' THEN
    total123_mkt_state := 'numeric';
    total123_mkt_val := a_scope1_num + a_scope2_mkt_num + a_scope3_num;
  ELSE
    total123_mkt_state := 'missing';
  END IF;

  -- Effective total states: respect a manually overridden na/omitted_
  -- sensitive flag on the total's own persisted answer row (see Change
  -- Summary B). When no override exists, this is identical to the
  -- freshly-computed source-derived state above.
  total_loc_effective_state := CASE
    WHEN COALESCE((a_total_loc_existing_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_total_loc_existing_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    ELSE total_loc_state
  END;

  total_mkt_effective_state := CASE
    WHEN COALESCE((a_total_mkt_existing_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_total_mkt_existing_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    ELSE total_mkt_state
  END;

  total123_loc_effective_state := CASE
    WHEN COALESCE((a_total123_loc_existing_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_total123_loc_existing_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    ELSE total123_loc_state
  END;

  total123_mkt_effective_state := CASE
    WHEN COALESCE((a_total123_mkt_existing_json->>'omitted_sensitive')::BOOLEAN, FALSE) THEN 'omitted'
    WHEN COALESCE((a_total123_mkt_existing_json->>'na')::BOOLEAN, FALSE) THEN 'na'
    ELSE total123_mkt_state
  END;

  -- Derived intensities (never auto-NA / never auto-omitted). Gated on
  -- the corresponding total's EFFECTIVE state (override-aware), not its
  -- raw source-derived state.
  int_loc_val := NULL;
  IF total_loc_effective_state = 'numeric' AND turnover_state = 'numeric' THEN
    int_loc_state := 'numeric';
    int_loc_val := total_loc_val / a_turnover_num;
  ELSE
    int_loc_state := 'missing';
  END IF;

  int_mkt_val := NULL;
  IF total_mkt_effective_state = 'numeric' AND turnover_state = 'numeric' THEN
    int_mkt_state := 'numeric';
    int_mkt_val := total_mkt_val / a_turnover_num;
  ELSE
    int_mkt_state := 'missing';
  END IF;

  int123_loc_val := NULL;
  IF total123_loc_effective_state = 'numeric' AND turnover_state = 'numeric' THEN
    int123_loc_state := 'numeric';
    int123_loc_val := total123_loc_val / a_turnover_num;
  ELSE
    int123_loc_state := 'missing';
  END IF;

  int123_mkt_val := NULL;
  IF total123_mkt_effective_state = 'numeric' AND turnover_state = 'numeric' THEN
    int123_mkt_state := 'numeric';
    int123_mkt_val := total123_mkt_val / a_turnover_num;
  ELSE
    int123_mkt_state := 'missing';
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
        (q_int_mkt, int_mkt_state, int_mkt_val, CASE WHEN int_mkt_state = 'numeric' THEN int_mkt_val::TEXT ELSE NULL END),
        (q_int123_loc, int123_loc_state, int123_loc_val, CASE WHEN int123_loc_state = 'numeric' THEN int123_loc_val::TEXT ELSE NULL END),
        (q_int123_mkt, int123_mkt_state, int123_mkt_val, CASE WHEN int123_mkt_state = 'numeric' THEN int123_mkt_val::TEXT ELSE NULL END)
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
-- Verification (run manually after applying -- see each step's own label)
-- ============================================================================
-- 1) READ-ONLY. Confirm the function still has the same signature and
--    return shape:
-- SELECT pg_get_functiondef('public.recompute_b3_derived_values(uuid)'::regprocedure);
--
-- 2) WRITES TO disclosure_answer. This explicitly invokes the RPC, which
--    performs UPDATE/INSERT on disclosure_answer for the 8 derived
--    targets on the given report. Do not run this against a report
--    casually -- only execute it intentionally, against an appropriate
--    test report:
--    (valid baseline: Scope1=45, Scope2 location=120, Scope2 market=150000,
--    Scope3=15, Turnover=1500):
-- SELECT * FROM recompute_b3_derived_values('a3682b45-b817-48eb-bd5d-3f6c7d6a61a3'::uuid);
--
-- 3) READ-ONLY. Inspect the written totals and intensities directly:
-- SELECT dq.vsme_datapoint_id, da.value_numeric, da.value_text, da.value_jsonb
-- FROM disclosure_answer da
-- JOIN disclosure_question dq ON dq.id = da.question_id
-- WHERE da.report_id = 'a3682b45-b817-48eb-bd5d-3f6c7d6a61a3'::uuid
--   AND dq.vsme_datapoint_id IN (
--     'TotalGrossLocationBasedScope1AndScope2GHGEmissions',
--     'TotalGrossMarketBasedScope1AndScope2GHGEmissions',
--     'TotalGrossLocationBasedGHGEmissions',
--     'TotalGrossMarketBasedGHGEmissions',
--     'Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased',
--     'Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased',
--     'TotalLocationBasedGreenhouseGasEmissionsIntensityValue',
--     'TotalMarketBasedGreenhouseGasEmissionsIntensityValue'
--   );
-- Expected for this baseline (all effective states Numeric, no overrides):
--   TotalGrossLocationBasedScope1AndScope2GHGEmissions        value_numeric = 165
--   TotalGrossMarketBasedScope1AndScope2GHGEmissions          value_numeric = 150045
--   TotalGrossLocationBasedGHGEmissions                       value_numeric = 180
--   TotalGrossMarketBasedGHGEmissions                         value_numeric = 150060
--   Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased   value_text = 0.11
--   Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased    value_text = 100.03
--   TotalLocationBasedGreenhouseGasEmissionsIntensityValue             value_text = 0.12
--   TotalMarketBasedGreenhouseGasEmissionsIntensityValue               value_text = 100.04
