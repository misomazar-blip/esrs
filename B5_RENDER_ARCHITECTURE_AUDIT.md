# B5 Render Architecture Audit
## Question: disclosure_question Semantics & Suppression Patterns

**Date**: 2026-05-17  
**Scope**: Clarify how `disclosure_question` works, how suppression is implemented, and decide on B5 aggregate datapoint strategy  
**Requested by**: User  
**Status**: Complete Analysis (no code changes yet)

---

## Executive Summary

**Key Finding**: The system uses a multi-layer approach to suppress questions from standalone rendering:

1. **RPC Layer** (`get_vsme_questions_for_report_v2`): Returns **ALL** scope-eligible questions including technical/composite ones
2. **UI Layer** (`VsmeSectionClient.tsx`): Applies suppression based on **metadata markers** (role, config_jsonb, datapoint_id patterns)
3. **Metadata Used**: `question_group_item.role = 'technical'`, `config_jsonb` flags, hardcoded datapoint_id lists

This is an **intentional architecture** where the RPC is authoritative and "clean," and the UI applies rendering logic.

---

## Question-by-Question Answers

### 1. Is every row in `disclosure_question` expected to be renderable by default?

**Answer**: No. But it's **seeded as a possibility**.

**How it works**:
- Every `disclosure_question` row has potential metadata for rendering: `question_text`, `guidance_text`, `example_answer`, `config_jsonb`
- However, **the UI is responsible** for deciding whether to render it as a standalone card
- The RPC does NOT filter; it returns all scope questions
- The UI applies conditional rendering logic based on metadata

**Example**:
- Technical sites metadata questions exist as `disclosure_question` rows
- But they're marked with `question_group_item.role = 'technical'`
- VsmeSectionClient filters these out: `if (role === 'technical') return false;`

---

### 2. Are hidden/composite/technical prompts represented as `disclosure_question`, or should they remain only in `vsme_datapoint`?

**Answer**: They ARE represented as `disclosure_question` rows, but with metadata markers.

**Current Pattern**:
- **Technical questions**: Seeded as `disclosure_question` + marked in `question_group_item` with `role = 'technical'`
- **Composite questions** (B5 booleans): Seeded as `disclosure_question` + marked in `config_jsonb` with `{"composite_datapoint": true}`
- **Repeatable site metadata**: Seeded as `disclosure_question` but excluded via hardcoded datapoint ID list

