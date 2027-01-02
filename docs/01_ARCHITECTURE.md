ARCHITECTURE – VSME Reporting SaaS

Architecture version: v0.5
Last structural update: Render/completion dataset separation + CTA v2 completion semantics + Omitted state + activation split + B3 server-side derived recompute

1. Goal of the architecture

Build a guided ESG reporting tool for SMEs (VSME) with:

stable answering loop (load → render → save → progress)
deterministic scope & progress calculation (DB-driven)
role/topic-based access enforced by Supabase RLS
export always available + readiness summary (non-blocking)
guided UX via question metadata (guidance_text, example_answer)
pragmatic reuse of company profile data for report onboarding
support for grouped questionnaire UX and composite datapoint cards
server-side persistence for report-facing derived datapoints where defined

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

Additional refinement:

The platform now also distinguishes between:

stored answer value
provenance / ownership metadata

A value may be present in disclosure_answer together with:

value_jsonb.source = 'company_profile'
or
value_jsonb.source = 'user'
or
value_jsonb.source = 'system'

This provenance metadata does not affect scope or completion semantics,
but it does affect overwrite protection, prefill behavior, and system-generated value traceability.

Additional refinement:

The platform now distinguishes between:

UI helper preview
persisted report snapshot value

For persisted / exported derived datapoints, the authoritative value must be stored in disclosure_answer.
UI may display helper previews, but UI must not become the persistence authority for those derived values.

B3 GHG derived totals and intensity values are an explicit exception: they are rendered only from authoritative persisted answer data, without client-computed replacement values (see 3.8 and 3.8.1).

2. High-level flow (user journey)

Sign in (Supabase Auth)
Company selection / creation
Report creation (reporting_year)
Initial scope selection (core / core_plus / comprehensive)
Report Settings (scope adjustments + optional add-ons)
Answering sections (questions + answers)
Derived recompute where source values affect persisted derived datapoints
Export (always allowed, show readiness summary)

Company profile editing exists on a separate profile/company page and may prefill overlapping missing report answers for open VSME reports.

Additional current journey note:

Some sections now use repeatable entity flows
(e.g. Sites, Subsidiaries) rather than only static one-question-per-card flows.

This changes UI interaction complexity,
but does not change the underlying answer-state model or DB/RPC authority model.

Additional current journey note:

Some sections now contain server-computed derived datapoints.

Current example:

B3 GHG totals and intensity depend on:

B3 emissions source values
B1 turnover

When relevant source values change, the UI triggers a server-side recompute RPC.
The persisted disclosure_answer rows remain the report-facing source of truth.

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

Application section codes are intentionally included in this scope model.

In particular:

BGEA → Additional information — General
BENA → Additional information — Environment
BSOA → Additional information — Social
BGOA → Additional information — Governance

These are first-class application sections whose section_code values match B%.

They are therefore available in Core without requiring special activation
overrides or client-side scope logic.

The underlying VSME datapoints remain unchanged.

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

Additional clarification:

Repeatable entity counts and visible row counts must never be used as a substitute for scope logic.
A section may visually contain zero repeatable instances while still containing in-scope datapoints,
or visually contain local row structures that do not map 1:1 to completion-bearing datapoints.

Additional clarification:

Derived datapoints are not scope controls.
When included in a report, they remain report-facing datapoints backed by disclosure_answer snapshot rows.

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

Additional section ownership rule:

disclosure_question.section_code is an application section ownership and
navigation identifier.

It is not required to map 1:1 to an official EFRAG chapter code.

The application may introduce first-class section codes when this provides
cleaner ownership of rendering, completion, navigation and export.

Current example:

BGEA
BENA
BSOA
BGOA

These section codes own the four "Disclosure of any other..." datapoints.

This avoids cross-section rendering and keeps each question owned by the
same section across render, CTA, navigation and export layers.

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

Additional clarification:

Prefill is now effectively evaluated per field, not per repeatable entity instance.

This means a repeatable row may contain a mix of:

prefilled fields
user-owned fields
non-prefillable fields

without introducing a second persistence model.

Additional clarification:

Company-profile prefill is intentionally conservative.

Report-specific answers always take precedence over company profile data.

Prefill mechanisms may populate only fields that are effectively empty
according to the applicable prefill contract.

Company profile acts as a convenience source only and never becomes
a second reporting authority.

3.6.1 Lookup-backed reference data

The platform supports reusable lookup datasets for large controlled-value
lists.

