═══════════════════════════════════════════════════════════════════════════════
B5 IMPLEMENTATION – CRITICAL CORRECTIONS REFERENCE
═══════════════════════════════════════════════════════════════════════════════

This document captures the key architectural corrections applied to the B5 
implementation plan. These are NOT suggestions — they are binding requirements 
for implementation.

═══════════════════════════════════════════════════════════════════════════════
1. DATAPOINT USAGE
═══════════════════════════════════════════════════════════════════════════════

RULE: Do NOT create new Relation datapoint

WHY: The relation concept (Located In vs Located Near) is represented by TWO 
existing boolean datapoints in the catalog. Persist a single UI dropdown choice 
into both datapoints atomically.

EXISTING DATAPOINTS (use only these, do NOT create new ones):
  - AreaOfSiteInBiodiversitySensitiveArea (numeric, type: number, unit: ha)
  - SiteLocatedInABiodiversitySensitiveArea (boolean, represents "Located in")
  - SiteLocatedNearABiodiversitySensitiveArea (boolean, represents "Located near")
  - IdentifierOfSitesInBiodiversitySensitiveAreasTypedAxis (technical/axis metadata)

DATABASE SEED ACTION:
  - Create disclosure_question rows linking the 3 existing datapoints to B5 section
  - Do NOT create new vsme_datapoint rows

═══════════════════════════════════════════════════════════════════════════════
2. DUAL-PERSISTENCE MODEL (CRITICAL)
═══════════════════════════════════════════════════════════════════════════════

RULE: Single UI Relation dropdown → Atomic dual-persist to TWO boolean datapoints

UI STATES (CORRECTED):
  1. (empty/unset) — both booleans = NULL (NOT FALSE/FALSE)
  2. "Located in biodiversity sensitive area" — in=true, near=false
  3. "Located near biodiversity sensitive area" — in=false, near=true

RPC BEHAVIOR (CORRECTED):
  - When user selects "in" (or changes from "near" to "in"):
    * save SiteLocatedInABiodiversitySensitiveArea = true
    * save SiteLocatedNearABiodiversitySensitiveArea = false
    * BOTH in SINGLE transaction (atomic)
  
  - When user selects "near" (or changes from "in" to "near"):
    * save SiteLocatedInABiodiversitySensitiveArea = false
    * save SiteLocatedNearABiodiversitySensitiveArea = true
    * BOTH in SINGLE transaction (atomic)
  
  - When user CLEARS relation (reverts to empty/unset):
    * save SiteLocatedInABiodiversitySensitiveArea = NULL
    * save SiteLocatedNearABiodiversitySensitiveArea = NULL
    * BOTH in SINGLE transaction (atomic)
    * NEVER persist FALSE/FALSE for empty state

UI CONSTRAINT: ONE RPC call per row state change
  - Wrong: saveB5Answer(..., inQuestionId, true); saveB5Answer(..., nearQuestionId, false)
  - Right: upsertB5Row(..., relation_choice='in') [RPC handles dual-persist + area + metadata atomically]

═══════════════════════════════════════════════════════════════════════════════
3. SITE SELECTOR – METADATA LINKAGE ONLY
═══════════════════════════════════════════════════════════════════════════════

RULE: Site selector is UX/linkage metadata, NOT a completion-bearing datapoint

CONSEQUENCES:
  - Site selection is NOT a disclosure_question (not counted in CTA totals)
  - Site reference stored in value_jsonb.linked_site_id (metadata linkage)
  - No omit/N/A logic applied to site selector
  - Duplicate sites allowed (same B1 site in multiple B5 rows)
  - Dropping site selector (or leaving empty) does NOT affect row completion

COMPLETION LOGIC:
  - Row is COMPLETE if and only if:
    * Area is non-null (and not N/A, not Omitted)
    * Relation is set (one boolean true, other false)
  - Site selector state is IRRELEVANT to completeness

UI BEHAVIOR:
  - Site selector dropdown appears in table row
  - User can select a B1 site
  - But row can be "complete" even if site selector is empty (edge case)
  - Site selection is convenience/context only, not mandatory for completion

═══════════════════════════════════════════════════════════════════════════════
4. AREA UNIT – HA ONLY, NO CONVERSION
═══════════════════════════════════════════════════════════════════════════════

RULE: Area unit must be ha only. Persist unit='ha' in metadata.

