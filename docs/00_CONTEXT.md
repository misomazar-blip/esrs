PROJECT CONTEXT – VSME Reporting SaaS (SME-focused)

Architecture version: v0.5
Last structural update: Activation rules + render/completion dataset separation + CTA v2 completion semantics + Omitted state

1. Product Scope

Guided ESG reporting platform based on EFRAG VSME.
Target: SMEs without ESG experts.

This is NOT a full ESRS compliance platform.

Primary goals:

simple answering UX
deterministic scope & progress
non-blocking export
modular VSME structure (Core / Comprehensive / Add-ons)
guided reporting via contextual help text
deterministic unit handling based on VSME datapoint catalog
pragmatic reuse of company profile data for report onboarding

Export is always allowed.
Missing answers are shown calmly.
N/A is valid and counts as complete (not missing).
Omitted (sensitive) is valid and counts as complete.

Additional current product clarification:

company-profile prefill is a UX acceleration mechanism only
prefill must never become a second reporting authority
repeatable entity flows (Sites, Subsidiaries) must still resolve to the same answer-state and persistence model as normal datapoints
user intent must be preserved even when it means keeping a field empty after prefill was once available

2. VSME Module Strategy

Platform supports:

VSME Core
VSME Comprehensive
VSME Core + selected incremental add-ons (Datapoint Packs)

Add-ons (Datapoint Packs):

predefined bundles of VSME datapoints
selectable on top of Core
designed for specific reporting purposes (e.g. bank request, procurement, investor request)
remain within VSME logic (not full ESRS)

DB representation:

Pack catalog stored in:

report_pack

Pack-to-datapoint mapping stored in:

vsme_datapoint_pack

Datapoint catalog stored in:

vsme_datapoint

Questions reference datapoints via:

disclosure_question.vsme_datapoint_id

Selected pack codes stored on:

report.vsme_pack_codes

Scope expansion is computed deterministically from report configuration.

3. Scope Rules (VSME)

For VSME flow, formal materiality assessment is NOT required.

Question applicability may still be controlled by explicit activation /
conditional-child rules.

N/A and Omitted are answer states only.
They do not themselves change scope or activation.

A question/datapoint is considered in scope if:

report.framework = 'VSME'
included by report.vsme_mode
Application-specific section codes (for example BGEA, BENA, BSOA and BGOA)
are treated identically to standard B sections for Core scope evaluation.
OR included via selected datapoint packs (report.vsme_pack_codes)
user has topic permission (enforced via RLS)
activation rules evaluate to ACTIVE

Topic permissions are backed by company_member_topic_access and enforced via RLS policies.

Materiality flags (if any legacy structures exist) are ignored in VSME flow.

Progress is computed only from in-scope ACTIVE questions.
N/A counts as complete.
Omitted counts as complete.

N/A is an answer-state flag only.
It does not change scope.

Omitted is an answer-state flag only.
It does not change scope.

3.1 Applicability vs Answer State

These concepts must remain separate.

INACTIVE
→ not applicable due to logic
→ not a user decision

N/A
→ applicable, but not relevant or not available

Omitted
→ applicable, but intentionally not disclosed

INACTIVE is not an answer-state flag.

Additional clarification:

INACTIVE is a runtime applicability outcome.
It may coexist with preserved stored answer data in disclosure_answer,
but it has no effective completion meaning while the datapoint remains inactive.

4. Answer State Model

Each in-scope ACTIVE question/datapoint can be in one of these states:

Answered
→ valid value stored in the correct typed column
→ AND value_jsonb.na is not true
→ AND value_jsonb.omitted_sensitive is not true

N/A
→ explicitly marked via value_jsonb -> { "na": true }
→ existing typed value, if any, is preserved in DB and ignored for state resolution while na is true

Omitted (Sensitive)
→ explicitly marked via value_jsonb -> { "omitted_sensitive": true }
→ datapoint is applicable but intentionally not disclosed
→ existing typed value, if any, is preserved in DB and ignored for state resolution while omitted is true

Missing
→ no valid typed value and not marked N/A
→ and not marked Omitted

Operationally, Missing means:

