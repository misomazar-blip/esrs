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

FILE: database/seed_b5_questions.sql (NEW, ~100 lines)

Content:
  1. Create 2 disclosure_question rows for B5 repeatable completion datapoints
     - AreaOfSiteInBiodiversitySensitiveArea (number, unit: ha)
     - SiteLocatedInABiodiversitySensitiveArea (boolean, labeled as "Located in area")
     - SiteLocatedNearABiodiversitySensitiveArea (boolean, labeled as "Located near area")
       * Note: These 3 questions/datapoints already exist in vsme_datapoint catalog
       * Seed only creates disclosure_question rows linking them to B5 section

  2. Create 1 question_group for B5 table header
     - code: 'B5_BIODIVERSITY_TABLE'
     - group_kind: 'block'
     - title: 'Sites in biodiversity-sensitive areas'

  3. Create 3 question_group_items linking questions to group
     - Role: 'entry' for all (not technical)
     - sort_order: 1 (Area), 2 (Located in), 3 (Located near)

  4. IdentifierOfSitesInBiodiversitySensitiveAreasTypedAxis
     - Already exists in catalog (technical/axis metadata)
     - Used to link B5 row to B1 site via value_jsonb.linked_site_id
     - NOT rendered in UI, not completion-bearing

  5. Keep 4 summary datapoints as standalone questions (NOT repeatable)
     - These remain in question catalog but are NOT part of B5 table rendering
     - They are future/technical scope

Location: database/seed_b5_questions.sql

───────────────────────────────────────────────────────────────────────────────

PHASE 2: RPC PERSISTENCE & HELPERS
──────────────────────────────────

FILE: database/add_b5_repeatable_persistence.sql (NEW, ~250 lines)

