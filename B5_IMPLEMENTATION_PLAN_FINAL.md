═══════════════════════════════════════════════════════════════════════════════
B5 IMPLEMENTATION PLAN – MINIMAL DIFF APPROACH
═══════════════════════════════════════════════════════════════════════════════

REVISED CRITICAL CORRECTIONS (from user requirements):

1. ✓ NO upfront parent question (XLS-style)
2. ✓ B5 row has OWN repeatable_instance_id (not B1's)
3. ✓ B5 row references B1 Site via linked_site_repeatable_instance_id
4. ✓ Simplified projection semantics (no per-relation/per-site aggregation)
5. ✓ Summary datapoints excluded from MVP
6. ✓ All completion logic stays RPC-authoritative (CTA v2)

═══════════════════════════════════════════════════════════════════════════════
A. MINIMAL PATCH PLAN
═══════════════════════════════════════════════════════════════════════════════

PHASE 1: DATABASE SCHEMA & QUESTIONS
────────────────────────────────────

FILE: database/seed_b5_questions.sql (NEW, ~150 lines)

Content:
  1. Create 3 disclosure_question rows for B5 repeatable datapoints
     - SiteLocatedInABiodiversitySensitiveArea (string)
     - SiteLocatedNearABiodiversitySensitiveArea (string)
     - AreaOfSiteInBiodiversitySensitiveArea (number, unit: ha)

  2. Create 1 question_group for B5 table header
     - code: 'B5_BIODIVERSITY_TABLE'
     - group_kind: 'block'
     - title: 'Sites in biodiversity-sensitive areas'

  3. Create 3 question_group_items linking questions to group
     - Role: 'entry' for all (not technical)
     - sort_order: 1, 2, 3

  4. Keep 4 summary datapoints as standalone questions (NOT repeatable)
     - These remain in question catalog but are NOT part of B5 table rendering
     - They are future/technical scope

Location: database/seed_b5_questions.sql

───────────────────────────────────────────────────────────────────────────────

PHASE 2: RPC PERSISTENCE & HELPERS
──────────────────────────────────

FILE: database/add_b5_repeatable_persistence.sql (NEW, ~200 lines)

Content:

  1. RPC: save_repeatable_b5_site_answer
     Signature:
       p_report_id: UUID
       p_question_id: UUID
       p_b5_repeatable_instance_id: UUID (B5's own identity)
       p_linked_site_repeatable_instance_id: UUID (reference to B1 site)
       p_value_text: TEXT (for Relation: "Located in" / "Located near")
       p_value_numeric: NUMERIC (for Area in ha)
       p_set_omitted: BOOLEAN (optional, default FALSE)
       p_clear: BOOLEAN (optional, default FALSE)

     Logic:
       - Validate p_b5_repeatable_instance_id exists in report_repeatable_instance (B5 row)
       - Validate p_linked_site_repeatable_instance_id exists in report_repeatable_instance (B1 row, if provided)
       - UPSERT into disclosure_answer using:
         * (report_id, question_id, repeatable_instance_id = p_b5_repeatable_instance_id)
       - Store linked_site_repeatable_instance_id in value_jsonb.linked_site_id (for display/reference)
       - Handle omitted_sensitive metadata
       - Preserve source metadata

  2. RPC: create_b5_site_instance
     Signature:
       p_report_id: UUID
       p_linked_site_repeatable_instance_id: UUID (reference to existing B1 Site)
       p_relation: TEXT ("Located in" or "Located near")

     Logic:
       - Create new report_repeatable_instance row
         * section_code: 'B5'
         * group_code: 'B5_BIODIVERSITY_TABLE'
         * axis_identifier: generated UUID
         * label: "{B1 Site label} — {Relation}" or similar
         * sort_order: next in sequence
       - Return created instance ID

  3. RPC: delete_b5_site_instance
     Signature:
       p_report_id: UUID
       p_b5_repeatable_instance_id: UUID

     Logic:
       - DELETE from report_repeatable_instance
       - CASCADE DELETE from disclosure_answer (all rows for this instance)

Location: database/add_b5_repeatable_persistence.sql

───────────────────────────────────────────────────────────────────────────────

PHASE 3: CTA v2 PROJECTION LOGIC
────────────────────────────────

FILE: database/add_b4_repeatable_pollutant_persistence.sql (MODIFIED)

Context: This file already contains get_vsme_ctas_for_report_v2 function

Changes: Add B5 projection CTEs at the same level as B4 projections

New CTEs (insert after B4 sections):

  1. b5_site_questions CTE
     – Identifies B5 repeatable datapoint IDs
     – Filters: vsme_datapoint_id IN ('SiteLocatedInABiodiversitySensitiveArea', 
                                      'SiteLocatedNearABiodiversitySensitiveArea',
                                      'AreaOfSiteInBiodiversitySensitiveArea')

  2. b5_active_instances CTE
     – Selects report_repeatable_instance rows where section_code = 'B5' and group_code = 'B5_BIODIVERSITY_TABLE'

  3. b5_active_sites CTE
     – For each B5 instance, check if all 3 repeatable datapoints are answered (non-empty, not N/A, not Omitted)
     – A COMPLETE row requires:
         * SiteLocatedInABiodiversitySensitiveArea: non-empty string
         * AreaOfSiteInBiodiversitySensitiveArea: non-null numeric
         * SiteLocatedNearABiodiversitySensitiveArea: non-empty string (one of the two relation choices filled)
         OR (if neither relation filled, row is incomplete/draft)

  4. b5_sites_all_na CTE
     – Boolean: checks if table-level N/A is set (non-repeatable level)
     – All three datapoints marked N/A at (report_id, question_id, repeatable_instance_id=NULL)

  5. b5_table_empty_projection CTE
     – If table empty AND not all-N/A, add synthetic missing row
     – Returns one fake datapoint row to represent "missing site disclosure"

  6. Update in_scope_questions WHERE clause
     – Exclude B5 repeatable datapoints from generic flow:
       WHERE NOT (datapoint_id IN b5_site_questions AND has_repeatable_instance)
       OR already have custom projection clause

  7. Update answer_states UNION
     – Append B5 projected rows:
       UNION ALL SELECT ... FROM b5_active_sites
       UNION ALL SELECT ... FROM b5_table_empty_projection

Location: In function get_vsme_ctas_for_report_v2 inside database/add_b4_repeatable_pollutant_persistence.sql
Estimated: ~80 lines of new SQL

───────────────────────────────────────────────────────────────────────────────

PHASE 4: UI RENDERING & INTERACTION
───────────────────────────────────

FILE: app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx (MODIFIED)

Context: Component already renders B1 Sites using repeatable pattern

Changes:

  1. Add Type definitions (after B4PollutantRow type):
     
     type B5SiteRow = {
       id: string;                            // B5 repeatable_instance_id
       linkedSiteInstanceId: string | null;   // reference to B1 Site
       linkedSiteLabel: string | null;        // display: "{street} — {city}"
       relationChoice: string;                // "Located in" or "Located near"
       area: string;                          // numeric in ha
       isOmitted?: boolean;
     };

  2. Add State hooks (similar to B4):
     
     const [b5Rows, setB5Rows] = useState<B5SiteRow[]>([]);
     const [b5AnswersByInstance, setB5AnswersByInstance] = useState<Record<string, Record<string, LocalAnswer>>>({});
     const [b5LoadingInstances, setB5LoadingInstances] = useState(false);
     const [b5OpenRowMenuId, setB5OpenRowMenuId] = useState<string | null>(null);
     const [b5SavedByRowId, setB5SavedByRowId] = useState<Record<string, boolean>>({});

  3. Add useEffect to load B5 instances (similar to B1 Sites pattern):
     
     – Fetch report_repeatable_instance where section_code='B5'
     – Fetch disclosure_answer for all B5 questions + these instances
     – Build b5Rows and b5AnswersByInstance
     – Load available B1 Sites for selector dropdown

  4. Add helper functions:
     
     const addB5Row = async () => {
       // Call create_b5_site_instance RPC
       // Add row to b5Rows state
     }

     const removeB5Row = async (instanceId: string) => {
       // Call delete_b5_site_instance RPC
       // Remove from state
     }

     const saveB5Answer = async (instanceId: string, questionId: string, value: string | number | undefined) => {
       // Call save_repeatable_b5_site_answer RPC
       // Update local state
       // Refresh CTA
     }

     const toggleB5Omitted = async (instanceId: string, questionId: string, nextOmitted: boolean) => {
       // Call save_repeatable_b5_site_answer with p_set_omitted
       // Update state
       // Refresh CTA
     }

  5. Add rendering logic in main render tree:
     
     – Check if current section is B5
     – Render table header: "Sites in biodiversity-sensitive areas"
     – Render "Add site" button
     – For each B5 row:
       * Site selector (dropdown, shows "B1 site address — city")
       * Area input (numeric, ha)
       * Relation selector (dropdown: "Located in" / "Located near")
       * Row menu (Omit button)
     – Render table-level N/A toggle (like B4)

Location: app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx
Estimated: ~400–500 lines (mirroring B4 pollutant table rendering)

═══════════════════════════════════════════════════════════════════════════════
B. AFFECTED FILES (SUMMARY)
═══════════════════════════════════════════════════════════════════════════════

Database:
  1. database/seed_b5_questions.sql                      [NEW]
  2. database/add_b5_repeatable_persistence.sql          [NEW]
  3. database/add_b4_repeatable_pollutant_persistence.sql [MODIFY get_vsme_ctas_for_report_v2]

UI:
  1. app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx [MODIFY]

Documentation (if needed):
  1. docs/00_CONTEXT.md [ADD section 21: B5 Repeatable Projection Pattern]

═══════════════════════════════════════════════════════════════════════════════
C. SQL CHANGES REQUIRED
═══════════════════════════════════════════════════════════════════════════════

Key SQL Patterns:

1. B5 repeatable persistence identity:
   – (report_id, question_id, repeatable_instance_id) = (?, ?, p_b5_repeatable_instance_id)
   – Store linked B1 site ref in value_jsonb.linked_site_id

2. B5 projection CTEs (simplified):

   b5_active_sites AS (
     SELECT
       da1.repeatable_instance_id as b5_instance_id,
       COUNT(DISTINCT CASE 
         WHEN da1.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea' 
              AND da1.value_text IS NOT NULL 
              AND da1.value_jsonb->>'na' IS NOT 'true'
              AND da1.value_jsonb->>'omitted_sensitive' IS NOT 'true'
         THEN 1 
       END) as relation_answered,
       COUNT(DISTINCT CASE 
         WHEN da2.vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
              AND da2.value_numeric IS NOT NULL
              AND da2.value_jsonb->>'na' IS NOT 'true'
              AND da2.value_jsonb->>'omitted_sensitive' IS NOT 'true'
         THEN 1 
       END) as area_answered,
       COUNT(DISTINCT CASE 
         WHEN da3.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
              AND da3.value_text IS NOT NULL
              AND da3.value_jsonb->>'na' IS NOT 'true'
              AND da3.value_jsonb->>'omitted_sensitive' IS NOT 'true'
         THEN 1 
       END) as relation_near_answered
     FROM report_repeatable_instance rri
     LEFT JOIN disclosure_answer da1 ON ... (join logic)
     LEFT JOIN disclosure_answer da2 ON ...
     LEFT JOIN disclosure_answer da3 ON ...
     WHERE rri.report_id = p_report_id
       AND rri.section_code = 'B5'
       AND rri.group_code = 'B5_BIODIVERSITY_TABLE'
     GROUP BY da1.repeatable_instance_id
   )

3. Definition of "COMPLETE B5 row":
   – relation_answered > 0 AND area_answered > 0
   – OR (both are 0 but row is marked omitted)

4. Synthetic missing row:
   – If no active B5 instances exist AND table not all-N/A, return 1 fake row

═══════════════════════════════════════════════════════════════════════════════
D. REACT/TS CHANGES REQUIRED
═══════════════════════════════════════════════════════════════════════════════

Key Patterns (mirror B4 exactly):

1. Load B5 instances on mount:
   – Fetch from report_repeatable_instance (section_code='B5')
   – Fetch from disclosure_answer for all B5 datapoint questions
   – Build state: b5AnswersByInstance

2. Site selector dropdown:
   – Source: existing B1 Site instances
   – Query: report_repeatable_instance where section_code='B1' and group_code=sitesGroupCode
   – Display: "{address} — {city}"
   – Store: linked_site_repeatable_instance_id

3. Area input:
   – type="number"
   – No unit conversion (ha only)
   – onBlur: call saveB5Answer

4. Relation selector:
   – <select> with 2 options:
     * "Located in biodiversity sensitive area"
     * "Located near biodiversity sensitive area"
   – onBlur: call saveB5Answer

5. Row menu (3-dot):
   – Omit button (same as B4)
   – Calls toggleB5Omitted

6. Table-level N/A toggle:
   – Same as B4 N/A logic
   – Applies to all three repeatable datapoints at non-repeatable level

7. Add/Remove row buttons:
   – Same pattern as B1 Sites

═══════════════════════════════════════════════════════════════════════════════
E. EDGE CASES & SIDE EFFECTS
═══════════════════════════════════════════════════════════════════════════════

1. B1 Site Deleted
   – B5 rows with linked_site_repeatable_instance_id pointing to deleted site
   – Mitigation: Add CASCADE DELETE on report_repeatable_instance.id
   – B5 rows auto-deleted when B1 site deleted

2. Partial Row (Site selected, but Area/Relation empty)
   – Treated as draft, not Missing
   – Does NOT suppress synthetic missing row
   – Saved as-is in DB

3. Duplicate Sites (Same B1 site referenced in multiple B5 rows)
   – Allowed by design
   – Each row can have different relation choice
   – No uniqueness constraint

4. Site Selector Performance
   – If report has 100+ B1 Sites, dropdown is slow
   – Mitigation: Implement search/filter in dropdown (future optimization)
   – MVP: Show all, accept potential slowness

5. N/A State Conflict
   – User marks table N/A, then adds row
   – Mitigation: Auto-unmark N/A when first row added (similar to B4 Omit behavior)
   – Or: Show warning, let user choose

6. Table-Level N/A Semantics
   – If table.na=true, all rows ignored in CTA
   – User can still see and edit rows (they're just not counted)
   – No auto-clearing of rows when N/A is toggled

═══════════════════════════════════════════════════════════════════════════════
F. VERIFICATION STEPS
═══════════════════════════════════════════════════════════════════════════════

DATABASE VERIFICATION
─────────────────────

1. Check questions created:
   SELECT id, vsme_datapoint_id, section_code 
   FROM disclosure_question 
   WHERE section_code = 'B5' 
     AND vsme_datapoint_id IN (
       'SiteLocatedInABiodiversitySensitiveArea',
       'SiteLocatedNearABiodiversitySensitiveArea',
       'AreaOfSiteInBiodiversitySensitiveArea'
     )
   ORDER BY vsme_datapoint_id;
   Expected: 3 rows

2. Check question group:
   SELECT qg.id, qg.code, COUNT(qgi.id) as item_count
   FROM question_group qg
   LEFT JOIN question_group_item qgi ON qg.id = qgi.group_id
   WHERE qg.section_code = 'B5'
   GROUP BY qg.id;
   Expected: 1 group with 3 items

3. Check CTA includes B5 projection:
   SELECT section_code, total, completed
   FROM get_vsme_ctas_for_report_v2('{{REPORT_ID}}')
   WHERE section_code = 'B5';
   Expected: B5 row with section totals

UI VERIFICATION
───────────────

1. Empty table (no rows added):
   – B5 section appears in report
   – Table shows "Add site" button
   – CTA shows: Total=1, Missing=1 (synthetic row)

2. Add row:
   – Select Site from dropdown
   – Enter Area (e.g., 50)
   – Select Relation ("Located in")
   – Click Save
   – CTA updates: Total=1, Answered=1, Missing=0

3. Partial row (Site only, no Area/Relation):
   – Save row
   – CTA still shows: Total=1, Missing=1 (synthetic row not suppressed)

4. Table N/A:
   – Toggle N/A on
   – Rows hidden/dimmed
   – CTA shows: Total=3, N/A=3, Answered=0

5. Omit row:
   – Add complete row
   – Click row menu → Omit
   – Row marked amber "Omitted due to sensitive/confidential information"
   – CTA: Omitted=1, Answered=0

RPC VERIFICATION
────────────────

1. Create B5 instance via RPC
2. Save B5 answer with linked B1 site reference
3. Verify disclosure_answer row has correct repeatable_instance_id
4. Verify value_jsonb.linked_site_id matches B1 reference
5. Delete B5 instance, verify cascade cleanup

═══════════════════════════════════════════════════════════════════════════════
G. DEPLOYMENT SEQUENCE
═══════════════════════════════════════════════════════════════════════════════

1. Apply database/seed_b5_questions.sql
   – Creates disclosure_question rows
   – Creates question_group and question_group_items

2. Apply database/add_b5_repeatable_persistence.sql
   – Creates save/create/delete RPCs

3. Apply database/add_b4_repeatable_pollutant_persistence.sql changes
   – Modifies get_vsme_ctas_for_report_v2 with B5 CTEs

4. Deploy UI changes to VsmeSectionClient.tsx
   – Renders B5 table on page load

5. Test end-to-end in staging

═══════════════════════════════════════════════════════════════════════════════
H. CONSTRAINTS & NON-NEGOTIABLES
═══════════════════════════════════════════════════════════════════════════════

✓ NO upfront parent question
✓ NO client-side completion logic
✓ NO client-side scope logic
✓ Repeatable answer model contract preserved
✓ Metadata merge semantics unchanged
✓ RPC-authoritative CTA v2
✓ Minimal diff only
✓ No refactoring unrelated code
✓ B4 UX pattern followed exactly

═══════════════════════════════════════════════════════════════════════════════