no disclosure_answer row exists
OR a row exists but all typed value columns are empty/null
AND value_jsonb.na is not true
AND value_jsonb.omitted_sensitive is not true

State priority:

Omitted > N/A > Answered > Missing

This means:

if omitted_sensitive = true, the datapoint is Omitted even if a typed value exists
if na = true, the datapoint is N/A even if a typed value exists
Answered applies only when neither N/A nor Omitted is set

Progress formula:

Progress = (Answered + N/A + Omitted) / (In-scope ACTIVE questions)

N/A counts as completed.
Omitted counts as completed, even if no typed value is present.

Important rule:

Completed = Answered + N/A + Omitted
Missing = Total − Completed

Answered means any typed value exists:

value_text
value_numeric
value_integer
value_date
value_boolean

Including:

0
false

Additional clarification:

For answer-state evaluation, empty string must not count as an answered value.
Operationally, empty string is treated like no typed value unless higher-priority flags
(N/A or Omitted) are present.

4.1 Stored State vs Effective Runtime State

A datapoint may retain stored answer data in disclosure_answer even when it later becomes INACTIVE.

This means:

stored data may still exist for Answered / N/A / Omitted
stored data is preserved in DB
stored data is ignored for runtime completion semantics while the datapoint is INACTIVE

An INACTIVE datapoint therefore may retain stored answer data,
but has no effective answer state for current completion evaluation.

This preserves prior user input without destructive parent-driven mutations.

Additional clarification:

This same preservation principle also applies to user-owned cleared states in prefillable flows:
the absence of current visible value must not be confused with permission to repopulate the field automatically.

### 4.2 Per-question Answer State Policy

Question-level availability of N/A and Omitted is controlled through:

config_jsonb.answer_state_policy

Supported flags:

allow_na
allow_omit

Implicit/default policy:

allow_na = true
allow_omit = true

Only deviations from the default should be stored explicitly.
Policy resolution uses explicit-false semantics:

- missing answer_state_policy means both states are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

This policy controls which answer-state actions are available for a question.
It does not create additional answer states.

5. Question Metadata Model

Questions are defined in:

disclosure_question

Questions are owned by their application section through
disclosure_question.section_code.

The application may introduce additional navigation sections that are not
official EFRAG chapter names when this results in cleaner ownership of
rendering, navigation, completion and export.

Example:

BGEA
BENA
BSOA
BGOA

Each question contains:

question_text
guidance_text (optional)
example_answer (optional)
answer_type
vsme_datapoint_id
config_jsonb

guidance_text:

explains what data is requested
shown below question title
informational only

example_answer:

provides example input format
shown below input field prefixed with "Example:"
informational only

These fields:

do NOT affect scope
do NOT affect progress
do NOT affect validation
do NOT affect export readiness
are read-only from UI perspective

They exist purely for guided reporting UX.

6. UNIT MODEL (CRITICAL)

Units are defined at the datapoint level.

Canonical source of truth:

vsme_datapoint.unit

This defines the correct unit for each VSME datapoint.

Examples:

Assets → EUR
TotalWaterConsumption → m3
EnergyConsumption → MWh

Unit may be null for datapoints where no display unit is needed.
UI must never invent a unit.

7. UNIT RESOLUTION CONTRACT (RPC)

RPC get_vsme_questions_for_report_v2 resolves unit using:

coalesce(disclosure_answer.unit, vsme_datapoint.unit, disclosure_question.unit)

Priority order:

disclosure_answer.unit
vsme_datapoint.unit
disclosure_question.unit

UI MUST rely on RPC-returned unit.
UI must never infer units independently.

8. TEMPLATE CURRENCY MODEL

Template currency datapoint:

vsme_datapoint_id = template_currency

Stored as:

disclosure_answer.value_text

Example:

EUR
USD
CZK

This defines the reporting currency for the report.

Template currency itself has no unit.

Other monetary datapoints have unit defined in:

vsme_datapoint.unit

Stored numeric values remain unit-agnostic.

Template currency is a report-level value.
It does not override vsme_datapoint.unit.

9. Determinism Principle

All scope, progress, and unit calculations must be deterministic:

based only on DB state
no implicit client-side filtering
no hidden heuristics

Scope authority:

