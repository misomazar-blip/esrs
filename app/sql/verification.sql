-- Before RPC patch: capture baseline for one section with known parent/child
-- (run this BEFORE applying the CTA patch, save results)
SELECT
  'BASELINE' AS state,
  st.section_code,
  st.total,
  st.completed,
  st.answered_count,
  st.na_count,
  st.omitted_count,
  st.missing_count,
  NOW() AS captured_at
INTO verification_baseline
FROM (
  -- Manually compute what CTA RPC currently returns for a section
  SELECT
    q.section_code,
    COUNT(*) AS total,
    COUNT(CASE
      WHEN COALESCE(a.value_text, '') != ''
        OR a.value_numeric IS NOT NULL
        OR a.value_date IS NOT NULL
        OR a.value_boolean IS NOT NULL
        OR (a.value_jsonb->>'na')::BOOLEAN = TRUE
        OR (a.value_jsonb->>'omitted_sensitive')::BOOLEAN = TRUE
      THEN 1
    END) AS completed,
    COUNT(CASE
      WHEN (a.value_jsonb->>'na')::BOOLEAN IS NOT TRUE
        AND (a.value_jsonb->>'omitted_sensitive')::BOOLEAN IS NOT TRUE
        AND (
          COALESCE(a.value_text, '') != ''
          OR a.value_numeric IS NOT NULL
          OR a.value_date IS NOT NULL
          OR a.value_boolean IS NOT NULL
        )
      THEN 1
    END) AS answered_count,
    COUNT(CASE
      WHEN (a.value_jsonb->>'na')::BOOLEAN = TRUE
      THEN 1
    END) AS na_count,
    COUNT(CASE
      WHEN (a.value_jsonb->>'omitted_sensitive')::BOOLEAN = TRUE
      THEN 1
    END) AS omitted_count,
    COUNT(CASE
      WHEN COALESCE(a.value_text, '') = ''
        AND a.value_numeric IS NULL
        AND a.value_date IS NULL
        AND a.value_boolean IS NULL
        AND (a.value_jsonb->>'na')::BOOLEAN IS NOT TRUE
        AND (a.value_jsonb->>'omitted_sensitive')::BOOLEAN IS NOT TRUE
      THEN 1
    END) AS missing_count
  FROM disclosure_question q
  LEFT JOIN disclosure_answer a
    ON a.question_id = q.id
    AND a.report_id = '00000000-0000-0000-0000-000000000001'::UUID  -- REPLACE WITH REAL TEST REPORT ID
  WHERE q.section_code = 'B1'
  GROUP BY q.section_code
) st;

-- After RPC patch: compare for same section with parent/child state toggled
-- Test 1: With parent marked as FALSE (child should be INACTIVE/excluded)
SELECT
  get_vsme_ctas_for_report_v2('00000000-0000-0000-0000-000000000001'::UUID)->'sections'
  @> '[{"section_code": "B1"}]'::JSONB AS b1_section_result;

-- Query to inspect exact B1 totals after patch:
SELECT
  sections.section_code,
  sections.total,
  sections.completed,
  sections.answered_count,
  sections.na_count,
  sections.omitted_count,
  sections.missing_count,
  sections.progress_ratio
FROM get_vsme_ctas_for_report_v2('00000000-0000-0000-0000-000000000001'::UUID),
  LATERAL jsonb_to_recordset(sections) AS sections(
    section_code TEXT,
    total INT,
    completed INT,
    answered_count INT,
    na_count INT,
    omitted_count INT,
    missing_count INT,
    progress_ratio NUMERIC
  )
WHERE sections.section_code = 'B1';

-- Verify aggregation consistency (must hold across all sections):
WITH all_sections AS (
  SELECT
    sections.section_code,
    sections.total,
    sections.completed,
    sections.missing_count
  FROM get_vsme_ctas_for_report_v2('00000000-0000-0000-0000-000000000001'::UUID),
    LATERAL jsonb_to_recordset(sections) AS sections(
      section_code TEXT,
      total INT,
      completed INT,
      missing_count INT
    )
),
aggregates AS (
  SELECT
    SUM(total) AS sum_total,
    SUM(completed) AS sum_completed,
    SUM(missing_count) AS sum_missing
  FROM all_sections
)
SELECT
  sum_total,
  sum_completed,
  sum_missing,
  (sum_total = (sum_completed + sum_missing))::TEXT AS totals_valid,
  sum_completed + sum_missing AS recomputed_total
FROM aggregates;

-- Inspect one concrete parent/child pair:
-- (Replace PARENT_CODE and CHILD_CODE with real values)
WITH parent_q AS (
  SELECT id, code, question_text
  FROM disclosure_question
  WHERE code = 'REPORTCONTAINSDISCLOSURESFROMTHEPREVIOUSREPORTINGPERIODTHATREMAINUNCHANGED'
    AND framework = 'VSME'
),
child_q AS (
  SELECT id, code, question_text
  FROM disclosure_question
  WHERE code = 'LISTOFDISCLOSURESFORWHICHNOCHANGESAREREPORTEDCOMPAREDTOTHEPREVIOUSPERIODREPORTING'
    AND framework = 'VSME'
),
parent_answer AS (
  SELECT
    pa.question_id,
    COALESCE(pa.value_boolean::TEXT, pa.value_text) AS parent_value,
    (pa.question_id IS NOT NULL) AS has_answer
  FROM parent_q pq
  LEFT JOIN disclosure_answer pa
    ON pa.question_id = pq.id
    AND pa.report_id = '00000000-0000-0000-0000-000000000001'::UUID
),
child_answer AS (
  SELECT
    ca.question_id,
    ca.value_text,
    ca.value_jsonb,
    (ca.question_id IS NOT NULL) AS has_answer
  FROM child_q cq
  LEFT JOIN disclosure_answer ca
    ON ca.question_id = cq.id
    AND ca.report_id = '00000000-0000-0000-0000-000000000001'::UUID
),
rule_exists AS (
  SELECT
    ir.child_question_id,
    ir.parent_question_id,
    ir.config_jsonb->>'show_when_parent_value' AS trigger_value
  FROM parent_q pq
  JOIN question_interaction_rule ir
    ON ir.parent_question_id = pq.id
    AND LOWER(COALESCE(ir.rule_type, ir.interaction_type, '')) = 'conditional_child'
  JOIN child_q cq
    ON cq.id = ir.child_question_id
)
SELECT
  pq.code AS parent_code,
  cq.code AS child_code,
  pa.parent_value AS parent_answer,
  re.trigger_value AS expected_trigger,
  CASE
    WHEN pa.parent_value ILIKE re.trigger_value THEN 'ACTIVE'
    ELSE 'INACTIVE'
  END AS child_activation_state,
  ca.value_text AS child_value,
  CASE
    WHEN ca.value_jsonb->>'na' = 'true' THEN 'N/A'
    WHEN ca.value_jsonb->>'omitted_sensitive' = 'true' THEN 'Omitted'
    WHEN ca.value_text IS NOT NULL THEN 'Answered'
    ELSE 'Missing'
  END AS child_answer_state
FROM parent_q pq, child_q cq, parent_answer pa, child_answer ca, rule_exists re;