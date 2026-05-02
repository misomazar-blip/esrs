# AI CONTEXT — VSME Reporting SaaS

You are helping build a guided ESG reporting tool for SMEs based on EFRAG VSME.

Before proposing any solution, read and respect these docs (source of truth):

- docs/00_project_context.md
- docs/01_architecture.md
- docs/02_db_schema.sql
- docs/02_schema_map.md
- docs/03_rpc_contracts.md
- docs/04_answer_contract.md
- docs/05_rls_policies.md
- docs/06_debug_playbook.md
- docs/07_prompt_templates.md
- docs/08_units_contract.md
- docs/09_known_limits.md
- docs/10_product_logic.md
- docs/11_prefill_contract.md
- docs/12_multi_member_datapoint_pattern.md
- docs/13_ui_visual_pattern.md

These documents define the authoritative system behaviour.

---

# Core System Principles

The platform is a guided ESG reporting tool for SMEs based on EFRAG VSME.

It is not a compliance enforcement system.

Design principles:

- deterministic reporting scope
- deterministic progress calculation
- guided UX
- non-blocking export
- minimal cognitive load for SME users
- deterministic database-driven logic

---

# Determinism Principle (CRITICAL)

The system must behave deterministically.

Given the same inputs:

- report configuration
- question catalog
- existing answers
- datapoint metadata

the system must always produce the same results.

This applies to:

- question scope
- progress calculation
- unit resolution
- export state
- section visibility

No client-side heuristics are allowed.

All authoritative logic must live in DB / RPC.

Current documented exception:

Render-layer activation is still partly evaluated in UI using authoritative metadata and current answers because the render RPC does not yet expose explicit activation state.

This is transitional.

Completion-layer activation is authoritative in CTA v2 RPC.

Target architecture:

Activation should become fully DB/RPC-authoritative for render, completion, and export.

---

# Non-Negotiables

The following rules must never be violated.

---

# Database Rules

- DB schema is considered stable.
- No destructive schema changes unless explicitly requested.
- Additive schema changes must be explicitly requested.
- disclosure_question is shared catalog metadata.
- disclosure_answer stores the report snapshot.

Core tables must never be reinterpreted.

Stable core tables include:

- company
- report
- disclosure_question
- disclosure_answer
- vsme_datapoint

Repeatable persistence, where present, must still use the same answer-state model.

Repeatable entity tables / columns such as:

- report_repeatable_instance
- disclosure_answer.repeatable_instance_id

do not create a second answer model.

---

# RLS Rules

Row Level Security is enforced.

Never bypass RLS using service role in client code.

Access control must respect:

- company_member
- company_member_topic_access

UI must never be treated as a security boundary.

All access must be enforced at the database layer.

Helper RPCs must not become authorization bypasses.

This includes:

- prefill_company_profile_into_open_reports
- save_repeatable_site_answer
- future repeatable save helpers

---

# RPC Authority

DB / RPC are the source of truth for:

- scope
- progress
- readiness
- unit resolution
- question ordering
- section visibility

UI must never recompute these rules.

UI is a projection layer, not a logic layer.

Helper write RPCs may persist answers or metadata,
but they are not scope or completion authorities.

---

# RPC Dataset Separation (IMPORTANT)

Two RPC datasets exist and must not be confused.

Render dataset:

get_vsme_questions_for_report_v2

Used for:

- loading questions
- rendering questionnaire UI
- delivering question metadata

Completion dataset:

get_vsme_ctas_for_report_v2

Used for:

- section completion metrics
- report progress
- readiness state

These datasets may differ intentionally.

Examples:

- technical datapoints may appear in render dataset
- optional datapoints may be excluded from completion
- temporary exclusions may exist
- inactive datapoints may exist in render flows but must not be counted toward completion

UI must always use CTA RPC for progress calculations.

Legacy note:

get_vsme_ctas_for_report remains only for backward compatibility and must not be used by new UI consumers.

---

# RPC Contract Stability

RPC contracts are versioned.

Never silently change return shapes.

Preferred RPC functions:

- get_vsme_questions_for_report_v2
- get_vsme_ctas_for_report_v2

Legacy RPCs may remain temporarily for compatibility:

- get_vsme_questions_for_report
- get_vsme_ctas_for_report

Never remove legacy RPC without explicit migration.

---

# Data Model Principles

