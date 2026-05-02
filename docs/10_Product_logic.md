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

Additional clarification:

The system must preserve user intent.

This includes:

preserving typed values when switching answer states where product logic defines preservation
preserving Omitted hidden values by default
preserving provenance / ownership metadata
preventing prefill from overwriting user-owned values
allowing users to intentionally clear prefilled values without having them automatically restored

Derived datapoints that are part of the report output must be persisted server-side and included in the report snapshot.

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

Additional clarification:

Empty string does not count as Answered.

For answer-state purposes:

empty string = no typed value
NULL = no typed value

This is especially important for text / select / enum fields that may store empty string as an intentional cleared value.

Not Applicable (N/A)

User explicitly marks the question as not applicable.

Stored as:

value_jsonb → { "na": true }

N/A counts as completed.

Important clarification:

N/A is an explicit user answer-state decision.

It must not be treated as activation logic.

It does not remove the datapoint from scope.

Omitted (Sensitive)

User explicitly marks the question as applicable but intentionally not disclosed due to confidential / sensitive reasons.

Stored as:

value_jsonb → { "omitted_sensitive": true }

Omitted counts as completed.

Important product behavior:

existing typed value, if any, is preserved
the input is hidden from normal answering UI while Omitted is active
removing Omitted restores the normal answer-state interpretation of any preserved typed value

Additional clarification:

Omitted is an explicit disclosure decision.

It must not be treated as Missing.

It must not be treated as N/A.

It must not automatically propagate to parent or child questions.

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

Additional clarification:

A datapoint that becomes INACTIVE should not be visually represented as Missing, N/A, Omitted, or Answered in the normal answering flow.

It should be hidden from the normal ACTIVE answering UI.

If support/debug views show stored rows for INACTIVE datapoints, they must clearly be treated as stored historical/debug information, not current completion state.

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

Additional clarification:

Provenance metadata does not affect completion.

For example:

source = company_profile
source = user
source = system

do not change whether a question is Answered, N/A, Omitted, or Missing.

Completion depends on:

ACTIVE completion scope
typed value presence
value_jsonb.na
value_jsonb.omitted_sensitive

Additional clarification:

Derived datapoints count toward completion when they are part of the completion dataset and are ACTIVE.

A system-generated value with:

value_jsonb.source = "system"

is still evaluated by normal answer-state rules.

System provenance does not create a special completion state.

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

Additional clarification:

Visible UI question count is not necessarily the same as completion denominator.

This is expected when a section contains:

technical datapoints
composite cards
repeatable entity rows
INACTIVE conditional children
render-only helper rows
derived datapoints that are displayed as part of a composite card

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
derived datapoints may be returned for UI display purposes

UI must always use CTA RPC for completion totals.

Additional clarification:

A question being present in render dataset does not imply that:

it is ACTIVE
it counts toward completion
it should render as a normal standalone question card

Render presence and completion scope must not be conflated.

Additional clarification:

Render dataset may be reorganized by UI into:

normal question cards
group cards
composite cards
repeatable entity blocks

This is a presentation model only.

It must not redefine reporting scope, completion scope, or answer-state authority.

Additional clarification:

Derived datapoints may appear in render dataset for UI display purposes, but their values must be treated as DB-backed snapshot values where persistence is defined.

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

Additional clarification:

For prefillable fields, clearing a value may keep the answer row in DB instead of deleting it.

This still results in Missing unless N/A or Omitted is set.

Progress must follow effective answer state, not whether a physical row exists.

Additional clarification:

When a source value changes and a derived datapoint depends on it, the source save flow may trigger a deterministic recompute RPC.

This recompute may update persisted derived datapoints and therefore affect completion after RPC reconciliation.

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

Additional clarification:

For source datapoints used by server-side derived recompute flows, saving or toggling the source may also trigger a recompute RPC after successful source persistence.

The UI trigger is not the authority for the derived value.

The server-side recompute result is the authority.

8.1 Clear Behavior

When user clears a value and does not mark N/A or Omitted, the field becomes Missing.

For prefillable fields, clear must preserve user intent.

Product rule:

Clear must not allow company-profile prefill to immediately restore the removed value.

Therefore, for prefillable fields:

