# 07 – PROMPT TEMPLATES (For GPT Collaboration)

This file defines how GPT should be used in this project.

Always reference:

- 00_project_context.md
- 01_architecture.md
- 02_db_schema.sql
- 02_schema_map.md
- 03_rpc_contracts.md
- 04_answer_contract.md
- 05_rls_policies.md
- 06_debug_playbook.md
- 08_units_contract.md
- 09_known_limits.md
- 10_product_logic.md
- 11_prefill_contract.md
- 12_multi_member_datapoint_pattern.md
- 13_ui_visual_pattern.md
- AI_CONTEXT.md

Non-negotiables:

- DB schema is considered stable
- No destructive schema changes unless explicitly requested
- RLS must never be bypassed
- Prefer deterministic RPC-driven logic
- RPC contracts are authoritative
- UI must never compute reporting scope independently
- UI must never infer units
- UI must never bypass answer contract
- UI must never treat render dataset as authoritative completion dataset
- UI must never implement authoritative completion logic client-side
- UI must never reinterpret Omitted / N/A semantics independently of DB/RPC contracts
- Technical / structural datapoints may exist in render dataset but must not automatically be treated as standalone user-facing question cards
- Questionnaire metadata tables shape UX only
- section_code is an application ownership identifier, not necessarily an official EFRAG chapter code
- UI may replace internal section codes with user-friendly display names
- display names must never be used for routing, persistence, CTA lookup or export
- Cross-section derived datapoints remain part of disclosure_answer snapshot semantics if persisted
- Only ACTIVE datapoints participate in completion/progress totals
- INACTIVE datapoints must not be counted as Missing or Completed
- Omitted is a first-class answer state and counts as completed
- Omitted and N/A are mutually exclusive
- Availability of N/A and Omitted is controlled per question by config_jsonb.answer_state_policy
- Default answer-state policy is allow_na = true and allow_omit = true unless explicitly overridden
- Answer-state policy uses explicit-false semantics: missing answer_state_policy or a missing allow_na / allow_omit field means that state remains allowed; only explicit false disables it
- N/A or Omitted is a valid completed state only where permitted by the effective answer-state policy
- Setting Omitted must preserve existing typed values by default unless product logic explicitly states otherwise
- Setting N/A must preserve existing typed values by default unless product logic explicitly states otherwise
- Preserved typed values under active N/A or Omitted state must not count as Answered
- value_jsonb metadata must be merged, never blindly overwritten
- source metadata must be preserved unless intentionally changed by the write flow
- source = user must not be overwritten by prefill
- prefill eligibility is per field, not per repeatable instance
- clear behavior for prefillable fields must preserve user intent and source ownership
- repeatable entity flows do not create a second answer-state model
- lookup-backed fields persist canonical option_code values
- translated lookup labels are presentation-only
- lookup datasets are not reporting authority
- lookup datasets must not become scope or completion authority
- repeatable UI row count must never become completion authority
- helper write RPCs must not become authorization bypasses

Preferred RPC for render/question loading:

get_vsme_questions_for_report_v2

Preferred RPC for completion/progress:

get_vsme_ctas_for_report_v2

Legacy RPCs kept only for backward compatibility:

- get_vsme_questions_for_report
- get_vsme_ctas_for_report

These must not be used for new functionality unless explicitly required for backward compatibility.

The following conceptual separations are critical:

disclosure_question → metadata definition
disclosure_answer → report snapshot answers
vsme_datapoint → canonical datapoint semantics
report → scope configuration
value_jsonb.source → provenance / ownership metadata, not answer-state authority
ACTIVE / INACTIVE → runtime activation, not stored answer-state flag

Questionnaire UX metadata:

question_group
question_group_item
question_interaction_rule

These tables shape questionnaire UX only.

They must never define:

- scope
- progress
- export logic

Scope authority always comes from RPC.

Progress / completion totals always come from completion RPC, not raw question counting.

Current activation split:

- render activation is currently evaluated in UI from authoritative metadata and current answers
- completion activation is authoritative in get_vsme_ctas_for_report_v2
- target architecture is DB/RPC-authoritative activation for render, completion, and export

---

# 1 – New GPT Thread Bootstrap

Paste this at the start of a new GPT conversation.

You are assisting with a VSME Reporting SaaS platform.

Before proposing any solution, read and respect the following docs:

- Project context
- Architecture
- DB schema
- Schema map
- RPC contracts
- Answer storage contract
- RLS policies
- Debug playbook

Critical rules:

- Do NOT propose destructive schema changes.
- Do NOT bypass RLS.
- Prefer deterministic RPC solutions.
- Use get_vsme_questions_for_report_v2 for render/question dataset.
- Use get_vsme_ctas_for_report_v2 for completion/progress dataset.
- disclosure_question defines question metadata.
- disclosure_answer defines report answers.
- vsme_datapoint defines canonical datapoint semantics.
- report.vsme_taxonomy_version defines taxonomy alignment.
- questionnaire metadata tables shape UX only.
- render dataset and completion dataset are not identical.
- completion is defined as Answered + N/A + Omitted.
- inactive datapoints are excluded from completion scope.
- Omitted is a valid completed state.
- N/A and Omitted are valid completed states only where permitted by the question's effective answer_state_policy.
- Default answer-state policy is allow_na = true and allow_omit = true unless explicitly overridden.
- Answer-state policy uses explicit-false semantics: missing answer_state_policy or a missing allow_na / allow_omit field means that state remains allowed; only explicit false disables it.
- Omitted > N/A > Answered > Missing.
- value_jsonb must be merged, not overwritten.
- source metadata must be preserved unless intentionally changed.
- source = user must not be overwritten by prefill.
- repeatable flows remain disclosure_answer-backed and do not create a second answer model.
- clear behavior for prefillable fields must not delete ownership metadata.
- lookup-backed answers persist canonical option_code values
- translated lookup labels are presentation-only
- lookup datasets do not define scope or completion
- report answers remain authoritative, not lookup catalogs

Never mix these responsibilities.

Keep changes minimal and deterministic.

Current task:

<describe task>

---

# 2 – Frontend Patch Request

STEP 1 – Context

Read docs/AI_CONTEXT.md and respect it.

STEP 2 – Task

We are modifying:

<exact file path>

Constraints:

- DB schema stable
- No new columns
- No destructive schema changes
- RLS enforced
- No service role in client
- Use existing RPC contracts
- No client-side scope logic
- No client-side unit logic
- No client-side progress logic that overrides CTA
- No client-side completion logic that reinterprets Answered / N/A / Omitted
- Respect per-question config_jsonb.answer_state_policy when exposing N/A / Omitted controls
- Treat missing answer_state_policy or missing allow_na / allow_omit as allowed; only explicit false disables the corresponding state
- No client-side overwrite of value_jsonb metadata
- Preserve source ownership semantics
- Preserve Omitted hidden typed values unless explicitly changing product logic
- Preserve N/A hidden typed values unless explicitly changing product logic
- Preserve non-destructive inactive child behavior
- Minimal change limited to this file
- Preserve application section ownership.
- Do not change section_code values to achieve UI changes.
- Prefer centralized display-name mappings over scattered conditional rendering.

Goal:

<single precise goal>

Return:

- minimal patch
- potential side effects
- verification steps

Scope must always come from RPC.

Progress / completion totals must always come from get_vsme_ctas_for_report_v2 when that dataset is available.

Important CTA v2 semantics:

- total = completion denominator
- completed = authoritative completion numerator
- answered_count = typed answers only
- na_count = explicit N/A rows
- omitted_count = explicit Omitted rows
- missing_count = total - completed
- progress_ratio = completed / total

Do not confuse completed with answered_count.

Do not infer Omitted from missing input visibility alone.
Do not treat hidden inactive rows as Missing.

Additional frontend rules:

- If editing a prefilled value, set source = user where the save flow supports it.
- If clearing a prefillable field, do not delete the row; preserve source = user.
- If clearing non-prefillable fields, delete-row behavior may be acceptable only if no metadata must be preserved.
- Repeatable row state must reconcile to DB row identity, not only local UI state.
- Repeatable row count is not completion authority.
Lookup-backed selections must continue to persist canonical option_code values.

---

# 3 – Additive Schema Change Request

Use this template only when schema expansion is explicitly intended.

Context:

Read docs/AI_CONTEXT.md.

Task:

We are modifying the database schema.

Constraints:

- additive changes only
- no destructive changes
- preserve existing table semantics
- preserve RLS assumptions
- preserve existing RPC contracts unless versioned

Goal:

<precise schema goal>

Return:

- SQL migration
- validation queries
- rollback notes
- docs update text

Example use cases:

- question_group
- question_group_item
- question_interaction_rule
- new supporting indexes
- new helper metadata tables explicitly approved

Do not introduce schema changes merely to work around answer-state handling if the existing `value_jsonb` contract already supports the required behavior.

Do not introduce schema changes merely to work around prefill ownership unless source metadata is explicitly insufficient.

If changing repeatable persistence:

- confirm current report_repeatable_instance schema from introspection
- confirm disclosure_answer.repeatable_instance_id existence
- confirm uniqueness strategy
- confirm RLS policies
- update 02_db_schema.sql, 02_schema_map.md, 03_rpc_contracts.md, and 05_rls_policies.md

---

# 4 – RPC Change Request

We are modifying RPC:

<function name>

Current contract defined in:

03_rpc_contracts.md

Goal:

<precise change>

Constraints:

- no destructive schema changes
- version RPC if return shape changes
- deterministic scope logic
- explicit column selection
- respect report.vsme_taxonomy_version
- do not silently change render dataset into completion dataset
- do not silently remove technical rows needed for deterministic rendering support
- do not silently move completion logic into render RPC
- preserve RLS / tenant boundaries
- preserve value_jsonb metadata
- preserve source ownership semantics where applicable

Return:

- updated SQL function
- updated RPC contract text
- test queries
- migration-safe approach

Never silently change RPC used by frontend.

Important distinction:

- get_vsme_questions_for_report_v2 = render/question dataset
- get_vsme_ctas_for_report_v2 = completion/progress dataset

Legacy RPCs remain for compatibility only.

If updating CTA v2 semantics, preserve these rules unless explicitly changing the contract:

- completed = answered_count + na_count + omitted_count
- omitted_count counts explicit `value_jsonb.omitted_sensitive = true`
- inactive datapoints are excluded from completion scope
- technical datapoints are excluded from completion scope
- B7 repeatable raw input facts must remain excluded from CTA completion
- B7 completion must use eligible derived outputs
- B7 Mass / Volume branch eligibility must follow preserved raw numeric values using value_numeric IS NOT NULL
- numeric zero is a valid branch-activating value
- N/A / Omitted overlays on preserved raw numeric values must not by themselves deactivate an already-used branch
- obsolete B7 waste totals must remain excluded from CTA completion

If updating helper write RPCs:

- metadata must be merged, not overwritten
- p_source = user must protect from future prefill overwrite
- p_source = company_profile marks prefill-owned writes
- p_source = NULL should preserve existing source where the contract says so
- helper write RPCs must not become scope, progress, or activation authorities

---

# 5 – Question Metadata Changes

We are modifying disclosure_question metadata.

Possible fields:

guidance_text
example_answer
question_text
config_jsonb
section_code
vsme_level
parent_question_id

Constraints:

- must not affect disclosure_answer
- must not affect scope unless explicitly intended through DB/RPC logic
- must not directly affect progress
- must remain read-only in UI
- must respect enforce_vsme_question_type_match trigger
- section_code changes affect application section ownership and navigation
- visible section names are a UI concern and must not be stored in disclosure_question

Return:

- SQL update
- validation queries

Never store metadata in disclosure_answer.

Never use metadata-only changes to patch completion bugs that belong in CTA / answer-state logic.

Never use question text or help text to infer unit, source, answer-state, or activation behavior.

---

# 6 – Questionnaire Interaction Metadata Request

Tables involved:

question_group
question_group_item
question_interaction_rule

Goal:

<precise interaction goal>

Examples:

- group B1 questions
- conditional child questions
- conditional group visibility
- pair layout rendering
- technical helper row handling
- composite block composition

Constraints:

- must not affect scope
- must not affect progress
- must not affect export logic
- must not bypass RPC scope logic
- must remain deterministic
- prefer ID matching over code heuristics

Return:

- SQL seed / migration
- validation queries
- minimal frontend patch if required

Never treat interaction metadata as scope authority.

Never use interaction metadata as the authoritative completion denominator.

Additional rule:

- interaction logic may determine ACTIVE vs INACTIVE rendering state
- but completion totals must still come from CTA RPC, not metadata interpretation alone
- parent changes must not create, delete, or mutate child answer rows in new work
- inactive children may retain stored values and metadata

---

# 7 – Security Tightening (RLS)

Target table:

<table_name>

Goal:

Improve security without breaking functionality.

Constraints:

- no schema redesign
- no service role in frontend
- no SECURITY DEFINER bypass unless audited
- no weakening of protections

Return:

- SQL policy change
- execution order
- validation queries
- role test matrix

Never weaken RLS for convenience.

Remember:

shared metadata readability is not the same as tenant data visibility.

Additional checks:

- helper RPCs must not write across company boundaries
- prefill helper must respect company/report access
- repeatable helper must respect parent report/company access
- source metadata must not be used as an access-control substitute

---

# 8 – RPC Version Migration

Goal:

Safely migrate frontend to new RPC version.

Examples:

- get_vsme_questions_for_report → get_vsme_questions_for_report_v2
- get_vsme_ctas_for_report → get_vsme_ctas_for_report_v2

