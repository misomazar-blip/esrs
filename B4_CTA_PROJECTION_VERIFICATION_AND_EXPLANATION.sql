-- ============================================================================
-- B4 TABLE CTA PROJECTION: ARCHITECTURAL EXPLANATION & VERIFICATION
-- ============================================================================

-- ============================================================================
-- PART 1: B4 PROJECTION BRANCH EXPLANATION
-- ============================================================================

-- Branch 1: TypeOfPollutant Exclusion
-- ─────────────────────────────────────
-- Added filter in in_scope_questions WHERE clause:
--   AND NOT q.vsme_datapoint_id = 'TypeOfPollutant'
--
-- Rationale:
-- TypeOfPollutant is a repeatable table structure field (pollutant name), not an 
-- independent CTA datapoint. It must not appear as a standalone completion item.
-- The table completeness is measured by media presence (Air/Water/Soil), not by
-- the presence of the type field.
--
-- Impact:
-- - Reduces B4 total count by 1 (TypeOfPollutant no longer counted)
-- - Affects all scenarios regardless of table state

-- Branch 2: B4 Active Media Detection
-- ───────────────────────────────────
-- CTE: b4_active_media
--   SELECT DISTINCT q.vsme_datapoint_id
--   FROM disclosure_answer a
--   JOIN disclosure_question q ON q.id = a.question_id
--   WHERE a.report_id = p_report_id
--     AND a.repeatable_instance_id IS NOT NULL
--     AND q.section_code = 'B4'
--     AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', ...)
--     AND (a.value_text IS NOT NULL OR a.value_numeric IS NOT NULL OR ...)
--
-- Rationale:
-- Determines which media (Air/Water/Soil) have valid answered rows.
-- A "valid row" = repeatable instance + answered (non-empty) value.
--
-- Result: Set of datapoint IDs like {'AmountOfEmissionToAir', 'AmountOfEmissionToSoil'}
-- Usage: In in_scope_questions filter to determine if media should be counted

-- Branch 3: Table-Level N/A State
-- ───────────────────────────────
-- CTE: b4_media_all_na
--   SELECT COUNT(...) = 3 AS all_three_na
--   FROM b4_medium_questions bq
--   WHERE EXISTS (
--     SELECT 1 FROM disclosure_answer a
--     WHERE a.question_id = bq.question_id
--       AND a.repeatable_instance_id IS NULL
--       AND COALESCE(LOWER(a.value_jsonb->>'na'), 'false') = 'true'
--   )
--
-- Rationale:
-- When all three media are marked N/A at the non-repeatable level, the table itself
-- is considered N/A (user says "pollution data not applicable"). In this state:
-- - All three media count toward CTA totals as N/A items
-- - No active media filtering is applied (all are present as N/A)
-- - No synthetic missing row is added
--
-- Result: BOOLEAN (true if all 3 media N/A, false otherwise)
-- Usage: In in_scope_questions to preserve inactive media; in synthetic row logic

-- Branch 4: Inactive B4 Media Filtering
-- ─────────────────────────────────────
-- Added filter in in_scope_questions WHERE clause:
--   AND NOT (
--     q.section_code = 'B4'
--     AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', ...)
--     AND NOT EXISTS (SELECT 1 FROM b4_active_media WHERE vsme_datapoint_id = q.vsme_datapoint_id)
--     AND NOT (SELECT all_three_na FROM b4_media_all_na)
--   )
--
-- Rationale:
-- B4 media are counted only when:
--   a) They have active rows (present in b4_active_media), OR
--   b) All three media are N/A (table-level N/A state)
--
-- If a medium has no rows AND not all-N/A, it's excluded from CTA (not counted as missing).
-- This implements "ACTIVE-only medium semantics": inactive media don't inflate totals.
--
-- Example:
--   Rows: Air + Soil
--   All N/A: No
--   → Air counted (active), Soil counted (active), Water excluded (inactive)
--
--   Rows: (empty)
--   All N/A: Yes
--   → Air counted as N/A, Water counted as N/A, Soil counted as N/A (all present via filter)
--
-- Impact:
-- - Missing count only includes empty table OR media with specific N/A/omitted states
-- - Does not inflate totals for media without rows (when table is partially active)