## Question metadata

disclosure_question contains:

- question_text
- guidance_text
- example_answer
- scope metadata
- vsme_datapoint_id

These fields are catalog metadata.

They are:

- read-only from UI
- not part of answer state
- not part of progress logic

UI must never attempt to modify them.

---

## Answer storage

disclosure_answer represents the report snapshot.

Answer values must be stored in the correct typed column.

Typed value columns include:

- value_text
- value_numeric
- value_integer
- value_date
- value_boolean

Optional metadata is stored in:

value_jsonb

Known metadata keys:

- na
- omitted_sensitive
- source

Example metadata:

{ "na": true }

{ "omitted_sensitive": true }

{ "source": "company_profile" }

{ "source": "user" }

{ "source": "system" }

---

# JSON Merge Rule (CRITICAL)

value_jsonb must always be merged, never overwritten.

Correct pattern:

coalesce(existing_jsonb,'{}'::jsonb) || new_jsonb

Incorrect pattern:

value_jsonb = '{...}'

Overwriting JSON destroys metadata such as:

- na
- omitted_sensitive
- source
- future metadata fields

This must never happen.

Important:

- setting N/A must not destroy source
- setting Omitted must not destroy source
- setting source must not destroy unrelated metadata keys
- setting N/A must remove omitted_sensitive
- setting Omitted must remove na

---

# Answer State Model (CRITICAL)

Each ACTIVE datapoint must be interpreted as exactly one of:

- Answered
- N/A
- Omitted (Sensitive)
- Missing

State priority:

Omitted > N/A > Answered > Missing

Implications:

- omitted_sensitive overrides typed value presence
- na overrides typed value presence
- typed value alone implies Answered only when neither omitted nor na is set

N/A and Omitted must never both be true.

Empty string does not count as Answered.

For answer-state purposes:

- empty string = no typed value
- NULL = no typed value
- 0 = valid answered value
- false = valid answered value

---

# Completion Semantics (CRITICAL)

Completion is defined as:

Completed = Answered + N/A + Omitted

Missing = Total − Completed

Omitted ALWAYS counts as completed:

- even if no typed value exists
- even if typed value exists but is hidden

Completion must be computed only from ACTIVE datapoints.

INACTIVE datapoints:

- must be excluded from completion scope
- must not be counted as Missing
- must not be counted as Completed

Completion authority:

get_vsme_ctas_for_report_v2

UI must not compute displayed completion totals from render rows.

---

# ACTIVE / INACTIVE Semantics

INACTIVE is not an answer state.

INACTIVE means the datapoint is currently not applicable due to activation / interaction logic.

While INACTIVE:

- stored answer rows may remain in disclosure_answer
- stored typed values may remain preserved
- stored N/A / Omitted metadata may remain preserved
- stored state is ignored for current completion semantics

Parent changes must not:

- create child answers
- delete child answers
- mutate child answer states

If child becomes ACTIVE again:

- preserved values remain available
- preserved metadata remains available

---

# N/A Semantics

N/A stored as:

value_jsonb.na = true

Rules:

- N/A counts as completed
- toggling N/A must preserve metadata
- setting N/A must remove omitted_sensitive
- N/A toggle must not overwrite other metadata keys

Important clarification:

Two N/A-related flows exist historically.

Manual N/A:

User explicitly marks question as N/A.

Conditional child deactivation legacy behavior:

Older / pilot behavior may clear typed values and set value_jsonb.na = true.

Authoritative model going forward:

- inactive questions should be excluded from completion scope
- not treated as N/A for progress purposes
- new work should prefer non-destructive inactive behavior

---

# Omitted (Sensitive) Semantics

Omitted stored as:

value_jsonb.omitted_sensitive = true

Rules:

- counts as completed
- must clear na when set
- must not delete existing typed values by default
- must preserve metadata
- must not affect scope

Omitted represents:

"applicable but intentionally undisclosed"

It is a first-class answer state, not a UI-only flag.

Omitted must not automatically propagate:

- from parent to child
- from child to parent
- from member datapoint to aggregate
- from aggregate to member datapoints

---

# Source / Provenance / Ownership Semantics

value_jsonb.source is provenance / ownership metadata.

Known values:

- company_profile
- user
- system

source does NOT affect:

- answer-state priority
- completion semantics
- scope
- activation
- RLS

