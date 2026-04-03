ARCHITECTURE – VSME Reporting SaaS

Architecture version: v0.5
Last structural update: Render/completion dataset separation + CTA v2 completion semantics + Omitted state + activation split

1. Goal of the architecture

Build a guided ESG reporting tool for SMEs (VSME) with:

stable answering loop (load → render → save → progress)
deterministic scope & progress calculation (DB-driven)
role/topic-based access enforced by Supabase RLS
export always available + readiness summary (non-blocking)
guided UX via question metadata (guidance_text, example_answer)
pragmatic reuse of company profile data for report onboarding
support for grouped questionnaire UX and composite datapoint cards

Key idea:

DB/RPC are the source of truth.
UI is a projection.

Important refinement:

The platform now distinguishes between:

render dataset
completion / progress dataset

These are related but not identical.

Additional refinement:

The platform now also distinguishes between:

stored answer state
effective runtime state

A datapoint may retain stored answer data in disclosure_answer
while being excluded from current completion semantics because it is INACTIVE.

2. High-level flow (user journey)
Sign in (Supabase Auth)
Company selection / creation
Report creation (reporting_year)
Initial scope selection (core / core_plus / comprehensive)
Report Settings (scope adjustments + optional add-ons)
Answering sections (questions + answers)
Export (always allowed, show readiness summary)

Company profile editing exists on a separate profile/company page and may prefill overlapping missing report answers for open VSME reports.

3. Core concepts
3.1 Report

A report is a snapshot for a company + year:

report.company_id
report.reporting_year
report.status
report.framework (default VSME)
report.vsme_mode (core | core_plus | comprehensive)
report.vsme_pack_codes (text[] of selected add-on packs)
report.vsme_taxonomy_version

Uniqueness in DB:

One report per (company_id, reporting_year)
This uniqueness currently applies across all frameworks
(DB does not differentiate by framework in unique constraint)

Implication:

Running multiple frameworks in the same year would require schema adjustment.
For VSME-only flow this is correct and stable.

A report is a historical snapshot.
It must not behave like a live view directly bound to company master data.

3.2 VSME Scope (no materiality)

VSME flow does not use formal materiality assessment.

Scope is computed deterministically from:

framework filter (report.framework = 'VSME')
report.vsme_mode
pack membership (report.vsme_pack_codes + vsme_datapoint_pack)
question metadata (disclosure_question.section_code, vsme_datapoint_id)
user topic permissions (RLS)

Mode semantics:

core
→ questions where section_code LIKE B%

core_plus
→ core + datapoints included by selected packs

comprehensive
→ core + questions where section_code LIKE C%

Important UI rule:

UI must never infer scope from static metadata alone.

Render scope comes from RPC dataset returned by:

get_vsme_questions_for_report_v2(report_id)

Completion / progress scope comes from:

get_vsme_ctas_for_report_v2(report_id)

Scope can be adjusted from the Report Settings page.

N/A is not a scope control.
It is only an answer-state marker.

Omitted is not a scope control.
It is only an answer-state marker.

INACTIVE is not a user answer-state marker.
It is logical non-applicability in current runtime flow.

3.3 Add-on packs (deterministic expansion)

Pack catalog:

report_pack

defines valid pack codes.

Mapping:

vsme_datapoint_pack

maps datapoint → pack.

Question link:

disclosure_question.vsme_datapoint_id

Important contract:

report.vsme_pack_codes must contain only valid pack codes
scope expansion must derive from DB joins
UI must never hardcode pack logic
3.4 Role & permissions (topic-level)

Roles:

owner/admin
editor
viewer

Permissions enforced via:

Row Level Security (RLS)

Permission table:

company_member_topic_access

Rules:

owner/admin: full access
editor: allowed topics editable
viewer: read-only

UI hiding alone is insufficient.
DB must enforce access.

3.5 disclosure_question is shared

Single table used for both ESRS and VSME.

Separation through:

disclosure_question.framework

UX metadata stored here:

guidance_text
example_answer
config_jsonb

These are informational only and never stored in disclosure_answer.

3.6 Company profile vs report answers

company table stores reusable master data:

legal name
address
city
postal_code
country_code
identification_number
vat_number

disclosure_answer stores report-specific answers.

Rule:

Company profile data must never be used directly as report answers.

To reduce duplicate entry, overlapping company fields may be prefilled into open reports through explicit RPC action.

3.7 Answer-state model vs activation model

The architecture distinguishes between:

answer-state model
activation model

Answer-state model for ACTIVE datapoints:

Answered
N/A
Omitted
Missing

State priority:

Omitted > N/A > Answered > Missing

Activation model:

ACTIVE
INACTIVE

Important rule:

INACTIVE is not an answer state.

A datapoint may therefore:

retain stored answer data in disclosure_answer
but have no effective answer-state semantics for current completion while INACTIVE