the row should remain in DB
value_jsonb.source should become user
the stored cleared value must follow datatype-specific empty representation

Datatype-specific clear representation:

text / string / select / enum → empty string
numeric / number → NULL
integer → NULL
date → NULL
boolean → NULL

Result:

the field is empty
the field is user-owned
the field is Missing unless N/A or Omitted is set
future prefill must not overwrite it

For non-prefillable fields:

delete-row behavior may still be acceptable where no metadata must be preserved.

Important clarification:

For select / enum fields, empty string is a cleared state, not a valid selected option.

UI must display this as an empty placeholder.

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

Additional clarification:

Derived datapoints included in the report must be taken from persisted disclosure_answer values.

Export must not recompute derived datapoints from UI helper logic.

For B3 derived totals and intensity, export should use the persisted disclosure_answer snapshot written by the server-side recompute flow.

12.1 Repeatable Rows and Export

Repeatable UI rows are not automatically export facts.

For MVP product behavior:

fully empty repeatable rows should not be exported.

A fully empty repeatable row means:

no effective typed values
no N/A state
no Omitted state
no meaningful reporting content

Important clarification:

A row containing explicit N/A or Omitted is not the same as a fully empty row.

Specific export treatment for explicit N/A / Omitted inside repeatable rows may be defined separately per export contract.

Current product direction:

empty row = no export

Rationale:

avoid ghost rows
avoid exporting UI placeholders as reporting facts
keep export aligned to meaningful report snapshot data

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

Additional clarification:

Prefill is a convenience feature, not a reporting authority.

It must never change:

scope
completion rules
activation
export readiness
answer-state priority

13.1 Prefill Granularity and Ownership

Prefill eligibility is evaluated per field, not per repeatable row / instance.

A field may be prefilled if:

no effective value exists
OR source = company_profile

A field must not be prefilled if:

source = user
value_jsonb.na = true
value_jsonb.omitted_sensitive = true
legacy row without source already contains a typed value

This means one repeatable row may contain a mix of:

company-profile-owned fields
user-owned fields
empty fields
non-prefillable fields

This is valid product behavior.

13.2 Legacy Prefill Interpretation

Legacy rows are rows without value_jsonb.source.

Product interpretation:

no source + no typed value
→ eligible for prefill

no source + typed value
→ treat as user-entered / protected from prefill overwrite

For this purpose:

empty string counts as no typed value
NULL counts as no typed value

14. Prefill Indicator

If an answer originates from company profile data, the UI may show:

Prefilled from company profile.

Indicator is based on metadata:

value_jsonb.source = "company_profile"

This is informational only.

It does not affect progress.

Additional clarification:

The prefill indicator should disappear or become irrelevant once the user edits the value and the field becomes user-owned.

Visual treatment must remain lightweight and informational.

It must not look like validation, warning, or a locked state.

15. Editing Prefilled Answers

Users may freely edit prefilled values.

When edited:

the value becomes a normal user answer
user-entered value takes precedence

Prefill never locks inputs.

If a user marks a prefilled answer as Omitted, the answer becomes completed as Omitted and the underlying stored value may remain preserved.

Additional clarification:

When a user edits a prefilled answer, product behavior should treat it as user-owned.

Expected metadata:

value_jsonb.source = "user"

Once user-owned, future prefill must not overwrite the field unless a future product contract explicitly defines an ownership reset mechanism.

15.1 Clearing Prefilled Answers

Users may intentionally clear prefilled values.

Product expectation:

clearing a prefilled value means:
“I do not want this value in the report right now.”

Therefore:

the value should not reappear automatically due to the next prefill run.

For prefillable fields, clear should set:

source = user

and store the cleared value according to datatype-specific rules.

16. Report Snapshot Principle

Reports represent a snapshot of answers at the time of reporting.

Changing company profile data later does not modify existing report answers.

This guarantees:

historical consistency
reproducible reports
stable exports

Company profile data assists only with initial report population.

System-generated or derived datapoints may also be stored in the report snapshot where product logic explicitly defines them.

Additional clarification:

Open reports may receive deterministic prefills, but only for eligible fields.

Submitted reports must not be rewritten by prefill.

A user-owned field in an open report is still part of the report snapshot and must not be treated as live company profile data.