DATABASE SPECIFICATION:
  - vsme_datapoint_id: 'AreaOfSiteInBiodiversitySensitiveArea'
  - type: numeric (decimal)
  - unit: 'ha' (HARDCODED, not m2 or other units)
  
DATABASE SEED:
  - Check catalog for existing datapoint entry
  - If current unit is 'm2' or other, override to 'ha' in seed
  - Ensure question metadata specifies unit: 'ha'

UI IMPLEMENTATION:
  - <input type="number" placeholder="e.g., 50" />
  - NEVER show unit selector dropdown
  - NEVER convert from m2 to ha or vice versa
  - HARDCODE: unit is always ha

PERSISTENCE:
  - Store value_numeric in disclosure_answer.value_numeric
  - Add unit='ha' to value_jsonb metadata
  - No conversion logic

═══════════════════════════════════════════════════════════════════════════════
5. COMPLETION SEMANTICS – 3 DATAPOINTS, MUTUAL EXCLUSIVITY
═══════════════════════════════════════════════════════════════════════════════

RULE: Row is COMPLETE when all 3 completion-bearing datapoints are correctly answered (CORRECTED)

COMPLETION-BEARING DATAPOINTS:
  1. AreaOfSiteInBiodiversitySensitiveArea (must be non-null numeric, any value >= 0)
  2. SiteLocatedInABiodiversitySensitiveArea (must be true OR false, NOT null)
  3. SiteLocatedNearABiodiversitySensitiveArea (must be true OR false, NOT null, and OPPOSITE of #2)

COMPLETENESS RULES (CORRECTED):
  - Area: non-null numeric AND not N/A AND not Omitted
  - Relation: exactly ONE boolean is TRUE, the other is FALSE (not both NULL)
    * Both NULL = incomplete (unset relation state)
    * Both FALSE = INVALID (RPC must prevent this)
    * Both TRUE = INVALID (should never occur)
    * Exactly one TRUE, one FALSE = COMPLETE
  - Site selector: irrelevant to completeness

CTA PROJECTION (CORRECTED):
  - Complete rows appear as answered items in section CTA
  - Partial/incomplete rows are IGNORED by CTA (not counted as Missing, not as Answered)
  - Synthetic missing row added ONLY if:
    * NO COMPLETE rows exist (table may have only partial/draft rows)
    * AND table not all-N/A
  - Result: only 1 Missing item (synthetic row), not per-partial-row Missing items

═══════════════════════════════════════════════════════════════════════════════
6. QUESTION GROUP & ORDERING
═══════════════════════════════════════════════════════════════════════════════

STRUCTURE:
  - 1 question_group (code: 'B5_BIODIVERSITY_TABLE', group_kind: 'block')
  - 3 question_group_items linking the 3 questions to this group

SORT ORDER:
  - sort_order 1: AreaOfSiteInBiodiversitySensitiveArea
  - sort_order 2: SiteLocatedInABiodiversitySensitiveArea
  - sort_order 3: SiteLocatedNearABiodiversitySensitiveArea

ROLE:
  - All three items: role='entry' (not technical)

═══════════════════════════════════════════════════════════════════════════════
7. UI RENDERING ORDER
═══════════════════════════════════════════════════════════════════════════════

TABLE COLUMNS (left to right):
  1. Site selector (dropdown, metadata linkage only)
  2. Area input (numeric, ha)
  3. Relation selector (dropdown, dual-persist to two booleans)
  4. Row menu (3-dot button, Omit option)

CONSTRAINTS:
  - Site selector: appears but is metadata only
  - Area: always visible, numeric input
  - Relation: dropdown with empty + "in" + "near" options
  - Omit button: omits all three datapoints when clicked

═══════════════════════════════════════════════════════════════════════════════
8. RPC SIGNATURE & ROW-LEVEL PERSISTENCE (CORRECTED)
═══════════════════════════════════════════════════════════════════════════════

RPC NAME: upsert_b5_repeatable_row (or save_b5_repeatable_row)

REASON FOR ROW-CENTRIC DESIGN:
  - One UI action updates: Area + Relation (2 booleans) + Site metadata + Omit state
  - Relation dropdown is ONE UI control persisting TWO datapoints atomically
  - Omit applies to all 3 datapoints atomically
  - This is a composite row state operation, not a single-question save

SIGNATURE (CORRECTED & REFINED):
upsert_b5_repeatable_row(
  p_report_id uuid,
  p_b5_repeatable_instance_id uuid,
  p_linked_site_repeatable_instance_id uuid,
  p_area_numeric numeric,
  p_relation_choice text, -- 'in', 'near', 'clear', or NULL (validated only)
  p_set_omitted boolean default false,
  p_clear_row boolean default false
)

PERSISTENCE LOGIC:

  Validation (CRITICAL):
    - p_relation_choice must be one of: 'in', 'near', 'clear', NULL
    - Any other value raises exception (prevents UI drift, typos, invalid states)
    - Never allows or accepts FALSE/FALSE state (invalid combination)
  
  Area (AreaOfSiteInBiodiversitySensitiveArea):
    - UPSERT value_numeric = p_area_numeric (if provided)
    - UPSERT value_jsonb.unit = 'ha' (hardcoded)
    - If p_clear_row=true: set value_numeric=NULL
    - If p_set_omitted=true: mark omitted without clearing value
  
  Relation (SiteLocatedInABiodiversitySensitiveArea + SiteLocatedNearABiodiversitySensitiveArea):
    - If p_relation_choice = 'in':
      * UPSERT In = true, Near = false (atomic)
    - Else if p_relation_choice = 'near':
      * UPSERT In = false, Near = true (atomic)
    - Else if p_relation_choice = 'clear' or NULL:
      * UPSERT In = NULL, Near = NULL (atomic, NEVER false/false)
    - If p_clear_row=true: set both to NULL
    - If p_set_omitted=true: mark omitted without clearing values
  
  Site Metadata (linked_site_id in value_jsonb):
    - Store p_linked_site_repeatable_instance_id in linkage
    - Site selector remains metadata/linkage only (not completion-bearing)
    - If p_clear_row=true: clear linked site metadata
    - Duplicate sites allowed (same B1 site in multiple B5 rows)
  
  Omit Flag (all 3 datapoints):
    - If p_set_omitted=true:
      * Mark all 3 datapoints omitted atomically
      * Preserve typed values where applicable
      * Row counts as Omitted in CTA projection
    - If p_clear_row=true:
      * Clear omitted metadata
      * Clear all typed values (area + relation)
      * Clear site metadata linkage
      * Preserve the B5 repeatable instance row itself (NOT deleted)
  
  Clear Row vs Delete (IMPORTANT DISTINCTION):
    - p_clear_row=true: Clears row state (area, relation, omitted, linkage) but row instance remains
    - delete_b5_site_instance: Deletes the row instance entirely (separate RPC)
    - This separation ensures explicit API semantics and prevents accidental deletes
    - Result of p_clear_row: row instance exists but all fields are NULL/empty
    - Result of delete: row instance and all answers are gone
  
  Note: p_question_id removed (this is row-level, not question-level operation)

═══════════════════════════════════════════════════════════════════════════════
9. VERIFICATION CHECKLIST
═══════════════════════════════════════════════════════════════════════════════

✓ No new datapoints created (only disclosure_question seeding)
✓ Relation stored as TWO boolean datapoints (not one text/string)
✓ UI dropdown state (in/near/empty) atomically dual-persists to both booleans
✓ Empty relation → both NULL (NOT FALSE/FALSE)
✓ Both boolean datapoints marked as composite_datapoint=true in config_jsonb (UI hint)
✓ RPC returns all datapoints (no filtering at RPC layer)
✓ B5 UI component suppresses standalone rendering for these datapoint_ids
✓ B5 component loads them explicitly for composite dropdown
✓ RPC is row-centric (upsert_b5_repeatable_row), not question-centric
✓ No p_question_id in RPC signature (row-level operation)
✓ p_relation_choice validated: only 'in', 'near', 'clear', NULL allowed
✓ p_relation_choice rejects any other value (prevents UI drift, typos)
✓ One RPC call handles Area + Relation + Site metadata + Omit state
✓ p_clear_row semantics: clears row state, preserves instance row
✓ p_clear_row is NOT the same as delete_b5_site_instance (separate RPCs)
✓ Site selector is metadata only, not completion-bearing
✓ Area persisted with unit='ha' (not m2 or other)
✓ Area input hardcoded to ha (no UI option to change)
✓ Complete row requires: Area non-null + exactly ONE boolean true (other false)
✓ Partial/draft rows ignored by CTA (not Missing, not Answered)
✓ Synthetic missing row appears only when NO complete rows exist + not all-N/A
✓ Omit button omits all three datapoints atomically (via upsert_b5_repeatable_row)
✓ Table-level N/A applies to all three datapoints

═══════════════════════════════════════════════════════════════════════════════
10. RENDERING SUPPRESSION – COMPOSITE DATAPOINT BEHAVIOR (UI LAYER ONLY)
═══════════════════════════════════════════════════════════════════════════════

RULE: Suppress standalone rendering of SiteLocatedInABiodiversitySensitiveArea and SiteLocatedNearABiodiversitySensitiveArea IN B5 UI COMPONENT ONLY

ARCHITECTURE:
  - RPC (get_vsme_questions_for_report_v2) returns ALL datapoints including these two booleans
  - RPC layer does NOT filter or hide composite datapoints (keeps authoritative dataset intact)
  - B5 UI component suppresses their standalone rendering (knows they're composite)
  - B5 component loads them explicitly by datapoint_id for composite dropdown widget

WHY THIS APPROACH:
  - Keeps RPC authoritative and close to true dataset (like technical datapoints)
  - Follows same pattern as B4 composite projection behavior
  - Rendering logic lives in UI layer, not hidden in RPC filtering semantics
  - Consistent with platform architecture: RPC returns data, UI interprets it

IMPLEMENTATION:
  1. RPC layer: NO CHANGES - returns all datapoints normally
  2. UI layer (B5 component):
     - When rendering generic section questions, check datapoint_id
     - SKIP standalone rendering for:
       * 'SiteLocatedInABiodiversitySensitiveArea'
       * 'SiteLocatedNearABiodiversitySensitiveArea'
     - These are rendered ONLY as part of composite Relation dropdown

DATABASE MARKING:
  - disclosure_question rows marked with:
    config_jsonb = {"composite_datapoint": true, "part_of": "B5_RELATION_DROPDOWN"}
  - This is a UI HINT for the B5 component, not a data filter

EXPECTED BEHAVIOR:
  - Generic section question loop: renders all questions except datapoint_ids matching above list
  - B5 component: loads these datapoints explicitly for composite dropdown
  - Result: ONE Relation dropdown, not two standalone booleans

═══════════════════════════════════════════════════════════════════════════════
11. EXAMPLE SCENARIOS
═══════════════════════════════════════════════════════════════════════════════

SCENARIO 1: User adds row, selects site "Smith Farm", enters area 50, selects "in"
  - Result: COMPLETE row
  - Persisted:
    * AreaOfSiteInBiodiversitySensitiveArea = 50 (unit='ha')
    * SiteLocatedInABiodiversitySensitiveArea = true
    * SiteLocatedNearABiodiversitySensitiveArea = false
    * linked_site_id = {B1 site instance ID}

SCENARIO 2: User adds row, selects site, enters area, but doesn't select relation
  - Result: INCOMPLETE/DRAFT row (IGNORED by CTA, not Missing, not Answered)
  - Persisted:
    * AreaOfSiteInBiodiversitySensitiveArea = (value entered)
    * SiteLocatedInABiodiversitySensitiveArea = NULL (both NULL = unset relation)
    * SiteLocatedNearABiodiversitySensitiveArea = NULL

SCENARIO 3: User adds row, doesn't select site, but enters area and relation "near"
  - Result: COMPLETE row (site selector is metadata only)
  - Persisted:
    * AreaOfSiteInBiodiversitySensitiveArea = (value entered)
    * SiteLocatedInABiodiversitySensitiveArea = false
    * SiteLocatedNearABiodiversitySensitiveArea = true
    * linked_site_id = null or empty

SCENARIO 4: User adds row A (site1, in), then row B (site1, near)
  - Result: TWO separate COMPLETE rows, same B1 site, different relations
  - Allowed by design (site selector is metadata, allows duplicates)

SCENARIO 5: Empty table (or only partial/draft rows), user hasn't marked N/A
  - Result: Synthetic missing row appears in CTA (Total=1, Missing=1)
  - Partial/draft rows do NOT count as Complete or Missing
  - No actual data persisted for synthetic row, purely projection logic

SCENARIO 6: Row exists with all fields, user clicks Omit
  - Result: Row marked omitted, CTA updated to omitted=1
  - Omit applies to ALL three datapoints atomically

═══════════════════════════════════════════════════════════════════════════════
