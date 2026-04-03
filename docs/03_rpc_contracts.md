03 – RPC CONTRACTS (Source of Truth)

This file defines the exact data contracts between:

Supabase RPC
UI (Next.js client components)
Progress / readiness logic

DB/RPC are the source of truth.
UI must not reinterpret scope, answer state, unit resolution, progress logic, company-profile prefill rules, Questionnaire Interaction Metadata as scope logic, or table-style interaction patterns as alternative reporting logic.

Important architectural rule:

Two RPC datasets exist and are intentionally different:

render/question dataset
completion/progress dataset

UI must not conflate them.

Conventions
Scope, progress, and readiness are computed from DB state only.
Scope authority is defined by:
report.framework
report.vsme_mode
report.vsme_pack_codes
report.vsme_taxonomy_version
Topic permissions are enforced via RLS backed by company_member_topic_access.
UI may update optimistically, but must reconcile with RPC-confirmed results.
No implicit client-side filtering.
No hidden heuristics for scope/progress/unit resolution.
Avoid select * in RPC return shapes (explicit columns only).
RPC functions must not bypass RLS.
RPC contracts are versioned when return shape changes.
Deterministic edge cases must be handled explicitly.
Helper RPCs that write data must remain deterministic and must never overwrite user-entered typed values unless explicitly intended.
Questionnaire Interaction Metadata (question_group, question_group_item, question_interaction_rule) is UI-structuring metadata only. It does not redefine scope or progress.
Technical / structural datapoints may be returned where needed for deterministic rendering support, but UI must decide presentation via metadata rather than reinterpreting scope.
Table-style sections may group multiple related datapoints into one visual block, but persistence and answer-state authority remain datapoint/answer-row based.
Cross-section derived datapoints remain part of disclosure_answer snapshot semantics if persisted.
Displayed completion totals in UI must come from get_vsme_ctas_for_report_v2, not from client-side recomputation over raw question rows.
Omitted / sensitive answer-state semantics are part of answer-state authority and must not be reinterpreted client-side.
Completion datasets count only ACTIVE fact datapoints. INACTIVE datapoints are excluded from completion totals and do not carry completion-state semantics while inactive.
INACTIVE is not an answer-state flag. It represents logical non-applicability in the current runtime flow.
A datapoint may retain stored answer data while INACTIVE, but that stored state is ignored for runtime completion semantics until the datapoint becomes ACTIVE again.
Render-layer activation and completion-layer activation are not yet fully unified in one RPC contract. Current system behavior must document this split explicitly rather than hiding it.
Mutual exclusivity of value_jsonb.na and value_jsonb.omitted_sensitive is currently treated as application-level behavior unless DB-level enforcement is explicitly confirmed elsewhere.
Export treatment for INACTIVE datapoints is not yet part of the confirmed RPC contract and must not be inferred from render/completion behavior alone.
Derived datapoint behavior for omitted inputs is not globally standardized and must not be inferred as a universal rule unless explicitly defined for a given datapoint flow.
1. get_vsme_questions_for_report(p_report_id uuid)

Status: Legacy / backward compatibility

Used by older clients.

Preferred RPC is now:

get_vsme_questions_for_report_v2

Purpose

Return the deterministic in-scope VSME question list for a report, including existing answers.

This function defines the legacy VSME render/question scope.

Scope Authority (Report-level)

Scope is computed strictly per report based on:

report.framework
report.vsme_mode
report.vsme_pack_codes
report.vsme_taxonomy_version

No global company-level configuration affects VSME scope.

Scope Logic (DB-driven)

Report configuration:

framework = 'VSME'
vsme_mode ∈ ('core','core_plus','comprehensive')
vsme_pack_codes = text[]
vsme_taxonomy_version = text (e.g. '1.2.0')

Mode semantics:

core
All VSME questions where section_code LIKE 'B%'

core_plus
Core (B%) + questions included via selected packs:

vsme_datapoint_pack.pack_code ∈ report.vsme_pack_codes
AND
vsme_datapoint_pack.datapoint_id = disclosure_question.vsme_datapoint_id

comprehensive
Core (B%) + Comprehensive sections (C%)

Materiality logic is NOT applied in VSME.