report.framework
report.vsme_mode
report.vsme_pack_codes
report.vsme_taxonomy_version
vsme_datapoint_pack
vsme_datapoint
RLS permissions
activation rules resolved in current system flow as:
render activation in UI metadata evaluation
completion activation in RPC / DB logic

RPC functions are the single source of truth for:

in-scope question list
progress calculation
unit resolution

UI may update optimistically but must reconcile with RPC state.

Additional clarification:

Helper write flows such as prefill or repeatable-save RPCs are deterministic support actions.
They must never become alternative authorities for scope, completion, or answer-state classification.

9.1 Activation Evaluation Model

Activation evaluation is currently split by usage.

Render / UI activation:

UI evaluates ACTIVE / INACTIVE using:
parent answers
interaction rules
client metadata flow
get_vsme_questions_for_report_v2 does not currently expose an explicit is_active flag

Completion activation:

get_vsme_ctas_for_report_v2 is the authority for completion-layer activation filtering

This is a transitional architecture.
Render activation authority and completion activation authority are not yet unified in one layer.

Additional target clarification:

The long-term target remains:
DB/RPC = single activation authority

This means:

render activation
completion activation
export activation

should eventually resolve from explicit server-side activation state,
with UI reduced to projection rather than evaluation.

10. RPC Contract Versioning

Preferred RPC:

get_vsme_questions_for_report_v2

Includes:

guidance_text
example_answer
resolved unit
datapoint_kind

Completion authority:

get_vsme_ctas_for_report_v2

Provides explicit completion semantics:

total
completed
answered_count
na_count
omitted_count
missing_count
progress_ratio
last_updated_at

Where:

completed = answered_count + na_count + omitted_count

Utility RPC:

prefill_company_profile_into_open_reports

Used for deterministic prefill of missing B1 answers from company profile.

Additional helper RPC note:

Helper write RPCs may also carry answer provenance / ownership metadata
where applicable.
This includes repeatable save flows that write value_jsonb.source.

10.1 CTA v2 Adoption

For the following UI layers, CTA v2 is the authoritative completion source:

Report status
Sections panel
Sticky header

UI may still show temporary optimistic projection before reconciliation,
but displayed counters for these layers must reconcile to CTA v2 semantics.

This should not be read as a blanket statement about the entire codebase.
It applies to the completion layers confirmed above.

11. Taxonomy Versioning (VSME)

Platform aligned with VSME XBRL taxonomy 1.2.0.

Stored on:

report.vsme_taxonomy_version

Ensures:

auditability
deterministic exports
forward compatibility.

12. Tech Stack

Frontend:

Next.js (App Router)
React 19
TypeScript
Tailwind CSS

Backend:

Supabase
Postgres
Supabase Auth
Row Level Security
RPC functions

Architecture principles:

RPC-driven
Deterministic
No client-side scope logic
No client-side completion logic

12.1 Current Architecture Exception

The current system temporarily evaluates render activation in UI because get_vsme_questions_for_report_v2 does not expose explicit activation state.

This exception applies to render-layer ACTIVE / INACTIVE evaluation only.

It does not change the core direction that scope and completion logic should remain RPC-authoritative.

12.2 Current UX / Interaction Exception

Repeatable entity sections (such as Sites and Subsidiaries) may carry richer local UI interaction logic
than simple single-field questions.

Examples include:

repeatable add/remove row flows
row-local save orchestration
prefill hinting
soft row-level validation / helper messaging
row-local clear behavior

This does not change the architectural rule that:

scope remains RPC-authoritative
completion remains RPC-authoritative
answer-state remains disclosure_answer-based
ownership / provenance remains metadata-driven rather than UI-derived

13. Core Database Model (STABLE)

Core tables:

company
company_member
company_member_topic_access
topic
report
disclosure_question
disclosure_answer
report_pack
vsme_datapoint
vsme_datapoint_pack

Strict separation:

Company profile ≠ report answers.

Report-facing values always live in disclosure_answer.

Additional current structures used in repeatable flows:

report_repeatable_instance
disclosure_answer.repeatable_instance_id

Additional lookup structures:

lookup_source
lookup_version
lookup_option
lookup_option_translation

