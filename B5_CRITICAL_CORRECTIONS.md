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

UI STATES:
  1. (empty/unset) — neither boolean answered (draft state)
  2. "Located in biodiversity sensitive area" — in=true, near=false
  3. "Located near biodiversity sensitive area" — in=false, near=true

RPC BEHAVIOR:
  - When user selects "in":
    * save SiteLocatedInABiodiversitySensitiveArea = true
    * save SiteLocatedNearABiodiversitySensitiveArea = false
    * BOTH in SINGLE transaction (atomic)
  
  - When user selects "near":
    * save SiteLocatedInABiodiversitySensitiveArea = false
    * save SiteLocatedNearABiodiversitySensitiveArea = true
    * BOTH in SINGLE transaction (atomic)

UI CONSTRAINT: NEVER make two separate RPC calls for the two booleans
  - Wrong: saveB5Answer(..., inQuestionId, true); saveB5Answer(..., nearQuestionId, false)
  - Right: saveB5Answer(..., null, "in") [RPC handles dual-persist internally]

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

RULE: Row is COMPLETE when all 3 completion-bearing datapoints are correctly answered

COMPLETION-BEARING DATAPOINTS:
  1. AreaOfSiteInBiodiversitySensitiveArea (must be non-null numeric)
  2. SiteLocatedInABiodiversitySensitiveArea (must be true or false, not null)
  3. SiteLocatedNearABiodiversitySensitiveArea (must be true or false, not null)

COMPLETENESS RULES:
  - Area: non-null AND not N/A AND not Omitted
  - Relation: exactly ONE of (in, near) is true (mutual exclusivity)
    * Both true = ERROR (invalid state, should never occur)
    * Both false = incomplete (treated same as null)
    * Exactly one true = COMPLETE
  - Site selector: irrelevant to completeness

CTA PROJECTION:
  - Complete row appears as answered item in section CTA
  - Incomplete row (missing Area or Relation) appears as missing item
  - Synthetic missing row added if table empty + not all-N/A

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
8. RPC SIGNATURES & DUAL-PERSIST LOGIC
═══════════════════════════════════════════════════════════════════════════════

save_repeatable_b5_site_answer(
  p_report_id: UUID,
  p_question_id: UUID (AreaOfSite... or SiteLocatedIn... or SiteLocatedNear...),
  p_b5_repeatable_instance_id: UUID,
  p_linked_site_repeatable_instance_id: UUID (metadata linkage),
  p_value_numeric: NUMERIC (for Area),
  p_value_boolean: BOOLEAN (for relation booleans),
  p_relation_choice: TEXT ("in" or "near", used ONLY for dual-persist),
  p_set_omitted: BOOLEAN (default FALSE),
  p_clear: BOOLEAN (default FALSE)
)

LOGIC:
  - If p_relation_choice = "in":
    * UPSERT SiteLocatedInABiodiversitySensitiveArea = true
    * UPSERT SiteLocatedNearABiodiversitySensitiveArea = false
  - Else if p_relation_choice = "near":
    * UPSERT SiteLocatedInABiodiversitySensitiveArea = false
    * UPSERT SiteLocatedNearABiodiversitySensitiveArea = true
  - Else if p_value_numeric is provided:
    * UPSERT AreaOfSiteInBiodiversitySensitiveArea with unit='ha'
  - Always store p_linked_site_repeatable_instance_id in value_jsonb.linked_site_id

═══════════════════════════════════════════════════════════════════════════════
9. VERIFICATION CHECKLIST
═══════════════════════════════════════════════════════════════════════════════

✓ No new datapoints created (only disclosure_question seeding)
✓ Relation stored as TWO boolean datapoints (not one text/string)
✓ UI dropdown state (in/near) atomically dual-persists to both booleans
✓ Site selector is metadata only, not completion-bearing
✓ Area persisted with unit='ha' (not m2 or other)
✓ Area input hardcoded to ha (no UI option to change)
✓ Complete row requires: Area non-null + exactly ONE boolean true
✓ Synthetic missing row appears when table empty + not all-N/A
✓ Omit button omits all three datapoints
✓ Table-level N/A applies to all three datapoints

═══════════════════════════════════════════════════════════════════════════════
10. EXAMPLE SCENARIOS
═══════════════════════════════════════════════════════════════════════════════

SCENARIO 1: User adds row, selects site "Smith Farm", enters area 50, selects "in"
  - Result: COMPLETE row
  - Persisted:
    * AreaOfSiteInBiodiversitySensitiveArea = 50 (unit='ha')
    * SiteLocatedInABiodiversitySensitiveArea = true
    * SiteLocatedNearABiodiversitySensitiveArea = false
    * linked_site_id = {B1 site instance ID}

SCENARIO 2: User adds row, selects site, enters area, but doesn't select relation
  - Result: INCOMPLETE row (appears as Missing in CTA)
  - Persisted:
    * AreaOfSiteInBiodiversitySensitiveArea = (value entered)
    * SiteLocatedInABiodiversitySensitiveArea = null or false
    * SiteLocatedNearABiodiversitySensitiveArea = null or false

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

SCENARIO 5: Empty table, user hasn't marked N/A
  - Result: Synthetic missing row appears in CTA (Total=1, Missing=1)
  - No actual data persisted, purely projection logic

SCENARIO 6: Row exists with all fields, user clicks Omit
  - Result: Row marked omitted, CTA updated to omitted=1
  - Omit applies to ALL three datapoints atomically

═══════════════════════════════════════════════════════════════════════════════
