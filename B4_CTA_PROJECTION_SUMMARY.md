═══════════════════════════════════════════════════════════════════════════════
B4 TABLE CTA PROJECTION: IMPLEMENTATION SUMMARY
═══════════════════════════════════════════════════════════════════════════════

PROJECT GOAL
───────────
Fix B4 counters in get_vsme_ctas_for_report_v2 to implement ACTIVE-only medium 
semantics and exclude supporting fields (TypeOfPollutant).

ARCHITECTURE DECISIONS
──────────────────────
✓ CTA counts remain RPC-authoritative (no UI computation)
✓ B4 projection via SQL CTEs only (no schema changes)
✓ Public metadata behavior unchanged (generic processing continues)
✓ Non-B4 sections unaffected
✓ All save RPCs and UI unmodified

═══════════════════════════════════════════════════════════════════════════════
PART 1: EXACT SQL PATCH
═══════════════════════════════════════════════════════════════════════════════

File: database/add_b4_repeatable_pollutant_persistence.sql
Action: Replace function get_vsme_ctas_for_report_v2 (lines 510–720 entirely)

Complete patched function: See B4_CTA_PROJECTION_PATCH_COMPLETE.sql

KEY MODIFICATIONS:
──────────────────

1. Add B4_MEDIUM_QUESTIONS CTE (after energy_breakdown_completion_exclusions)
   ────────────────────────────────────────────────────────────────────────
   Maps B4 media datapoint IDs to question IDs for later reference.

2. Add B4_ACTIVE_MEDIA CTE
   ───────────────────────
   Identifies which media (Air/Water/Soil) have valid repeatable rows.
   A "valid row" = has non-empty answer value (numeric, text, boolean, etc.).

3. Add B4_MEDIA_ALL_NA CTE
   ──────────────────────
   Detects if ALL THREE media are marked N/A (table-level N/A state).
   Used to determine if synthetic row should be added or media preserved.

4. Add B4_TABLE_EMPTY_PROJECTION CTE
   ──────────────────────────────────
   Generates synthetic missing row for empty table without all-N/A.
   Produces: (section_code='B4', answer_state='missing')

5. Modify in_scope_questions WHERE clause
   ─────────────────────────────────────────
   Add TWO new exclusions:

   a) AND NOT q.vsme_datapoint_id = 'TypeOfPollutant'
      → Excludes TypeOfPollutant entirely (supporting field, not CTA item)

   b) AND NOT (
        q.section_code = 'B4'
        AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', ...)
        AND NOT EXISTS (SELECT 1 FROM b4_active_media WHERE vsme_datapoint_id = q.vsme_datapoint_id)
        AND NOT (SELECT all_three_na FROM b4_media_all_na)
      )
      → Excludes inactive B4 media UNLESS all three are N/A
      → Implements ACTIVE-only medium semantics

6. Modify answer_states CTE
   ──────────────────────────
   Change FROM clause from generic in_scope_questions to:

   FROM in_scope_questions q
   LEFT JOIN answer_rollup ar ON ar.question_id = q.question_id
   UNION ALL
   SELECT NULL::UUID, section_code, answer_state FROM b4_table_empty_projection

   → Appends synthetic B4 missing row when table is empty + not all-N/A

═══════════════════════════════════════════════════════════════════════════════
PART 2: B4 PROJECTION BRANCHES EXPLAINED
═══════════════════════════════════════════════════════════════════════════════

Branch 1: TypeOfPollutant Exclusion
───────────────────────────────────
Filter: AND NOT q.vsme_datapoint_id = 'TypeOfPollutant'

Rationale:
  TypeOfPollutant is repeatable table structure (pollutant name field).
  Not an independent CTA datapoint; table completeness measured by media,
  not by presence of type field.

Impact:
  - Reduces B4 total by 1 across all scenarios
  - Affects: all scenarios where TypeOfPollutant was previously counted

Logic Flow:
  [in_scope_questions] → TypeOfPollutant filtered out → not in answer_states → not in totals


Branch 2: ACTIVE Media Detection
────────────────────────────────
CTE: b4_active_media

Rationale:
  Determines which media (Air/Water/Soil) have valid answered rows.
  "Valid row" = repeatable instance + non-empty answer value.

Output: SET of datapoint_ids like {'AmountOfEmissionToAir', 'AmountOfEmissionToSoil'}