Lookup architecture is based on:

lookup_source
lookup_version
lookup_option
lookup_option_translation

Examples currently migrated:

Country
NACE
Waste Type
Pollutant

Architecture rule:

UI displays translated labels.

Persistence stores canonical option_code values.

Benefits:

centralized maintenance
dataset versioning
translation support
consistent persistence model
shared search UX

Lookup-backed fields remain normal disclosure_answer values and do not
introduce a separate persistence model.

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

Per-question availability of N/A and Omitted is controlled through:

config_jsonb.answer_state_policy

Supported flags:

allow_na
allow_omit

Implicit/default policy:

allow_na = true
allow_omit = true

Only deviations from this default should be stored explicitly.
Policy resolution uses explicit-false semantics:

- missing answer_state_policy means both states are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

This policy controls available answer states.
It does not change scope or activation.

Additional clarification:

Provenance / ownership metadata (source) is separate from both answer-state model and activation model.

source does not change:

scope
activation
completion classification
answer-state priority

3.8 Derived datapoints

The architecture supports persisted derived datapoints.

A derived datapoint is a report-facing answer whose value is computed from one or more source datapoints.

Examples:

B3 Scope 1 + Scope 2 totals
B3 Scope 1 + Scope 2 + Scope 3 totals
B3 GHG intensity values based on B3 emissions and B1 Turnover

Architecture rule:

If a derived datapoint is persisted/exported, its authoritative value must live in disclosure_answer.

UI may trigger recompute and may display helper previews,
but UI must not be the persistence authority for exported/report-facing derived datapoints.

B3 clarification:

B3 GHG derived totals and intensity values are rendered from authoritative persisted answer data.
UI must not independently calculate replacement B3 GHG totals or intensity values when authoritative persisted values are unavailable.
This restriction is scoped to B3 GHG derived totals and intensities; it does not apply to B3 Energy calculation-input helpers or to unrelated presentation-only calculations.

Current authoritative B3 derived recompute RPC:

recompute_b3_derived_values(p_report_id uuid)

This RPC computes and persists:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

The four totals are persisted in value_numeric.
The four intensities are persisted in value_text.

System-generated derived rows may use:

value_jsonb.source = 'system'

This metadata is provenance only.
It does not change completion semantics.

3.8.1 B3 Mutation and Synchronization Architecture

Report-keyed FIFO:

Relevant B3 mutation operations are admitted to a report-keyed FIFO queue before persistence begins.
An admitted operation comprises:

source or answer-state persistence
applicable local projection after successful persistence
required server-side recompute, when applicable
authoritative reconciliation of the persisted derived answers
CTA synchronization

The FIFO coordinates operations within the current client runtime.
It is not a database transaction, distributed lock or cross-session concurrency mechanism.

Persistence versus synchronization:

Successful answer persistence and successful derived synchronization are separate outcomes.
A synchronization failure does not mean that the original answer persistence failed.

Synchronization state is maintained per report.
The authoritative derived snapshot and its revision are maintained in report-keyed state.

Current synchronization statuses:

idle
pending
failed

Current failure reasons:

recompute (recompute RPC failed after a successful save)
reconcile (authoritative derived retrieval failed after a successful save)
cta (CTA refresh failed after derived values were updated)
initial_load (load safety synchronization or Retry failed; no answer was saved)

Retry:

Retry resumes synchronization for the report (recompute, authoritative reconciliation and CTA synchronization).
It does not replay the original user mutation and is not a repeat-save operation.

CTA response ordering:

The latest applicable CTA request for a report is authoritative for the client projection.
Superseded CTA responses must not overwrite newer CTA state.
A superseded caller adopts the result of the newer applicable request.
get_vsme_ctas_for_report_v2 remains the completion authority.

Report isolation:

Persistence and synchronization operations remain associated with their originating report ID.
Navigation does not redirect an admitted operation to a different report; originating-report operations may complete after navigation.
Optimistic local updates are protected by an active-report guard.

Under the current Next.js routing configuration, different report IDs use separate component instances and report-keyed synchronization state.
Changes to report routing, component ownership or cacheComponents configuration require re-verification of these isolation assumptions.

B3 Energy coordination (separate from the GHG FIFO above):

