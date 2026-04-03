# 04 – ANSWER STORAGE CONTRACT (VSME)

This file defines the storage contract for answers in disclosure_answer,
including explicit N/A support, explicit Omitted (Sensitive) support, metadata handling, conditional behavior,
and help-text separation.

UI must follow this contract.
DB/RPC logic assumes this contract.

---

# 1. Table: disclosure_answer (key facts)

Identity / upsert key:

(report_id, question_id)

Use UPSERT with conflict target:

onConflict: 'report_id,question_id'

Note:

DB currently contains duplicate UNIQUE constraints for this pair.

Do not add another uniqueness rule and do not attempt to “fix” this as part of application work.

Schema is considered stable.

---

# 2. Canonical Answer States

Each in-scope ACTIVE question is always in exactly one state.

Missing

No disclosure_answer row exists
OR

Row exists but:

- contains no valid typed value
AND
- value_jsonb.na is not true
AND
- value_jsonb.omitted_sensitive is not true

Answered (with value)

A valid typed value exists in the correct column
AND
value_jsonb.na is not true (or absent)
AND
value_jsonb.omitted_sensitive is not true (or absent).

Answered as N/A

value_jsonb.na = true

Answered as Omitted (Sensitive)

value_jsonb.omitted_sensitive = true

Omitted means:

- the datapoint is applicable
- but intentionally not disclosed for confidential / sensitive reasons
- existing typed values, if any, are preserved in storage
- Omitted counts as completed for progress

Important completion semantics used by current CTA/progress RPC:

answered_count
→ typed answers only

na_count
→ explicit N/A rows

omitted_count
→ explicit Omitted rows

completed
→ answered_count + na_count + omitted_count

missing_count
→ total − completed

---

## State Priority (critical)

When multiple conditions would otherwise overlap, answer-state interpretation must resolve in this order:

Omitted > N/A > Answered > Missing

Implications:

- if value_jsonb.omitted_sensitive = true, the answer is Omitted even if a typed value exists
- if value_jsonb.na = true, the answer is N/A even if a typed value exists
- typed value presence alone is Answered only when neither Omitted nor N/A is set

NA and Omitted must never both be true at the same time.

---

# 3. Typed Value Storage (authoritative)

Valid typed value must be stored in the correct column according to question.answer_type.

Mapping:

text / string / select → value_text  
numeric → value_numeric  
number (legacy) → value_number  
integer → value_integer  
date → value_date  
boolean → value_boolean  
json → value_jsonb (excluding the na key and omitted_sensitive key)

Important:

Empty string does not count as answered.

Values stored in wrong typed columns are treated as Missing.

UI widgets (dropdown, select, boolean toggle) do not change storage rules.

Storage always follows answer_type.

Important clarification:

Typed values may remain physically stored while value_jsonb.omitted_sensitive = true.
In that case, the stored value is preserved but is not authoritative for answer-state classification until Omitted is removed.

---

# 4. N/A Flag Rules (critical)

N/A is stored in:

value_jsonb → { "na": true }

---

## NA ON

When marking N/A:

Upsert row with:

report_id  
question_id

value_jsonb must be merged:

jsonb_set(
  coalesce(existing_jsonb,'{}'::jsonb),
  '{na}',
  'true'::jsonb,
  true
)

Rules:

- Must merge JSON, not overwrite
- Must not destroy existing metadata keys
- Must clear omitted_sensitive if present

Important:

When a question is set to N/A, typed value columns must not be treated as authoritative for progress.
Current preferred behavior is to clear typed value columns when switching to N/A.

---

## NA OFF

When unmarking N/A:

value_jsonb =
coalesce(existing_jsonb,'{}'::jsonb) - 'na'

Rules:

- Must not delete row automatically
- Must preserve metadata keys other than na

If no typed value remains after NA OFF, the answer becomes Missing.

---

# 5. Omitted Flag Rules (critical)

Omitted is stored in:

value_jsonb → { "omitted_sensitive": true }

---

## OMITTED ON

When marking Omitted:

Upsert row with:

report_id  
question_id

value_jsonb must be merged:

jsonb_set(
  coalesce(existing_jsonb,'{}'::jsonb),
  '{omitted_sensitive}',
  'true'::jsonb,
  true
)

Rules:

- Must merge JSON, not overwrite
- Must not destroy existing metadata keys
- Must clear na if present
- Must preserve existing typed value columns unless explicit product logic says otherwise

Important:

When a question is set to Omitted:

- answer-state becomes Omitted
- typed values, if present, are preserved in DB
- typed values are ignored for answer-state classification while omitted_sensitive = true
- Omitted counts as completed for progress even if no typed value exists