Lookup datasets provide reusable, versioned selection catalogs
for large controlled-value lists (e.g. Country, NACE, Waste Type,
Pollutant).

Lookup values are persisted as option_code while UI displays
translated labels.

These extend persistence shape for repeatable entities,
but do not create a second answer-state model.

14. Role Model

Owner / Admin → full access
Editor → edit allowed topics
Viewer → read-only

Permissions enforced via RLS.

15. Guardrails

DB schema is stable.

Never:

implement unit logic in UI
derive unit from question_text
bypass RPC
duplicate unit logic client-side
treat company profile as live report data
implement scope logic client-side
implement completion logic client-side

Always:

use RPC-returned unit
treat vsme_datapoint.unit as canonical
treat disclosure_answer as the report snapshot
treat RPC completion output as authoritative

Current exception:

render activation is currently evaluated in UI because explicit activation state is not yet provided by get_vsme_questions_for_report_v2

No new client-side scope or completion logic should be introduced beyond this current exception.

Additional guardrail:

Prefill ownership and provenance must not be inferred ad hoc in UI.
Where source metadata exists, write flows must preserve and update it deterministically.

16. Sections Panel – Scope-Derived Structure

Sections panel uses CTA dataset as the authoritative source.

RPC:

get_vsme_ctas_for_report_v2

Frontend must use:

cta.sections[].total
cta.sections[].completed
cta.sections[].answered_count
cta.sections[].na_count
cta.sections[].omitted_count
cta.sections[].progress_ratio

UI must NOT recompute section totals client-side.

This guarantees:

consistent progress
correct exclusion of technical datapoints
deterministic completion counts.

Section display names are a presentation concern.

Internal application section codes may be replaced by user-friendly labels
during rendering while preserving the original section_code for routing,
completion, navigation and persistence.

17. Render Dataset vs Completion Dataset (CRITICAL)

Two different datasets exist.

Render dataset

RPC:

get_vsme_questions_for_report_v2

Used for:

rendering questions
composite cards
conditional logic
grouping
prefill
AI assist

Dataset may include:

fact datapoints
selected xbrl_technical datapoints
INACTIVE datapoints

Technical datapoints may exist in DB and RPC output.

They are never rendered as standalone questions.

Completion dataset

RPC:

get_vsme_ctas_for_report_v2

Used for:

section totals
report progress
sticky navigation
report overview

Completion dataset excludes:

datapoint_kind = 'xbrl_technical'

These datapoints:

may exist in render dataset
never count toward completion.

Completion dataset also excludes INACTIVE questions.

Only ACTIVE fact datapoints count toward completion semantics.

Omitted fact datapoints count toward completion in the same way as Answered and N/A.

Completion dataset is the only valid source for:

totals
progress
missing counts

Render dataset must not be used to derive completion.

Additional clarification:

Presence in render dataset must not be used as a proxy for:

visibility
completion inclusion
current activation state
export inclusion

These must remain governed by the relevant authoritative layer.

18. B3 Scope 3 and Derived GHG Handling

Scope 3 is supported as an optional B3 disclosure.

Source datapoint:

GrossScope3GreenhouseGasEmissions

Current implicit Answer State Policy:

allow_na = true
allow_omit = true

Scope 3 participates in normal B3 completion semantics according to its effective answer state.

B3 persisted derived GHG values are recomputed server-side through:

recompute_b3_derived_values(p_report_id uuid)

The RPC is the persistence authority for:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased

Scope 1 + Scope 2 + Scope 3 totals are calculated as:

Location-based:

Scope 1
+ Scope 2 location-based
+ Scope 3

Market-based:

Scope 1
+ Scope 2 market-based
+ Scope 3

B3 additive totals use strict, non-partial computation.

All required source inputs must be valid numeric values.

Missing, N/A, or Omitted required source inputs block computation.

Numeric zero is a valid source value and must participate normally in additive calculation.

The UI may calculate live helper previews, but must not persist B3 derived totals or intensity directly.

Target/current product architecture:

Scope 3 and Scope 3-dependent totals participate in normal B3 completion
semantics and must not be intentionally excluded from CTA completion.


19. Question Grouping Model

Questions remain atomic datapoint prompts stored in:

disclosure_question

UI layout and interaction structure are defined through grouping metadata.

Tables:

question_group
question_group_item

Purpose:

visual grouping of questions
paired question layouts
parent → child dependencies
structural rows used for XBRL tables
question_group

Defines logical UI blocks.

Fields:

id
framework
taxonomy_version
section_code
code
title
description
group_kind
sort_order
is_active
config_jsonb

Supported group kinds:

block
pair

Meaning:

block → vertical group
pair → two-column layout

Example:

Base year | Target year

question_group_item

Defines group membership.

Fields:

group_id
question_id
sort_order
role
config_jsonb

Supported roles:

primary
secondary
parent
child
entry
technical

Meaning:

primary → main question
secondary → paired question
parent → controlling question
child → dependent question
entry → normal group item
technical → hidden structural row

Technical questions

Some XBRL datapoints represent:

tables
axes
structural rows

Examples:

BreakdownOfEnergyConsumptionAxis
BreakdownOfEnergyConsumptionTable

These use:

role = technical

Technical rows:

exist in DB
may be returned by RPC
are never rendered as question cards
never count toward completion totals
cannot be marked as Omitted

Parent → child behaviour

Parent questions may control child visibility.
Conditional-child eligibility is based on the parent's EFFECTIVE factual answer.

A child is ACTIVE only when the parent's effective factual answer matches
the rule's show_when_parent_value.

Parent Missing, N/A or Omitted states do not activate the child,
even if a matching raw typed value is preserved underneath the answer-state flag.

Inactive children are excluded from completion scope.
They must not be automatically marked N/A or Omitted.

Example:

Has the undertaking set a GHG reduction target?

Children:

Base year
Target year

If parent = false:

children are hidden.

Hidden children:

remain in DB
are excluded from UI
are considered INACTIVE
do not count toward visible question counts
do not count toward completion
may still retain stored answer data from a previous ACTIVE state
their stored state is ignored while INACTIVE

There is no automatic propagation of Omitted from parent to child or from child to parent.
There is no automatic propagation of N/A from parent to child or from child to parent.
A child can be Omitted only if it is ACTIVE.

Parent changes must NOT:

create child answers
delete child answers
mutate child answer states

If the parent later becomes true again:

child becomes ACTIVE again
previously stored child values remain available

Additional clarification:

Repeatable entity flows such as Subsidiaries may be rendered through separate standalone/render splitting logic
rather than direct question_group binding.
This is a UI structuring choice only.
It does not change answer-state or completion authority.

20. Multi-Member Datapoint Pattern (Composite Cards)

Some VSME datapoints use XBRL member structures.

Example: Energy consumption

EnergyConsumptionFromElectricity
EnergyConsumptionFromElectricity_RenewableEnergyMember
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Rendering model:

composite UI card
main datapoint = fact datapoint
member datapoints = technical entries

Completion counting rule:

Only the fact datapoint counts toward completion.

Technical member datapoints:

may be stored
may be returned by RPC
are excluded from completion totals
cannot be marked as Omitted

If Omitted is supported in a composite card, it applies only to the fact datapoint, not to technical members.

20.1 B4 Pollutant Projection Pattern

B4 pollutant disclosure uses a repeatable table-style UX flow with projection-based completion semantics.

The underlying persistence model remains datapoint-based:

- TypeOfPollutant
- AmountOfEmissionToAir
- AmountOfEmissionToWater
- AmountOfEmissionToSoil

However, completion semantics inside:

get_vsme_ctas_for_report_v2

are intentionally projection-based rather than raw datapoint-count based.

Current B4 completion behavior includes:

- ACTIVE medium projection
- COMPLETE repeatable-row semantics
- synthetic empty-table Missing projection
- medium-level aggregation semantics
- exclusion of TypeOfPollutant from completion totals

Important clarification:

Air / Water / Soil become completion-active only when at least one COMPLETE repeatable row exists for the corresponding medium.

A COMPLETE row requires:

- TypeOfPollutant answered
- corresponding medium datapoint answered
- same repeatable_instance_id

Partial draft rows:

- do not count as Missing
- do not activate completion scope
- may disappear after refresh if not persisted