Content:

  1. RPC: upsert_b5_repeatable_row (CORRECTED: ROW-CENTRIC, NO p_question_id)
     
     Reason for change:
       - One UI action updates Area + Relation (2 booleans) + Site metadata + Omit state
       - Relation dropdown is ONE UI control persisting TWO datapoints atomically
       - Omit applies to all 3 datapoints atomically
       - This is a composite row state operation, not single-question save
     
     Signature:
       p_report_id: UUID
       p_b5_repeatable_instance_id: UUID (B5's own identity)
       p_linked_site_repeatable_instance_id: UUID (reference to B1 site, for metadata linkage)
       p_area_numeric: NUMERIC (for Area in ha, or NULL to leave unchanged)
       p_relation_choice: TEXT ("in", "near", "clear", or NULL - VALIDATED only)
       p_set_omitted: BOOLEAN (optional, default FALSE - marks all 3 datapoints omitted)
       p_clear_row: BOOLEAN (optional, default FALSE - clears all row state, preserves instance)

     Validation (CRITICAL):
       - p_relation_choice must be one of: 'in', 'near', 'clear', NULL
       - Any other value raises exception (prevents UI drift, typos, invalid boolean combinations)
       - Never persist or accept FALSE/FALSE state
     
     Logic:
       - Validate p_b5_repeatable_instance_id exists in report_repeatable_instance (B5 row)
       
       - Area Persistence (AreaOfSiteInBiodiversitySensitiveArea):
         * If p_area_numeric is provided:
           - UPSERT value_numeric = p_area_numeric
           - UPSERT value_jsonb.unit = 'ha' (hardcoded, override catalog if needed)
         * If p_clear_row=true: set value_numeric = NULL
         * If p_set_omitted=true: mark omitted without clearing value
       
       - Relation Persistence (SiteLocatedInABiodiversitySensitiveArea + SiteLocatedNearABiodiversitySensitiveArea):
         * If p_relation_choice = 'in':
           - UPSERT SiteLocatedInABiodiversitySensitiveArea = true
           - UPSERT SiteLocatedNearABiodiversitySensitiveArea = false (atomic)
         * Else if p_relation_choice = 'near':
           - UPSERT SiteLocatedInABiodiversitySensitiveArea = false
           - UPSERT SiteLocatedNearABiodiversitySensitiveArea = true (atomic)
         * Else if p_relation_choice = 'clear' or NULL (empty/unset):
           - UPSERT SiteLocatedInABiodiversitySensitiveArea = NULL
           - UPSERT SiteLocatedNearABiodiversitySensitiveArea = NULL (atomic, NEVER false/false)
         * If p_clear_row=true: set both to NULL
         * If p_set_omitted=true: mark omitted without clearing values
       
       - Site Metadata (linked_site_id in value_jsonb):
         * Store p_linked_site_repeatable_instance_id in value_jsonb.linked_site_id
         * Metadata linkage only (not completion-bearing)
         * If p_clear_row=true: clear linked site metadata
         * Duplicate sites allowed (same B1 site in multiple B5 rows)
       
       - Omit Flag (all 3 datapoints):
         * If p_set_omitted=true:
           - Mark all 3 datapoints omitted atomically
           - Preserve typed values where applicable
           - Row counts as Omitted in CTA projection
         * If p_clear_row=true:
           - Clear omitted metadata
           - Clear all typed values (area + relation)
           - Clear site metadata linkage
           - Preserve the B5 repeatable instance row itself (NOT deleted)
       
       - Clear Row vs Delete (IMPORTANT):
         * p_clear_row=true clears row state (all fields NULL/empty) but row instance remains
         * delete_b5_site_instance(RPC) deletes entire row instance (separate operation)
         * This separation ensures explicit API semantics and prevents accidental deletes
       
       - Handle source metadata & versioning as needed per disclosure_answer schema

  2. RPC: create_b5_site_instance
     Signature:
       p_report_id: UUID
       p_linked_site_repeatable_instance_id: UUID (reference to existing B1 Site)

     Logic:
       - Create new report_repeatable_instance row
         * section_code: 'B5'
         * group_code: 'B5_BIODIVERSITY_TABLE'
         * axis_identifier: generated UUID
         * label: "{B1 Site label}" (or similar, relation not in label yet)
         * sort_order: next in sequence
       - Store p_linked_site_repeatable_instance_id in metadata (for UI display)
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

  1. b5_completion_questions CTE
     – Identifies 3 B5 repeatable datapoint IDs (completion-bearing only)
     – Filters: vsme_datapoint_id IN ('SiteLocatedInABiodiversitySensitiveArea', 
                                      'SiteLocatedNearABiodiversitySensitiveArea',
                                      'AreaOfSiteInBiodiversitySensitiveArea')

  2. b5_active_instances CTE
     – Selects report_repeatable_instance rows where section_code = 'B5' and group_code = 'B5_BIODIVERSITY_TABLE'

  3. b5_active_sites CTE (COMPLETE row detection)
     – For each B5 instance, check if all 3 repeatable datapoints are answered correctly
     – A COMPLETE row requires:
         * AreaOfSiteInBiodiversitySensitiveArea: non-null numeric (any value > 0 or >= 0 per policy)
         * SiteLocatedInABiodiversitySensitiveArea: true (AND the other must be false)
         * SiteLocatedNearABiodiversitySensitiveArea: false (when LocationIn is true)
         OR (in vice versa: in=false, near=true)
         * Both must have non-null values (TRUE/FALSE pair, NEVER NULL/NULL)
       – If any field is NULL, blank, N/A, or Omitted → INCOMPLETE (draft only)
       – Important: INCOMPLETE rows are NOT included in CTA projection (not Missing, not Answered)

  4. b5_sites_all_na CTE
     – Boolean: checks if table-level N/A is set (non-repeatable level)
     – All three datapoints marked N/A at (report_id, question_id, repeatable_instance_id=NULL)

  5. b5_table_empty_projection CTE
     – Synthetic missing row logic (CRITICAL):
       * If NO COMPLETE rows exist AND table not all-N/A → add 1 synthetic Missing row
       * If ONLY partial/draft rows exist (no complete rows) AND not all-N/A → STILL add 1 synthetic Missing row
       * Partial rows are ignored; they do NOT count as completion
       * Synthetic row represents: "need at least one complete disclosure"

  6. Update in_scope_questions WHERE clause
     – Exclude B5 repeatable datapoints from generic flow:
       WHERE NOT (datapoint_id IN b5_completion_questions AND has_repeatable_instance)
       OR already have custom projection clause

  7. Update answer_states UNION
     – Append B5 projected rows:
       UNION ALL SELECT ... FROM b5_active_sites
       UNION ALL SELECT ... FROM b5_table_empty_projection

Location: In function get_vsme_ctas_for_report_v2 inside database/add_b4_repeatable_pollutant_persistence.sql
Estimated: ~80 lines of new SQL

RENDERING SUPPRESSION REQUIREMENT (UI LAYER ONLY):
  - Composite datapoints marked with config_jsonb->>'composite_datapoint' = 'true' (UI hint only)
  - RPC layer (get_vsme_questions_for_report_v2): NO FILTERING - returns all datapoints
  - B5 UI component: suppress standalone rendering for these datapoint_ids:
    * 'SiteLocatedInABiodiversitySensitiveArea'
    * 'SiteLocatedNearABiodiversitySensitiveArea'
  - B5 component loads them explicitly by datapoint_id for composite dropdown
  - Keep RPC authoritative, move rendering logic to UI layer only

───────────────────────────────────────────────────────────────────────────────

PHASE 4: UI RENDERING & INTERACTION
───────────────────────────────────

FILE: app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx (MODIFIED)

Context: Component already renders B1 Sites using repeatable pattern

Changes:

  1. Add Type definitions (after B4PollutantRow type):
     
     type B5SiteRow = {
       id: string;                            // B5 repeatable_instance_id
       linkedSiteInstanceId: string | null;   // reference to B1 Site (metadata, not completion-bearing)
       linkedSiteLabel: string | null;        // display: "{street} — {city}"
       relationChoice: "in" | "near" | null; // UI selector; persists to two boolean datapoints
       area: string | null;                   // numeric in ha (with unit='ha' metadata)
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

     const saveB5Answer = async (instanceId: string, linkedSiteId: string | null, areaValue?: number, relationChoice?: "in" | "near" | null) => {
       // Single row-level RPC call (not question-specific)
       // Call upsert_b5_repeatable_row with:
       //   - p_b5_repeatable_instance_id = instanceId
       //   - p_linked_site_repeatable_instance_id = linkedSiteId
       //   - p_area_numeric = areaValue (or undefined to not update Area)
       //   - p_relation_choice = relationChoice ('in', 'near', 'clear', or null)
       // RPC handles dual-persist of both relation booleans atomically + Area + metadata in one call
       // Update local state
       // Refresh CTA
     }

     const toggleB5Omitted = async (instanceId: string, nextOmitted: boolean) => {
       // Call upsert_b5_repeatable_row with p_set_omitted = nextOmitted
       // Row-level RPC applies omit to all three datapoints atomically
       // Update state
       // Refresh CTA
     }

  5. Add rendering logic in main render tree:
     
     – Check if current section is B5
     – Render table header: "Sites in biodiversity-sensitive areas"
     – Render "Add site" button
     – For each B5 row:
       * Site selector (dropdown, shows "B1 site address — city", UX/metadata only, not completion-bearing)
       * Area input (numeric, ha only, unit='ha' in persistence)
       * Relation selector (ONE dropdown: "Located in" / "Located near", persists to TWO boolean datapoints)
       * Row menu (Omit button; omits all three datapoints)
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

2. B5 projection CTEs (simplified, dual-boolean logic):

   b5_active_sites AS (
     SELECT
       da_area.repeatable_instance_id as b5_instance_id,
       CASE 
         WHEN da_area.value_numeric IS NOT NULL
              AND da_area.value_jsonb->>'na' IS NOT 'true'
              AND da_area.value_jsonb->>'omitted_sensitive' IS NOT 'true'
              AND (
                (da_in.value_boolean = true AND da_near.value_boolean = false)
                OR (da_in.value_boolean = false AND da_near.value_boolean = true)
              )
         THEN 1 
         ELSE 0 
       END as is_complete
     FROM report_repeatable_instance rri
     LEFT JOIN disclosure_answer da_area ON 
       rri.report_id = da_area.report_id
       AND da_area.repeatable_instance_id = rri.id
       AND da_area.vsme_datapoint_id = 'AreaOfSiteInBiodiversitySensitiveArea'
     LEFT JOIN disclosure_answer da_in ON 
       rri.report_id = da_in.report_id
       AND da_in.repeatable_instance_id = rri.id
       AND da_in.vsme_datapoint_id = 'SiteLocatedInABiodiversitySensitiveArea'
     LEFT JOIN disclosure_answer da_near ON 
       rri.report_id = da_near.report_id
       AND da_near.repeatable_instance_id = rri.id
       AND da_near.vsme_datapoint_id = 'SiteLocatedNearABiodiversitySensitiveArea'
     WHERE rri.report_id = p_report_id
       AND rri.section_code = 'B5'
       AND rri.group_code = 'B5_BIODIVERSITY_TABLE'
   )

3. Definition of "COMPLETE B5 row":
   – Area: non-null, not N/A, not Omitted
   – Relation: exactly ONE boolean is TRUE (the other is FALSE, NOT NULL)
   – Both conditions required
   – If either field is NULL, draft, or incomplete → NOT counted as Complete or Missing

4. Synthetic missing row logic:
   – Triggered when:
     * NO COMPLETE rows exist (table may have partial/draft rows)
     * AND table not all-N/A
   – Returns 1 synthetic Missing row
   – Does NOT count each partial row as Missing (only the synthetic row appears)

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
   – METADATA/LINKAGE ONLY: Not completion-bearing, not counted in CTA
   – onChange: if new site selected, update row label, preserve existing answers

3. Area input:
   – type="number"
   – No unit conversion (ha only)
   – Persist with unit='ha' metadata (override catalog default m2 if found)
   – onBlur: call saveB5Answer

4. Relation selector (CRITICAL dual-persistence):
   – <select> with 2 options + empty state:
     * (empty) — neither boolean set (draft state)
     * "Located in biodiversity sensitive area" → persists SiteLocatedInABiodiversitySensitiveArea=true, SiteLocatedNearABiodiversitySensitiveArea=false
     * "Located near biodiversity sensitive area" → persists SiteLocatedInABiodiversitySensitiveArea=false, SiteLocatedNearABiodiversitySensitiveArea=true
   – onChange: call saveB5Answer with p_relation_choice and RPC handles dual-persist
   – NEVER call two separate saves (RPC must atomic dual-persist)

5. Row menu (3-dot):
   – Omit button (same as B4)
   – Calls toggleB5Omitted, which omits ALL three datapoints (Area + both booleans)
   – Appears amber "Omitted due to sensitive/confidential information"

6. Table-level N/A toggle:
   – Same as B4 N/A logic
   – Applies to all three repeatable datapoints at non-repeatable level (report_id, question_id, repeatable_instance_id=NULL)
   – User can set N/A only if table has no rows OR all rows are drafts

7. Add/Remove row buttons:
   – Same pattern as B1 Sites
   – Add opens Site selector dropdown, creates B5 row
   – Remove deletes row + all its answers

═══════════════════════════════════════════════════════════════════════════════
E. EDGE CASES & SIDE EFFECTS
═══════════════════════════════════════════════════════════════════════════════

1. B1 Site Deleted
   – B5 rows with linked_site_repeatable_instance_id pointing to deleted site
   – Mitigation: Add CASCADE DELETE on report_repeatable_instance.id
   – B5 rows auto-deleted when B1 site deleted

2. Partial Row (Area or Relation incomplete, Site selected or empty)
   – Treated as draft, not Missing
   – Does NOT suppress synthetic missing row
   – Site selector is metadata, not completion-bearing
   – Saved as-is in DB (partial persistence allowed)

3. Duplicate Sites (Same B1 site referenced in multiple B5 rows)
   – Allowed by design (site selector is metadata only, no uniqueness)
   – Each row can have different relation choice (in vs near)
   – Multiple rows per site support different disclosure scenarios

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
   Expected: 3 rows (3 completion-bearing datapoints)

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