Topic permissions are enforced via RLS backed by company_member_topic_access.

If activation logic is applied in newer render flows, ACTIVE / INACTIVE evaluation must still remain DB/RPC-driven rather than client-derived.

This legacy RPC should not be extended further to model newer activation / completion semantics.
New render consumers must use get_vsme_questions_for_report_v2 and new completion consumers must use get_vsme_ctas_for_report_v2.

Taxonomy Version Contract (VSME)

Each report is aligned to a specific VSME taxonomy version:

report.vsme_taxonomy_version

The question catalog MUST support 1:1 alignment to the EFRAG VSME taxonomy for that version.

Current default taxonomy version:

'1.2.0'

If multiple taxonomy versions are supported in the future, eligibility MUST be computed per report.vsme_taxonomy_version.

Returns (per row)

question_id uuid
code text
question_text text
answer_type text
order_index integer
section_code text
vsme_level text
vsme_datapoint_id text
config_jsonb jsonb

value_boolean boolean
value_text text
value_number numeric
value_integer integer
value_numeric numeric
value_date date

value_jsonb jsonb

unit text
updated_at timestamptz

Determinism Requirement

Same report configuration + same DB state → same question list.

Client must not re-filter scope.

2. get_vsme_questions_for_report_v2(p_report_id uuid)

Status: Active / preferred render RPC

Used by:

VsmeSectionClient
Report Settings page
Question debug panel
grouped / composite section render flows

Introduced: 2026-02

Purpose

Return deterministic in-scope VSME question list including extended metadata needed by UI.

This RPC is the single source of truth for the render/question dataset used by UI.

Important:

This is a render dataset, not the authoritative completion/progress dataset.

Scope Logic

Core eligibility logic is based on the same report-driven scope model as legacy question loading:

framework
vsme_mode
vsme_pack_codes
vsme_taxonomy_version
pack expansion via vsme_datapoint_pack

No client-side scope logic is allowed.

Where interaction logic or parent / child logic is in effect, the render dataset may still contain rows required for deterministic rendering while UI decides visibility using authoritative metadata and interaction rules.

Current implementation note:

get_vsme_questions_for_report_v2 does not currently expose an explicit is_active flag.

Current render activation behavior is therefore:

row presence comes from render dataset eligibility
render-time ACTIVE / INACTIVE evaluation is currently performed in UI using:
parent answers
question_interaction_rule
client metadata flow

This is a transitional architecture.
It must not be misread as permission for general client-side scope or completion logic.

Returns (per row)

question_id uuid

code text
question_text text

guidance_text text nullable
example_answer text nullable

answer_type text
order_index integer

section_code text
vsme_level text

vsme_datapoint_id text
datapoint_kind text

config_jsonb jsonb

value_boolean boolean
value_text text
value_number numeric
value_integer integer
value_numeric numeric
value_date date

value_jsonb jsonb

unit text

updated_at timestamptz

Render Dataset Contract

This RPC may return rows that are needed for deterministic rendering but do not count toward completion.

Examples:

fact datapoints
selected xbrl_technical datapoints required by grouped/composite UI
helper datapoints used by Energy-style multi-member cards

Important rule:

The UI must not assume every returned row is a standalone visible question card.

Rendering decisions belong to:

section render logic
grouping metadata
composite-card logic
interaction rules

not to alternative scope logic.

Important clarification:

A row being present in the render dataset does not imply:

it counts toward completion
it is ACTIVE
it must render as a normal input card

Those decisions must remain aligned with authoritative completion semantics and interaction metadata.

Additional clarification:

The render dataset may include INACTIVE datapoints where this is necessary for deterministic rendering flow, metadata evaluation, or later reactivation with preserved stored answers.

Render-row presence must never be used as a proxy for completion-scope inclusion.

Help Text Fields Contract

Source table:

disclosure_question

Fields:

guidance_text TEXT NULL
example_answer TEXT NULL

Semantics:

guidance_text

explanatory text shown under question title
describes what the user should provide

example_answer

example value shown under input
prefixed with "Example:"

These fields:

do NOT affect answer validation
do NOT affect completion state
do NOT affect progress
do NOT affect export readiness
do NOT affect scope

They exist purely for guided reporting UX.

