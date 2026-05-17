═══════════════════════════════════════════════════════════════════════════════
B5 BIODIVERSITY-SENSITIVE AREAS: AUDIT & IMPLEMENTATION PLAN
═══════════════════════════════════════════════════════════════════════════════

PROJECT STATUS: DESIGN PHASE (Ready for implementation)

═══════════════════════════════════════════════════════════════════════════════
1. CURRENT STATE AUDIT
═══════════════════════════════════════════════════════════════════════════════

EXISTING STRUCTURES
───────────────────

✓ Datapoints defined in seed_vsme_datapoint.sql:
  - SiteLocatedInABiodiversitySensitiveArea (type: string)
  - SiteLocatedNearABiodiversitySensitiveArea (type: string)
  - AreaOfSiteInBiodiversitySensitiveArea (type: number)
  - TotalNatureOrientedAreaOffSite (type: number)
  - TotalNatureOrientedAreaOnSite (type: number)
  - TotalSealedArea (type: number)
  - TotalUseOfLand (type: number)

✓ Activation rules defined in add_vsme_questions_rpc_v2_activation_v1.sql:
  - SiteLocatedInABiodiversitySensitiveArea = 'always_active'
  - SiteLocatedNearABiodiversitySensitiveArea = 'if_applicable'

✓ Dashboard recognizes B5:
  - Listed in SECTION_ORDER
  - Grouped in "Environmental" category

✗ NOT IMPLEMENTED YET:
  - No disclosure_question records for B5
  - No repeatable instance semantics
  - No UI rendering (VsmeSectionClient)
  - No CTA v2 completion logic for B5
  - No repeatable table structure
  - No Site selector / B1 linking

COMPANY-PROFILE TABLES (SEPARATE LAYER):
─────────────────────────────────────────
These are company-profile level, NOT report-level disclosure:
- vsme_b5_biodiversity_sites (company master data)
- vsme_b5_land_use (company annual aggregates)

NOT to be confused with report-level disclosure_answer persistence.

═══════════════════════════════════════════════════════════════════════════════
2. TARGET UX & ARCHITECTURE
═══════════════════════════════════════════════════════════════════════════════

B5 TABLE STRUCTURE
──────────────────

Column 1: Site (selector)
  - Source: Existing B1 Sites repeatable instances
  - Display: "{street_address} — {city}"
  - Persist: linked repeatable_instance_id
  - Type: reference to report_repeatable_instance.id from B1

Column 2: Area (numeric input)
  - Unit: ha (hectares, no conversion logic)
  - Type: number
  - Datapoint: AreaOfSiteInBiodiversitySensitiveArea

Column 3: Relation (dropdown)
  - Options:
    - "Located in biodiversity sensitive area"
    - "Located near biodiversity sensitive area"
  - Type: enum / string
  - This is a CHOICE QUESTION, not two separate datapoints
  - One repeatable instance corresponds to one relation choice

Column 4: Row menu (Omit button)
  - Same pattern as B4
  - Sets omitted_sensitive = true for that row

TABLE-LEVEL CONTROLS
────────────────────

Single N/A toggle:
  - Applies to entire table (all three columns collectively)
  - Sets na = true for all three datapoints at non-repeatable level
  - Same pattern as B4

───────────────────────────────────────────────────────────────────────────────

COMPLETION SEMANTICS (CTA v2)
─────────────────────────────

B5 should follow B4-style projection semantics:

1. COMPLETE row definition:
   - Site selected (repeatable_instance_id reference)
   - Area filled
   - Relation selected

2. INCOMPLETE/DRAFT rows:
   - Not counted as Missing
   - Do not activate completion scope
   - May remain local draft/projection until persisted

3. Synthetic missing row:
   - Added when table empty AND not all-N/A
   - Same as B4 pattern

4. Media-like aggregation:
   - Two distinct relation choices → 2 items OR mixed → track coverage per choice
   - OR simpler: each row is 1 item (unlike B4 media aggregation)
   - DESIGN DECISION: Should we count per-relation or per-row?
     Recommendation: per-row (simpler, consistent with other tables)
     This means: total = count of complete rows + count of incomplete scenarios

5. RECOMMENDATION for CTA:
   - Create B5 specific datapoint OR reuse existing?
   - Option A: Create repeatable instance tracking datapoint like B4
   - Option B: Aggregate the three datapoints as a composite
   - PREFERRED: Option A (repeatable instance tracking, consistent with B4)

IMPORTANT: Do NOT implement completion logic client-side.
CTA v2 remains authoritative.

═══════════════════════════════════════════════════════════════════════════════
3. DATA MODEL & PERSISTENCE
═══════════════════════════════════════════════════════════════════════════════

KEY CONSTRAINT: B5 rows MUST reference existing B1 Site instances.