Additional clarification:

System-generated derived datapoints are also part of the report snapshot when persisted in disclosure_answer.

For such datapoints:

the persisted answer row is the report-facing value
value_jsonb.source may be set to "system"
export should use the persisted snapshot
UI must not act as persistence authority where server-side recompute owns the value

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

Target product direction:

activation authority should move fully to DB/RPC.

UI should eventually consume explicit activation state instead of evaluating activation itself.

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

19.1 Parent-Child Logic: Applicability Gates vs Follow-Up Questions

Not all parent-child relationships have the same product meaning.

The system must distinguish between two different parent types:

1. Applicability gate

An applicability gate is a parent question or condition that determines whether one or more child datapoints are currently applicable.

If the applicability condition is not met, the child datapoints are:

INACTIVE
excluded from completion totals
excluded from current Missing counts
not shown in the normal ACTIVE answering UI

Applicability gates should be used only when the VSME logic or the product’s explicit VSME mapping says that a disclosure, datapoint, or disclosure block applies only under a defined condition.

Examples of applicability-style logic include:

a disclosure that applies only if the undertaking has put in place specific practices, policies or future initiatives
a disclosure that applies only if the undertaking reports on a specific module or related disclosure
a disclosure that applies only if the undertaking has relevant operations, activities, countries, subsidiaries, sectors, emissions, targets, or other explicitly defined conditions
a structural condition used by the VSME template to show or hide a disclosure block

When a parent is an applicability gate:

parent condition met → child datapoints may be ACTIVE
parent condition not met → child datapoints are INACTIVE

Stored child answers are not deleted when the child becomes INACTIVE.

If the condition later becomes met again, preserved child values and flags may become visible/effective again.

2. Follow-up question

A follow-up parent is a normal question that controls the display of additional explanatory detail, but does not remove the child datapoints from reporting scope unless explicitly mapped as an applicability gate.

Follow-up logic is primarily a UX expansion pattern.

Examples:

show a text detail field when user selects “Other”
show a description field after a user confirms that a practice, policy, initiative, target, or process exists
show helper detail rows that make the form easier to complete

Follow-up questions may affect UI visibility.

They must not automatically redefine:

scope
completion denominator
export inclusion
whether the child datapoint is structurally applicable

A follow-up detail may still remain an ACTIVE completion-eligible datapoint if the product mapping requires it.

3. Classification rule

Every new parent-child rule must be explicitly classified as one of:

Applicability gate
Follow-up question

This classification must be made before implementing the rule.

Do not infer the classification from UI convenience alone.

Do not treat every parent-child relationship as activation.

Do not treat every hidden UI detail as INACTIVE.

4. Relationship to N/A and Omitted

N/A and Omitted are answer states.

They are not activation states.

Therefore:

parent N/A does not automatically deactivate children
parent Omitted does not automatically deactivate children
child N/A does not automatically affect parent activation
child Omitted does not automatically affect parent activation

Only explicit applicability-gate logic can make a child INACTIVE.

This avoids silently removing datapoints from the reporting set because of a user answer-state flag.

5. B2 / C2 relevance

B2 and C2 contain product logic where the undertaking first states whether practices, policies, future initiatives, or targets exist, and then may provide related detail.

These structures must be modelled carefully.

A yes/no parent may be an applicability gate for a detail block only when the VSME mapping says the detail exists only if the parent condition is true.

A yes/no parent may also be a normal reported datapoint in its own right.

Implementation must not assume that every B2/C2 “Yes” answer creates scope and every “No” answer removes scope.

The product mapping must decide whether the child is:

INACTIVE when condition is not met

or

ACTIVE but Missing / N/A / Omitted according to normal answer-state rules

6. Practical implementation rule

For every conditional rule, document:

parent datapoint
child datapoint or group
trigger condition
classification: applicability gate or follow-up question
effect on render
effect on completion
whether stored child values are preserved

Default product bias:

if unsure, do not remove a datapoint from completion scope.

Use INACTIVE only for explicit applicability-gate logic.

20. Derived / Cross-Section Datapoints

Some datapoints depend on values from other sections.

Example:

GHG emissions intensity metrics depend on:

emissions values (B3)
turnover (B1)