UNIT RESOLUTION CONTRACT (CRITICAL)

The unit returned by RPC is resolved deterministically.

Priority order:

disclosure_answer.unit
vsme_datapoint.unit
disclosure_question.unit

Implementation:

unit = coalesce(a.unit, dp.unit, q.unit)

Where:

a = disclosure_answer
dp = vsme_datapoint
q = disclosure_question

UI must always display the unit returned by RPC.

UI must never derive units independently.

TYPE MATCHING CONTRACT (VSME)

Guardrail trigger:

enforce_vsme_question_type_match()

Rule:

disclosure_question.answer_type MUST match vsme_datapoint.value_type.

This prevents invalid combinations such as:

numeric datapoint + date answer type

Important clarification:

UI widget choice may still be richer than storage type.

Example:

disclosure_question.answer_type = 'text'
config_jsonb.allowed_values present
UI renders dropdown/select
stored answer still goes to value_text

This is valid as long as storage type compatibility remains intact.

TECHNICAL / STRUCTURAL DATAPOINT CONTRACT

Some sections require technical or structural datapoints to support richer layouts.

Examples include:

XBRL axes
XBRL table anchors
structural helper datapoints
technical rows used in table-style sections
member datapoints used by Energy-style grouped tables

Important rule:

Such datapoints may be included in the RPC dataset where required for deterministic rendering support.

They are still part of the returned dataset, but UI must not automatically render every returned row as a normal question card.

Rendering decisions for these rows belong to UI metadata and section rendering logic, not to alternative scope logic.

Important implementation note:

When datapoint catalog filtering is applied, the dataset may need to include both:

fact datapoints
xbrl_technical datapoints

so that structurally required rows are not dropped from the authoritative render dataset.

Additional rule:

Technical / structural datapoints do not carry completion semantics and must not be marked as Omitted.

MULTI-MEMBER DATAPOINT CONTRACT

Some logical questionnaire blocks represent multiple related datapoints.

Typical structure:

member datapoint A
member datapoint B
aggregate datapoint
optional grand total fact

Example pattern:

renewable
non-renewable
total

Important clarification:

Despite the naming, member datapoints in this pattern are numeric datapoints, not text dimension labels.

Important rule:

The RPC still returns a flat question dataset.

UI may group these rows into one visual table/block, but must not reinterpret them as a different storage model.

Persistence, answer-state logic, and deterministic DB authority remain per answer row.

This pattern is documented in detail in:

12_multi_member_datapoint_pattern.md

Additional clarification:

If Omitted is supported in a composite card, it applies only to eligible fact datapoints, not to technical member rows.

Additional clarification:

Composite-card support for Omitted or N/A must not turn technical helper rows into completion-bearing datapoints.
Only eligible fact datapoints may carry completion semantics.

CROSS-SECTION DERIVED DATAPOINT CONTRACT

Some datapoints are derived from values in other sections.

Example:

B1 turnover
B3 emissions
B3 intensity datapoints derived from emissions / turnover

Important rules:

derived datapoints remain persisted in disclosure_answer
derived datapoints remain part of report snapshot state
they are not automatically equivalent to technical datapoints
they may appear in render dataset if needed by current section UI
their value authority remains DB-backed answer state, even if UI performs synchronization logic

This contract is especially important for B3 GHG cards and later Scope 3 expansion.

If a derived datapoint is intentionally marked Omitted, that Omitted state takes precedence over typed value presence for answer-state interpretation.

Additional clarification:

No global RPC contract currently standardizes how derived datapoints must behave when source inputs are Missing, N/A, or Omitted.
Such behavior is currently datapoint-specific and must not be generalized client-side.

CURRENCY DISPLAY CONTRACT (VSME TEMPLATE)

Template currency datapoint:

vsme_datapoint_id = 'template_currency'

Stored as:

disclosure_answer.value_text

Example:

EUR
USD
CZK

UI MAY use this value as reporting currency context for display of monetary datapoints.

This is display logic only.

Stored numeric values remain unit-agnostic.

Template currency does NOT override vsme_datapoint.unit.

vsme_datapoint.unit remains the canonical unit contract.

BOOLEAN ANSWER CONTRACT

Boolean answers are stored in:

disclosure_answer.value_boolean

UI may render boolean as a dropdown:

empty placeholder
Yes
No

Expected mapping:

Yes -> value_boolean = true
No -> value_boolean = false
empty placeholder -> no answer row OR cleared boolean value, which operationally results in Missing

Boolean rendering choice is a UI concern.
Boolean storage contract remains value_boolean.

Answer Metadata Contract

value_jsonb is part of the answer payload and is NOT NULL in storage.

Known metadata keys used by UI / save flow:

na
omitted_sensitive
source

Example values:

{ "na": true }
{ "omitted_sensitive": true }
{ "source": "company_profile" }
{ "na": true, "source": "company_profile" }
{ "omitted_sensitive": true, "source": "user" }

UI save logic must preserve unrelated keys in value_jsonb.

NA toggle must not erase source metadata.
Omitted toggle must not erase source metadata.
Setting NA must clear omitted_sensitive.
Setting omitted_sensitive must clear na.

Additional rule:

Underlying typed values may remain stored while omitted_sensitive = true.
Answer-state interpretation must still resolve to Omitted.

Additional clarification:

Mutual exclusivity of na and omitted_sensitive is currently treated as application/save-flow behavior.
This file must not claim DB-level enforcement unless separately confirmed by schema / trigger contract.

Company Prefill Provenance Contract

When an answer was prefilled from company profile, value_jsonb may contain:

source = 'company_profile'

UI may render an informational hint such as:

Prefilled from company profile

This metadata is informational only.

It does NOT affect:

scope
validation
progress
readiness

If the user later edits a prefilled answer, UI/app save flow may switch source to:

source = 'user'

This is optional provenance behavior, not a scope/progress rule.

Determinism Requirement

Same report configuration + same DB state
→ same question list including:

guidance_text
example_answer
unit
datapoint_kind
existing answer metadata
3. get_vsme_ctas_for_report(p_report_id uuid)

Status: Legacy / backward compatibility

Important:

This RPC is retained temporarily for compatibility with older consumers.

New UI consumers must use:

get_vsme_ctas_for_report_v2

Purpose

Return legacy progress and readiness summary for the report.

This function defines the legacy completion/progress dataset used by older UI consumers.

It is not the preferred completion authority for new UI.

Dataset Authority

get_vsme_ctas_for_report is completion-aware and is not identical to the raw render dataset.

Current counted-scope logic is based on the render/question dataset with additional exclusions.

Current exclusions include:

datapoints where:
datapoint_kind = 'xbrl_technical'
temporary Scope 3-dependent B3 datapoints:
GrossScope3GreenhouseGasEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

These Scope 3 exclusions are temporary until explicit branch activation is implemented.

Important note:

Legacy consumers should not be extended to support newer split activation / omitted semantics.
Those consumers should be migrated to get_vsme_ctas_for_report_v2 instead.

Answer State Model (Legacy)

N/A representation:

value_jsonb -> { "na": true }

Omitted representation in newer data:

value_jsonb -> { "omitted_sensitive": true }

Answered:

any valid typed value stored in the correct column
including 0
including false

Important legacy note:

The legacy field name answered in section payload is historical naming.
Operationally it has been used by UI as the completion numerator.

New UI must not rely on this ambiguous legacy naming.

If omitted-sensitive rows exist in newer data, legacy consumers must still be migrated to v2 rather than extending legacy semantics further.

Completion Formula (Legacy)

Legacy UI has historically interpreted:

answered = completion numerator

For unambiguous completion semantics, use:

get_vsme_ctas_for_report_v2

Current Return Shape (JSON)

Current implementation returns:

{
"continue_section_code": "B1",
"suggested_section_code": "B2",
"sections": [
{
"section_code": "B1",
"answered": 11,
"total": 30,
"progress_ratio": 0.36,
"last_updated_at": "timestamp"
}
]
}

Notes:

answered is legacy naming
total = completion-scope denominator
progress_ratio = answered / total
last_updated_at = latest answer update in that section’s completion dataset

Export readiness must be informative and never blocking.

CTA-driven frontend contract (Legacy)

The following UI surfaces should be migrated away from this RPC:

report status card
sections card
sticky header / section navigation progress
report settings section totals