PERSISTENCE STRATEGY
────────────────────

Use existing repeatable instance model (like B4 repeatable sites):

disclosure_answer rows:
  - question_id (references B5 datapoints)
  - repeatable_instance_id (site selector value from B1)
  - report_id
  - value_text / value_numeric / value_boolean (depends on datapoint)
  - value_jsonb (metadata: na, omitted_sensitive, source)

Question structure:
  1. Create disclosure_question records for B5 (3 distinct questions)
     - SiteLocatedInABiodiversitySensitiveArea
     - AreaOfSiteInBiodiversitySensitiveArea
     - SiteLocatedNearABiodiversitySensitiveArea

  2. These questions have NO repeatable_instance_id column in disclosure_question.
     Repeatability is expressed through repeatable_instance_id in disclosure_answer.

  3. Grouping (UI layout):
     - Create question_group for B5 table header
     - Create question_group_items linking the 3 questions as block

DUPLICATE PREVENTION
────────────────────

Problem: A user could create 2 rows for same site + same relation.

Options:
a) Enforce in RPC (uniqueness constraint on (report_id, repeatable_instance_id, relation_choice))
b) Accept duplicates in DB, UX must prevent or merge
c) Use composite key / UNIQUE constraint

RECOMMENDATION: Option A (enforce in RPC save_repeatable_b5_answer RPC)

SITE SELECTOR SOURCE
────────────────────

Query: Get list of active B1 Site repeatable instances for this report

SELECT DISTINCT
  ri.id AS repeatable_instance_id,
  CONCAT(COALESCE(ans_addr.value_text, '?'), ' — ', COALESCE(ans_city.value_text, '?')) AS display_label
FROM report_repeatable_instance ri
WHERE ri.report_id = :report_id
  AND ri.section_code = 'B1'
  AND EXISTS (
    SELECT 1 FROM disclosure_answer
    WHERE repeatable_instance_id = ri.id
      AND section_code = 'B1' -- or reference B1 AddressOfSite question
  )

═══════════════════════════════════════════════════════════════════════════════
4. CTA v2 CHANGES (If Required)
═══════════════════════════════════════════════════════════════════════════════

QUESTION: Does get_vsme_ctas_for_report_v2 need B5-specific projection logic?

ANALYSIS:
─────────

Current B5 datapoints:
- SiteLocatedInABiodiversitySensitiveArea (string, answerable)
- SiteLocatedNearABiodiversitySensitiveArea (string, answerable)
- AreaOfSiteInBiodiversitySensitiveArea (number, answerable)
- TotalNatureOrientedAreaOffSite (aggregate summary, not repeatable)
- TotalNatureOrientedAreaOnSite (aggregate summary, not repeatable)
- TotalSealedArea (aggregate summary, not repeatable)
- TotalUseOfLand (aggregate summary, not repeatable)

B5 repeatable pattern:
- Only first 3 are repeatable (per row)
- Aggregate fields (last 4) are section-level summaries

RECOMMENDATION:
───────────────

YES, B5 requires CTA changes similar to B4:

1. Add b5_active_sites CTE:
   - Detects which sites have complete rows
   - Requires: repeatable_instance_id + Area + Relation all filled

2. Add b5_complete_row_projection CTE:
   - Validates row completeness
   - Excludes partial rows from CTA

3. Add synthetic missing row:
   - When table empty and not all-N/A
   - Same as B4 pattern

4. Aggregation rule:
   - Per-site aggregation (not per-relation)
   - Each complete site row counts once toward total
   - Two incomplete scenarios: missing relation OR missing area

5. Summary fields:
   - TotalNatureOrientedAreaOffSite, TotalNatureOrientedAreaOnSite, etc.
   - Remain standalone non-repeatable questions in CTA
   - Counted separately (not aggregated with repeatable rows)

EXPECTED CTA PROJECTION RULES (Minimal Set)
─────────────────────────────────────────────

Rule 1: Exclude repeatable-row questions from generic CTA flow
  - Add filter to in_scope_questions WHERE clause to exclude B5 repeatable datapoints

Rule 2: Add B5 repeatable projection CTEs
  - b5_site_questions
  - b5_active_sites (complete rows only)
  - b5_sites_all_na (table-level N/A state)
  - b5_table_empty_projection (synthetic missing row)

Rule 3: Include B5 repeatable rows in answer_states via UNION
  - Union projected B5 rows with generic answer_states

Rule 4: Keep B5 summary fields (TotalXxx) in generic flow
  - These remain standalone fact questions
  - NOT counted as part of repeatable projection

DESIGN DECISION: Should summary fields appear?
  - If user only fills pollutant rows, are summary fields required?
  - RECOMMENDATION: Summary fields optional (separate user workflow)
  - Do NOT make summary fields dependent on pollutant rows