The Energy Breakdown inputs and the manual TotalEnergyConsumption are not B3 recompute sources and are not admitted to this FIFO.
They use the shared NumericCommitCoordinator (docs/04_answer_contract.md, Section 1A) with one report-scoped Energy chain keyed by the TotalEnergyConsumption question.
Breakdown edits, manual aggregate edits, the aggregate's N/A / Omit actions and Energy recovery run on that chain in request order.

Each breakdown commit is planned from the latest accepted (persisted) state when it runs and executed as sequential saveAnswer / clearAnswer writes that stop at the first failed write.
This is client-side orchestration, not a server-side Energy recompute RPC, and there is no transaction: earlier successful writes are not rolled back.

Outcomes:

not saved — the first write failed; nothing was persisted
saved, not synchronized — every write persisted; a follow-up refresh failed
partial — earlier writes persisted, a later one failed; the Energy answers are read back authoritatively (only while the originating report is active) and the card shows the confirmed values with Retry
unconfirmed — the read-back failed; breakdown and manual total commits are refused until a successful Retry

Retry always starts from an authoritative read-back.
It is refused when a value of the affected row is neither its previous nor its planned value (a newer value is never overwritten).
The aggregate is recalculated from the confirmed rows.

Persisted totals that do not match the persisted breakdown are corrected only through the explicit "Recalculate totals" action, which is blocked while a contributor cannot be resolved and never changes a standalone manual total.

Energy recovery is unrelated to the GHG recompute FIFO and its Retry.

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
display of persisted derived values and helper preview states where needed (B3 GHG derived totals and intensities: persisted values only, see 3.8)

Primary RPC:

get_vsme_questions_for_report_v2(report_id)

This dataset may include:

fact datapoints
selected xbrl_technical datapoints needed for UI composition
datapoints that later resolve as INACTIVE in current UI flow
persisted derived datapoints needed for display

Therefore:

Render dataset is not identical to completion dataset.

Current implementation note:

get_vsme_questions_for_report_v2 does not currently expose explicit is_active.
Render-time ACTIVE / INACTIVE evaluation is currently performed in UI from authoritative metadata and current answers.

This is a documented transitional architecture state.

Additional clarification:

Render dataset may also be used to support repeatable entity rendering,
including splitting rows into grouped repeatable flows versus normal standalone question flows.

This is presentation orchestration only.
It does not redefine underlying scope or completion semantics.

Additional clarification:

A derived datapoint present in render dataset remains DB-backed when persistence is defined.
Render presence does not give UI authority to write derived values.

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
INACTIVE datapoints

Important rule:

Frontend must not recompute completion totals from raw question rows if CTA totals are already available.

CTA dataset is authoritative for displayed section totals and progress.

Additional clarification:

Completion logic evaluates only ACTIVE fact datapoints.

A stored answer row on an INACTIVE datapoint:

remains part of disclosure_answer snapshot storage
but is excluded from current completion semantics

Additional clarification:

A derived datapoint may count toward completion only when it is part of the ACTIVE completion dataset.
System-generated provenance does not itself make a datapoint completion-eligible or completion-excluded.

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

Conditional rule definitions live in DB metadata.

Render activation is currently evaluated client-side from these rules and current answers.
Completion activation is evaluated independently by get_vsme_ctas_for_report_v2.

This is a transitional architecture and must not be interpreted as permission
to implement completion or scope logic client-side.

Additional clarification:

Some repeatable flows may also use render-time splitting of the render dataset
rather than direct question_group-driven rendering.
This is still a UI structuring concern only.
Additional clarification:

Repeatable flows may combine conditional rendering with lookup-backed
selection controls.

Lookup rendering is a presentation concern only.

Lookup datasets must not become scope, completion, or activation
authorities.

5.4 Conditional child behaviour

Legacy / pilot behavior:

When a child question became inactive, older UI logic could:

clear typed values
set disclosure_answer.value_jsonb.na = true

When child became active again:

na flag removed
user could answer again

Current architecture:

The non-destructive conditional-child model is:

Conditional-child eligibility is based on the parent's EFFECTIVE factual answer.

A child is ACTIVE only when the parent's effective factual answer matches
the rule's show_when_parent_value.

Therefore:

matching factual parent value
→ child ACTIVE

non-matching factual parent value
→ child INACTIVE

parent Missing
→ child INACTIVE

parent N/A
→ child INACTIVE

parent Omitted
→ child INACTIVE

N/A and Omitted preserve the parent's underlying typed/raw value.
Activation logic must therefore inspect the effective parent answer state
and must not activate a child solely from a preserved raw value.