New UI consumers must use get_vsme_ctas_for_report_v2.

4. get_vsme_ctas_for_report_v2(p_report_id uuid)

Status: Active / authoritative completion-progress RPC

Used by:

report status card
sections card
sticky header / section navigation
report settings section totals
progress indicators
Purpose

Return deterministic progress and readiness summary for the report using explicit completion semantics.

This function defines the authoritative completion/progress dataset used by current UI.

Important rule:

Displayed totals must come from this RPC, not from client-side recomputation over render rows.

Dataset Authority

get_vsme_ctas_for_report_v2 is completion-aware and is not identical to the raw render dataset.

Current counted-scope logic is based on the render/question dataset with additional exclusions.

Current exclusions include:

datapoints where:
datapoint_kind = 'xbrl_technical'
temporary Scope 3-dependent B3 datapoints:
GrossScope3GreenhouseGasEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

These Scope 3 exclusions are temporary until explicit branch activation is implemented.

INACTIVE datapoints
datapoints hidden by activation logic
datapoints whose parent / interaction rules currently deactivate them
inactive rows do not contribute to total, completed, or missing counts

Current activation authority for completion is:

get_vsme_ctas_for_report_v2 / DB logic

This is authoritative even though render-layer activation is still currently resolved in UI.

Answer State Model (Authoritative)

N/A representation:

value_jsonb -> { "na": true }

Omitted representation:

value_jsonb -> { "omitted_sensitive": true }

Answered:

any valid typed value stored in the correct column
including 0
including false

Specifically, answered_count includes presence in any of:

value_text
value_number
value_numeric
value_integer
value_date
value_boolean

N/A:

explicit value_jsonb.na = true
not Missing
counts as Completed

Omitted:

explicit value_jsonb.omitted_sensitive = true
counts as Completed
takes precedence over typed-value presence for answer-state classification
may have preserved underlying typed value

Missing:

in completion-scope
no typed value
and value_jsonb.na is not true
and value_jsonb.omitted_sensitive is not true

Operationally, Missing means:

no disclosure_answer row exists
OR
a disclosure_answer row exists but all typed value columns are empty/null
AND
value_jsonb.na is not true
value_jsonb.omitted_sensitive is not true

State priority:

Omitted > N/A > Answered > Missing

Important clarification:

Manual user-driven N/A and system-driven conditional child deactivation must not be conflated in completion logic.

If a datapoint is INACTIVE, it is excluded from completion scope altogether.

If a datapoint remains ACTIVE and has value_jsonb.na = true, it is counted as N/A:

counted as Completed
not counted as Missing

Omitted is treated similarly to N/A for completion purposes, but remains semantically distinct in the answer-state model.

Additional clarification:

An INACTIVE datapoint may still retain stored answer data in disclosure_answer from an earlier ACTIVE state.

While INACTIVE:

that stored data is preserved
that stored data is ignored for completion semantics
that stored data does not contribute to answered_count, na_count, omitted_count, or missing_count
Completion Formula

completed = answered_count + na_count + omitted_count

missing_count = total - completed

progress_ratio = completed / total

Progress Edge Cases

If total_in_scope_questions = 0:

missing_count = 0
progress_ratio = 1.0
continue_section_code may be NULL
suggested_section_code may be NULL

A report with zero eligible completion-scope questions is considered complete.

Aggregation Consistency Requirement

If an overall block is present in a given implementation, it must satisfy:

overall.total = sum(sections.total)
overall.completed = sum(sections.completed)
overall.missing_count = sum(sections.missing_count)

Deviation indicates a scope or aggregation bug.

If the current implementation returns only section aggregates + continue/suggested section codes, frontend must aggregate totals from those authoritative section values rather than recomputing from raw question rows.

If omitted_count is displayed anywhere in aggregate UI, it must also satisfy:

overall.omitted_count = sum(sections.omitted_count)
Current Return Shape (JSON)

Current implementation returns:

{
"continue_section_code": "B1",
"suggested_section_code": "B2",
"sections": [
{
"section_code": "B1",
"total": 30,
"completed": 11,
"answered_count": 8,
"na_count": 2,
"omitted_count": 1,
"missing_count": 19,
"progress_ratio": 0.3666666667,
"last_updated_at": "timestamp"
}
]
}