This distinction is critical for parent/child behavior and CTA v2 completion logic.

4. Render dataset vs completion dataset

This distinction is critical.

4.1 Render dataset

Render dataset is used for:

section question rendering
composite cards
grouped questionnaire UI
conditional child visibility
prefill display
answer editing

Primary RPC:

get_vsme_questions_for_report_v2(report_id)

This dataset may include:

fact datapoints
selected xbrl_technical datapoints needed for UI composition
datapoints that later resolve as INACTIVE in current UI flow

Therefore:

Render dataset is not identical to completion dataset.

Current implementation note:

get_vsme_questions_for_report_v2 does not currently expose explicit is_active.
Render-time ACTIVE / INACTIVE evaluation is currently performed in UI from authoritative metadata and current answers.

This is a documented transitional architecture state.

4.2 Completion dataset

Completion dataset is used for:

section totals
report status totals
sticky header / section navigation progress
completion percentage
missing logic

Primary RPC:

get_vsme_ctas_for_report_v2(report_id)

Completion dataset explicitly returns:

total
completed
answered_count
na_count
omitted_count
missing_count
progress_ratio
last_updated_at

This dataset excludes rows that should not count toward completion, even if they exist in render dataset.

Examples:

xbrl_technical datapoints
temporarily excluded Scope 3 dependent datapoints before branch activation is implemented
INACTIVE datapoints

Important rule:

Frontend must not recompute completion totals from raw question rows if CTA totals are already available.

CTA dataset is authoritative for displayed section totals and progress.

Additional clarification:

Completion logic evaluates only ACTIVE fact datapoints.

A stored answer row on an INACTIVE datapoint:

remains part of disclosure_answer snapshot storage
but is excluded from current completion semantics
5. Questionnaire Interaction Layer

To support richer questionnaire UX without modifying the core question model, a separate metadata layer exists.

Tables:

question_group
question_group_item
question_interaction_rule

Purpose:

group questions for UI rendering
support conditional question behaviour
keep UX metadata separate from reporting logic

Important rule:

This layer never affects scope or progress.

Scope always derives from RPC.

Current clarification:

This metadata layer currently participates in render-time activation evaluation in UI.
That does not make it scope authority.
It remains UX metadata used to interpret render visibility.

5.1 Question grouping

Question groups define logical UI blocks inside a section.

Example (B1):

Company identity
Company size
Reporting basis
Report continuity
Sites
Subsidiaries

Group definitions stored in:

question_group

Group membership stored in:

question_group_item

Fields:

group_code
question_code
sort_order
role

role may be:

primary
secondary
parent
child
entry
technical

Technical rows are structural / helper rows in grouped UI logic.
They are not standalone user-facing question cards.

5.2 Group rendering types

Two group types exist:

block
pair

block:

vertical question list

Example:

Company identity
→ Legal name
→ Country
→ Address

pair:

two-column layout

Example:

Base year | Target year

Layout implementation typically uses:

grid grid-cols-1 md:grid-cols-2

If fewer than two visible questions exist, UI falls back to block rendering.

5.3 Conditional interaction rules

Conditional logic is defined via:

question_interaction_rule

Rule types currently used:

conditional_child
conditional_group
pair

Example:

UndertakingsLegalForm
→ controls visibility of
OtherUndertakingsLegalForm

Previous report reuse question
→ controls follow-up explanation fields.

Conditional logic is evaluated client-side, but rule definitions live in DB metadata.

This separation allows flexible UX without altering core scope logic.

Current authoritative split:

render activation currently evaluated in UI from metadata + current answers
completion activation currently evaluated in CTA v2 RPC / DB logic

This split must be treated as explicit current architecture, not as a general permission for broader client-side scope or completion logic.

5.4 Conditional child behaviour

When a child question becomes inactive:

typed values are cleared
disclosure_answer.value_jsonb.na = true

When child becomes active again:

na flag removed
user can answer again

This ensures:

no hidden invalid answers
deterministic export behaviour
consistent progress calculation

Updated architecture direction:

The preferred non-destructive model is now:

When a child becomes INACTIVE:

stored child rows may remain preserved
parent change must not create child answers
parent change must not delete child answers
parent change must not mutate child answer states
stored child values may remain in DB
stored child state is ignored while inactive for completion

When a child becomes ACTIVE again:

previously stored child values remain available
previously stored child metadata remains available

This preferred model supersedes destructive pilot behavior for new work and aligns with CTA v2 completion semantics.

6. Section render model

Sections may contain both grouped and standalone questions.

The UI constructs an internal section render model.

Example shape:

sectionRenderModel

grouped_blocks
standalone_questions
consumed_question_ids
total_visible

Purpose:

avoid duplicate rendering
support mixed layouts
support composite cards
compute visible UI question count

Visible UI question count excludes:

hidden children
structural duplicates already consumed by composite/group rendering

Visible UI count is not automatically equal to completion denominator.

Additional clarification:

A datapoint may be present in render dataset and absent from visible UI count because:

it is technical / structural
it is consumed by grouped/composite rendering
it is currently INACTIVE by activation logic

This is expected and does not imply a scope bug.

7. Composite / multi-member datapoint pattern

Some VSME datapoints use a composite rendering pattern.

Example: Energy card

Main fact datapoints:

EnergyConsumptionFromElectricity
EnergyConsumptionFromFuels
EnergyConsumptionFromSelfGeneratedElectricity
TotalEnergyConsumption

Technical member datapoints used by UI:

EnergyConsumptionFromElectricity_RenewableEnergyMember
EnergyConsumptionFromElectricity_NonRenewableEnergyMember
EnergyConsumptionFromFuels_RenewableEnergyMember
EnergyConsumptionFromFuels_NonRenewableEnergyMember
EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember
EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember

Architecture rule:

technical member datapoints may be present in render dataset
technical member datapoints may participate in card logic
technical member datapoints do not count toward completion

This pattern is intentionally different from simple standalone question rendering.

Additional clarification:

If Omitted or N/A behavior is supported in composite cards, it applies only to eligible fact datapoints.
Technical member datapoints do not become completion-bearing just because they participate in composite UI logic.

8. Answering Loop (core loop)
8.1 Deterministic UI data contract

For a given report the UI needs:

ordered question list
existing answers
question config
guidance / example metadata
datapoint kind
stable identifiers for save/upsert

Source of truth for render dataset:

get_vsme_questions_for_report_v2(report_id)

UI must never recompute scope.

8.2 Loading strategy

Preferred approach:

Server Component:

loads report header
performs authorization checks

Client Component:

loads render dataset via RPC
loads completion / progress via RPC

RPC used:

get_vsme_questions_for_report_v2
get_vsme_ctas_for_report_v2

Avoid client-side joins.

8.3 Save strategy

Saving answers must be idempotent.

Upsert key:

(report_id, question_id)

Value stored in typed column depending on answer_type:

value_text
value_numeric
value_integer
value_date
value_boolean

Boolean questions may be rendered as dropdown (Yes / No) depending on UI implementation.

N/A representation:

value_jsonb → { "na": true }

Omitted representation:

value_jsonb → { "omitted_sensitive": true }

Rules:

if na=true → question state is N/A
if omitted_sensitive=true → question state is Omitted
if na=true → typed values do not count as Answered
if omitted_sensitive=true → typed values do not count as Answered
hidden / inactive follow-up questions may keep historical values, but inactive state excludes them from completion
JSON metadata must always be merged
setting na must clear omitted_sensitive
setting omitted_sensitive must clear na

After save:

optimistic UI update
refresh progress via RPC as needed
8.4 Answer-state semantics

Answered:

any typed value exists in the appropriate value column
includes 0
includes false

N/A:

value_jsonb.na = true

Omitted:

value_jsonb.omitted_sensitive = true

Completed:

Answered + N/A + Omitted

Missing:

no typed value
and na != true
and omitted_sensitive != true

Formula:

Completed = Answered + N/A + Omitted
Missing = Total − Completed

This logic must be applied consistently in progress / CTA layer.

Additional clarification:

If a datapoint is INACTIVE, it is excluded from completion scope rather than being classified as Missing.

8.5 Data integrity safeguards

Database triggers enforce consistency.

Triggers:

enforce_answer_framework_match()

Ensures question.framework matches report.framework.

set_updated_at()

Maintains consistent timestamps.

RLS policies prevent cross-company access.

These safeguards must never be bypassed.

9. Cross-section derived datapoints

Some datapoints are derived from datapoints in other sections.

Important example:

B3 GHG intensity depends on B3 emissions data and B1 turnover.

This is a cross-section dependency.

Design principles:

derived datapoints remain stored in disclosure_answer
derived datapoints are still business datapoints, not technical rows
UI may show them as composite-card outputs
recomputation must be deterministic

Examples already used in B3 flow:

Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased

Future Scope 3 branch extends this further to 1+2+3 totals and intensities.

Additional clarification:

Behavior for derived datapoints under source-input states such as Missing, N/A, or Omitted is not yet globally standardized.

Current architecture rule:

handle derived datapoints per datapoint / per flow
do not assume a universal rule unless explicitly defined

If a derived datapoint itself is marked Omitted, Omitted takes precedence for visible answer-state semantics even if a typed value remains stored.

10. Conditional activation logic

The architecture distinguishes between:

render presence
completion counting
optional branch activation

These are not the same thing.

The platform uses product-level activation concepts such as:

always_active
if_applicable
if_parent_yes
manual_optional

These rules are currently applied cautiously.

Important current principle:

Do not apply aggressive activation filtering directly to render RPC if it breaks composite cards or grouped UI.

Activation logic should first affect completion/progress dataset, not necessarily render dataset.

Additional clarification:

Current implementation split is:

render activation → UI metadata evaluation
completion activation → CTA v2 RPC / DB logic

This is transitional architecture and should be documented as such.

10.1 Scope 3 handling in B3

Scope 3 is treated as an optional branch.

Product rule:

if Scope 3 branch is not activated, Scope 3 dependent rows do not count toward completion
if Scope 3 branch is activated in the future, they will increase total questions and completion denominator

Temporary current behavior in CTA counted scope:

The following datapoints are excluded from completion until Scope 3 branch activation is implemented:

GrossScope3GreenhouseGasEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

This is temporary and must be documented when changed.

11. Sections Panel

Sections panel displayed counts must derive from:

get_vsme_ctas_for_report_v2

Not from ad hoc client-side recomputation over raw questions.

Rules:

Show section only if total > 0.

Chapters grouped by section_code.

Completion metric:

Completed / total

Fields used:

sections[].total
sections[].completed
sections[].answered_count
sections[].na_count
sections[].omitted_count
sections[].missing_count
sections[].progress_ratio

Chapters with 0 questions are not shown.

Important:

Displayed section totals may differ from raw render dataset row counts.

This is expected and correct.

12. Section navigation

Prev/Next navigation and sticky progress indicators should use the same completion-aware section dataset as sections panel.

Rules:

Previous → nearest earlier chapter with questions
Next → nearest later chapter with questions

Zero-question chapters excluded.

Progress indicators should not be recomputed from raw technical rows.

Additional clarification:

Current confirmed CTA-driven completion layers are:

Report status
Sections panel
Sticky header

These must remain aligned to CTA v2 semantics.

13. Company profile prefill flow

Company profile editing occurs on:

/[locale]/profile

After update the app may call:

prefill_company_profile_into_open_reports(company_id)

Purpose:

copy overlapping company data into open VSME reports.

Rules:

prefill only if answer is missing
never overwrite existing answers
skip answers where value_jsonb.na = true
skip answers where value_jsonb.omitted_sensitive = true
mark provenance in metadata:

value_jsonb.source = "company_profile"

UI may show:

Prefilled from company profile

This RPC is a helper action only.

14. Progress calculation

Progress must be deterministic.

Metrics:

total_in_scope_questions
completed_count
missing_count
completion_pct

Definitions:

Completed
→ Answered + N/A + Omitted

Missing
→ in-scope ACTIVE AND not completed

Source of truth:

get_vsme_ctas_for_report_v2

Render dataset must not be treated as completion dataset by default.

Additional clarification:

INACTIVE datapoints are excluded from total_in_scope_questions.

A stored answer row on an INACTIVE datapoint does not make it completion-bearing while inactive.

15. Export philosophy

Export is always allowed.

Before export show:

completion %
answered / completed counts
missing counts
top gaps

No blocking.

Export readiness must follow same logic as progress.

Additional clarification:

Export treatment for INACTIVE datapoints is not yet explicitly standardized as a separate architecture contract.
Confirmed architecture today covers render visibility and completion semantics.

16. Where logic lives

DB/RPC owns:

scope determination
question selection
answer retrieval
progress calculation
missing logic
completion counting
company-profile prefill

UI owns:

rendering
grouped layouts
composite cards
interactions
optimistic updates
navigation
informational hints

UI must never replicate scope logic.

UI may build render-specific models, but not replace authoritative progress logic.

Current documented exception:

UI currently evaluates render-layer activation from authoritative metadata and current answers because render RPC does not yet provide explicit activation state.

This exception must not expand into broader client-side scope or completion logic.

17. RPC contract versioning

RPC return shapes must never change in place without care.

When extended:

introduce new version when appropriate
update docs
migrate UI

Current preferred render RPC:

get_vsme_questions_for_report_v2

Current progress / summary RPC:

get_vsme_ctas_for_report_v2

Important current contract:

get_vsme_questions_for_report_v2 returns datapoint_kind and is used by composite rendering and client-side render helpers.

get_vsme_ctas_for_report_v2 returns explicit completion semantics and must be used for all progress indicators.

Legacy RPC:

get_vsme_ctas_for_report

is retained temporarily for backward compatibility and must not be used by new UI consumers.

18. Non-negotiables
DB schema stable unless explicitly requested
disclosure_question shared between frameworks
RLS enforced
deterministic logic preferred
disclosure_answer is the report snapshot
company profile must never rewrite submitted reports
render dataset and completion dataset must not be conflated
technical datapoints may be present in render dataset but never count toward completion
INACTIVE is not an answer state
stored child values may persist while inactive
parent changes must not mutate child answers
CTA v2 is authoritative for completion semantics in current user-facing progress layers