stored child rows may remain preserved
parent change must not create child answers
parent change must not delete child answers
parent change must not mutate child answer states
stored child values may remain in DB
stored child state is ignored while inactive for completion

When a child becomes ACTIVE again:

previously stored child values remain available
previously stored child metadata remains available

This model supersedes the destructive pilot behavior and aligns with CTA v2 completion semantics.

An inactive child must not be automatically marked N/A or Omitted.
It is simply excluded from completion scope.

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

Visible UI question count is not automatically equal to completion denominator.

Additional clarification:

A datapoint may be present in render dataset and absent from visible UI count because:

it is technical / structural
it is consumed by grouped/composite rendering
it is currently INACTIVE by activation logic
it is a persisted derived value displayed as part of a composite card

This is expected and does not imply a scope bug.

Additional clarification:

Repeatable entity flows may also consume a subset of standalone questions into a dedicated repeatable renderer.
This is still a render-model concern only and must not redefine answer-state or completion counting.
Additional clarification:

Large controlled-value selections should use the shared lookup-search
pattern rather than section-specific hardcoded dropdown datasets.

Specialized wrappers may exist for individual datasets
(Country, NACE, Waste Type, Pollutant),
but all follow the same lookup architecture.

Additional Information sections:

The four "Disclosure of any other..." datapoints use native section
ownership rather than virtual or cross-section rendering.

Current section ownership:

BGEA → General
BENA → Environment
BSOA → Social
BGOA → Governance

These sections use the normal render dataset and normal section routing.

No virtual section codes, synthetic CTA buckets, cross-section question
injection, or local completion calculation are used.

The current question renderer uses a textarea because these datapoints are
narrative disclosures.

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

Additional clarification:

Composite cards may display computed helper values.
If those values are persisted/exported derived datapoints, persistence authority must be server-side, not UI-side.

8. Answering Loop (core loop)

8.1 Deterministic UI data contract

For a given report the UI needs:

ordered question list
existing answers
question config
guidance / example metadata
datapoint kind
stable identifiers for save/upsert
persisted derived values where included in the render dataset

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
setting N/A must preserve the existing typed value unless a datapoint-specific contract explicitly requires otherwise
while na=true, the preserved typed value does not count as Answered
when N/A is removed, the preserved typed value becomes available again under normal answer-state interpretation

After save:

optimistic UI update
refresh progress via RPC as needed
trigger deterministic helper recompute RPCs where source datapoints affect persisted derived datapoints

Migrated numeric inputs (contract: docs/04_answer_contract.md, Section 1A):

draft — the text being edited; never a persisted answer and never an input to completion or derived values
accepted value — the value confirmed as persisted (hydrated or confirmed by a successful write)
ordered save admission — NumericCommitCoordinator orders the commits and N/A / Omit actions of one migrated question per report; client-side only, no transaction or cross-session guarantee
synchronization outcome — recompute / derived refresh / CTA refresh after a successful write; a failure there is reported as saved but not synchronized, never as a failed write

Invalid numeric input is not persisted and triggers no recompute or progress refresh.

Coordinator boundaries:

B3 recompute sources stay owned by the existing report-keyed B3 mutation queue
specialized Energy and repeatable-table flows keep their own ordering and persistence contracts
non-migrated numeric inputs keep their existing save behaviour

Additional provenance / ownership rule:

Where the write flow supports provenance metadata:

manual user save should set value_jsonb.source = 'user'
prefill-owned write should set value_jsonb.source = 'company_profile'
system-generated write may set value_jsonb.source = 'system' where explicitly defined

If source update is not explicitly supplied by the write flow,
existing source metadata must be preserved.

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

Additional clarification:

For answer-state evaluation, empty string must not be treated as Answered.
It is operationally equivalent to no typed value.

8.5 Data integrity safeguards

Database triggers enforce consistency.

Triggers:

enforce_answer_framework_match()

Ensures question.framework matches report.framework.

set_updated_at()

Maintains consistent timestamps.

RLS policies prevent cross-company access.

These safeguards must never be bypassed.

9. Cross-section and persisted derived datapoints

Some datapoints are derived from datapoints in the same or other sections.

Important examples:

B3 GHG totals depend on B3 emissions source values
B3 GHG intensity depends on B3 emissions totals and B1 Turnover

These are cross-section / derived dependencies.

Design principles:

derived datapoints remain stored in disclosure_answer
derived datapoints are still business datapoints, not technical rows
UI may show them as composite-card outputs
recomputation must be deterministic
export must read persisted disclosure_answer values
UI must not persist report-facing derived values when a server-side recompute contract exists

Current B3 authoritative recompute RPC:

recompute_b3_derived_values(p_report_id uuid)

Current B3 source datapoints:

GrossScope1GreenhouseGasEmissions
GrossLocationBasedScope2GreenhouseGasEmissions
GrossMarketBasedScope2GreenhouseGasEmissions
GrossScope3GreenhouseGasEmissions
Turnover

Current B3 derived targets:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Current B3 call points:

B1 Turnover save
B1 Turnover N/A toggle
B1 Turnover Omitted toggle
B3 Scope 1 save
B3 Scope 2 location-based save
B3 Scope 2 market-based save
B3 Scope 3 save
B3 source N/A toggles
B3 source Omitted toggles
B3 derived total N/A / Omitted ON and OFF
B3 derived intensity N/A / Omitted OFF
B3 section load safety sync

B3 derived intensity N/A / Omitted ON does not call the recompute RPC; it still runs authoritative reconciliation of the persisted derived answers.
All call points above also run authoritative reconciliation (see 3.8.1).

Current B3 additive total rules:

B3 Scope 1 + Scope 2 totals and Scope 1 + Scope 2 + Scope 3 totals are strict and non-partial.

Scope 1 + Scope 2 totals are computed only when both required source inputs are valid numeric values.

Scope 1 + Scope 2 + Scope 3 totals are computed only when all three required source inputs are valid numeric values.

Rules:

all required inputs numeric
→ numeric sum

any required input Missing, N/A, or Omitted
→ Missing

Important:

A numeric zero is a valid source value and must participate normally in the calculation.

Only value_numeric = NULL represents a missing numeric source value.

Missing, N/A, and Omitted source inputs must not be interpreted as zero.

The derived total must not be automatically set to N/A or Omitted.

If computation is blocked, the derived target becomes Missing unless the derived target itself is already in a valid N/A or Omitted state.

Current B3 intensity rules:

Each intensity = its corresponding persisted GHG total / Turnover:

Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased ← TotalGrossLocationBasedScope1AndScope2GHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased ← TotalGrossMarketBasedScope1AndScope2GHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue ← TotalGrossLocationBasedGHGEmissions
TotalMarketBasedGreenhouseGasEmissionsIntensityValue ← TotalGrossMarketBasedGHGEmissions

computed only when:

effective state of the corresponding total is numeric
Turnover is numeric
Turnover > 0
Turnover is not N/A
Turnover is not Omitted

A user-controlled N/A or Omitted override on the corresponding total blocks the intensity computation, even when the underlying emission source inputs remain numeric.

otherwise:

intensity = Missing, unless the intensity target itself has a protected user-controlled N/A or Omitted override

Intensities are never automatically set to N/A or Omitted.

Additional clarification:

Omitted is stricter than N/A in derived calculations.

N/A can represent absence / non-applicability.
Omitted can represent an existing but hidden sensitive value.

Using Omitted inputs in derived outputs may indirectly disclose sensitive information.
Therefore, Omitted inputs block computation.

Additional clarification:

If a derived target itself is marked N/A or Omitted, recompute must preserve that user state and must not overwrite it.

Current UI status:

B3-specific client persistence effects for Scope 1 + Scope 2 totals, Scope 1 + Scope 2 + Scope 3 totals, and intensity have been removed.

B3 GHG derived totals and intensity values are rendered from authoritative persisted answer data.
UI does not compute replacement B3 GHG totals or intensity values when authoritative persisted values are unavailable.
Mutation ordering and synchronization are described in 3.8.1.

Behavior for other derived datapoints under source-input states such as Missing, N/A, or Omitted is not globally standardized.

Current architecture rule:

handle derived datapoints per datapoint / per flow
do not assume a universal rule unless explicitly defined

Recommended current default where no datapoint-specific rule exists:

all required inputs N/A
→ derived may become N/A

Omitted input that blocks computation
→ derived defaults to Missing

9.1 B7 repeatable raw / derived completion architecture

B7 Waste and Relevant Materials use a separation between:

repeatable raw input datapoints
and
derived VSME-facing completion datapoints.

Raw repeatable datapoints are persistence/input facts.
They are excluded from CTA completion.

Derived totals represent the completion-bearing disclosure outputs.