-- Branch 5: Synthetic Missing Row for Empty Table
-- ────────────────────────────────────────────────
-- CTE: b4_table_empty_projection
--   SELECT 'B4'::TEXT AS section_code, 'missing'::TEXT AS answer_state
--   WHERE NOT (SELECT all_three_na FROM b4_media_all_na)
--     AND NOT EXISTS (SELECT 1 FROM b4_active_media)
--
-- Modified answer_states:
--   ... FROM in_scope_questions ...
--   UNION ALL
--   SELECT NULL::UUID, section_code, answer_state FROM b4_table_empty_projection
--
-- Rationale:
-- When the B4 pollutant table has no rows AND not all-N/A:
-- - User has not filled the table (empty state)
-- - Media are not all N/A (user didn't mark table as N/A)
-- - This is a missing completion item (needs attention)
--
-- Solution: Add 1 synthetic row with state='missing' to section_totals for B4.
-- This row represents the table itself as a completion item:
--   - Total +1 (the table is 1 CTA item)
--   - Missing +1 (the table is incomplete)
--
-- Impact:
-- - Empty table without N/A: B4 total +1, missing +1
-- - Table with rows or all-N/A: no synthetic row added
-- - Brings attention to empty tables that need data entry

-- Branch 6: Public Metadata Generic Behavior
-- ───────────────────────────────────────────
-- No change to PubliclyAvailableDisclosure or URLOrLinkToThePubliclyAvailableDisclosure
-- handling. Both datapoints continue to be:
--   - Counted via generic in_scope_questions processing
--   - Subject to existing conditional_child rules (URL conditional on PublicDisclosure if rule exists)
--   - Treated as regular fact questions
--
-- Rationale:
-- Public metadata behavior is independent of table state. URL child gating is already
-- handled by question_interaction_rule conditional_child logic.
--
-- Impact:
-- - PubliclyAvailableDisclosure always counted as long as B4 section is in scope
-- - URL counted only if in_scope (conditional on PublicDisclosure not enforced at CTA level,
--   only at presentation level)

-- ============================================================================
-- PART 2: VERIFICATION SQL QUERIES
-- ============================================================================

-- Query 1: Verify B4 medium questions exist and are in scope
-- ──────────────────────────────────────────────────────────
SELECT
  q.id,
  q.code,
  q.vsme_datapoint_id,
  dp.level,
  dp.kind
FROM disclosure_question q
LEFT JOIN vsme_datapoint dp ON dp.id = q.vsme_datapoint_id
WHERE q.section_code = 'B4'
  AND q.vsme_datapoint_id IN (
    'TypeOfPollutant',
    'AmountOfEmissionToAir',
    'AmountOfEmissionToWater',
    'AmountOfEmissionToSoil',
    'PubliclyAvailableDisclosure',
    'URLOrLinkToThePubliclyAvailableDisclosure'
  )
ORDER BY q.code;

-- Query 2: Verify TypeOfPollutant is excluded from CTA
-- ──────────────────────────────────────────────────────
-- Run this after applying patch:
-- Should return 0 rows (TypeOfPollutant not counted)
SELECT COUNT(*) AS type_of_pollutant_in_cta
FROM (
  SELECT json_array_elements(sections->'sections') AS section
  FROM get_vsme_ctas_for_report_v2('{{REPORT_ID}}')
) x
WHERE section->>'section_code' = 'B4';
-- Then manually inspect: should NOT include TypeOfPollutant in total count

-- Query 3: List active B4 media for a report
-- ───────────────────────────────────────────
-- Replace {{REPORT_ID}} with actual report UUID
WITH b4_pollutant_rows AS (
  SELECT DISTINCT
    a.repeatable_instance_id,
    q.vsme_datapoint_id,
    COUNT(*) OVER (PARTITION BY q.vsme_datapoint_id) AS row_count
  FROM disclosure_answer a
  JOIN disclosure_question q ON q.id = a.question_id
  WHERE a.report_id = '{{REPORT_ID}}'
    AND a.repeatable_instance_id IS NOT NULL
    AND q.section_code = 'B4'
    AND q.vsme_datapoint_id IN (
      'AmountOfEmissionToAir',
      'AmountOfEmissionToWater',
      'AmountOfEmissionToSoil'
    )
    AND (
      NULLIF(BTRIM(a.value_text), '') IS NOT NULL
      OR a.value_numeric IS NOT NULL
      OR a.value_integer IS NOT NULL
      OR a.value_date IS NOT NULL
      OR a.value_boolean IS NOT NULL
      OR a.value_number IS NOT NULL
    )
)
SELECT DISTINCT vsme_datapoint_id, row_count
FROM b4_pollutant_rows
ORDER BY vsme_datapoint_id;

-- Query 4: Check if all B4 media are N/A
-- ──────────────────────────────────────
-- Replace {{REPORT_ID}} with actual report UUID
SELECT
  q.vsme_datapoint_id,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM disclosure_answer a
      WHERE a.question_id = q.id
        AND a.report_id = '{{REPORT_ID}}'
        AND a.repeatable_instance_id IS NULL
        AND COALESCE(LOWER(a.value_jsonb->>'na'), 'false') = 'true'
    ) THEN 'N/A'
    ELSE 'Not N/A'
  END AS state