---

## OMITTED OFF

When unmarking Omitted:

value_jsonb =
coalesce(existing_jsonb,'{}'::jsonb) - 'omitted_sensitive'

Rules:

- Must not delete row automatically
- Must preserve metadata keys other than omitted_sensitive

If a typed value remains after OMITTED OFF, the answer becomes Answered.

If no typed value remains after OMITTED OFF, the answer becomes Missing unless N/A is explicitly set.

---

# 6. Conditional Child Behavior (current B1 pattern)

Some questions are conditional children.

Example:

UndertakingsLegalForm → OtherUndertakingsLegalForm

When the parent condition becomes false,
the child question becomes inactive.

Current UI contract (B1 pilot):

When child becomes inactive:

- typed value columns may be cleared
- value_jsonb.na may be set to true

Example stored row:

value_text = NULL  
value_numeric = NULL  
value_date = NULL  
value_jsonb = { "na": true }

When the parent condition becomes true again:

- na may be removed
- user may enter value again

Important:

This behavior is currently implemented at the UI layer but follows the same answer-state contract used by progress logic.

Updated contract:

For authoritative completion semantics, inactive questions are excluded from completion scope entirely.

Therefore:

- an inactive child must not be counted as Missing
- an inactive child must not be counted as Answered / N/A / Omitted while inactive
- if legacy UI behavior stores { "na": true } on an inactive child, this stored row must not be interpreted as a completion-bearing ACTIVE datapoint

For progress purposes in current authoritative CTA logic:

- ACTIVE + value_jsonb.na = true
  → counts as N/A

- INACTIVE
  → excluded from completion scope

Omitted is not automatically propagated between parent and child.

If a child is inactive, it must not be interpreted as Omitted while inactive.

---

# 7. Save Rules (UI)

## Writing Value

When saving answer:

Write value to correct typed column.

Recommended behavior:

If value is entered → remove value_jsonb.na.
If value is entered → remove value_jsonb.omitted_sensitive.

If switching from N/A to typed answer:

- typed value becomes authoritative
- na flag should be removed in the same save flow

If switching from Omitted to typed answer:

- typed value becomes authoritative
- omitted_sensitive flag should be removed in the same save flow

---

## Clearing Value

If user clears value AND does not mark N/A or Omitted:

Allowed behaviors:

delete row

OR

keep row with NULL values

Both are treated as Missing by progress logic.

Recommended:

Delete row when:

- no typed values exist
- no JSON business keys exist

Deleting rows is allowed for clearing values,
but must not be used as part of N/A toggle logic.

Deleting rows is also not the preferred behavior for Omitted toggle logic, because Omitted may preserve hidden typed values.

---

# 8. Progress Logic Alignment (authoritative)

Progress RPC treats:

typed Answered
→ valid typed value in the correct storage column
→ only when na is not true and omitted_sensitive is not true

N/A
→ value_jsonb.na = true

Omitted
→ value_jsonb.omitted_sensitive = true

Completed
→ typed Answered + N/A + Omitted

Missing
→ total_in_scope_active − completed

Progress is derived exclusively from DB state.

UI must not recompute progress independently.

Current authoritative progress RPC:

get_vsme_ctas_for_report_v2

Important note:

Legacy get_vsme_ctas_for_report is retained for backward compatibility only.
New UI consumers must use get_vsme_ctas_for_report_v2.

---

# 9. Question Help Text Contract (disclosure_question)

Help text fields exist in disclosure_question.

Fields:

guidance_text TEXT NULL  
example_answer TEXT NULL

These fields are delivered via:

get_vsme_questions_for_report_v2

---

## Semantics

guidance_text

Displayed below question title.

Explains what information the user should provide.

example_answer

Displayed below the input field.

Prefixed with:

Example:

Provides format guidance only.

---

## Storage Rules

These fields:

- are NOT stored in disclosure_answer
- are NOT modified by UI save operations
- are NOT part of UPSERT payload
- may be NULL

They do NOT affect:

- answer validity
- completion state
- progress calculation
- export readiness
- scope logic

They are UX-only metadata.

---

# 10. Unit Override Storage (optional)

Units are primarily resolved from:

vsme_datapoint.unit

disclosure_answer.unit exists only as an optional per-report override.

Rules:

UI SHOULD NOT write unit during normal flows.

If written, it must be a deliberate override.

RPC resolves unit as:

coalesce(
  disclosure_answer.unit,
  vsme_datapoint.unit,
  disclosure_question.unit
)

UI must always display the RPC-returned unit.