**Why this approach**:
- Keeps RPC authoritative and "dumb" (returns data, doesn't hide it)
- Rendering logic lives in the UI where it belongs (can be adapted per section)
- Metadata is declarative and stable
- No need to filter at RPC level

---

### 3. How does `get_vsme_questions_for_report_v2` decide what goes into the render dataset?

**Answer**: It doesn't. It returns **ALL** scope questions.

**RPC Logic** (`add_vsme_questions_rpc.sql`):
```sql
WHERE q.framework = 'VSME'
  OR q.applies_to_vsme_year IS NOT NULL
ORDER BY q.order_index
```

**That's it.** No filtering for:
- Technical questions
- Composite questions
- Hidden questions
- Aggregate questions

**Why**: Because different sections render differently:
- B1 renders technical questions in a special layout (list of subsidiaries)
- B4 renders composite questions in a table
- B5 will render composite booleans in a dropdown within the table
- Other sections ignore both

The RPC is a **data source**, not a renderer.

---

### 4. How does `VsmeSectionClient.tsx` decide what is rendered as standalone card vs custom/composite UI?

**Answer**: Multi-stage filtering with **section-specific logic**:

**Stage 1: Load all questions**
```tsx
const { data: allQs } = await supabase.rpc('get_vsme_questions_for_report_v2', {
  p_report_id: reportId,
});
```

**Stage 2: Section-specific branching**
```tsx
if (normalizedSectionCode === 'B1') {
  // Render B1 custom subsidiary/site table
  // Exclude technical questions
  const visibleNonTechnical = sectionQuestions.filter((q) => {
    const isTechnicalQuestion = b1QuestionGroupItems.some((item) => 
      itemQuestionId === questionId && item.role === 'technical'
    );
    if (isTechnicalQuestion) return false;
    return true;
  });
}

if (normalizedSectionCode === 'B4') {
  // Render B4 custom pollutant table
  // Exclude composite question IDs
  const b4CompositeQuestionIdSet = new Set([...]);
  const remainingQuestions = allB4Questions.filter((q) => 
    !b4CompositeQuestionIdSet.has(questionId)
  );
}

if (normalizedSectionCode === 'B5') {
  // Render B5 custom biodiversity table
  // Exclude composite boolean datapoints
  const remainingB5Questions = visibleQuestions.filter((q) => {
    const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
    if (datapointId === 'SITELOCATEDINABIODIVERSITYSENSITIVEAREA') return false;
    if (datapointId === 'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA') return false;
    return true;
  });
}
```

**Stage 3: Generic rendering**
```tsx
return visibleQuestions.map((q) => renderQuestionCard(q, ...));
```

**Key Insight**: Suppression is done by **datapoint_id matching**, not RPC-level filtering.

---

### 5. Are there existing examples where a `disclosure_question` row exists but is intentionally suppressed from standalone rendering?

**Answer**: Yes, multiple examples.

**Example 1: B1 Technical Questions**
- Question exists: "Subsidiary employees"
- Marked in DB: `question_group_item.role = 'technical'`
- Suppressed in UI: Filtered out from standalone rendering
- Rendered custom: As part of B1 subsidiaries table

**Example 2: Repeatable Site Metadata** 
- Question exists: "Identifier Of Site"
- Datapoint ID: `IDENTIFIEROFSITETYPEDAXIS`
- In hardcoded list: `REPEATABLE_SITES_TECHNICAL_DATAPOINT_IDS`
- Suppressed in UI: Never rendered standalone in B1 section
- Rendered custom: As part of site table

**Example 3: B4 Medium/Amount Metadata** (similar to B5)
- Questions exist: "Amount of emission to air/water/soil"
- Marked in config: `{"composite_datapoint": true}`
- Suppressed in UI: Filtered from generic rendering
- Rendered custom: In B4 pollutant table's medium dropdown

**Pattern**:
```
disclosure_question row → YES (always seeded)
                   ↓
      Metadata marker  → role = 'technical' OR config_jsonb.composite_datapoint = true
                   ↓
      UI filtering     → if (metadata matches) skip standalone, render custom
                   ↓
      Result: Hidden from standalone, visible in custom context
```

---

### 6. How are `datapoint_kind = xbrl_technical`, `question_group_item.role = technical`, and `config_jsonb` flags currently used?

**Answer**: Three complementary metadata layers.

**`datapoint_kind = xbrl_technical`**
- Used in: `vsme_datapoint` catalog (structural metadata)
- Purpose: Mark datapoints that are structural/technical (e.g., axis identifiers)
- Current usage: XBRL export logic, taxonomy mapping
- NOT currently used for UI suppression

**`question_group_item.role = 'technical'`**
- Used in: `question_group_item` junction table (questions organized into groups)
- Values: `'technical'` or `'entry'` (default)
- Purpose: Mark questions that are technical (support questions, not user-facing)
- Current usage: B1 filtering in VsmeSectionClient
  ```tsx
  if (item.role === 'technical') return false;
  ```
- Effect: Technical questions excluded from standalone rendering

**`config_jsonb` flags**
- Used in: `disclosure_question.config_jsonb` (question metadata)
- Current flags in use:
  - `composite_datapoint: true` → Question is part of a composite/table
  - `allowed_values: [...]` → Dropdown options
  - `activation.type: gate_parent_boolean` → Conditional activation
  - `show_when_parent_value: ...` → Conditional visibility
  - `part_of: 'B5_RELATION_DROPDOWN'` → UI hint (B5-specific proposal)
- Purpose: Fine-grained rendering metadata
- Current usage: UI widget selection, conditional rendering
- Future usage: B5 composite suppression hints

---

### 7. For B5 MVP, should aggregate datapoints be: A) not seeded yet, B) seeded but marked hidden, or C) rendered later through derived/aggregate UI?

**Answer: Option B (seeded but marked hidden) + UI-layer suppression**

**Reasoning**:

1. **Do NOT choose Option A** (not seeded):
   - Would require future migration when aggregate UI is built
   - Breaks the "RPC returns all scope data" contract
   - Creates schema inconsistency

2. **DO choose Option B** (seeded + marked hidden):
   - Keeps schema consistent and forward-compatible
   - RPC can always return them (if aggregate UI needed later)
   - UI explicitly suppresses via metadata filtering
   - Matches existing B1/B4 pattern

3. **Optional C later** (rendered via aggregate UI):
   - Once aggregate summary cards are designed, UI can opt-in to rendering them
   - Would use same metadata markers to show them then

**Recommended Implementation for B5**:

| Datapoint | Seed? | Marker | UI Rendering | Notes |
|-----------|-------|--------|--------------|-------|
| AreaOfSiteInBiodiversitySensitiveArea | Yes | Composite | Only in repeatable table | Already seeded |
| SiteLocatedInABiodiversitySensitiveArea | Yes | Composite | Only in table dropdown | Already seeded |
| SiteLocatedNearABiodiversitySensitiveArea | Yes | Composite | Only in table dropdown | Already seeded |
| TotalAreaInBiodiversitySensitiveArea | Yes | `config_jsonb.hidden: true` | **Not yet rendered** | Aggregate, for future summary UI |
| TotalAreaNearBiodiversitySensitiveArea | Yes | `config_jsonb.hidden: true` | **Not yet rendered** | Aggregate, for future summary UI |
| TotalSealedArea | Yes | `config_jsonb.hidden: true` | **Not yet rendered** | Aggregate, for future summary UI |
| TotalUseOfLand | Yes | `config_jsonb.hidden: true` | **Not yet rendered** | Aggregate, for future summary UI |

**Advantages**:
- ✅ Schema forward-compatible
- ✅ RPC clean and authoritative
- ✅ UI explicitly filters
- ✅ Easy to opt-in to rendering later
- ✅ Matches B1/B4 pattern
- ✅ Metadata is declarative

---

## B5-Specific Recommendation

### For MVP Release:

**DO seed these aggregate datapoints:**
- `TotalAreaInBiodiversitySensitiveArea` (currently missing)
- `TotalAreaNearBiodiversitySensitiveArea` (currently missing)
- `TotalSealedArea` (currently missing)
- `TotalUseOfLand` (currently missing)

**Mark them with:**
```json
{
  "hidden": true,
  "aggregate": true,
  "summary_category": "B5_TOTALS"
}
```

**In VsmeSectionClient, suppress them:**
```tsx
const remainingB5Questions = visibleQuestions.filter((q) => {
  // Exclude composite booleans (rendered in table)
  const datapointId = normalizeDatapointId(q?.vsme_datapoint_id);
  if (datapointId === 'SITELOCATEDINABIODIVERSITYSENSITIVEAREA') return false;
  if (datapointId === 'SITELOCATEDNEARABIODIVERSITYSENSITIVEAREA') return false;
  
  // Exclude hidden aggregate totals (not rendered in MVP)
  if (q.config_jsonb?.hidden === true && q.config_jsonb?.aggregate === true) return false;
  
  return true;
});
```

**Benefits for MVP**:
- ✅ Repeatable table works (not affected by aggregate questions)
- ✅ Aggregate datapoints exist in schema (ready for future summary UI)
- ✅ No data loss or schema inconsistency
- ✅ UI suppression is explicit and documented
- ✅ Easy to enable later (just remove the filter)

**Later enhancement**:
When aggregate summary UI is designed, simply remove the suppression filter and add custom rendering for B5 aggregate cards.

---

## Technical Details: Suppression Mechanisms

### Current B1 Technical Question Suppression

**Database**:
```sql
-- question_group_item
id: uuid
question_id: uuid
group_id: uuid
role: text ('technical' | 'entry')
```

**UI Filtering**:
```tsx
// VsmeSectionClient.tsx line 1734
const isTechnicalQuestion = b1QuestionGroupItems.some((item: any) => {
  const itemQuestionId = String(item?.question_id ?? '').trim();
  return itemQuestionId === questionId && item.role === 'technical';
});
if (isTechnicalQuestion) return false;
```

### Current B4 Composite Question Suppression

**Database**: 
```sql
-- disclosure_question.config_jsonb
{"composite_datapoint": true}
```

**UI Filtering**:
```tsx
// VsmeSectionClient.tsx line ~7350
const b4CompositeQuestionIdSet = new Set([...]);
const remainingQuestions = allB4Questions.filter((q) => 
  !b4CompositeQuestionIdSet.has(questionId)
);
```

### Proposed B5 Aggregate Question Suppression

**Database**:
```sql
-- disclosure_question.config_jsonb
{"hidden": true, "aggregate": true, "summary_category": "B5_TOTALS"}
```

**UI Filtering**:
```tsx
// VsmeSectionClient.tsx (B5 section)
const remainingB5Questions = visibleQuestions.filter((q) => {
  if (q.config_jsonb?.hidden === true && q.config_jsonb?.aggregate === true) return false;
  return true;
});
```

---

## Schema Stability Analysis

**Current State**: 
- `disclosure_question` is a shared catalog (VSME + ESRS)
- ~350+ rows already seeded
- Contains: Normal, technical, composite, and repeatable metadata questions

**Risk Assessment for Adding Aggregate B5 Questions**:
- ✅ **Low risk**: Just adding 4 more rows with metadata markers
- ✅ **No migration needed**: Existing questions unaffected
- ✅ **UI-safe**: Filter is UI-side (can be toggled anytime)
- ✅ **RPC-safe**: No RPC changes needed (returns them, UI filters)
- ✅ **Forward-compatible**: Future aggregate UI can opt-in

---

## Conclusion & Recommendation

### What `disclosure_question` Means:

> A `disclosure_question` row is a **catalog entry** for any question that might be rendered in some context. It MAY be rendered as a standalone card (generic path), or it MAY be suppressed and rendered in a custom/composite UI context, depending on section-specific logic. The RPC returns all scope questions; the UI decides which context to render each one in.

### For B5 MVP:

**Recommended Path**:
1. ✅ **Seed aggregate datapoints** into `disclosure_question` (4 new rows)
2. ✅ **Mark them with metadata**: `config_jsonb.hidden` + `aggregate` flags
3. ✅ **Suppress in UI**: Add filter in B5 section rendering
4. ✅ **Document intent**: Leave config_jsonb comment explaining "reserved for future summary UI"
5. ✅ **NO changes to RPC**: Keep `get_vsme_questions_for_report_v2` as-is (returns all)

**Result**:
- Schema is forward-compatible
- MVP repeatable table works unaffected
- Aggregate questions exist but hidden (ready for future UI)
- Clear metadata trail for intent
- Matches existing B1/B4 suppression pattern

---

## Appendix: Code References

**RPC Implementation**: `database/add_vsme_questions_rpc.sql` (line 44-57)  
**UI Suppression Pattern**: `app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx` (line 1729-1809)  
**Config_jsonb Usage**: `docs/02_schema_map.md` (line 223-250)  
**Question Metadata Contract**: `docs/03_rpc_contracts.md` (line 163-250)  
**Technical Role Suppression**: `VsmeSectionClient.tsx` (line 1695-1739)  