These datapoints are treated as normal report datapoints with persisted values.

Important architectural update:

For B3 GHG totals and intensity, derived datapoints are now:

computed server-side
persisted into disclosure_answer
treated as part of report snapshot
used by export directly

Persistence authority is:

recompute_b3_derived_values(p_report_id uuid)

UI is not allowed to persist these derived values directly.

UI may:

trigger recompute RPC
display helper-calculated preview values

UI must not:

write derived totals
write derived intensity
override server-computed values

This is a strict source-of-truth boundary.

20.1 B3 Derived Datapoints

Derived datapoints:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased

These are:

persisted in disclosure_answer
computed by RPC
exported as stored values

They are not:

client-only computed fields
pure UI helpers
technical datapoints

They behave as normal fact datapoints with system-generated values.

20.2 B3 Derived Computation Rules

Additive totals (Scope 1 + Scope 2):

numeric + numeric → numeric
numeric + N/A → numeric
numeric + missing → numeric
N/A + numeric → numeric
missing + numeric → numeric
N/A + N/A → N/A
any Omitted input → Missing
missing + missing → Missing
N/A + missing → Missing
missing + N/A → Missing

Important:

Omitted blocks computation.

Omitted is stricter than N/A.

If one input is numeric and the paired input is N/A or Missing, the additive total may be computed from the available numeric input.

If both inputs are N/A, the derived total may be system-set to N/A.

If any required input is Omitted, the derived total becomes Missing unless the derived target itself is explicitly marked Omitted by the user.

Intensity (division):

Computed only when:

total is numeric
Turnover is numeric
Turnover > 0
Turnover is not N/A
Turnover is not Omitted

Otherwise:

intensity = Missing

Important:

Intensity is strict.
Intensity is never auto-set to N/A.
Intensity is never auto-set to Omitted.

Specific cases:

total Missing → intensity Missing
total N/A → intensity Missing
Turnover Missing → intensity Missing
Turnover N/A → intensity Missing
Turnover Omitted → intensity Missing
Turnover = 0 → intensity Missing
Turnover < 0 → intensity Missing

The user may manually mark intensity as N/A where appropriate.

20.3 Omitted vs N/A in Derived Logic

N/A:

means “not applicable”
can be ignored in additive totals when paired with a numeric value

Omitted:

means “exists but hidden”
must block computation

Reason:

Derived values could leak sensitive information if computed from Omitted inputs.

Therefore:

Omitted is stricter than N/A.

Omitted must not automatically propagate to the derived datapoint.

If an Omitted input blocks computation:

derived datapoint should become Missing

unless the derived target itself is explicitly marked Omitted by the user.

20.4 User Intent Preservation for Derived Datapoints

Derived datapoints must respect user overrides.

If a derived datapoint has:

value_jsonb.na = true

OR

value_jsonb.omitted_sensitive = true

Then recompute must not overwrite it.

This ensures:

user intent is preserved
manual override is respected
system does not fight the user

Examples:

If user manually marks intensity as N/A, recompute must not overwrite it with a system numeric value.

If user manually marks a derived target as Omitted, recompute must not clear or replace that Omitted state.

20.5 B3 Derived UI Behavior

Current implementation:

UI triggers recompute RPC on:

saveAnswer
toggleNA
toggleOmitted / toggleSensitive
B3 load safety sync

UI no longer persists B3 derived values directly.

UI may still:

compute helper values for immediate display
show helper-calculated preview values in B3 composite cards

Important:

These helper values are not authoritative.

After refresh/navigation:

UI must reflect persisted values from DB.

Target future state:

UI should display only persisted derived values where practical and avoid duplicating server-side derived formulas for display.

20.6 B3 Derived Export Behavior

Export uses:

persisted disclosure_answer values

Export must not:

recompute totals
recompute intensity
use UI helper logic

This guarantees:

deterministic reports
consistent exports
reproducibility

20.7 Transitional Note

Current system state:

Persistence → server-side
Triggers → wired from UI
Export → uses persisted values
UI display → may still be helper-based

Meaning:

UI may show computed preview values before refresh,
but persisted values are the source of truth.

Target future state:

UI displays only persisted derived values and no longer duplicates helper formulas where unnecessary.