FROM disclosure_question q
WHERE q.section_code = 'B4'
  AND q.vsme_datapoint_id IN (
    'AmountOfEmissionToAir',
    'AmountOfEmissionToWater',
    'AmountOfEmissionToSoil'
  )
ORDER BY q.vsme_datapoint_id;

-- Query 5: Verify synthetic row added (for empty table without all-N/A)
-- ────────────────────────────────────────────────────────────────────────
-- Replace {{REPORT_ID}} with actual report UUID
-- Should show if B4 table is empty + not all-N/A
-- Run BEFORE and AFTER applying patch to confirm synthetic row appears
SELECT
  section->>'section_code' AS section_code,
  section->>'total' AS total_count,
  section->>'answered_count' AS answered_count,
  section->>'na_count' AS na_count,
  section->>'missing_count' AS missing_count
FROM (
  SELECT json_array_elements(sections->'sections') AS section
  FROM get_vsme_ctas_for_report_v2('{{REPORT_ID}}')
) x
WHERE section->>'section_code' = 'B4';

-- ============================================================================
-- PART 3: EXPECTED COUNTER OUTPUTS FOR 5 TEST SCENARIOS
-- ============================================================================

-- ════════════════════════════════════════════════════════════════════════════
-- SCENARIO 1: Empty table, no N/A
-- ════════════════════════════════════════════════════════════════════════════
-- Setup:
--   - No pollutant rows (b4_active_media = empty)
--   - Air, Water, Soil NOT marked N/A
--   - PublicDisclosure: not answered (missing)
--   - URL: not answered (not active via conditional rule or not answered)
--
-- Expected B4 Counters:
--   - Total: 1 (synthetic missing row for empty table)
--   - Answered: 0
--   - Missing: 1 (synthetic row)
--   - N/A: 0
--   - Omitted: 0
--   - Completed: 0
--
-- CTA Behavior:
--   - Section shows missing_count > 0 → user is prompted to fill table
--   - Progress ratio: 0/1 = 0%
--
-- Verification SQL:
SELECT
  section->>'section_code' AS section,
  (section->>'total')::INT AS total,
  (section->>'answered_count')::INT AS answered,
  (section->>'missing_count')::INT AS missing,
  (section->>'na_count')::INT AS na,
  (section->>'omitted_count')::INT AS omitted,
  (section->>'completed')::INT AS completed,
  (section->>'progress_ratio')::NUMERIC AS progress
FROM (
  SELECT json_array_elements(sections->'sections') AS section
  FROM get_vsme_ctas_for_report_v2('{{REPORT_ID}}')
) x
WHERE section->>'section_code' = 'B4';
-- Expected: total=1, answered=0, missing=1, na=0, omitted=0, completed=0, progress=0.0