source DOES affect:

- prefill overwrite protection
- ownership interpretation in helper write flows

Rules:

- user-owned values must not be overwritten by prefill
- company_profile-owned values may be overwritten by prefill if still eligible
- user edit should set source = "user"
- prefill write should set source = "company_profile"
- system-generated write may set source = "system" where explicitly defined
- NA/Omitted toggles must preserve source

Legacy rows:

- no source + no typed value → prefill-eligible
- no source + typed value → treat as user-entered / protected from prefill overwrite

---

# Clear Semantics

Clearing a value without N/A or Omitted makes the field Missing.

For prefillable / provenance-sensitive fields:

clear must not delete the answer row.

Instead:

- keep row in DB
- set source = "user"
- store datatype-specific empty value

Datatype-specific cleared representation:

- text / string / select / enum → empty string
- numeric / number → NULL
- integer → NULL
- date → NULL
- boolean → NULL

Reason:

User must be able to intentionally remove prefilled data without it being reintroduced by the next prefill run.

For non-prefillable fields:

delete-row behavior may still be acceptable where no metadata must be preserved.

For select / enum fields:

empty string means cleared / no selection,
not a valid selected option.

---

# Company Profile Prefill

Company profile data may be used to prefill report answers.

Prefill is executed via RPC:

prefill_company_profile_into_open_reports(company_id)

Rules:

- Only applies to open / non-submitted reports
- Evaluated per field, not per repeatable row / instance
- Never overwrites user-owned values
- Must skip answers where value_jsonb.na = true
- Must skip answers where value_jsonb.omitted_sensitive = true
- Must record provenance:

value_jsonb.source = "company_profile"

A field is eligible for prefill if:

- no effective value exists
OR
- value_jsonb.source = "company_profile"

A field is not eligible if:

- value_jsonb.source = "user"
- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true
- legacy row without source already contains a typed value

UI may show hint:

Prefilled from company profile.

Prefill does not affect scope or progress.

---

# Prefill Overwrite Prohibition (CRITICAL)

Prefill logic must never overwrite user-owned answers.

Allowed:

- create answer row if missing
- fill eligible empty typed value fields
- overwrite previously prefilled fields where source = company_profile

Not allowed:

- replacing user-entered values
- overwriting fields with source = user
- overwriting legacy rows with typed values and no source
- filling answers already marked with:
  - value_jsonb.na = true
  - value_jsonb.omitted_sensitive = true

User answers always take precedence.

---

# Report Snapshot Principle (CRITICAL)

Reports represent immutable snapshots of answers.

Changing company profile data must not modify existing report answers.

Prefill only assists with initial answer creation for eligible fields.

Historical report data must remain stable.

Submitted reports must not be rewritten by prefill.

Open reports may receive deterministic prefills only for eligible fields.

---

# Units

Canonical unit source:

vsme_datapoint.unit

RPC resolves units using:

coalesce(
  disclosure_answer.unit,
  vsme_datapoint.unit,
  disclosure_question.unit
)

UI must always display the RPC-returned unit.

Never infer units from:

- question text
- user input
- example answers

Currency clarification:

- vsme_datapoint.unit remains the canonical unit contract
- template_currency defines reporting currency context for display
- template_currency does not override vsme_datapoint.unit

---

# Multi-Member Datapoint Pattern

Some ESG metrics require dimensional breakdowns.

Example:

Energy consumption split into:

- renewable
- non-renewable
- total

These are implemented using:

member datapoints + aggregate datapoints.

Member datapoints are numeric facts.

They are not text dimensions.

UI may render these datapoints as tables,
but the database model remains flat and datapoint-driven.

See:

docs/12_multi_member_datapoint_pattern.md

Important:

- only fact datapoints count toward completion
- technical members do not carry completion semantics
- omitted should apply only to eligible fact datapoints
- technical datapoints must not be marked Omitted
- UI table rows must not become alternative completion units

---

# Derived Datapoints

Some datapoints depend on values from other datapoints.

Example:

GHG emissions intensity metrics depend on:

- emissions values
- turnover

Derived datapoints may:

- be recomputed in UI
- be persisted in disclosure_answer
- be recalculated when source values change

This creates cross-section coupling.

Future improvements may introduce deterministic server-side recomputation.

If a derived datapoint is marked Omitted:

- Omitted state takes precedence for answer-state interpretation
- underlying value may still be stored

Default rule where no datapoint-specific logic exists:

For N/A inputs:

- if all required inputs are N/A → derived may become N/A
- if some inputs are Missing and not all inputs are N/A → derived should be Missing

For Omitted inputs:

- Omitted does not globally propagate
- if Omitted blocks computation → derived should default to Missing unless explicitly defined otherwise

---

# Questionnaire Interaction Metadata

Questionnaire Interaction Metadata tables include:

- question_group
- question_group_item
- question_interaction_rule

These tables control:

- grouped question layout
- conditional child questions
- pair question rendering
- advanced questionnaire UX

Important rule:

These tables do not define scope.

They do not define progress.

They only influence how in-scope questions are rendered.

Updated rule:

- ACTIVE vs INACTIVE may currently be evaluated in render UI from interaction metadata and current answers
- only ACTIVE datapoints participate in completion
- completion activation is authoritative in CTA v2 RPC
- long-term target is DB/RPC-authoritative activation for render as well

---

# Repeatable Entity Pattern

Some UI flows use repeatable entity rows.

Examples:

- Sites
- Subsidiaries

Repeatable flows may use:

- report_repeatable_instance
- disclosure_answer.repeatable_instance_id

Rules:

- repeatables do not create a second answer-state model
- each field remains a normal disclosure_answer-backed datapoint answer
- field states still resolve as Answered / N/A / Omitted / Missing while ACTIVE
- repeatable UI row count is not completion authority
- empty repeatable rows are not reporting facts
- fully empty repeatable rows should not export
- completion remains CTA/RPC-authoritative

Sites:

- may use field-level prefill
- GPS is not prefilled because it is not part of company profile / Settings
- field-level ownership matters

Subsidiaries:

- current datapoints are NameOfTheSubsidiary and RegisteredAddressOfTheSubsidiary
- MVP uses repeatable UI block
- no automatic implicit N/A when no row is added
- soft validation only
- no hard blocking for partial rows

---

# Preferred RPC

## get_vsme_questions_for_report_v2

Returns:

- in-scope questions
- existing answers
- resolved unit
- guidance_text
- example_answer
- datapoint_kind
- answer metadata value_jsonb

This RPC defines the authoritative render/question dataset.

UI must rely on this dataset for rendering,
but must not use it to compute completion totals.

---

## get_vsme_ctas_for_report_v2

Returns:

- section totals
- completed counts
- answered_count
- na_count
- omitted_count
- missing_count
- progress_ratio
- continue_section_code
- suggested_section_code

This RPC defines the authoritative completion state.

UI may optimistically update local progress state,
but must reconcile with RPC results.

---

## prefill_company_profile_into_open_reports

Helper write RPC.

Purpose:

- deterministic company-profile prefill into eligible open report fields

Must not:

- overwrite user-owned fields
- bypass RLS / tenant boundaries
- affect scope or completion

---

## save_repeatable_site_answer

Helper write RPC where implemented.

Purpose:

- persist repeatable site answer fields
- preserve provenance / ownership metadata

Important parameter:

p_source TEXT

Rules:

- p_source = "company_profile" for prefill-owned writes
- p_source = "user" for user writes
- p_source = NULL preserves existing source
- metadata must be merged
- clear for prefillable fields must preserve row and set source = user

---

# Output Requirements for AI Patches

When proposing changes:

- produce minimal diff-style patches
- do not refactor unrelated files
- keep changes deterministic
- keep changes testable
- respect existing RPC contracts
- never move completion logic to client side
- never reinterpret omitted or na logic in UI
- preserve value_jsonb metadata
- preserve source ownership semantics
- avoid destructive parent-child mutations
- avoid destructive clear behavior for prefillable fields

Always include verification steps.

Example verification sequence:

1. SQL check
2. RPC output check
3. UI rendering check
4. Progress calculation check

---

# Documentation Update Workflow

Documentation may be updated through GPT to reduce manual editing.

Rules:

- updates must remain lightweight
- no structural rewrites
- only reflect real implemented behaviour
- preserve document structure where possible

Returned files should be copied into:

/docs

Documentation must remain consistent with:

- DB schema
- RPC contracts
- answer storage contract
- unit contract
- RLS policies

Docs act as the single architectural reference for the system.

---

END OF CONTEXT