Usage:
  - Checks if Water has rows: NOT EXISTS(SELECT 1 FROM b4_active_media WHERE ... 'Water')
  - If no rows AND not all-N/A: Water excluded from CTA count

Logic Flow:
  [disclosure_answer with repeatable_instance_id] → filter non-empty → group by datapoint
  → result set used in in_scope_questions filter


Branch 3: Table-Level N/A Detection
───────────────────────────────────
CTE: b4_media_all_na

Rationale:
  When user marks ALL THREE media N/A, table itself is N/A (data not applicable).
  In this state: all media count toward CTA as N/A items (no exclusion needed).

Output: BOOLEAN (true = all 3 N/A, false = at least one not N/A)

Usage:
  - If true: preserve all media in in_scope_questions (no inactive filtering)
  - If true: do not add synthetic row (all-N/A is complete state)
  - If false + empty table: add synthetic row

Logic Flow:
  Check each medium for answer.value_jsonb->>'na'='true'
  → count = 3? → all_three_na=true
  → Used in two places: (1) in_scope_questions filter, (2) synthetic row gate


Branch 4: Inactive Media Filtering
──────────────────────────────────
Filter: AND NOT (
  q.section_code = 'B4'
  AND q.vsme_datapoint_id IN ('AmountOfEmissionToAir', ...)
  AND NOT EXISTS(SELECT 1 FROM b4_active_media WHERE vsme_datapoint_id = q.vsme_datapoint_id)
  AND NOT (SELECT all_three_na FROM b4_media_all_na)
)

Rationale:
  B4 media counted ONLY when:
    a) They have active rows (in b4_active_media), OR
    b) All three media are N/A (table-level N/A)

  Inactive media with no rows NOT counted as missing (ACTIVE-only semantics).

Example Scenarios:
  Rows: Air + Soil, No all-N/A
    → Air: active, counted
    → Water: inactive, excluded (not counted as missing)
    → Soil: active, counted

  Rows: (empty), All-N/A: Yes
    → Air: excluded by filter? NO (all_three_na=true skips exclusion)
    → Water: included via answer_rollup (N/A state)
    → Soil: included via answer_rollup (N/A state)

Logic Flow:
  [in_scope_questions] → evaluate each B4 medium
  → if active OR all_three_na → include
  → else exclude


Branch 5: Synthetic Missing Row for Empty Table
────────────────────────────────────────────────
CTE: b4_table_empty_projection
Union into: answer_states

Rationale:
  Empty table without all-N/A is incomplete (needs attention).
  Add 1 synthetic row (state='missing') to represent table as CTA item:
    - Total +1 (table is 1 item)
    - Missing +1 (table is incomplete)

Conditions for Synthetic Row:
  ✓ B4 section exists in scope
  ✓ No active media rows exist (b4_active_media is empty)
  ✓ NOT all three media are N/A (all_three_na = false)

Example Scenarios:
  Rows: (empty), All-N/A: No
    → Synthetic row added: Total +1, Missing +1

  Rows: (empty), All-N/A: Yes
    → NO synthetic row (all media counted as N/A, complete)

  Rows: Air + Soil
    → NO synthetic row (table not empty)

Logic Flow:
  [b4_table_empty_projection query]
  WHERE NOT all_three_na AND NOT EXISTS(SELECT 1 FROM b4_active_media)
  → if conditions met, generate (section_code='B4', answer_state='missing')
  → UNION into answer_states
  → affects section_totals for B4 only


Branch 6: Public Metadata (Unchanged)
──────────────────────────────────────
No modifications to PubliclyAvailableDisclosure or URLOrLinkToThePubliclyAvailableDisclosure.

Behavior:
  - Both continue as generic fact questions
  - Counted via in_scope_questions + answer_rollup (no B4-specific logic)
  - URL child gating via existing conditional_child rules only
  - No synthetic row for public metadata

Rationale:
  Public metadata behavior is independent of table state.
  Conditional gating already handled by question_interaction_rule logic.

═══════════════════════════════════════════════════════════════════════════════
PART 3: VERIFICATION QUERIES
═══════════════════════════════════════════════════════════════════════════════

(See B4_CTA_PROJECTION_VERIFICATION_AND_EXPLANATION.sql for complete queries)

