    -- ============================================================================
    -- AUDIT, CLEANUP, PATCH, AND VERIFICATION SQL FOR CTA ACTIVATION FILTER
    -- ============================================================================
    -- This file contains all concrete SQL deliverables for implementing
    -- CTA exclusion of inactive child fact datapoints.
    -- Execute in order: AUDIT → DRY-RUN → PATCH → INDEX → VERIFY

    -- ============================================================================
    -- SECTION 1: AUDIT SQL
    -- ============================================================================
    -- Lists all conditional_child rules and identifies missing rule rows for
    -- known UI-controlled child questions.

    -- 1A) List all conditional_child rules currently in DB
    SELECT
    ir.id,
    ir.child_question_id,
    ir.parent_question_id,
    dq_child.code AS child_code,
    dq_parent.code AS parent_code,
    ir.config_jsonb->>'show_when_parent_value' AS trigger_value,
    ir.rule_type,
    ir.interaction_type
    FROM question_interaction_rule ir
    LEFT JOIN disclosure_question dq_child
    ON dq_child.id = ir.child_question_id
    LEFT JOIN disclosure_question dq_parent
    ON dq_parent.id = ir.parent_question_id
    WHERE LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
    ORDER BY dq_parent.code, dq_child.code;

    -- 1B) Check for missing rules: the two hardcoded prev-period children
    -- These are gated in UI code but should have DB rule rows
    WITH known_children AS (
    SELECT 'LISTOFDISCLOSURESFORWHICHNOCHANGESAREREPORTEDCOMPAREDTOTHEPREVIOUSPERIODREPORTING' AS code, 'prev-period child 1' AS desc
    UNION ALL
    SELECT 'LINKTOPREVIOUSREPORTCONTAININGDISCLOSURESTHATREMAINUNCHANGED', 'prev-period child 2'
    ),
    prev_parent AS (
    SELECT id, code FROM disclosure_question
    WHERE code = 'REPORTCONTAINSDISCLOSURESFROMTHEPREVIOUSREPORTINGPERIODTHATREMAINUNCHANGED'
        AND framework = 'VSME'
    )
    SELECT
    kc.code AS child_code,
    kc.desc,
    dq.id AS child_question_id,
    pp.id AS parent_question_id,
    pp.code AS parent_code,
    CASE WHEN ir.id IS NULL THEN '❌ MISSING RULE' ELSE '✓ has rule' END AS rule_status,
    ir.id AS rule_id
    FROM known_children kc
    LEFT JOIN disclosure_question dq
    ON dq.code = kc.code
    AND dq.framework = 'VSME'
    LEFT JOIN prev_parent pp
    ON pp.id IS NOT NULL
    LEFT JOIN question_interaction_rule ir
    ON ir.child_question_id = dq.id
    AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
    AND ir.parent_question_id = pp.id
    WHERE dq.id IS NOT NULL;

    -- ============================================================================
    -- SECTION 2: DRY-RUN CLEANUP SQL
    -- ============================================================================
    -- List (do NOT update yet) candidate stale legacy child rows with na=true
    -- and all typed values null, scoped only to child questions governed by
    -- conditional_child rules.

    -- 2A) Preview all stale rows
    SELECT
    da.id AS answer_id,
    da.report_id,
    r.company_id,
    dq.code AS question_code,
    dq.question_text,
    dq_parent.code AS parent_code,
    da.value_jsonb,
    da.value_text,
    da.value_numeric,
    da.value_integer,
    da.value_date,
    da.value_boolean,
    da.value_number,
    COUNT(*) OVER (PARTITION BY da.report_id, dq.section_code) AS stale_rows_in_section
    FROM disclosure_answer da
    JOIN report r ON r.id = da.report_id
    JOIN disclosure_question dq ON dq.id = da.question_id
    LEFT JOIN question_interaction_rule ir
    ON ir.child_question_id = dq.id
    AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
    LEFT JOIN disclosure_question dq_parent
    ON dq_parent.id = ir.parent_question_id
    WHERE
    (da.value_jsonb->>'na')::BOOLEAN = TRUE
    AND da.value_text     IS NULL
    AND da.value_numeric  IS NULL
    AND da.value_integer  IS NULL
    AND da.value_date     IS NULL
    AND da.value_boolean  IS NULL
    AND da.value_number   IS NULL
    AND ir.id IS NOT NULL
    ORDER BY da.report_id, dq.section_code, dq.code;

    -- 2B) Count summary of stale rows
    SELECT
    COUNT(*) AS total_stale_rows,
    COUNT(DISTINCT da.report_id) AS num_reports_affected,
    COUNT(DISTINCT dq.section_code) AS num_sections_affected,
    STRING_AGG(DISTINCT dq.section_code, ', ' ORDER BY dq.section_code) AS affected_sections
    FROM disclosure_answer da
    JOIN disclosure_question dq ON dq.id = da.question_id
    JOIN question_interaction_rule ir
    ON ir.child_question_id = dq.id
    AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
    WHERE
    (da.value_jsonb->>'na')::BOOLEAN = TRUE
    AND da.value_text     IS NULL
    AND da.value_numeric  IS NULL
    AND da.value_integer  IS NULL
    AND da.value_date     IS NULL
    AND da.value_boolean  IS NULL
    AND da.value_number   IS NULL;

    -- ============================================================================
    -- SECTION 3: FINAL SQL PATCH FOR get_vsme_ctas_for_report_v2
    -- ============================================================================
    -- Complete RPC function. Drop old version if it exists, then create this.

    DROP FUNCTION IF EXISTS public.get_vsme_ctas_for_report_v2(UUID) CASCADE;

    CREATE FUNCTION public.get_vsme_ctas_for_report_v2(
    p_report_id UUID
    )
    RETURNS TABLE (
    continue_section_code TEXT,
    suggested_section_code TEXT,
    sections JSONB
    )
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public
    AS $$
    DECLARE
    v_result JSONB;
    BEGIN
    WITH report_cfg AS (
        SELECT
        r.id,
        LOWER(COALESCE(r.vsme_mode, 'core')) AS vsme_mode,
        COALESCE(r.vsme_pack_codes, '{}'::TEXT[]) AS vsme_pack_codes
        FROM report r
        WHERE r.id = p_report_id
    ),
    scope_3_temp_exclusions AS (
        SELECT *
        FROM (VALUES
        'GrossScope3GreenhouseGasEmissions'::TEXT,
        'TotalGrossLocationBasedGHGEmissions'::TEXT,
        'TotalGrossMarketBasedGHGEmissions'::TEXT,
        'TotalLocationBasedGreenhouseGasEmissionsIntensityValue'::TEXT,
        'TotalMarketBasedGreenhouseGasEmissionsIntensityValue'::TEXT
        ) AS t(datapoint_id)
    ),
    in_scope_questions AS (
        SELECT
        q.id AS question_id,
        q.section_code,
        q.vsme_datapoint_id,
        dp.kind AS datapoint_kind,
        a.value_text,
        a.value_numeric,
        a.value_integer,
        a.value_date,
        a.value_boolean,
        a.value_number,
        a.value_jsonb,
        a.id AS answer_id
        FROM report_cfg rc
        JOIN disclosure_question q
        ON COALESCE(q.framework, 'VSME') = 'VSME'
        LEFT JOIN vsme_datapoint dp
        ON dp.id = q.vsme_datapoint_id
        LEFT JOIN disclosure_answer a
        ON a.question_id = q.id
        AND a.report_id = rc.id
        AND a.repeatable_instance_id IS NULL
        WHERE
        q.vsme_datapoint_id IS NOT NULL
        AND (
            (rc.vsme_mode = 'core' AND COALESCE(dp.level, 'core') = 'core')
            OR
            (
            rc.vsme_mode = 'core_plus'
            AND (
                COALESCE(dp.level, 'core') = 'core'
                OR EXISTS (
                SELECT 1
                FROM vsme_datapoint_pack vdp
                WHERE vdp.datapoint_id = q.vsme_datapoint_id
                    AND vdp.pack_code = ANY(rc.vsme_pack_codes)
                )
            )
            )
            OR
            (
            rc.vsme_mode = 'comprehensive'
            AND COALESCE(dp.level, 'core') IN ('core', 'comprehensive')
            )
        )
        -- Exclude xbrl_technical datapoints
        AND COALESCE(dp.kind, 'fact') = 'fact'
        -- Exclude temporary Scope 3 datapoints
        AND q.vsme_datapoint_id NOT IN (
            SELECT datapoint_id FROM scope_3_temp_exclusions
        )
        -- ACTIVATION FILTER: Exclude INACTIVE child questions
        -- A child is INACTIVE if a conditional_child rule exists and either:
        --   - the parent has no answer, OR
        --   - the parent's value does not match the trigger value
        AND NOT EXISTS (
            SELECT 1
            FROM question_interaction_rule ir
            LEFT JOIN disclosure_answer pa
            ON pa.question_id = ir.parent_question_id
            AND pa.report_id = rc.id
            AND pa.repeatable_instance_id IS NULL
            WHERE
            ir.child_question_id = q.id
            AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
            AND (
                pa.id IS NULL
                OR COALESCE(pa.value_boolean::TEXT, pa.value_text, '')
                NOT ILIKE COALESCE(ir.config_jsonb->>'show_when_parent_value', '')
            )
        )
    ),
    answer_states AS (
        SELECT
        question_id,
        section_code,
        CASE
            WHEN (value_jsonb->>'omitted_sensitive')::BOOLEAN = TRUE THEN 'omitted'
            WHEN (value_jsonb->>'na')::BOOLEAN = TRUE THEN 'na'
            WHEN value_text IS NOT NULL
            OR value_numeric IS NOT NULL
            OR value_integer IS NOT NULL
            OR value_date IS NOT NULL
            OR value_boolean IS NOT NULL
            OR value_number IS NOT NULL THEN 'answered'
            ELSE 'missing'
        END AS answer_state
        FROM in_scope_questions
    ),
    section_totals AS (
        SELECT
        section_code,
        COUNT(*) AS total,
        COUNT(CASE WHEN answer_state IN ('answered', 'na', 'omitted') THEN 1 END) AS completed,
        COUNT(CASE WHEN answer_state = 'answered' THEN 1 END) AS answered_count,
        COUNT(CASE WHEN answer_state = 'na' THEN 1 END) AS na_count,
        COUNT(CASE WHEN answer_state = 'omitted' THEN 1 END) AS omitted_count,
        COUNT(CASE WHEN answer_state = 'missing' THEN 1 END) AS missing_count,
        NOW() AS last_updated_at
        FROM answer_states
        GROUP BY section_code
    ),
    sections_json AS (
        SELECT
        JSON_AGG(
            JSON_BUILD_OBJECT(
            'section_code', section_code,
            'total', total,
            'completed', completed,
            'answered_count', answered_count,
            'na_count', na_count,
            'omitted_count', omitted_count,
            'missing_count', missing_count,
            'progress_ratio', CASE WHEN total > 0 THEN ROUND((completed::NUMERIC / total), 10) ELSE 1.0 END,
            'last_updated_at', last_updated_at
            ) ORDER BY section_code
        ) AS sections_array
        FROM section_totals
    ),
    continue_suggest AS (
        SELECT
        (
            SELECT section_code
            FROM section_totals
            WHERE missing_count > 0
            ORDER BY section_code
            LIMIT 1
        ) AS continue_section,
        (
            SELECT section_code
            FROM section_totals
            WHERE completed < total
            ORDER BY missing_count DESC, section_code
            LIMIT 1
        ) AS suggested_section
    )
    SELECT
        JSON_BUILD_OBJECT(
        'continue_section_code', COALESCE(cs.continue_section, ''),
        'suggested_section_code', COALESCE(cs.suggested_section, ''),
        'sections', COALESCE(sj.sections_array, '[]'::JSON)
        )
    INTO v_result
    FROM sections_json sj, continue_suggest cs;

    RETURN QUERY SELECT
        (v_result->>'continue_section_code')::TEXT,
        (v_result->>'suggested_section_code')::TEXT,
        (v_result->'sections')::JSONB;

    END;
    $$;

    COMMENT ON FUNCTION public.get_vsme_ctas_for_report_v2(UUID) IS
    'Authoritative CTA completion dataset v2. Excludes: xbrl_technical datapoints, temporary Scope 3 datapoints, INACTIVE child questions gated by parent conditional_child rules.';

    -- ============================================================================
    -- SECTION 4: OPTIONAL INDEX SQL
    -- ============================================================================
    -- Add index to accelerate the activation filter NOT EXISTS subquery.

    CREATE INDEX IF NOT EXISTS idx_question_interaction_rule_child_type
    ON public.question_interaction_rule(child_question_id)
    WHERE LOWER(COALESCE(rule_type, interaction_type, '')) = 'conditional_child';

    -- Verify index was created:
    SELECT
    indexname,
    indexdef
    FROM pg_indexes
    WHERE tablename = 'question_interaction_rule'
    AND indexname = 'idx_question_interaction_rule_child_type';

    -- ============================================================================
    -- SECTION 5: VERIFICATION SQL
    -- ============================================================================
    -- Executable queries to verify CTA behavior before/after activation filter.

    -- 5A) Call the new RPC and inspect the result structure
    SELECT
    continue_section_code,
    suggested_section_code,
    sections,
    jsonb_array_length(sections) AS num_sections
    FROM get_vsme_ctas_for_report_v2(
    -- IMPORTANT: Replace with a real report_id from your test environment
    'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID
    );

    -- 5B) Extract and display section totals from the CTA result
    SELECT
    sections->'section_code' AS section_code,
    sections->'total' AS total,
    sections->'completed' AS completed,
    sections->'answered_count' AS answered_count,
    sections->'na_count' AS na_count,
    sections->'omitted_count' AS omitted_count,
    sections->'missing_count' AS missing_count,
    (sections->>'progress_ratio')::NUMERIC AS progress_ratio
    FROM get_vsme_ctas_for_report_v2('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID),
    LATERAL jsonb_array_elements(sections) AS sections
    ORDER BY sections->>'section_code';

    -- 5C) Verify aggregation consistency (sum of section totals = report totals)
    WITH all_sections AS (
    SELECT
        (sections->>'section_code') AS section_code,
        (sections->>'total')::INT AS section_total,
        (sections->>'completed')::INT AS section_completed,
        (sections->>'missing_count')::INT AS section_missing
    FROM get_vsme_ctas_for_report_v2('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID),
        LATERAL jsonb_array_elements(sections) AS sections
    ),
    aggregates AS (
    SELECT
        SUM(section_total) AS sum_total,
        SUM(section_completed) AS sum_completed,
        SUM(section_missing) AS sum_missing
    FROM all_sections
    )
    SELECT
    sum_total,
    sum_completed,
    sum_missing,
    (sum_total = (sum_completed + sum_missing))::TEXT AS aggregation_valid,
    sum_completed + sum_missing AS computed_total,
    CASE
        WHEN sum_total = (sum_completed + sum_missing) THEN '✓ PASS'
        ELSE '❌ FAIL: total != completed + missing'
    END AS validation_result
    FROM aggregates;

    -- 5D) Inspect one known parent/child pair and confirm activation state
    -- This query shows the parent answer value, trigger condition, and whether
    -- child is ACTIVE or INACTIVE according to the activation filter logic.
    WITH parent_q AS (
    SELECT id, code, question_text
    FROM disclosure_question
    WHERE code = 'REPORTCONTAINSDISCLOSURESFROMTHEPREVIOUSREPORTINGPERIODTHATREMAINUNCHANGED'
        AND framework = 'VSME'
        LIMIT 1
    ),
    child_q AS (
    SELECT id, code, question_text
    FROM disclosure_question
    WHERE code = 'LISTOFDISCLOSURESFORWHICHNOCHANGESAREREPORTEDCOMPAREDTOTHEPREVIOUSPERIODREPORTING'
        AND framework = 'VSME'
        LIMIT 1
    ),
    rule_row AS (
    SELECT
        ir.id,
        ir.child_question_id,
        ir.parent_question_id,
        ir.config_jsonb->>'show_when_parent_value' AS trigger_value
    FROM question_interaction_rule ir
    WHERE LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
        AND ir.child_question_id = (SELECT id FROM child_q)
    LIMIT 1
    ),
    parent_answer AS (
    SELECT
        pa.value_boolean,
        pa.value_text,
        COALESCE(pa.value_boolean::TEXT, pa.value_text) AS resolved_value
    FROM parent_q pq
    LEFT JOIN disclosure_answer pa
        ON pa.question_id = pq.id
        AND pa.report_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID
    ),
    child_answer AS (
    SELECT
        ca.value_text,
        ca.value_jsonb,
        CASE
        WHEN ca.value_jsonb->>'na' = 'true' THEN 'N/A'
        WHEN ca.value_jsonb->>'omitted_sensitive' = 'true' THEN 'Omitted'
        WHEN ca.value_text IS NOT NULL THEN 'Answered'
        ELSE 'Missing'
        END AS state
    FROM child_q cq
    LEFT JOIN disclosure_answer ca
        ON ca.question_id = cq.id
        AND ca.report_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID
    )
    SELECT
    pq.code AS parent_code,
    cq.code AS child_code,
    pa.resolved_value AS parent_value,
    rr.trigger_value AS child_trigger_condition,
    CASE
        WHEN pa.resolved_value ILIKE COALESCE(rr.trigger_value, '') THEN '✓ ACTIVE'
        ELSE '❌ INACTIVE'
    END AS child_activation,
    ca.state AS child_answer_state,
    ca.value_text AS typed_value_in_child
    FROM parent_q pq, child_q cq, parent_answer pa, child_answer ca, rule_row rr
    WHERE rr.id IS NOT NULL;

    -- 5E) Compare question counts before and after filtering
    -- Shows how many questions are excluded by the activation filter per section.
    WITH all_questions AS (
    SELECT
        q.section_code,
        COUNT(*) AS total_child_questions,
        COUNT(CASE
        WHEN EXISTS (
            SELECT 1
            FROM question_interaction_rule ir
            WHERE ir.child_question_id = q.id
            AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
        ) THEN 1
        END) AS has_conditional_rule,
        COUNT(CASE
        WHEN EXISTS (
            SELECT 1
            FROM question_interaction_rule ir
            LEFT JOIN disclosure_answer pa
            ON pa.question_id = ir.parent_question_id
            AND pa.report_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'::UUID
            WHERE ir.child_question_id = q.id
            AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
            AND (
                pa.id IS NULL
                OR COALESCE(pa.value_boolean::TEXT, pa.value_text, '')
                NOT ILIKE COALESCE(ir.config_jsonb->>'show_when_parent_value', '')
            )
        ) THEN 1
        END) AS currently_inactive
    FROM disclosure_question q
    WHERE q.framework = 'VSME'
        AND q.vsme_datapoint_id IS NOT NULL
    GROUP BY q.section_code
    )
    SELECT
    section_code,
    total_child_questions,
    has_conditional_rule,
    currently_inactive,
    total_child_questions - currently_inactive AS active_child_questions,
    ROUND(100.0 * currently_inactive / NULLIF(has_conditional_rule, 0), 1) AS pct_inactive_with_rule
    FROM all_questions
    WHERE has_conditional_rule > 0
    ORDER BY section_code;