Mass and Volume are separate datapoint branches.

There is no separately persisted measurement_mode field.

Branch usage is inferred from persisted numeric raw values:

value_numeric IS NOT NULL

Numeric zero is therefore a valid branch-usage value.

CTA v2 applies B7-specific sibling-branch eligibility:

neither Mass nor Volume used
→ both branches remain in completion scope

only Mass used
→ Mass branch remains in scope
→ unused Volume branch is excluded

only Volume used
→ Volume branch remains in scope
→ unused Mass branch is excluded

both used
→ both branches remain in scope

N/A or Omitted overlays do not make a previously used branch inactive,
because the underlying typed numeric value is intentionally preserved.

Explicit answer states on derived totals must still be respected.

This B7-specific projection prevents unused sibling measurement branches
from incorrectly remaining Missing while preserving the canonical
answer-state model.

9.2 B7 Waste and Relevant Materials persistence architecture

Shared contract:

Each table keeps separate Mass (kg / t) and Volume (m3) branches; the server normalizes kg to t; no measurement_mode is persisted.
Quantities follow the shared numeric contract (docs/04_answer_contract.md, Section 1A), must be non-negative (zero is valid) and require a selected unit.
A unit change relabels accepted quantities; it never converts the entered number.
Drafts and accepted (persisted) values stay separate; an invalid or pending draft never becomes a persisted quantity through a unit or context change.

Ordering and identity:

Waste and Relevant Materials each have one report-scoped operation chain (NumericCommitCoordinator keys b7:waste-generated and b7:relevant-materials).
Operations resolve the latest row by its stable row ID when they run and check readiness and the confirmed table N/A state at that time.
A deleted row's identity is never reused: a replacement placeholder gets a fresh client ID, so operations queued for a deleted row find no row and are skipped (no resurrection).
Repeatable instances are created lazily on the first real write; an unpersisted row is removed locally, a persisted row through its delete RPC.
Rows whose stored quantities carry mixed or ambiguous units are surfaced and repaired explicitly from an authoritative read-back; nothing is repaired automatically.
The client chains are not transactions.

Confidentiality (B7-specific; docs/04_answer_contract.md):

Known non-N/A values, Omitted included, contribute to the branch sum; an Omitted raw input protects the derived total(s) of its branch, and an unknown Omitted value makes them NULL.
Waste: save_b7_waste_row_omitted changes both raw answers of one row branch and recomputes in the same transaction; recalculate_b7_waste_totals writes all six totals with their flags in one statement. The client never writes derived Omitted metadata.
Relevant Materials: Omit / unomit is a client flag write followed by a separate server recompute; it is not atomic.
The client presentation fails closed: persisted raw or derived Omitted state protects a branch, and totals are concealed while operations are pending, data is not loaded, or synchronization / recovery is unresolved.

Completion projection consumer:

get_vsme_ctas_for_report_v2 publishes two separate maps per section: completion_answer_states (real question IDs) and synthetic_completion_answer_states (exposed synthetic items; currently only b8_country). The client validates them separately and publishes both atomically through the existing report-scoped refreshCta request lifecycle (lib/vsme/ctaCompletionProjection.ts); B8 shares that lifecycle and issues no additional request. Consumers: the eight B7 derived-total status icons and the eight B8 status icons (seven question-level items, one synthetic Country item). The client never derives a state locally; an absent, malformed or unsafe entry suppresses the icon (docs/03_rpc_contracts.md, Section 4).

10. Conditional activation logic

The architecture distinguishes between:

render presence
completion counting
optional branch activation

These are not the same thing.

The live render RPC does not currently implement a generic per-datapoint activation-branch mechanism.

Historical references to activation concepts such as:

- always_active
- if_applicable
- if_parent_yes
- manual_optional

must not be interpreted as deployed render behavior.

Current render and scope behavior must be verified against the deployed RPC contract.

Important current principle:

Do not apply aggressive activation filtering directly to render RPC if it breaks composite cards or grouped UI.

Activation logic should first affect completion/progress dataset, not necessarily render dataset.

Additional clarification:

Current implementation split is:

render activation → UI metadata evaluation
completion activation → CTA v2 RPC / DB logic

This is transitional architecture and should be documented as such.

Additional architecture target:

Long-term target is explicit server-provided activation state for render as well,
so UI no longer evaluates ACTIVE / INACTIVE itself.

10.1 Scope 3 handling in B3