Additional clarification:

Multiple rows for the same medium do not multiply completion totals.

Completion semantics track disclosure coverage per medium, not raw row count.

Additional clarification:

Public metadata datapoints:

- PubliclyAvailableDisclosure
- URLOrLinkToThePubliclyAvailableDisclosure

remain independent generic completion-bearing datapoints outside the pollutant projection logic.

### 20.2 B7 Repeatable Raw / Derived Completion Pattern

B7 Waste and Relevant Materials use repeatable raw input datapoints
for persistence while completion is evaluated through derived
VSME-facing totals.

Raw repeatable inputs are persistence facts and are excluded from CTA completion.

Mass and Volume are separate datapoint branches.
Branch usage is inferred from persisted numeric branch values;
there is no separately persisted measurement_mode field.

CTA v2 applies B7-specific branch eligibility so that an unused sibling
Mass/Volume branch does not incorrectly remain Missing once only one
measurement branch is used.

Numeric zero is a valid value.

Detailed persistence, unit-routing and product-specific applicability rules
are defined in their respective contracts.

### 20.3 B8 Workforce Product Semantics

B8 applies question-specific answer-state policies.

Contract Type and Gender:

- allow_na = false
- allow_omit = true

Country:

- allow_na = true
- Country breakdown is reported only when employees are present in more than one country
- N/A and Omit apply to the entire Country table (one table-level answer state), never to individual countries
- a single-country workforce may mark the disclosure N/A
- N/A is an explicit table-level answer state chosen by the user; it is not inferred automatically from the rows currently entered

Turnover:

- required when the undertaking has at least 50 employees according to the B1 employee-count method
- below that threshold, N/A is allowed
- turnover is derived from beginning employees, end employees and employees who left
- numeric zero is a valid answered value

21. disclosure_answer JSONB metadata conventions

value_jsonb is NOT NULL.

Empty metadata:

{}

Keys used:

na
omitted_sensitive
source

Example:

source = "company_profile"

Metadata must always be merged, not overwritten.

Additional rules:

na AND omitted_sensitive must never both be true
when omitted_sensitive = true, existing typed values are preserved
when omitted_sensitive is removed, the preserved typed value remains available

when na = true, existing typed values are preserved
when na is removed, the preserved typed value remains available

Current enforcement status:

na AND omitted_sensitive mutual exclusivity is currently treated as an application-level rule
DB-level enforcement is not guaranteed unless explicitly defined elsewhere in schema / trigger logic

Additional provenance clarification:

source is informational ownership / provenance metadata only.

Recognized current values include:

company_profile
user
system

Additional clarification:

Lookup-backed fields persist canonical lookup codes in typed answer
columns while human-readable labels are resolved through lookup
metadata.

The stored answer value remains the authoritative persistence value.
Translated labels are presentation-only.

source does not affect:

scope
completion semantics
activation semantics
answer-state priority

Answer-state priority remains:

Omitted > N/A > Answered > Missing

regardless of source value.

Legacy compatibility clarification:

Rows without source metadata must be interpreted conservatively:

no source + no typed value
→ may be treated as prefill-eligible

no source + typed value present
→ must be treated as user-entered / protected from prefill overwrite

22. Company Profile vs Report Snapshot Model

Company profile:

editable master data

Report answers:

immutable snapshot for that report

Rules:

company profile never rewrites submitted reports
open reports may receive deterministic prefills
users may override prefills

Prefill execution is intentionally conservative.

If report-specific answer data already exists,
report state always takes precedence over company profile values.

Prefill mechanisms are allowed to populate only fields that are
effectively empty according to the relevant prefill contract.

A report may also contain derived or system-generated values in disclosure_answer where explicitly defined by product logic.

Example:

ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation
→ auto-generated summary datapoint for omitted disclosures

Additional clarification:

Prefill ownership is now effectively evaluated per field, not per repeatable instance.
A repeatable row may therefore contain a mix of:

prefill-owned fields
user-owned fields
non-prefillable fields

This is valid and does not introduce a second persistence model.

22.1 Derived Datapoints

Derived datapoint behavior is currently not standardized globally.

Handling of:

missing inputs
N/A inputs
omitted inputs