Query 1: Verify B4 medium questions exist
──────────────────────────────────────────
SELECT id, code, vsme_datapoint_id
FROM disclosure_question
WHERE section_code = 'B4'
  AND vsme_datapoint_id IN (
    'TypeOfPollutant',
    'AmountOfEmissionToAir',
    'AmountOfEmissionToWater',
    'AmountOfEmissionToSoil',
    'PubliclyAvailableDisclosure',
    'URLOrLinkToThePubliclyAvailableDisclosure'
  );

Query 2: List active media for report
──────────────────────────────────────
WITH b4_active AS (
  SELECT DISTINCT q.vsme_datapoint_id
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
    AND (a.value_text IS NOT NULL OR a.value_numeric IS NOT NULL OR ...)
)
SELECT * FROM b4_active;

Query 3: Check if all B4 media are N/A
───────────────────────────────────────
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
  END
FROM disclosure_question q
WHERE q.section_code = 'B4'
  AND q.vsme_datapoint_id IN (
    'AmountOfEmissionToAir',
    'AmountOfEmissionToWater',
    'AmountOfEmissionToSoil'
  );

Query 4: Get B4 counters from CTA result
─────────────────────────────────────────
SELECT
  section->>'section_code' AS section_code,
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

═══════════════════════════════════════════════════════════════════════════════
PART 4: EXPECTED COUNTERS FOR 5 TEST SCENARIOS
═══════════════════════════════════════════════════════════════════════════════

SCENARIO 1: Empty table, no N/A
───────────────────────────────
Setup:
  - No pollutant rows
  - Air, Water, Soil NOT marked N/A
  - PublicDisclosure: missing (not answered)
  - URL: missing or not active

Expected B4 Counters:
  - Total: 1          (synthetic missing row)
  - Answered: 0
  - Missing: 1        (synthetic row)
  - N/A: 0
  - Omitted: 0
  - Completed: 0
  - Progress: 0.0

Behavior:
  - Synthetic row added (empty + not all-N/A)
  - B4 appears in missing_count → user prompted to fill


SCENARIO 2: Table-level N/A
────────────────────────────
Setup:
  - No pollutant rows
  - ALL THREE media (Air, Water, Soil) marked N/A
  - PublicDisclosure: missing
  - URL: missing

Expected B4 Counters:
  - Total: 3          (Air N/A + Water N/A + Soil N/A)
  - Answered: 0
  - Missing: 0
  - N/A: 3            (all media N/A; NO synthetic row)
  - Omitted: 0
  - Completed: 3      (N/A counts as complete)
  - Progress: 1.0

Behavior:
  - NO synthetic row added (all-N/A precedence)
  - B4 section shows 100% complete (user marked all as N/A)


SCENARIO 3: Air + Soil only
────────────────────────────
Setup:
  - Row 1: Air = 100
  - Row 2: Soil = 50
  - No Water rows
  - Water NOT marked N/A (inactive, excluded)
  - PublicDisclosure: Yes (answered)
  - URL: empty (missing or not conditional)

Expected B4 Counters:
  - Total: 3          (Air + Soil + PublicDisclosure)
  - Answered: 3       (Air + Soil + PublicDisclosure)
  - Missing: 0        (Water EXCLUDED; active-only filtering)
  - N/A: 0
  - Omitted: 0
  - Completed: 3
  - Progress: 1.0

Behavior:
  - Water NOT counted as missing (inactive media filtering works)
  - B4 section shows 100% complete
  - Demonstrates ACTIVE-only semantics


SCENARIO 4: Air + Soil + Public Yes + URL empty
─────────────────────────────────────────────────
Setup:
  - Row 1: Air = 100
  - Row 2: Soil = 50
  - No Water rows
  - Water NOT marked N/A
  - PublicDisclosure: Yes (answered)
  - URL: empty
  - Assumption: URL conditional_child rule exists (conditional on PublicDisclosure)

Expected B4 Counters (IF URL conditional):
  - Total: 3          (Air + Soil + PublicDisclosure; URL excluded via conditional rule)
  - Answered: 3
  - Missing: 0
  - N/A: 0
  - Omitted: 0
  - Completed: 3
  - Progress: 1.0

Expected B4 Counters (IF URL NOT conditional):
  - Total: 4          (Air + Soil + PublicDisclosure + URL)
  - Answered: 3       (Air + Soil + PublicDisclosure)
  - Missing: 1        (URL missing)
  - N/A: 0
  - Omitted: 0
  - Completed: 3
  - Progress: 0.75