20.8 General Rule for Derived Datapoints

Unless explicitly defined, derived datapoints must not assume:

global Missing / N/A / Omitted behavior
universal propagation rules
automatic client-side persistence

Each derived datapoint must define:

inputs
computation rules
Missing / N/A / Omitted behavior
persistence strategy
export behavior
user override behavior

Do not generalize B3 behavior to all derived datapoints.

20.9 Derived Defaults Where No Specific Rule Exists

Default product recommendation:

For N/A inputs:

if all required inputs are N/A
→ derived datapoint may become N/A

if some inputs are Missing and others are not all N/A
→ derived datapoint should be Missing

For Omitted inputs:

Omitted should not globally propagate.

If an Omitted input blocks computation
and no datapoint-specific rule exists:

→ derived datapoint should default to Missing

Rationale:

N/A means not applicable.
Omitted means applicable but intentionally withheld.

They are not semantically identical.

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

Important clarification:

The current server-side B3 recompute RPC covers Scope 1 + Scope 2 totals and Scope 1 + Scope 2 intensity datapoints listed in section 20.

It does not make the temporary Scope 3 excluded datapoints completion-active.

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

Additional clarification:

The user should also understand when a value was prefilled from company profile data,
but this information must remain secondary and non-alarming.

Prefill is assistance, not a lock.

Additional clarification:

For derived values, the user should understand when a value cannot be calculated due to missing, zero, N/A, or omitted source inputs.

For B3 intensity, the expected helper message is:

Intensity cannot be calculated because GHG emissions or Turnover (in section B1) is missing, zero, marked as Not applicable, or omitted. Please check the GHG totals in this section and Turnover in section B1. If intensity is not available for your report, you may mark this field as Not applicable.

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

Additional clarification:

Omitted source inputs in derived computations must be handled carefully.

Because Omitted means data may exist but is intentionally hidden, derived calculations must not indirectly disclose it.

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

25. Repeatable Entity Product Pattern

Some product areas use repeatable entity flows.

Current examples:

Sites
Subsidiaries

Repeatable entity flows allow the user to add multiple rows of related datapoints.

Important product rule:

Repeatable UI rows are still backed by normal disclosure_answer semantics.

They do not create a second answer model.

Each field inside a repeatable row still resolves as:

Answered
N/A
Omitted
Missing

where supported by the product flow.

Repeatable instances may be stored using:

report_repeatable_instance
disclosure_answer.repeatable_instance_id

This is a persistence shape, not a new product state model.

25.1 Sites Product Pattern

Sites are a repeatable entity flow with higher UX complexity.

Current site fields include:

AddressOfSite
CityOfSite
PostalCodeOfSite
CountryOfSite
GPSLocationOfSite

Product behavior:

some fields may be prefilled from company profile
country is represented as select / enum-style field
GPS is not prefilled because it is not part of Settings / Company info
field-level N/A behavior may apply where supported

Important clarification:

Sites prefill is field-level.

The presence of one user-owned site field must not block prefill for another eligible field in the same site row.

25.2 Subsidiaries Product Pattern

Subsidiaries are a repeatable entity flow with lower UX complexity.

Current VSME datapoints:

NameOfTheSubsidiary
RegisteredAddressOfTheSubsidiary

MVP product behavior:

implemented as repeatable UI block
no parent question is currently used
no complex BasisForReporting conditional activation is currently used
completion logic remains normal field-level answer-state logic

Default behavior:

if user adds nothing and no answer exists,
the relevant datapoints remain Missing unless explicitly marked N/A.

There is no automatic implicit N/A for subsidiaries in current MVP.

Validation model:

soft validation only
no hard blocking for partial rows
field-level Answered / N/A / Missing semantics remain authoritative

Recommended row interpretation:

a row is meaningful if at least one field has effective content
or explicit N/A / Omitted state exists where supported

Fully empty rows should not export.

25.3 Repeatable Row UX Principle

Repeatable rows should guide the user without turning into compliance blockers.

Product behavior:

users may add rows
users may partially complete rows
users may mark fields N/A where supported
empty rows should not be treated as reporting facts
empty rows should not be exported

Future product logic may introduce stricter validation,
but MVP should remain soft and non-blocking.

END OF DOCUMENT