is currently defined per datapoint.

No global rule should be assumed.

Derived datapoints must not be considered audit-stable unless explicitly defined per datapoint.

Recommended current default:

NA may propagate only where all required inputs are NA.
Omitted does not globally propagate.
If Omitted blocks computation and no explicit datapoint-specific rule exists,
derived datapoint should default to Missing.

22.2 Export Behavior for INACTIVE Datapoints

Export behavior for INACTIVE datapoints is not yet explicitly defined in the current contract.

Current confirmed behavior covers:

UI rendering
completion calculation

Export treatment must be defined separately.

Current directional note:

empty repeatable rows should not be exported
but broader export treatment for inactive datapoints remains an explicit open contract area

23. VSC AI

Coding is done via VSC AI.

Prompt structure:

STEP 1 (context):

Read docs/AI_CONTEXT.md and respect it.

STEP 2 (task):

We are modifying:
<exact file path>

Constraints:

DB schema stable
RLS enforced
Use existing RPC contracts
No client-side scope logic
No client-side unit logic
No client-side completion logic
Do not recompute progress in UI
Preserve existing behavior outside the requested change
Prefer minimal patch over refactor

Goal:
<single precise goal>

Return:

minimal diff-like patch
side effects
verification steps

Scope must never be implemented client-side.
Completion must never be implemented client-side.

Additional current AI note:

For repeatable entity features, AI patches must preserve:

source metadata
clear-vs-delete behavior
per-field prefill ownership
existing repeatable_instance persistence shape

24. Docs Update Workflow

Docs maintenance process:

Paste the full relevant doc into GPT.

GPT:

- reads the full file
- compares it against the current live implementation
- identifies obsolete, missing or contradictory rules
- proposes small, precise documentation patches
- avoids unrelated rewrites
- verifies the resulting document for internal consistency

After verification, update the file in /docs.

VSC AI reads /docs as source of truth.

25. System Data Flow (Mental Model)

This section describes the high-level data flow of the reporting system.

It exists to provide a quick mental model for developers and AI agents.

The system is datapoint-driven and RPC-authoritative.

vsme_datapoint (canonical datapoint catalog)
↓
disclosure_question (question catalog metadata)
↓
get_vsme_questions_for_report_v2
↓
UI rendering (VsmeSectionClient / composite cards)
↓
user input
↓
disclosure_answer (report snapshot answers)
↓
get_vsme_ctas_for_report_v2
↓
Sections panel / Report status card
↓
Export layer (future XBRL export)

Important architectural rule:

The UI is a projection layer.

The database and RPC layer are the source of truth for:

scope
progress
unit resolution
question ordering
section visibility
completion-layer activation state
completion state

UI must never recompute these rules.

Current implementation note:

render activation is currently evaluated in UI
completion activation is currently evaluated in CTA v2 RPC

Additional interaction note:

Some helper write flows now include provenance / ownership semantics:

company profile prefill
repeatable entity save flows
manual clear behavior for prefillable fields

These remain write-flow mechanics only.
They do not alter the source-of-truth principle.

26. RPC Responsibility Map

The system uses a small set of authoritative RPC functions.

Each RPC has a clearly defined responsibility.

RPC | Responsibility
get_vsme_questions_for_report_v2 | Returns the authoritative render dataset: in-scope questions, answers, units, metadata
get_vsme_ctas_for_report_v2 | Returns the authoritative completion dataset: section totals, report progress
prefill_company_profile_into_open_reports | Deterministic initial population of missing answers from company profile
recompute_b3_derived_values | Authoritative server-side computation and persistence of B3 derived GHG totals and intensity values

Important separation:

Render dataset and completion dataset are not identical.

Render dataset may include:

fact datapoints
selected xbrl_technical datapoints
INACTIVE datapoints

Completion dataset excludes:

datapoint_kind = 'xbrl_technical'
inactive questions

RPC layer is responsible for enforcing this separation.

UI must never implement these filtering rules independently for completion.

Additional current helper responsibility note:

save_repeatable_site_answer and similar write helpers are persistence helpers only.
They are not scope, progress, or activation authorities.
They must preserve metadata and ownership semantics defined by the answer / prefill contracts.