UI must never derive units from question text.

---

# 11. Answer Metadata (value_jsonb)

value_jsonb is used for answer metadata flags.

It must always be treated as a mergeable JSON object.

Empty state:

{}

The column is NOT NULL in the schema.

---

## Known Metadata Keys

na

value_jsonb.na = true

Marks answer as Not Applicable.

---

omitted_sensitive

value_jsonb.omitted_sensitive = true

Marks answer as applicable but intentionally not disclosed for confidential / sensitive reasons.

Important:

- Omitted counts as completed
- Omitted overrides typed-value presence for answer-state interpretation
- Omitted must not automatically erase typed values

---

source

value_jsonb.source

Indicates origin of the answer value.

Possible values:

company_profile  
user  
system

Example:

{ "source": "company_profile" }

---

## Metadata Merge Rule (critical)

When updating value_jsonb, implementations must merge existing JSON.

Correct pattern:

coalesce(existing_jsonb,'{}'::jsonb) || new_jsonb

Incorrect pattern:

value_jsonb = '{...}'

which destroys existing metadata.

Important:

NA toggle logic, Omitted toggle logic, and provenance updates must preserve unrelated metadata keys.

Examples:

- setting na must not destroy source
- setting omitted_sensitive must not destroy source
- changing source must not destroy na unless that is explicitly intended
- changing source must not destroy omitted_sensitive unless that is explicitly intended

Mutual exclusivity rule:

- setting na must remove omitted_sensitive
- setting omitted_sensitive must remove na

---

# 12. Company Profile Prefill Contract

Some answers may be prefilled from company profile data.

This is performed via RPC:

prefill_company_profile_into_open_reports(company_id)

Typical overlapping fields include:

- company legal name
- address
- city
- postal code
- country code
- registration number
- VAT number

---

## Prefill Rules

Prefill must follow these rules:

- Only apply to open / non-submitted reports
- Only fill missing answers
- Must never overwrite typed user values
- Must record provenance

Provenance is stored as:

value_jsonb.source = 'company_profile'

Prefill must skip rows where:

- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true

---

## Editing Prefilled Values

When a user edits a prefilled value:

typed value becomes authoritative

UI may change metadata to:

value_jsonb.source = 'user'

This change is optional and informational only.

Prefill metadata does not affect progress logic.

---

# 13. Separation of Concerns (critical)

disclosure_question contains:

- question_text
- guidance_text
- example_answer
- answer_type
- scope metadata

disclosure_answer contains:

- actual answer values
- na flag
- omitted_sensitive flag
- metadata (value_jsonb)
- timestamps
- optional unit override

Principle:

disclosure_question → WHAT is asked  
disclosure_answer → WHAT was answered

These responsibilities must never be mixed.

---

# 14. Support / Debug Views (Settings Page)

The Report Settings page contains a collapsible Questions overview panel.

Purpose:

Support debugging and export troubleshooting.

Displayed information:

- question_text
- section_code
- answer_state
- answer_preview

Answer preview is derived from typed value columns or answer-state flags.

This panel must be read-only and must never modify answers.

Important:

This panel may inspect render dataset rows and therefore must not be treated as authoritative progress/completion output.

Authoritative completion values must come from:

get_vsme_ctas_for_report_v2

If answer_state is shown, it must follow authoritative state priority:

Omitted > N/A > Answered > Missing

---

# 15. Known Risks / Footguns

JSON overwrite risk

Never overwrite value_jsonb when updating NA, Omitted, or metadata.

Always merge existing JSON.

---

Wrong typed column writes

Writing value to wrong column causes progress logic to treat the answer as Missing.

---

Help text overwrite risk

UI must never attempt to write:

guidance_text  
example_answer

These belong to disclosure_question.

---

Unit confusion risk

UI must never invent units.

Always display unit returned by RPC.

---

Prefill overwrite risk

Company prefill logic must never overwrite existing typed answers.

Only missing answers may be prefilled.

Rows explicitly marked N/A or Omitted must be skipped.

---

Legacy progress field naming risk

Legacy progress RPC used answered as a completion numerator name.

Current authoritative semantics are explicit:

- answered_count
- na_count
- omitted_count
- completed
- missing_count

New UI must use get_vsme_ctas_for_report_v2 and must not assume that any field named answered automatically means typed answers only.

---

Omitted preservation risk

Do not clear typed values as an implementation side effect of setting Omitted unless explicitly required by product logic.

The intended default behavior is:

- preserve typed values
- hide them from normal UI
- restore normal Answered semantics when Omitted is removed

---

# END OF CONTRACT