═══════════════════════════════════════════════════════════════════════════════
5. UI IMPLEMENTATION FILES
═══════════════════════════════════════════════════════════════════════════════

AFFECTED FILES
──────────────

1. database/seed_b5_questions.sql (NEW)
   - Create disclosure_question records for B5 (3 repeatable + 4 summary)
   - Create question_group and question_group_items for B5 table layout
   - Activation rules (if needed beyond existing in add_vsme_questions_rpc_v2_activation_v1.sql)

2. database/add_b5_repeatable_persistence.sql (NEW)
   - RPC: save_repeatable_b5_site_answer (persist Site + Area + Relation)
   - RPC: delete_b5_site_instance
   - RPC: create_b5_site_instance (if needed; may reuse B1 instances instead)
   - Validation: ensure complete row on save

3. database/get_vsme_ctas_for_report_v2 (MODIFIED)
   - Add B5 CTEs: b5_site_questions, b5_active_sites, b5_sites_all_na, b5_table_empty_projection
   - Modify in_scope_questions: exclude B5 repeatable datapoints
   - Modify answer_states: UNION B5 projected rows
   - Comments updated to document B5 projection logic

4. app/.../VsmeSectionClient.tsx (MODIFIED)
   - Add B5 section rendering (table layout)
   - Implement Site selector (dropdown, loads from B1)
   - Implement Area input (numeric)
   - Implement Relation selector (enum, 2 choices)
   - Implement row menu (Delete, Omit)
   - Implement table-level N/A toggle
   - Preserve B4 UX patterns (no upfront parent question)

5. components/B5SiteTable.tsx (NEW, optional)
   - Extract B5 table logic into dedicated component (for clarity)
   - Similar structure to B4PollutantTable.tsx

═══════════════════════════════════════════════════════════════════════════════
6. EDGE CASES & SIDE EFFECTS
═══════════════════════════════════════════════════════════════════════════════

EDGE CASE 1: B1 Site Deleted
───────────────────────────

If user deletes a B1 Site that was referenced in B5:
  - B5 repeatable_instance_id becomes orphaned
  - CTA query may fail or show stale data

MITIGATION:
  - Add CASCADE DELETE on report_repeatable_instance
  - B5 rows automatically deleted when B1 site deleted
  - Or: soft delete (mark inactive, preserve audit trail)
  - RECOMMENDATION: Cascade for simplicity (consistent with B4)

EDGE CASE 2: Partial Row (Site selected, but Area/Relation empty)
──────────────────────────────────────────────────────────────────

Current behavior (B4 pattern):
  - Partial row NOT counted as Missing
  - Does NOT suppress synthetic missing row
  - May remain as local draft/projection

Question: Should UI warn user about unsaved/incomplete draft rows?
  - RECOMMENDATION: No warning (user intent is to keep row incomplete)
  - Save flow should accept partial rows as drafts
  - Only complete rows count toward CTA

EDGE CASE 3: Two Rows for Same Site, Different Relations
──────────────────────────────────────────────────────────

Allowed scenario:
  - Row 1: SiteA, 100 ha, "Located in"
  - Row 2: SiteA, 50 ha, "Located near"

This is valid (site can be both in AND near sensitive areas).

MITIGATION:
  - No uniqueness constraint on (site, relation)
  - Allow duplicates
  - User responsible for accuracy

EDGE CASE 4: Site Selection Dropdown Performance
──────────────────────────────────────────────────

If report has 100+ B1 Sites, dropdown will be slow.

MITIGATION:
  - Lazy load or search-as-you-type
  - Implement on par with B4 site selector
  - Use RPC to fetch filtered site list

EDGE CASE 5: User Marks Table N/A, Then Adds Rows
──────────────────────────────────────────────────

Semantics:
  - If table.na = true, repeatable rows should be ignored
  - User action: select N/A, then immediately add row
  - Expected: Row added, but table still marked N/A

MITIGATION:
  - Save row as normal
  - UI should show warning/confirmation: "Table is marked N/A. Are you sure?"
  - Or: automatically unmark N/A when user adds first row (similar to omitted behavior)
  - RECOMMENDATION: Auto-unmark N/A (similar to B4 Omit behavior)

═══════════════════════════════════════════════════════════════════════════════
7. VERIFICATION STEPS
═══════════════════════════════════════════════════════════════════════════════

DATABASE VERIFICATION
─────────────────────

1. Check disclosure_question records created:
   ```sql
   SELECT code, vsme_datapoint_id, section_code, answer_type
   FROM disclosure_question
   WHERE section_code = 'B5'
   ORDER BY code;
   ```
   Expected: 7 rows (3 repeatable + 4 summary)