Behavior:
  - Depends on URL conditional_child rule in DB
  - Demonstrates URL gating via existing conditional rule logic


SCENARIO 5: 2 Air rows + 1 Water row (no multiplication)
─────────────────────────────────────────────────────────
Setup:
  - Row 1: Air = 100 (pollutant A)
  - Row 2: Air = 50  (pollutant B; SAME medium)
  - Row 3: Water = 200
  - No Soil rows
  - Soil NOT marked N/A
  - PublicDisclosure: Yes
  - URL: empty or conditional

Expected B4 Counters:
  - Total: 3          (Air counted ONCE despite 2 rows + Water + PublicDisclosure)
  - Answered: 3
  - Missing: 0        (Soil excluded; active-only)
  - N/A: 0
  - Omitted: 0
  - Completed: 3
  - Progress: 1.0

Behavior:
  - Air counted exactly once (no multiplication despite 2 rows)
  - Demonstrates BOOL_OR + grouping by medium, not by row
  - Water counted once


SUMMARY TABLE
─────────────
Scenario                           | Total | Answered | Missing | N/A | Completed | Progress
──────────────────────────────────┼───────┼──────────┼─────────┼─────┼───────────┼──────────
1. Empty table, no N/A             │   1   │    0     │    1    │  0  │     0     │   0.0
2. Table-level N/A                 │   3   │    0     │    0    │  3  │     3     │   1.0
3. Air + Soil only                 │   3   │    3     │    0    │  0  │     3     │   1.0
4. Air + Soil + Public + URL empty │  3-4* │   3      │   0-1*  │  0  │     3     │  0.75-1.0*
5. 2 Air + 1 Water + Public        │   3   │    3     │    0    │  0  │     3     │   1.0
──────────────────────────────────┴───────┴──────────┴─────────┴─────┴───────────┴──────────
* Scenario 4: depends on URL conditional_child rule
  - If conditional: Total=3, Missing=0, Progress=1.0
  - If not conditional: Total=4, Missing=1, Progress=0.75

═══════════════════════════════════════════════════════════════════════════════
DEPLOYMENT CHECKLIST
═══════════════════════════════════════════════════════════════════════════════

Before Applying Patch:
  ☐ Backup current get_vsme_ctas_for_report_v2 function
  ☐ Review patch diff against current version
  ☐ Verify test environment ready
  ☐ Create 5 test reports (one per scenario)

After Applying Patch:
  ☐ Test Scenario 1: Verify synthetic row added (Total=1, Missing=1)
  ☐ Test Scenario 2: Verify all-N/A state (Total=3, N/A=3, Progress=1.0)
  ☐ Test Scenario 3: Verify Water excluded (Total=3, not 4)
  ☐ Test Scenario 4: Verify URL behavior (3-4 counters per DB rule)
  ☐ Test Scenario 5: Verify no multiplication (Air counted once, Total=3)
  ☐ Verify non-B4 sections unaffected (E1, E2, S1, etc.)
  ☐ Run CTA endpoint latency test (expect no change)
  ☐ Verify continue_section_code logic (empty table suggests B4)

Production Deployment:
  ☐ Schedule deployment during low-traffic window
  ☐ Deploy single migration (SQL function replacement)
  ☐ Monitor CTA endpoint error rate (expect 0)
  ☐ Spot-check CTA counters for live reports
  ☐ Monitor performance metrics

═══════════════════════════════════════════════════════════════════════════════
NEXT STEPS
═══════════════════════════════════════════════════════════════════════════════

1. Review patch architecture
2. Run verification queries against staging data
3. Create 5 test scenarios
4. Validate counter outputs match expectations
5. Get approval before applying to production database

PATCH FILES PROVIDED:
  ✓ B4_CTA_PROJECTION_PATCH_COMPLETE.sql
    → Complete patched function (ready to apply)

  ✓ B4_CTA_PROJECTION_VERIFICATION_AND_EXPLANATION.sql
    → Detailed branch explanation
    → Verification queries
    → Expected counter outputs
    → Scenario-by-scenario breakdown

═══════════════════════════════════════════════════════════════════════════════
END OF SUMMARY
═══════════════════════════════════════════════════════════════════════════════