Scope 3 is supported as an optional B3 disclosure.

GrossScope3GreenhouseGasEmissions participates in normal B3 answer-state and completion semantics according to its effective Answer State Policy.

Current implicit policy:

allow_na = true
allow_omit = true

Scope 3 participates in B3 derived recomputation.

The authoritative RPC:

recompute_b3_derived_values(p_report_id uuid)

computes and persists the Scope 1 + Scope 2 + Scope 3 totals:

TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions

Location-based total:

Scope 1
+ Scope 2 location-based
+ Scope 3

Market-based total:

Scope 1
+ Scope 2 market-based
+ Scope 3

These totals are strict and non-partial.

All required source inputs must be valid numeric values.

Missing, N/A, or Omitted required inputs block computation.

Numeric zero is a valid source value.

Target/current product architecture:

Scope 3 and Scope 3-dependent totals participate in normal B3 completion
semantics and must not be intentionally excluded from CTA completion.

Current completion implementation:

GrossScope3GreenhouseGasEmissions, TotalGrossLocationBasedGHGEmissions and TotalGrossMarketBasedGHGEmissions are no longer excluded by the former temporary Scope 3 exclusion.

The two Scope 1 + Scope 2 + Scope 3 intensity datapoints also participate in normal completion semantics (scope, activation and effective answer state):

TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

They are computed (TotalGrossLocationBasedGHGEmissions / Turnover and TotalGrossMarketBasedGHGEmissions / Turnover), rendered and persisted as before. Their former CTA completion exclusion was removed by database/enable_b3_total_ghg_intensity_completion.sql (commit 6e2237e), which changed only get_vsme_ctas_for_report_v2; derived recomputation, persistence, rendering, activation, answer-state policy and the other CTA exclusions are unchanged. The B3 Energy breakdown helper inputs remain excluded and TotalEnergyConsumption remains completion-active.

### 10.2 B8 Workforce semantics

B8 uses question-specific answer-state and applicability rules.

Contract Type and Gender:

- allow_na = false
- allow_omit = true

Country:

- allow_na = true
- Country breakdown is reported only when employees are present in more than one country
- N/A and Omit apply to the whole Country table; a single-country workforce may mark it N/A explicitly (never inferred from the rows entered)

Turnover:

- required when the undertaking has at least 50 employees according to the B1 employee-count method
- below that threshold, N/A is allowed
- turnover is derived from beginning employees, end employees and employees who left
- numeric zero is a valid answered value

B1 basis: the B1 employee metric and counting method remain authoritative; B8 displays them read-only.

Derived values: Temporary contract and Not reported are server-derived by recalculate_b8_temporary_contract_employees and recalculate_b8_non_reported_gender_employees (docs/03_rpc_contracts.md; docs/04_answer_contract.md). EmployeeTurnoverRate is different: a client-calculated disclosure persisted together with its helper inputs (docs/04_answer_contract.md, B8 Employee Turnover Rate).

Ordered persistence (client-side, lib/numericAnswerCommit.ts NumericCommitCoordinator):

- Permanent: its own question chain (numeric commits and its N/A / Omit)
- Male, Female and Other: one shared Gender chain, including their N/A / Omit
- Country: one chain per report and table for employee commits, country changes, lazy instance creation, row deletion and table-level N/A / Omit
- Turnover: one chain per report and official EmployeeTurnoverRate question for the three helper commits and its N/A / Omit
- drafts never drive authoritative calculations, derived values or completion; a queued operation evaluates the latest accepted values when it runs
- UI updates of an operation apply only while its report is active
- client ordering is not a transaction-level or cross-session guarantee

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

Section identity and section display name are separate concerns.

Internal application section codes may use explicit UI display-name
overrides while retaining the original section_code for all system logic.

Current overrides:

BGEA → Additional information — General
BENA → Additional information — Environment
BSOA → Additional information — Social
BGOA → Additional information — Governance

The internal codes BGEA / BENA / BSOA / BGOA must not be exposed to
end users.

Official VSME section codes such as B1–B11 and C1–C9 remain visible.

Display-name overrides must not change:

routing
CTA ownership
section grouping
ordering
persistence
export ownership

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
never overwrite existing user answers
skip answers where value_jsonb.na = true
skip answers where value_jsonb.omitted_sensitive = true
mark provenance in metadata:

value_jsonb.source = "company_profile"

UI may show:

Prefilled from company profile

This RPC is a helper action only.

