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
- Cross-section derived datapoints remain part of disclosure_answer snapshot semantics if persisted
- Only ACTIVE datapoints participate in completion/progress totals
- INACTIVE datapoints must not be counted as Missing or Completed
- Omitted is a first-class answer state and counts as completed
- Omitted and N/A are mutually exclusive
- Setting Omitted must preserve existing typed values by default unless product logic explicitly states otherwise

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
- Omitted > N/A > Answered > Missing.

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
- Minimal change limited to this file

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

Return:

- SQL update
- validation queries

Never store metadata in disclosure_answer.

Never use metadata-only changes to patch completion bugs that belong in CTA / answer-state logic.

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

Also verify whether the issue involves:

- Omitted not counted in completed
- inactive rows being counted incorrectly
- typed values preserved but hidden under Omitted
- stale sticky header mapping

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

Return:

- frontend patch
- persistence rules
- SQL validation queries

Additional rules:

- omitted behavior, if supported, applies only to eligible fact datapoints
- technical/member rows must not become completion-bearing solely because they render inside one composite card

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
4. temporary optional-branch exclusions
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
- separation of render and completion concerns
- preserving stored typed values when Omitted is set, unless product logic explicitly requires something else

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

DB and RPC remain the single source of truth.