Return:

- minimal frontend patch
- verification steps
- rollback approach

Never delete legacy RPC immediately.

When migrating completion/progress UI:

Prefer get_vsme_ctas_for_report_v2 as authoritative totals source.

Map fields explicitly:

- section/report progress → completed / total
- sticky breakdown → answered_count / na_count / omitted_count / missing_count

Do not preserve old ambiguous `answered` semantics in new UI code.

Also verify:

- Omitted is counted in completed
- INACTIVE rows are excluded
- xbrl_technical rows are excluded

---

# 9 – SECURITY DEFINER Audit

Goal:

Find SECURITY DEFINER functions without explicit search_path.

Audit query:

select proname from pg_proc where prosecdef = true;

Fix pattern:

alter function <function_name> set search_path = public;

Re-audit after fix.

Also verify:

- no unintended RLS bypass
- no unrestricted tenant data exposure
- helper write functions include explicit membership checks where needed
- repeatable helper functions cannot cross company/report boundary

---

# 10 – Performance Audit

Target query or RPC:

<query>

Return:

- EXPLAIN ANALYZE interpretation
- bottleneck identification
- index recommendations if justified
- tradeoffs

Never propose indexes without evidence.

If auditing progress bugs, first distinguish:

- render RPC performance
- CTA/progress RPC performance

Preferred progress RPC for new audits:

get_vsme_ctas_for_report_v2

If auditing slow UI after Omitted or interaction-state changes, verify whether the issue is in:

- save flow
- render RPC
- CTA RPC
- client-side reconciliation

before proposing structural changes.

If auditing repeatable flows, also verify:

- repeatable_instance joins
- N+1 client fetching
- excessive debounce writes
- unnecessary CTA refreshes after local-only state changes

---

# 11 – Debug Template

Bug:

<error>

Observed:

<actual behavior>

Expected:

<expected behavior>

Already verified:

- DB state correct
- RPC output checked
- RLS policies checked
- cache cleared

Return:

- diagnostic steps
- root cause
- minimal fix

Avoid architectural rewrites.

Always identify whether the bug is in:

- render dataset
- completion/progress dataset
- UI source-of-truth mismatch
- persistence logic
- RLS / trigger layer
- prefill ownership / source logic
- repeatable instance identity

Also verify whether the issue involves:

- Omitted not counted in completed
- inactive rows being counted incorrectly
- typed values preserved but hidden under Omitted
- stale sticky header mapping
- source=user overwritten by prefill
- clear deleted metadata that should have been preserved
- repeatable row count confused with completion denominator

---

# 12 – Contract Mismatch Diagnostic

Used when frontend receives undefined fields.

Verify:

1. DB contains values

select guidance_text from disclosure_question limit 5;

2. RPC returns values

select guidance_text from get_vsme_questions_for_report_v2('<report_id>');

3. Frontend calls correct RPC

supabase.rpc('get_vsme_questions_for_report_v2')

4. Frontend types include field

Fix the layer where the mismatch occurs.

Never patch UI blindly.

Also verify:

5. Completion UI is reading get_vsme_ctas_for_report_v2 rather than recomputing totals from raw questions.

6. If using CTA v2, frontend maps fields correctly:

- completed for progress numerator
- answered_count only for typed-answer display
- na_count for explicit N/A display
- omitted_count for explicit Omitted display
- missing_count for missing display

7. If Omitted behavior exists, frontend respects state priority:

- Omitted > N/A > Answered > Missing

8. If source behavior exists, frontend type includes value_jsonb/source where needed.

9. If repeatable behavior exists, frontend type includes repeatable_instance_id where needed.

---

# 13 – Taxonomy Alignment Template

Goal:

Ensure vsme_datapoint catalog matches VSME taxonomy.

Verify:

- report.vsme_taxonomy_version
- vsme_datapoint completeness
- no orphan disclosure_question.vsme_datapoint_id
- no duplicate datapoints
- answer_type aligned with datapoint value_type

Return:

- audit SQL
- mismatch list
- correction script

Never approximate taxonomy compliance.

---

# 14 – Conditional Behaviour Debug Template

Bug:

<conditional behavior issue>

Observed:

<actual runtime behavior>

Expected:

<expected behavior>

Verify:

1. metadata rows exist
2. frontend loads metadata
3. ID-based matching used
4. single source of truth visibility function
5. render logic uses same visibility state
6. answer-state updates still follow disclosure_answer contract
7. parent changes do not destructively mutate child answers
8. CTA v2 excludes inactive datapoints

Return:

- root cause
- minimal fix
- cleanup steps