Additional current contract:

Prefill is effectively per-field, not per repeatable instance.

A field is eligible when:

no effective value exists
or
source = company_profile

A field is not eligible when:

source = user
na = true
omitted_sensitive = true
legacy row without source already contains a typed value

Legacy interpretation:

no source + no typed value
→ prefill-eligible

no source + typed value
→ treat as user-entered / protected from overwrite

Current NACE clarification:

Company NACE prefill follows the same ownership principles.

Report-specific NACE answers always take precedence.

Company NACE values may be used only to populate an effectively empty
report state.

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

Additional clarification:

Derived datapoints count toward progress only if they are ACTIVE and included in the CTA v2 completion dataset.

source = 'system' does not change completion semantics.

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

Additional clarification:

Empty repeatable rows should not be treated as reporting facts and should not be exported.

Additional clarification:

Persisted derived datapoints must be exported from disclosure_answer snapshot values.

Export must not recompute B3 totals or intensity from UI helper logic.

Current export caveat:

Export currently reads persisted disclosure_answer rows, but should be further aligned to current v2 render/completion and explicit Omitted semantics contracts where legacy paths remain.

Export confidentiality boundary (lib/vsme/getVsmeExportSnapshot.ts, lib/vsme/export/renderVsmeHtml.ts):

an Omitted answer (boolean true or the compatible string "true") is presented as Omitted before any typed value or JSON fallback is serialized
B7 derived totals are also concealed when a bounded, report-scoped, metadata-only check finds an Omitted raw input in their branch (Waste: all three totals of the branch; Materials: the branch total), or when that check fails or cannot be resolved
this is a defensive presentation layer: it does not calculate a replacement value, persist Omitted state or change completion counters; the persisted answer states remain authoritative

16. Where logic lives

DB/RPC owns:

scope determination
question selection
answer retrieval
progress calculation
missing logic
completion counting
company-profile prefill
server-side recompute for persisted/exported derived datapoints where defined

UI owns:

rendering
grouped layouts
composite cards
interactions
optimistic updates
navigation
informational hints
triggering deterministic helper RPCs
non-authoritative display previews
lookup search rendering

UI must never replicate scope logic.

UI may build render-specific models, but not replace authoritative progress logic.

UI must not persist server-owned derived values directly.

Current documented exception:

UI currently evaluates render-layer activation from authoritative metadata and current answers because render RPC does not yet provide explicit activation state.

This exception must not expand into broader client-side scope or completion logic.

Additional clarification:

UI may orchestrate richer repeatable flows
(add/remove rows, row-local save, helper messaging, prefill hints, soft validation),
but answer-state, scope, completion, and ownership semantics must still reconcile to DB/RPC contracts.

B5 Biodiversity persistence boundary (lib/vsme/b5RowPersistence.ts):

one B5RowCoordinator per report orders the operations of each logical row; independent rows run in parallel
a logical row has a stable key that survives the conversion of a draft row to a persisted repeatable instance; at most one instance is created per row and a concurrent creation is shared
Site, Relation, Area, N/A, Omit and delete are distinct actions; each write carries its own action value plus the row's accepted values, never another field's unconfirmed draft
Site assignment and unlinking use set_b5_site_link; the other actions use the existing B5 RPCs and N/A / Omit metadata writes (docs/03_rpc_contracts.md, 6.1)
ordering is client-side only: no cross-session serialization and no atomicity across a multi-write action

Additional clarification:

B3 UI renders GHG derived totals and intensity values from authoritative persisted answer data.
It does not show client-computed replacement values for B3 GHG totals or intensity when authoritative persisted values are unavailable.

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

Additional helper RPC note:

Helper write RPCs may carry provenance / ownership arguments where needed.

Current examples:

save_repeatable_site_answer(..., p_source text)
recompute_b3_derived_values(p_report_id uuid)

This extends write/recompute semantics only.
It does not create a separate source of truth.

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

Additional non-negotiables:

source metadata must be merged, not overwritten
prefill must never overwrite user-owned values
clear-vs-delete behavior must preserve user intent for prefillable fields
repeatable entity UX must not create a second answer-state model
helper write flows must remain deterministic
persisted/exported derived datapoints must be server-computed where a recompute contract exists
UI must not persist B3 derived totals or intensity directly

lookup-backed fields must persist canonical option_code values
translated labels are presentation-only
lookup datasets must not become a second source of truth

END OF DOCUMENT