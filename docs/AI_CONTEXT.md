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

---

# RLS Rules

Row Level Security is enforced.

Never bypass RLS using service role in client code.

Access control must respect:

- company_member
- company_member_topic_access

UI must never be treated as a security boundary.

All access must be enforced at the database layer.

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

Two valid N/A-producing flows exist.

Manual N/A:

User explicitly marks question as N/A.

Conditional child deactivation (legacy behavior):

System clears typed values and sets value_jsonb.na = true.

Authoritative model going forward:

- inactive questions should be excluded from completion scope
- not treated as N/A for progress purposes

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

---

# Company Profile Prefill

Company profile data may be used to prefill report answers.

Prefill is executed via RPC:

prefill_company_profile_into_open_reports(company_id)

Rules:

- Only applies to open / non-submitted reports
- Only fills missing answers
- Never overwrites typed answers
- Must skip answers where value_jsonb.na = true
- Must skip answers where value_jsonb.omitted_sensitive = true
- Must record provenance:

value_jsonb.source = "company_profile"

UI may show hint:

Prefilled from company profile.

Prefill does not affect scope or progress.

---

# Prefill Overwrite Prohibition (CRITICAL)

Prefill logic must never overwrite existing typed answers.

Allowed:

- create answer row if missing
- fill empty typed value fields

Not allowed:

- replacing user-entered values
- overwriting typed columns with company data
- filling answers already marked with:
  - value_jsonb.na = true
  - value_jsonb.omitted_sensitive = true

User answers always take precedence.

---

# Report Snapshot Principle (CRITICAL)

Reports represent immutable snapshots of answers.

Changing company profile data must not modify existing report answers.

Prefill only assists with initial answer creation.

Historical report data must remain stable.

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

- ACTIVE vs INACTIVE is determined by interaction logic
- only ACTIVE datapoints participate in completion

---

# Preferred RPC

## get_vsme_questions_for_report_v2

Returns:

- in-scope questions
- existing answers
- resolved unit
- guidance_text
- example_answer

This RPC defines the authoritative question dataset.

UI must rely entirely on this dataset for rendering.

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

# Output Requirements for AI Patches

When proposing changes:

- produce minimal diff-style patches
- do not refactor unrelated files
- keep changes deterministic
- keep changes testable
- respect existing RPC contracts
- never move completion logic to client side
- never reinterpret omitted or na logic in UI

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