-- ════════════════════════════════════════════════════════════════════════════
-- SCENARIO 2: Table-level N/A
-- ════════════════════════════════════════════════════════════════════════════
-- Setup:
--   - No pollutant rows (b4_active_media = empty)
--   - ALL THREE media (Air, Water, Soil) marked N/A
--   - PublicDisclosure: not answered (missing)
--   - URL: not active or not answered
--
-- Expected B4 Counters:
--   - Total: 3 (Air N/A + Water N/A + Soil N/A)
--   - Answered: 0
--   - Missing: 0
--   - N/A: 3 (Air + Water + Soil all N/A; NO synthetic row added)
--   - Omitted: 0
--   - Completed: 3 (N/A counts toward completion)
--
-- CTA Behavior:
--   - Section shows completed == total → section is "complete" (user marked all as N/A)
--   - Progress ratio: 3/3 = 100%
--   - No missing items → table doesn't appear in missing_count continuation logic
--
-- Verification SQL:
-- Same as Scenario 1, expected: total=3, answered=0, missing=0, na=3, omitted=0, completed=3, progress=1.0

-- ════════════════════════════════════════════════════════════════════════════
-- SCENARIO 3: Air + Soil only (Water inactive)
-- ════════════════════════════════════════════════════════════════════════════
-- Setup:
--   - Row 1: Air = 100 (answered)
--   - Row 2: Soil = 50 (answered)
--   - No Water rows → Water is inactive
--   - Water NOT marked N/A (so it's missing, not N/A)
--   - PublicDisclosure: Yes (answered)
--   - URL: empty (missing, if counted via conditional)
--
-- Expected B4 Counters:
--   - Total: 3 (Air + Soil + PublicDisclosure)
--   - Answered: 3 (Air answered + Soil answered + PublicDisclosure answered)
--   - Missing: 0 (Water excluded; not counted due to inactive media filtering)
--   - N/A: 0
--   - Omitted: 0
--   - Completed: 3 (all answered)
--
-- CTA Behavior:
--   - Section shows completed == total → section is "complete" (all active media answered)
--   - Progress ratio: 3/3 = 100%
--   - Water not inflating missing count (ACTIVE-only semantics)
//
// NOTE: URL behavior depends on conditional_child rule config. If URL is NOT conditional
//       on PublicDisclosure at DB level, it would be:
//       Total=4, Answered=3, Missing=1 (URL missing), Completed=3
//
// Verification SQL:
-- Same as Scenario 1, expected: total=3, answered=3, missing=0, na=0, omitted=0, completed=3, progress=1.0

-- ════════════════════════════════════════════════════════════════════════════
-- SCENARIO 4: Air + Soil + Public Yes + URL empty
-- ════════════════════════════════════════════════════════════════════════════
-- Setup:
--   - Row 1: Air = 100 (answered)
--   - Row 2: Soil = 50 (answered)
//   - No Water rows (inactive, not counted)
--   - Water NOT marked N/A (missing, but excluded due to inactive filtering)
--   - PublicDisclosure: Yes (answered) [marked as "true" or similar]
--   - URL: empty (no value; conditional on PublicDisclosure=Yes at presentation level)
//
// Expected B4 Counters (VARIANT A: URL conditional at DB level):
//   - Total: 3 (Air + Soil + PublicDisclosure; URL not in scope due to conditional_child)
//   - Answered: 3 (Air + Soil + PublicDisclosure)
--   - Missing: 0
//   - N/A: 0
//   - Omitted: 0
--   - Completed: 3
//
// Expected B4 Counters (VARIANT B: URL NOT conditional at DB level):
//   - Total: 4 (Air + Soil + PublicDisclosure + URL)
--   - Answered: 3 (Air + Soil + PublicDisclosure)
--   - Missing: 1 (URL empty)
//   - N/A: 0
--   - Omitted: 0
//   - Completed: 3
//
// CTA Behavior:
//   - If URL conditional (Variant A): Progress 3/3 = 100%, section complete
//   - If URL not conditional (Variant B): Progress 3/4 = 75%, missing_count > 0
//
// Verification SQL:
-- Same as Scenario 1
-- Expected: (Variant A) total=3, answered=3, missing=0, OR (Variant B) total=4, answered=3, missing=1

-- ════════════════════════════════════════════════════════════════════════════
-- SCENARIO 5: 2 Air rows + 1 Water row (no multiplication)
-- ════════════════════════════════════════════════════════════════════════════
-- Setup:
--   - Row 1: Air = 100 (pollutant A)
//   - Row 2: Air = 50 (pollutant B; SAME medium, different row)
--   - Row 3: Water = 200 (pollutant C)
--   - No Soil rows → Soil inactive
//   - Soil NOT marked N/A (missing, but excluded)
--   - PublicDisclosure: Yes (answered)
//   - URL: empty (missing or not conditional)
//
// Expected B4 Counters (NO MULTIPLICATION):
//   - Total: 3 (Air [counted ONCE despite 2 rows] + Water [counted ONCE] + PublicDisclosure)
//   - Answered: 3 (Air answered + Water answered + PublicDisclosure answered)
//   - Missing: 0 (Soil excluded; URL conditional or not relevant)
//   - N/A: 0
//   - Omitted: 0
--   - Completed: 3
//
// CTA Behavior:
//   - Multiple Air rows do NOT multiply the Air item (ACTIVE-only counts per medium, not per row)
//   - Progress ratio: 3/3 = 100%
//   - Water counted exactly once
//
// Verification SQL:
-- Same as Scenario 1, expected: total=3, answered=3, missing=0, na=0, omitted=0, completed=3, progress=1.0

-- ════════════════════════════════════════════════════════════════════════════
-- SUMMARY TABLE: Expected Counters Across All 5 Scenarios
-- ════════════════════════════════════════════════════════════════════════════

/*
Scenario                               | Total | Answered | Missing | N/A | Omitted | Completed | Progress
────────────────────────────────────────┼───────┼──────────┼─────────┼─────┼─────────┼───────────┼──────────
1. Empty table, no N/A                 │   1   │    0     │    1    │  0  │    0    │     0     │   0.0
2. Table-level N/A                     │   3   │    0     │    0    │  3  │    0    │     3     │   1.0
3. Air + Soil only                     │   3   │    3     │    0    │  0  │    0    │     3     │   1.0
4. Air + Soil + Public Yes + URL empty │  3-4* │   3      │   0-1*  │  0  │    0    │    3      │  0.75-1.0*
5. 2 Air + 1 Water + Public Yes        │   3   │    3     │    0    │  0  │    0    │     3     │   1.0
────────────────────────────────────────┴───────┴──────────┴─────────┴─────┴─────────┴───────────┴──────────
* Scenario 4 depends on whether URL conditional_child rule exists in DB
  - If YES (conditional): Total=3, Missing=0, Progress=1.0
  - If NO (not conditional): Total=4, Missing=1, Progress=0.75
*/

-- ============================================================================
-- IMPLEMENTATION NOTES
-- ============================================================================

/*
1. Patch Application:
   - Replace entire get_vsme_ctas_for_report_v2 function in add_b4_repeatable_pollutant_persistence.sql
   - No schema changes required
   - No UI changes required
   - No save RPC changes required
   - Backwards compatible: non-B4 sections unaffected

2. Testing Checklist:
   ✓ Create 5 test report scenarios (one for each above)
   ✓ Run CTA endpoint and verify counter outputs match expected
   ✓ Verify continue_section_code logic (Scenario 1 should suggest B4 for continuation)
   ✓ Verify Scenario 2 shows B4 as complete (100% progress)
   ✓ Verify Scenario 3 Water NOT in missing count (active-only filtering works)
   ✓ Verify Scenario 5 Air counted once despite 2 rows (no multiplication)
   ✓ Run CTA for non-B4 sections to confirm unaffected

3. Deployment:
   - Test in staging environment first
   - Run verification queries against staging data
   - Deploy to production as single migration
   - Monitor CTA endpoint latency (no degradation expected)

4. Edge Cases Handled:
   ✓ Empty table + all-N/A: no synthetic row (all-N/A takes precedence)
   ✓ Multiple rows same medium: counted once (BOOL_OR + grouping)
   ✓ Mixed states (Air answered, Water N/A, Soil missing): counted per state
   ✓ Public metadata with empty/N/A table: behavior unchanged (generic processing)
   ✓ Non-B4 sections: no changes to counting logic
*/
