10 – PRODUCT LOGIC (VSME Reporting)

This document defines the product-level rules for the VSME reporting experience.

It describes how the reporting UI behaves from the user perspective.

Technical architecture and DB schema are documented elsewhere.

1. Core Reporting Principle

The platform is a guided ESG reporting tool for SMEs, not a compliance enforcement engine.

Key design goals:

simple answering UX
deterministic progress
non-blocking export
proportional reporting logic aligned with VSME

Users can always export their report.

Missing answers are visible but do not block export.

The system guides completion but does not enforce compliance gates.

Explicit N/A and Omitted (Sensitive) are both valid completion states.

2. Question States

Each ACTIVE question can be in one of four states.

Answered

User provided a valid typed value.

Detected when any typed value exists:

value_text
value_numeric
value_integer
value_date
value_boolean

Important clarification:

Typed Answered is not the same thing as overall Completed.

Completed also includes explicit N/A rows and explicit Omitted rows.

Not Applicable (N/A)

User explicitly marks the question as not applicable.

Stored as:

value_jsonb → { "na": true }

N/A counts as completed.

Omitted (Sensitive)

User explicitly marks the question as applicable but intentionally not disclosed due to confidential / sensitive reasons.

Stored as:

value_jsonb → { "omitted_sensitive": true }

Omitted counts as completed.

Important product behavior:

existing typed value, if any, is preserved
the input is hidden from normal answering UI while Omitted is active
removing Omitted restores the normal answer-state interpretation of any preserved typed value
Missing

Question has:

no typed value
not marked as N/A
not marked as Omitted

Missing means the question still requires user attention.

State priority

Question-state interpretation follows this order:

Omitted > N/A > Answered > Missing

This means:

if Omitted is set, the question is Omitted even if a typed value exists
if N/A is set, the question is N/A even if a typed value exists
Answered applies only if neither Omitted nor N/A is set

N/A and Omitted are mutually exclusive.

ACTIVE vs INACTIVE Clarification

Question-state semantics apply only to ACTIVE questions.

INACTIVE is not a question state.

INACTIVE means:

the datapoint is currently not applicable due to logic
typically because parent / interaction conditions are not satisfied

An INACTIVE question may still retain stored answer data from an earlier ACTIVE state.

While INACTIVE:

stored values may remain preserved
stored N/A / Omitted metadata may remain preserved
the question is excluded from completion scope
the stored state is ignored for current completion semantics

This means a question may have stored state in DB,
but no effective question state for current runtime completion while INACTIVE.

3. Completion Logic

Completion is calculated as:

Completed = Answered + N/A + Omitted

Missing = Total − Completed

Progress % = Completed / Total

Important rules:

N/A counts as completed
Omitted counts as completed
Omitted counts as completed even when no typed value is present
Missing is the only incomplete state

Completion logic is derived from DB state only.

Current authoritative completion fields in CTA v2:

answered_count
na_count
omitted_count
completed
missing_count
total
progress_ratio

Additional clarification:

INACTIVE datapoints are excluded from Total entirely.

Therefore:

INACTIVE datapoints do not count as Missing
INACTIVE datapoints do not count as Answered / N/A / Omitted for completion while inactive
4. Progress Scope

Progress is computed at multiple levels.

Section level

Example:

B1 – Basis for preparation

Completion uses only questions belonging to that section’s completion dataset.

Only ACTIVE completion-eligible datapoints count.

Group level

Example group:

General Information

Group progress aggregates section-level completion totals.

Group progress is derived from section progress.

Report level

Report progress uses all in-scope completion-eligible ACTIVE questions.

Displayed in the Report status card.

5. Progress Authority

Progress logic is computed in RPC:

get_vsme_ctas_for_report_v2

UI must not recompute progress independently.

UI may optimistically update local state but must reconcile with RPC results.

RPC remains the authoritative source of truth.

Legacy RPC:

get_vsme_ctas_for_report

is retained for compatibility only and must not be used by new UI consumers.

Additional clarification:

For current confirmed completion layers, CTA v2 is authoritative for:

Report status
Sections panel
Sticky header

This should not be read as a blanket statement that every helper view in the codebase is already fully migrated.
It is the confirmed authority for the user-facing completion layers above.

6. Render Dataset vs Completion Dataset

Two datasets exist in the system.

Render dataset:

get_vsme_questions_for_report_v2

Used for:

loading questions
rendering questionnaire UI
providing question metadata

Completion dataset:

get_vsme_ctas_for_report_v2

Used for:

progress calculations
section totals
report completion
report status card
sticky header progress
section navigation progress

These datasets are intentionally not identical.

Examples:

render dataset may include technical datapoints
optional datapoints may not count toward completion
temporary exclusions may exist
inactive datapoints may still matter for deterministic rendering, but do not count toward completion

UI must always use CTA RPC for completion totals.

Additional clarification:

A question being present in render dataset does not imply that:

it is ACTIVE
it counts toward completion
it should render as a normal standalone question card

Render presence and completion scope must not be conflated.

7. Live Progress Updates

Progress updates immediately when:

answer is saved
answer is deleted
N/A is toggled
Omitted is toggled

UI updates local state immediately.

After refresh or navigation, progress is reloaded from RPC.

Authoritative refreshed values come from:

get_vsme_ctas_for_report_v2

Additional clarification:

If local UI and server-confirmed progress diverge temporarily,
CTA v2 is authoritative after reconciliation.

8. Save Strategy

Answers are saved using:

onBlur

Behavior:

User edits field
Field loses focus
Save request is sent
Local UI updates completion
UI reconciles with RPC-confirmed completion state

This keeps the UI fast and reduces explicit save actions.

Advanced answer-state actions such as N/A and Omitted may also be triggered from dedicated controls rather than only from field blur.

Additional clarification:

For some controls such as select inputs, product/UI flow may save onChange for stability and predictability.
This does not change answer-state authority or completion semantics.

9. Section Navigation

Sections panel provides structured navigation.

Hierarchy:

Section groups
→ Sections
→ Questions

Example:

General Information
→ B1 – Basis for preparation
→ B2 – Practices, policies & future initiatives

Sections can be expanded or collapsed.

Section visibility rules:

Sections with 0 completion-eligible questions are hidden.

Section list visibility and completion counts must be derived from:

get_vsme_ctas_for_report_v2

The render dataset may still be used inside a section page for question rendering.

10. Sticky Section Header

Each section page includes a sticky header with:

Section title
Answered count
N/A count
Omitted count
Missing count
Completion %

The header stays visible while scrolling.

Sticky header is informational only.

Progress values are derived from CTA RPC state.

Current sticky header mapping:

Answered count → answered_count
N/A count → na_count
Omitted count → omitted_count
Missing count → missing_count
Completion % → progress_ratio

Important:

Sticky header must not compute counts from raw render/question rows.

11. Units

Numeric questions may display a unit.

Unit source:

vsme_datapoint.unit

Examples:

EUR
MWh
kg
count

Units are informational and displayed next to inputs.

UI must always display the unit returned by RPC.

UI must never infer units from question text.

12. Export Philosophy

Export is always available.

Before export the system may show:

Completion %
Missing items
Major reporting gaps

But export remains possible.

Goal:

guidance rather than enforcement.

Exports always reflect the current report snapshot.

Questions marked N/A or Omitted are treated as completed states, not export blockers.

Additional clarification:

Export behavior for INACTIVE datapoints is not yet explicitly defined as a separate product contract.
Current confirmed product behavior covers render visibility and completion semantics.

13. Company Profile Prefill

Some questions overlap with company profile information.

Examples:

company legal name
address
city
postal code
country
registration number
VAT number

If these fields exist in the company profile, the system may prefill missing report answers.

Prefill behavior:

only applies to missing answers
never overwrites typed answers
applies only to open / non-submitted reports
skips answers explicitly marked N/A
skips answers explicitly marked Omitted

Prefill is executed via RPC:

prefill_company_profile_into_open_reports

14. Prefill Indicator

If an answer originates from company profile data, the UI may show:

Prefilled from company profile.

Indicator is based on metadata:

value_jsonb.source = "company_profile"

This is informational only.

It does not affect progress.

15. Editing Prefilled Answers

Users may freely edit prefilled values.

When edited:

the value becomes a normal user answer
user-entered value takes precedence

Prefill never locks inputs.

If a user marks a prefilled answer as Omitted, the answer becomes completed as Omitted and the underlying stored value may remain preserved.

16. Report Snapshot Principle

Reports represent a snapshot of answers at the time of reporting.

Changing company profile data later does not modify existing report answers.

This guarantees:

historical consistency
reproducible reports
stable exports

Company profile data assists only with initial report population.

System-generated or derived datapoints may also be stored in the report snapshot where product logic explicitly defines them.

17. Section Visibility Rules

Sections must be derived from the authoritative completion dataset.

Rule:

A section is displayed only if:

total_questions > 0

Operationally, this means:

section.total > 0 in get_vsme_ctas_for_report_v2

Sections with:

0 / 0 questions

must not appear in navigation.

Prev / Next navigation must follow the same in-scope section list.

18. Deterministic Scope

Question scope is determined exclusively by report configuration:

report.framework
report.vsme_mode
report.vsme_pack_codes
report.vsme_taxonomy_version

Scope computation happens in RPC:

get_vsme_questions_for_report_v2

UI must not infer scope.

UI must not filter questions independently.

Important distinction:

Render scope and completion scope are related but not identical.

Additional clarification:

A question may be present in render flows but excluded from completion because it is:

technical / structural
temporarily excluded by product rules
inactive due to activation logic

Current implementation note:

render-layer activation is currently evaluated in UI using interaction metadata and current answers because render RPC does not yet provide explicit is_active.

Completion-layer activation is currently authoritative in CTA v2 RPC.

This is a transitional product/architecture state, not a general permission for broader client-side scope logic.

19. Questionnaire Interaction Metadata

Questionnaire UX behavior may be influenced by metadata tables:

question_group
question_group_item
question_interaction_rule

These define:

grouped question layouts
conditional child questions
paired question rendering
UX interaction rules

Important:

These tables do not define scope.

They do not define progress.

They do not influence export readiness.

They only shape how in-scope questions are rendered.

Updated clarification:

Conditional logic may make a question ACTIVE or INACTIVE for current UX flow.

Product rule:

ACTIVE questions may be Answered / N/A / Omitted / Missing
INACTIVE questions are excluded from completion scope
Omitted does not automatically propagate between parent and child

Additional clarification:

N/A also does not automatically propagate between parent and child.

Parent changes must not:

create child answers
delete child answers
mutate child answer states

If a child becomes INACTIVE:

stored values may remain preserved
stored flags may remain preserved
stored state is ignored while inactive

If a child later becomes ACTIVE again:

preserved values remain available
preserved flags remain available
there is no restore operation because values were not supposed to be destroyed
20. Derived / Cross-Section Datapoints

Some datapoints depend on values from other sections.

Example:

GHG emissions intensity metrics depend on:

emissions values (B3)
turnover (B1)

These datapoints may be:

recomputed in UI
persisted in disclosure_answer
recalculated when source values change

This creates cross-section coupling.

The architecture currently allows derived datapoints to exist as normal answers.

Future improvements may introduce:

DB-level derived datapoint triggers
deterministic recomputation RPC

This is not implemented yet.

If a derived datapoint is marked Omitted, Omitted takes precedence as the visible answer-state while the stored value may remain preserved.

Additional clarification:

Behavior for derived datapoints under Missing / N/A / Omitted source inputs is not yet globally standardized.

Current rule:

handle derived datapoints per datapoint / per flow
do not assume a universal product rule unless explicitly defined
21. Temporary B3 Completion Exclusions

Some B3 datapoints are intentionally excluded from current completion totals.

Examples:

GrossScope3GreenhouseGasEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Reason:

Scope 3 branch activation is not fully implemented yet.

These datapoints may still be present in render dataset and B3 UI flows, but they do not count toward completion until the branch activation model is completed.

This is intentional product behavior, not a bug.

22. UX Design Principle

The reporting experience should feel:

simple
calm
transparent

The user should always understand:

what is missing
what is completed
what is optional

The system guides the user toward completion without introducing compliance barriers.

The user should also understand when a datapoint was intentionally withheld as sensitive / confidential rather than merely left unanswered.

23. Sensitive / Confidential Omission UX

Advanced question actions may include marking a datapoint as sensitive / confidential.

Expected UX behavior:

action is available from advanced actions menu
if N/A is already active, user must confirm replacing N/A with Omitted
when Omitted is active:
the normal answer input row is hidden
the N/A toggle is hidden
the question is displayed as readonly in normal answering flow
inline feedback may explain that the answer was marked sensitive / confidential

Behavioral rules:

Omitted and N/A are mutually exclusive
setting Omitted clears N/A
setting N/A clears Omitted
existing typed value is preserved by default when Omitted is set
removing Omitted restores normal answer-state interpretation

This is a product-level UX state, but authority still comes from stored answer metadata and CTA RPC semantics.

Additional clarification:

If a datapoint later becomes INACTIVE due to parent / interaction logic:

stored Omitted metadata may remain preserved
the datapoint is excluded from completion while inactive
it must not be presented as a current completion-bearing Omitted state while inactive
24. Omitted Summary Datapoint

The product may expose a derived summary datapoint for omitted disclosures.

Current datapoint:

ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation

Current behavior:

auto-generated
stored in value_text
contains a list of omitted vsme_datapoint_id values

This supports report-level visibility of disclosures intentionally omitted for sensitive / confidential reasons.

Future UX improvements may make this list human-readable or grouped by section.

END OF DOCUMENT