Notes:

completed = authoritative completion numerator
answered_count = typed answers only
na_count = explicit N/A rows
omitted_count = explicit omitted-sensitive rows
missing_count = total - completed
total = completion-scope denominator
progress_ratio = completed / total
last_updated_at = latest answer update in that section’s completion dataset

Export readiness must be informative and never blocking.

Multi-member / table-style consistency requirement

Table-style sections do NOT define an alternative progress model.

Even if UI renders one visual block containing multiple related datapoints:

progress still derives from completion-scope dataset
answer state still derives from disclosure_answer rows
grouped rendering must not collapse multiple answer rows into one artificial progress row unless DB/RPC explicitly defines that model

This keeps progress deterministic and consistent with the returned question dataset.

Additional rule:

If a composite card supports omitted-sensitive behavior, completion must still be counted only on eligible fact datapoints included in CTA scope.

CTA-driven frontend contract

The following UI surfaces must use CTA v2 data as the source of truth for displayed counts:

report status card
sections card
sticky header / section navigation progress
report settings section totals

They must not display stale totals from:

get_vsme_questions_for_report
get_vsme_questions_for_report_v2
get_vsme_ctas_for_report
local factQuestions filters
client-side raw section row counts

Field mapping contract:

Sections panel:

numerator = completed
denominator = total

Sticky header:

Answered = answered_count
N/A = na_count
Omitted = omitted_count
Missing = missing_count
Progress = progress_ratio

Report status card:

Questions = sum(total)
Completed = sum(completed)
Progress = sum(completed) / sum(total)
N/A count text = sum(na_count)
Omitted count text = sum(omitted_count) when shown

Additional clarification:

For the currently confirmed completion UI layers:

Report status
Sections panel
Sticky header

CTA v2 is the authoritative completion source.

Optimistic UI projection may exist temporarily before reconciliation,
but displayed counters must reconcile to CTA v2 semantics.

5. prefill_company_profile_into_open_reports(p_company_id uuid)

Status: Active / helper RPC

Used by:

Profile / company edit flow after successful company update

Purpose:

copy overlapping company-profile fields into open VSME report answers
reduce duplicate typing in B1-style company identity fields
fill missing answers only

This RPC is a helper write action, not a question-loading or progress authority RPC.

Scope of Action

Targets only reports where:

report.company_id = p_company_id
report.framework = 'VSME'
report.status is open / non-submitted

Current intended overlap includes applicable company-profile fields such as:

legal company name
address
city
postal code
country code
identification / registration number
VAT number

The exact mapping must remain deterministic and DB-defined.

Missing-only Update Rule

This RPC must only prefill when the target answer is missing.

Safe-to-prefill condition:

no disclosure_answer row exists
OR
disclosure_answer row exists but has no typed value:
value_text empty/null
value_number null
value_numeric null
value_integer null if relevant
value_date null
value_boolean null
AND
value_jsonb.na is not true
AND
value_jsonb.omitted_sensitive is not true

It must NOT overwrite an existing typed answer.

If any typed value exists, it must not be overwritten.

If value_jsonb.na = true, prefill must skip the answer.
If value_jsonb.omitted_sensitive = true, prefill must skip the answer.

This preserves explicit answer-state intent.

Metadata Contract

When prefilling, the RPC must mark provenance with:

value_jsonb.source = 'company_profile'

Metadata must be merged with existing value_jsonb rather than blindly replaced.

value_jsonb must remain non-null in storage.

Prefill must not create or remove N/A state.
Prefill must not create or remove Omitted state.

Return Value

Returns INTEGER:

number of answers inserted or updated by the prefill action

Example:

0
→ nothing eligible to prefill
3
→ three answers were newly inserted / updated from company profile
Determinism Requirement

Given the same:

company row
report rows
question catalog
existing answers

the function must always produce the same result.

No client-side heuristics are allowed.

6. Questionnaire Interaction Metadata (non-RPC scope authority)

Questionnaire Interaction Metadata is currently loaded separately from core question RPCs.

Tables involved:

question_group
question_group_item
question_interaction_rule

Used by UI for:

grouped rendering
conditional child/group visibility
pair layout
questionnaire flow improvements
technical row hiding
table/block rendering support
composite-card structure

Important contract:

These tables are NOT scope authority.

They do NOT replace:

get_vsme_questions_for_report_v2
get_vsme_ctas_for_report_v2

They only structure the already in-scope render/question dataset returned by RPC.

Current B1 Pilot Behavior

B1 currently uses Questionnaire Interaction Metadata for:

grouped rendering
hidden technical rows
legal form conditional child
previous-report follow-up conditional children
subsidiaries conditional group visibility
pilot auto-NA behavior for inactive conditional child questions

Important clarification:

For conditional child deactivation, current UI behavior may:

clear typed child values
set value_jsonb.na = true

This is UI interaction behavior only.
Progress and scope still come from RPC + DB answer state.

Updated clarification:

Preferred completion semantics are now:

inactive child questions are excluded from completion scope
ACTIVE child questions may be Answered / N/A / Omitted / Missing
Omitted is not automatically propagated between parent and child

Updated clarification:

Preferred parent / child behavior is now non-destructive:

parent changes must not create child answers
parent changes must not delete child answers
parent changes must not mutate child answer states
if child becomes INACTIVE, stored child values may remain preserved and ignored
if child becomes ACTIVE again later, preserved values remain available

This preferred model supersedes older destructive pilot behavior and should guide new implementations and migrations.

Current B3 Pilot Behavior

B3 currently uses richer section rendering for a table-style datapoint pattern.

Key principles:

multiple related datapoints may be rendered in one table row / card
local UI state may be used for stable editing / debounce behavior
deterministic persistence still happens per underlying datapoint / question row
subtotal and grand-total behavior must not redefine source-of-truth answer logic
clear semantics must result in deterministic DB state

This is still UI interaction behavior only.
Scope and progress still come from RPC + DB answer state.

Important current case:

Some B3 datapoints are intentionally excluded from completion/progress until Scope 3 activation is implemented, even if related render flows already exist.

Additional clarification:

If omitted-sensitive behavior is supported in composite cards, it applies only to eligible fact datapoints and does not turn technical member rows into completion-bearing questions.

Additional clarification:

Derived datapoint behavior in B3-style flows is not yet globally standardized for Missing / N/A / Omitted source inputs and must remain explicitly datapoint-specific.

7. Section Visibility Contract

Sections displayed in UI must derive from authoritative completion totals, not from raw row counts.

Rule:

Sections where total = 0 must NOT be displayed in UI.

This prevents:

0 / 0 sections appearing in navigation.

Section lists used for progress/navigation should be derived from CTA dataset.

Section render pages may still use render dataset internally to build question/group layouts.

Section panel header convention in current UI:

left: Sections
right: Completion

No alternative global total should be shown there unless it is CTA-derived.

8. Security Model

Access control enforced by:

Row Level Security (RLS)
company_member_topic_access
report/company membership rules

RPC must not bypass RLS.

If SECURITY DEFINER is used, explicit membership checks must exist.

Helper prefill RPCs must also respect tenant boundaries and must never write across unauthorized companies.

Questionnaire Interaction Metadata is shared metadata and must not override RLS-protected answer/report access.

9. Single Source of Truth

Scope, progress and readiness MUST be computed in DB.

UI:

may optimistically update local state
must reconcile with RPC-confirmed state
must not duplicate scope rules
must not redefine unit resolution
must not reinterpret answer states
must not use company table values as a live substitute for disclosure_answer
must not compute displayed completion totals from raw render rows when CTA data exists

Company profile edits may trigger deterministic helper prefills, but disclosure_answer remains the report-facing snapshot.

Questionnaire Interaction Metadata may shape UX, but must never become a second source of truth for scope or progress.

Table-style interaction patterns may improve UX, but must never become an alternative source of truth for stored reporting state.

Current implementation note:

render activation is currently evaluated in UI from authoritative metadata and current answers
completion activation is currently evaluated in get_vsme_ctas_for_report_v2

This split must be treated as an explicitly documented transitional state, not as a general permission for broader client-side scope or completion logic.

If business logic changes:

Update RPC
Update this file
Do NOT patch logic in UI only