Never hardcode question-code mappings if DB metadata exists.

Conditional rendering must not silently redefine scope/progress.

Also verify:

- whether child questions should be ACTIVE or INACTIVE
- whether inactive children are still leaking into completion counts
- whether Omitted is being incorrectly propagated between parent and child
- whether N/A is being incorrectly propagated between parent and child

---

# 15 – Table Style Section / Multi Member Datapoint Pattern

Used for sections like B3 energy / emissions tables.

Goal:

<precise behaviour>

Examples:

- subtotal recomputation
- grand total persistence
- explicit zero support
- deterministic clearing
- member + aggregate synchronization
- cross-section derived intensity handling

Constraints:

- must not redefine scope
- must not redefine progress
- must not introduce alternate storage model
- disclosure_answer remains source of truth
- zero must be handled explicitly
- technical/member rows may exist in render dataset
- completion totals still come from CTA/progress layer
- Omitted / N/A apply per eligible datapoint, not automatically across the whole card
- clear behavior must respect metadata / source requirements

Return:

- frontend patch
- persistence rules
- SQL validation queries

Additional rules:

- omitted behavior, if supported, applies only to eligible fact datapoints
- technical/member rows must not become completion-bearing solely because they render inside one composite card
- derived behavior under Missing / N/A / Omitted inputs must be explicit and deterministic
- there is no universal answer-state propagation rule for derived datapoints; derived behavior must follow the datapoint-specific contract
- For B3 GHG derived totals and intensity, persisted derived values must be produced through recompute_b3_derived_values(p_report_id uuid)
- UI may calculate live helper previews for B3 derived values, but must not persist them directly
- B3 additive totals are strict and non-partial
- numeric zero is a valid B3 source value and must not be treated as Missing

---

# 16 – Render vs Completion Mismatch Template

Use this when UI counts do not match visible cards.

Observed:

- raw question count = <x>
- CTA total = <y>
- visible UI cards = <z>

Goal:

Identify whether mismatch is expected or a bug.

Verify:

1. render dataset from get_vsme_questions_for_report_v2
2. completion dataset from get_vsme_ctas_for_report_v2
3. xbrl_technical exclusions
4. ACTIVE / INACTIVE conditional exclusions and datapoint-specific CTA projections
5. whether frontend is using CTA totals or local row counts

Return:

- root cause
- smallest safe fix
- whether the mismatch is intentional architecture or bug

Never “fix” by forcing render and completion datasets to become identical unless that is explicitly intended.

Also verify:

- inactive question exclusions
- omitted_count handling
- whether hidden readonly Omitted rows are being mistaken for Missing or vice versa
- whether repeatable UI row count is being confused with datapoint completion denominator

---

# 17 – Safe RPC Rollback Template

Use before changing any RPC.

Task:

Capture live RPC definition for rollback safety.

Queries:

select pg_get_functiondef(p.oid)
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = '<function_name>';

Recommended functions to snapshot:

- get_vsme_questions_for_report
- get_vsme_questions_for_report_v2
- get_vsme_ctas_for_report
- get_vsme_ctas_for_report_v2
- prefill_company_profile_into_open_reports
- save_repeatable_site_answer

Return:

- current live SQL
- patch to apply
- rollback SQL note
- verification queries

Never modify live RPC without capturing rollback definition first.

---

# 18 – Safe Change Philosophy

Prefer:

- additive schema changes
- versioned RPC evolution
- deterministic DB logic
- minimal UI patches
- explicit auditability
- taxonomy version traceability
- CTA as source of truth for displayed completion totals
- shared lookup architecture for large controlled-value datasets
- canonical code persistence with translated-label rendering
- separation of render and completion concerns
- preserving stored typed values when Omitted is set, unless product logic explicitly requires something else
- preserving stored typed values when N/A is set, unless product logic explicitly requires something else
- preserving source metadata across answer-state transitions
- non-destructive parent-child activation behavior
- per-field prefill eligibility
- repeatable flows that remain datapoint/answer-row based

Avoid:

- destructive schema changes
- silent contract changes
- frontend workarounds for DB logic
- bypassing RPC
- weakening RLS
- heuristic matching instead of ID matching
- treating render rows as authoritative progress totals
- conflating Missing with Omitted
- conflating inactive questions with N/A
- overwriting value_jsonb
- deleting prefillable rows to represent clear
- letting prefill overwrite user-owned answers
- treating repeatable UI row count as completion denominator
- hardcoded dropdown datasets where lookup architecture already exists
- persistence of translated lookup labels
- treating lookup datasets as reporting authority

DB and RPC remain the single source of truth.