2. Check question_group structure:
   ```sql
   SELECT qg.code, qg.title, qgi.question_id, qgi.sort_order, qgi.role
   FROM question_group qg
   LEFT JOIN question_group_item qgi ON qg.id = qgi.group_id
   WHERE qg.section_code = 'B5'
   ORDER BY qgi.sort_order;
   ```
   Expected: 1 group (B5 table), 3 items (Site, Area, Relation)

3. Check CTA v2 includes B5 projection:
   ```sql
   SELECT DISTINCT section_code
   FROM get_vsme_ctas_for_report_v2('{{REPORT_ID}}')
   WHERE section_code = 'B5';
   ```
   Expected: B5 row with total, completed, answered_count, etc.

UI VERIFICATION
───────────────

1. Test empty table (no rows added):
   - B5 section shows table header
   - "Add site" button visible
   - CTA shows Total = 1, Missing = 1 (synthetic row)

2. Test table-level N/A:
   - Click N/A toggle
   - Rows hidden (if user previously added any)
   - CTA shows Total = 3, N/A = 3, Missing = 0

3. Test adding complete row:
   - Select Site from dropdown
   - Enter Area (e.g., 50)
   - Select Relation (e.g., "Located in")
   - Click Save
   - Row persisted
   - CTA updates: Total = 1, Answered = 1, Missing = 0
   - Synthetic missing row disappears

4. Test partial row (Site only):
   - Select Site, leave Area empty, leave Relation empty
   - Click Save
   - Row persisted as draft
   - CTA still shows Total = 1, Missing = 1 (synthetic row not suppressed)

5. Test row deletion:
   - Delete row
   - CTA reverts to Total = 1, Missing = 1

6. Test row omit:
   - Add complete row
   - Click row menu → Omit
   - Row shows as omitted (amber text)
   - CTA: Omitted = 1, Answered = 0

RPC VERIFICATION
────────────────

1. Test save_repeatable_b5_site_answer:
   - Validate repeatable_instance_id reference
   - Persist Site + Area + Relation
   - Test partial saves (Site only, Area only)

2. Test delete_b5_site_instance:
   - Delete row
   - Verify no orphaned disclosure_answer records

3. Test CTA query:
   - Run get_vsme_ctas_for_report_v2 with B5 data
   - Verify projection logic (complete rows counted, partial rows excluded)
   - Verify synthetic row appears/disappears correctly

═══════════════════════════════════════════════════════════════════════════════
8. IMPLEMENTATION ROADMAP (Minimal Diff)
═══════════════════════════════════════════════════════════════════════════════

PHASE 1: DATA MODEL & QUESTIONS
────────────────────────────────
1. Create database/seed_b5_questions.sql
   - Insert 7 disclosure_question records
   - Insert question_group (B5 table header)
   - Insert 3 question_group_items (Site, Area, Relation)
   - Estimated lines: ~80

2. Create database/add_b5_repeatable_persistence.sql
   - RPC: save_repeatable_b5_site_answer
   - RPC: delete_b5_site_instance
   - Helper validation functions
   - Estimated lines: ~150

PHASE 2: CTA PROJECTION
───────────────────────
3. Modify database/get_vsme_ctas_for_report_v2 (add_b4_repeatable_pollutant_persistence.sql)
   - Add b5_site_questions, b5_active_sites, b5_sites_all_na, b5_table_empty_projection CTEs
   - Modify in_scope_questions to exclude B5 repeatable datapoints
   - Modify answer_states to union B5 projected rows
   - Update COMMENT
   - Estimated lines: ~120

PHASE 3: UI RENDERING
──────────────────────
4. Modify app/.../VsmeSectionClient.tsx
   - Add B5 table section (similar to B4 pollutant table)
   - Site selector, Area input, Relation dropdown
   - Row menu (Delete, Omit)
   - Table-level N/A toggle
   - Estimated lines: ~400–500 (similar to B4)

5. Optional: Create components/B5SiteTable.tsx
   - Extract B5 table rendering into dedicated component
   - Estimated lines: ~200

TOTAL ESTIMATED LINES:
  - SQL: ~350
  - TypeScript/React: ~400–700
  - Total: ~750–1,050 lines

CONSTRAINTS:
  - Preserve existing B1–B4 patterns exactly
  - No client-side completion logic
  - No client-side scope logic
  - RPC authoritative for all semantics

═══════════════════════════════════════════════════════════════════════════════
NEXT STEPS (User Decision)
═══════════════════════════════════════════════════════════════════════════════

1. Approve this audit and implementation plan
2. Confirm B5 semantics:
   - Per-row aggregation (not per-relation)?
   - Site selector loads from B1?
   - Summary fields optional or required?
3. Proceed with Phase 1 (data model & questions)
4. Then Phase 2 (CTA projection)
5. Then Phase 3 (UI rendering)

═══════════════════════════════════════════════════════════════════════════════
