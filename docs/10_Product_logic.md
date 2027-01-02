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

Explicit N/A and Omitted (Sensitive) are valid completion states when permitted by the question's effective answer_state_policy.

Additional clarification:

The system must preserve user intent.

This includes:

preserving typed values when N/A or Omitted is activated unless a datapoint-specific contract explicitly requires otherwise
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

N/A counts as completed when N/A is permitted by the question's effective answer_state_policy.

Important clarification:

N/A is an explicit user answer-state decision.

It must not be treated as activation logic.

It does not remove the datapoint from scope.

Omitted (Sensitive)

User explicitly marks the question as applicable but intentionally not disclosed due to confidential / sensitive reasons.

Stored as:

value_jsonb → { "omitted_sensitive": true }

Omitted counts as completed when Omitted is permitted by the question's effective answer_state_policy.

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

Answer-state policy uses explicit-false semantics:

- missing answer_state_policy means both N/A and Omitted are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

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
N/A and Omitted contribute to completion only where the corresponding answer state is permitted by the question's effective answer_state_policy.

Missing = Total − Completed

Progress % = Completed / Total

Important rules:

N/A counts as completed when permitted by the effective answer_state_policy
Omitted counts as completed when permitted by the effective answer_state_policy
Omitted counts as completed even when no typed value is present, provided Omitted is permitted by the effective answer_state_policy
Missing is the only incomplete state for an ACTIVE, completion-eligible datapoint when no permitted completed state applies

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

Additional B3 clarification:

Some B3 Energy datapoints may be present in render flows and persisted as calculation inputs, but intentionally excluded from CTA completion.

For B3 Energy, completion is driven by the aggregate TotalEnergyConsumption datapoint, not by the optional breakdown calculation inputs.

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
calculation inputs excluded from completion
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

Report-level completion indicator
Report section navigation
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
report-level completion indicator
sticky header progress
section navigation progress

These datasets are intentionally not identical.

Examples:

render dataset may include technical datapoints
optional datapoints may not count toward completion
temporary exclusions may exist
inactive datapoints may still matter for deterministic rendering, but do not count toward completion
derived datapoints may be returned for UI display purposes
calculation-input datapoints may be rendered and persisted but excluded from completion where product logic explicitly defines this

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

Additional clarification:

When a user removes N/A or Omitted from a B3 derived datapoint, the UI must trigger the recompute RPC again so the derived value can be recalculated from the latest source values.

While N/A or Omitted is active, recompute preserves the user-set state.

After the user removes that state, the derived datapoint is again eligible for server-side recompute.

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

Additional clarification (migrated numeric inputs):

Migrated numeric inputs validate the typed value when the field is confirmed: on blur, or with a plain Enter, which leaves the field through the same blur (no separate save).

While a value is invalid, the field keeps the typed text and shows validation feedback; nothing is saved and the previously saved value stays.

An unsaved draft does not change completion or calculated values.

If the value was saved but a follow-up refresh (calculated values or progress) failed, the user is told it was saved and that related values could not be refreshed; this is not a save failure.

Contract: docs/04_answer_contract.md, Section 1A. Not every numeric input is migrated yet.

Additional clarification:

For source datapoints used by server-side derived recompute flows, saving or toggling the source may also trigger a recompute RPC after successful source persistence.

The UI trigger is not the authority for the derived value.

The server-side recompute result is the authority.

Additional clarification:

For B3 derived target datapoints, turning N/A or Omitted OFF must also trigger the recompute RPC.

This is required because recompute intentionally preserves user-set N/A / Omitted while those states are active.

For the four B3 derived totals, turning N/A or Omitted ON also triggers the recompute RPC, because the total's effective state affects its dependent intensity. Turning N/A or Omitted ON on a B3 derived intensity does not trigger recompute, but the persisted derived values are still reconciled (see 20.5).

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
→ B2 – Practices, policies and initiatives

Application-owned sections may use user-friendly display titles instead of
their internal section identifiers.

Current examples:

- Additional info – General
- Additional info – Environment
- Additional info – Social
- Additional info – Governance

This is a presentation decision only.

Navigation, routing and completion continue to use the underlying application
section identifiers.

Section Display Naming

User-facing section titles are maintained in the shared application metadata:

`config/vsmeSections.ts` — `VSME_SECTION_META`.

These titles are concise, human-friendly presentation labels based on the VSME disclosure structure.

The shared titles are used across questionnaire navigation, section headings, previous/next navigation, report settings and HTML export headings.

A separate navigation-only title mapping must not be introduced.

Application-owned Additional info sections use their approved group-specific display titles without exposing internal section codes.

Section display titles must not determine:

- Reporting scope.
- Applicability.
- Completion.
- Routing identifiers.
- Answer persistence.
- Export scope or disclosure identifiers.

Section visibility and completion remain governed by the existing authoritative CTA contract.

The desktop navigation visual specification is defined in `docs/13_ui_visual_pattern.md`.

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

For B7 Waste and Relevant Materials, an Omitted answer and every derived total protected by an Omitted raw input of its branch are exported as Omitted, without their values; when that protection cannot be verified, the affected totals are concealed (docs/04_answer_contract.md, Export Implication).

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

13.3 B1 NACE Prefill

B1 NACE codes may be prefilled from company_nace_code.

Current behavior:

- company profile acts as a convenience source only
- report answers remain authoritative
- prefill executes only when B1 NACE state is effectively empty
- existing report NACE answers must never be overwritten

Important:

Changes to company profile NACE assignments do not automatically update reports that already contain report-specific NACE answers.

This preserves report snapshot semantics.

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

Application-owned sections participate in visibility using the same rules as
standard reporting sections.

If an Additional Information section has completion-eligible questions,
it appears in navigation and progress exactly like any other section.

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
optional calculation input rather than completion-driving disclosure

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
display the authoritative persisted derived values

UI must not:

write derived totals
write derived intensity
override server-computed values
calculate replacement B3 GHG totals or intensity values when authoritative persisted values are unavailable

This is a strict source-of-truth boundary.

20.1 B3 Derived Datapoints

Derived datapoints:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

The four totals are persisted in value_numeric; the four intensities are persisted in value_text.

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

B3 derived computation is strict and non-propagating.

Additive totals (Scope 1 + Scope 2):

For:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions

computation is allowed only when both required source inputs are valid numeric values.

Required source inputs:

Scope 1 emissions
Scope 2 emissions for the relevant method

For location-based total:

GrossScope1GreenhouseGasEmissions
GrossLocationBasedScope2GreenhouseGasEmissions

For market-based total:

GrossScope1GreenhouseGasEmissions
GrossMarketBasedScope2GreenhouseGasEmissions

Rules:

numeric + numeric → numeric sum

Anything else → Missing

This includes:

numeric + N/A → Missing
N/A + numeric → Missing
numeric + Missing → Missing
Missing + numeric → Missing
N/A + N/A → Missing
Missing + Missing → Missing
N/A + Missing → Missing
Missing + N/A → Missing
any Omitted input → Missing

Important:

B3 Scope 1 + Scope 2 totals do not use partial additive computation.

A total must not be calculated from only the available numeric input when the paired required input is Missing, N/A, or Omitted.

B3 Scope 1 + Scope 2 totals must not be auto-set to N/A.

B3 Scope 1 + Scope 2 totals must not be auto-set to Omitted.

If the total cannot be computed, the persisted derived target should become Missing unless the derived target itself is already in a valid N/A or Omitted state.

Operationally, Missing for the derived target means:

value_numeric = NULL
value_jsonb.source = "system"
value_jsonb.na is not true
value_jsonb.omitted_sensitive is not true

Additive totals (Scope 1 + Scope 2 + Scope 3):

For:

TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions

Location-based total:

GrossScope1GreenhouseGasEmissions
+ GrossLocationBasedScope2GreenhouseGasEmissions
+ GrossScope3GreenhouseGasEmissions

Market-based total:

GrossScope1GreenhouseGasEmissions
+ GrossMarketBasedScope2GreenhouseGasEmissions
+ GrossScope3GreenhouseGasEmissions

Computation is allowed only when all three required source inputs are valid numeric values.

Rules:

numeric + numeric + numeric → numeric sum

Anything else → Missing

This includes any case where Scope 1, the relevant Scope 2 value, or Scope 3 is Missing, N/A, or Omitted.

Important:

Zero is a valid numeric value.

A source value of:

value_numeric = 0

must participate normally in the calculation.

Only:

value_numeric = NULL

represents a missing numeric source value.

The totals must not use partial additive computation.

Missing, N/A, or Omitted source inputs must not be interpreted as zero.

The derived total must not be auto-set to N/A or Omitted.

If the total cannot be computed, the persisted derived target becomes Missing unless the derived target itself is already in a valid N/A or Omitted state.

Intensity (division):

Each intensity = its corresponding persisted GHG total / Turnover:

Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased = TotalGrossLocationBasedScope1AndScope2GHGEmissions / Turnover
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased = TotalGrossMarketBasedScope1AndScope2GHGEmissions / Turnover
TotalLocationBasedGreenhouseGasEmissionsIntensityValue = TotalGrossLocationBasedGHGEmissions / Turnover
TotalMarketBasedGreenhouseGasEmissionsIntensityValue = TotalGrossMarketBasedGHGEmissions / Turnover

Computed only when:

effective state of the corresponding total is numeric
Turnover is numeric
Turnover > 0
Turnover is not N/A
Turnover is not Omitted

If the user has marked the corresponding total itself as N/A or Omitted, the intensity computation is blocked, even when the underlying emission source inputs remain numeric.

Otherwise:

intensity = Missing, unless the intensity target itself has a protected user-controlled N/A or Omitted override

Important:

Intensity is strict.
Intensity is never auto-set to N/A.
Intensity is never auto-set to Omitted.

Specific cases:

total Missing → intensity Missing
total N/A (including a user override on the total) → intensity Missing
total Omitted (including a user override on the total) → intensity Missing
Turnover Missing → intensity Missing
Turnover N/A → intensity Missing
Turnover Omitted → intensity Missing
Turnover = 0 → intensity Missing
Turnover < 0 → intensity Missing

The user may manually mark intensity as N/A where appropriate.

20.3 Omitted vs N/A in Derived Logic

N/A:

means “not applicable”
is a user answer-state decision
does not automatically propagate to derived datapoints

Omitted:

means “exists but hidden”
is a user answer-state decision
does not automatically propagate to derived datapoints

For B3 derived Scope 1 + Scope 2 totals, Scope 1 + Scope 2 + Scope 3 totals, and intensity:

N/A source inputs block computation.
Omitted source inputs block computation.
Missing source inputs block computation.

Reason:

B3 GHG totals and intensities are output datapoints.

If a required source is Missing, N/A, or Omitted, the system should not invent a partial result.

Omitted is especially sensitive because derived values could indirectly disclose hidden information.

Therefore:

Omitted source inputs must never be used to calculate a derived value.

N/A source inputs must not be interpreted as zero.

Missing source inputs must not be interpreted as zero.

N/A and Omitted must not automatically propagate to the derived datapoint.

If source inputs block computation:

the derived datapoint becomes Missing

unless the derived target itself is already in a valid N/A or Omitted state.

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

Additional clarification:

When the user later removes N/A or Omitted from a B3 derived datapoint, the datapoint becomes eligible for recompute again.

The UI write flow must trigger recompute after the flag is successfully removed.

This allows the DB to recalculate the derived value using the latest persisted source inputs, including cross-section inputs such as B1 Turnover.

Additional N/A preservation rule:

Setting N/A does not delete an existing typed value.

For numeric datapoints:

value_numeric remains preserved
value_jsonb.na = true

While N/A is active, answer-state priority makes the datapoint N/A even though the preserved numeric value remains stored.

When N/A is removed, the preserved typed value becomes available again under normal answer-state interpretation.

For B3 derived datapoints, removing N/A also triggers server-side recompute so that the persisted value is reconciled with the latest source inputs.

20.5 B3 Derived UI Behavior

Current implementation:

UI triggers recompute RPC on:

saveAnswer for source datapoints
toggleNA for source datapoints
toggleOmitted / toggleSensitive for source datapoints
turning N/A or Omitted ON or OFF on B3 derived totals
turning N/A OFF on B3 derived target datapoints
turning Omitted OFF on B3 derived target datapoints
B3 load safety sync

Turning N/A or Omitted ON on a B3 derived intensity does not trigger recompute; it still triggers authoritative reconciliation of the persisted derived values.

After each of these operations, the UI retrieves all eight persisted derived answers and refreshes CTA (authoritative reconciliation).

UI does not trigger recompute merely to overwrite a derived datapoint while user-set N/A or Omitted is active.

UI no longer persists B3 derived values directly.

All B3 GHG derived totals and intensity values, including the Scope 1 + Scope 2 + Scope 3 totals, are displayed from authoritative persisted answer data.

The UI does not calculate replacement values when authoritative persisted values are unavailable.

recompute_b3_derived_values remains the persistence authority and source of truth.

Persisted answer state versus synchronization state:

Saving an answer and synchronizing the derived values are separate outcomes.

While synchronization for the report is pending, the derived values show a synchronizing state instead of a possibly outdated value.

If synchronization fails, the derived values show a not-synchronized state and a Retry action is offered. The failure message distinguishes whether the user's answer was saved.

A user-set N/A or Omitted state on a derived target remains visible regardless of synchronization state.

Retry:

Retry resumes synchronization for the report (recompute, retrieval of the persisted derived values and CTA refresh).

Retry does not replay or resend the user's original save.

Desktop presentation:

The desktop B3 UI groups each derived total with its corresponding intensity by scope and calculation method. This grouping is presentation-only: each underlying derived datapoint retains its independent question identity, Answer State Policy, persisted answer, synchronization behavior and completion eligibility. Visual specification: docs/13_ui_visual_pattern.md, Sections 15 and 23.

Derived GHG catalogue content:

The already-applied catalogue content update recorded in database/update_b3_derived_ghg_guidance_text.sql aligns six guidance_text values with the existing automatic calculation behavior.

The two Scope 1 + Scope 2 emissions totals now use the same automatic-calculation guidance as the existing Scope 1 + Scope 2 + Scope 3 emissions totals.

The four derived GHG intensity guidance texts explain that the corresponding total GHG emissions are divided by the turnover reported in Section B1.

Four obsolete intensity example_answer values were cleared because these are automatically calculated datapoints and the previous examples described alternative calculation bases or an unverified turnover scaling.

This is a catalogue content correction only. Existing question titles, detailed guidance, translations, units, calculation rules, persistence, synchronization, Answer State Policy, activation, completion and export behavior remain unchanged.

This update does not introduce new visible inline helper elements in the specialized derived GHG cards.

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
UI display → authoritative persisted values for B3 GHG derived totals and intensities

Meaning:

The UI does not show client-computed preview values for B3 GHG derived totals or intensities.
Persisted values are the source of truth.

This applies only to B3 GHG derived totals and intensities; B3 Energy helper calculations follow their own pattern (see 20.10 – 20.12).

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

20.10 B3 Energy Consumption Product Pattern

B3 Energy consumption uses a custom composite UI pattern.

The product asks the user for total energy consumption, while also offering a breakdown table as a calculation aid.

The relevant aggregate datapoint is:

TotalEnergyConsumption

This is the completion-driving datapoint for the B3 Energy card.

It is a normal fact datapoint with normal answer-state behavior:

Answered
N/A
Omitted
Missing

The energy breakdown rows are optional calculation inputs.

Current B3 Energy breakdown input datapoints:

EnergyConsumptionFromElectricity
EnergyConsumptionFromSelfGeneratedElectricity
EnergyConsumptionFromFuels

These rows may be rendered in the Energy card and persisted as answer data where supported.

However, for completion purposes they are intentionally excluded from CTA v2 completion.

Reason:

The user is reporting the aggregate TotalEnergyConsumption disclosure.

The breakdown is a helper calculation structure.

Exposing N/A / Omitted controls on each breakdown row would create multiple disclosure decisions for one aggregate reporting obligation and would conflict with the computed aggregate UX.

Therefore:

Energy breakdown rows do not expose user-facing N/A controls.
Energy breakdown rows do not expose user-facing Omitted controls.
Energy breakdown rows do not drive completion.
Energy breakdown rows must not appear as Missing merely because the user chose to report only the total.

20.11 B3 Energy Breakdown vs Total Mode

B3 Energy has two mutually exclusive modes.

1. Breakdown-driven computed mode

If the user enters breakdown values:

TotalEnergyConsumption becomes computed from the breakdown.
The TotalEnergyConsumption input is readonly / locked.
The UI explains that the total is computed from the breakdown.
To manually enter a total, the user must clear the breakdown values first.

Expected helper copy:

Computed from energy breakdown

To enter a total value manually, clear the breakdown values first.

2. Manual total mode

If no breakdown values exist:

TotalEnergyConsumption can be entered manually.
The user may mark TotalEnergyConsumption as Omitted where its Answer State Policy allows it. N/A is not permitted by its documented policy (allow_na = false, see Section 21); the standalone N/A control is rendered disabled. The live catalog policy value has not been independently verified in this documentation review.
The breakdown table remains available as an optional helper.

Important:

There must not be two active competing sources of truth for TotalEnergyConsumption.

The user should either:

provide the breakdown and let the system compute the total

or

provide the total directly.

Additional clarification (current implementation):

Two levels of mutually exclusive modes:

- manual aggregate versus breakdown-driven reporting
- within a row: manual row total versus Renewable / Non-renewable member detail

Calculation (exact decimal addition, no rounding):

- a row with at least one member is in detail mode; its row total is the sum of the members present
- a row without members uses its manually entered row total
- the computed TotalEnergyConsumption is the sum of the row totals present
- zero is a valid contributor; a missing member is not stored as zero
- a stored value that cannot be read as a number is shown as unresolved, is never treated as zero and blocks the calculations that depend on it

Non-empty drafts lock the competing inputs while typing; a draft is never persisted or used in a calculation.

Clearing:

- clearing a member or a row total deletes that answer row (existing delete-row clear)
- TotalEnergyConsumption is cleared through the safe numeric clear (value_numeric NULL; the answer row and metadata are kept)
- clearing the last breakdown contributor clears the computed TotalEnergyConsumption
- a standalone manual TotalEnergyConsumption (no breakdown) is never overwritten by breakdown recalculation

Saving is a client-side plan of existing answer writes, not a server-side Energy recompute; the persisted answers remain authoritative.
Every target is checked against exact numeric transport before the first write (docs/04_answer_contract.md, Section 1A).

If only part of a save succeeds, the card shows the values that are currently saved and offers Retry; earlier successful writes are not rolled back.
Persisted totals that do not match the persisted breakdown are offered for an explicit "Recalculate totals".
Details: docs/01_ARCHITECTURE.md, 3.8.1.

The Energy Answer State Policy and CTA completion behavior are unchanged.

20.12 B3 Energy UI-Only Aggregates

The Energy card distinguishes persisted calculation values from presentation-only aggregates.

Persisted (backed by real datapoints, stored in value_numeric; see docs/04_answer_contract.md, B3 Energy Breakdown Storage Contract):

row totals (EnergyConsumptionFromElectricity, EnergyConsumptionFromSelfGeneratedElectricity, EnergyConsumptionFromFuels)
TotalEnergyConsumption, including when it is computed from the breakdown

The persisted row totals remain calculation inputs excluded from completion (20.10).

Presentation-only:

the Renewable and Non-renewable column totals

These are calculation aids.

They are not automatically answer-state datapoints unless explicitly mapped as real datapoints.

UI-only aggregates:

do not have N/A controls
do not have Omitted controls
do not count toward completion
must not be exported as independent facts unless backed by an explicit datapoint contract

20.13 C3 GHG Reduction Target Datapoints

GHG reduction target datapoints belong to C3, not B3.

The following datapoints are C3 target / climate-transition related datapoints and should not drive B3 completion:

GreenhouseGasEmissionReductionTargetBaseYear
GreenhouseGasEmissionReductionTargetYear

Product behavior:

these datapoints should be mapped to C3
they should not appear as B3 Missing items
they should not reduce B3 completion
they may still be part of Comprehensive-module target disclosure logic

Reason:

B3 covers energy consumption and actual GHG emissions metrics.

C3 covers GHG reduction targets and climate transition.

21. B3 Completion and Answer State Policy

B3 uses normal answer-state semantics unless an explicit datapoint-level policy overrides them.

Explicit policy currently exists for:

TotalEnergyConsumption
GrossScope1GreenhouseGasEmissions
GrossLocationBasedScope2GreenhouseGasEmissions
TotalGrossLocationBasedScope1AndScope2GHGEmissions

For these datapoints:

allow_na = false
allow_omit = true

Desktop B3 displays the N/A switch of a datapoint whose effective policy disallows N/A as visible but disabled (docs/13_ui_visual_pattern.md, Section 13). The visible disabled switch does not imply that N/A is permitted by policy; the effective policy remains authoritative and the control cannot set N/A.

All other B3 fact datapoints currently use the implicit default:

allow_na = true
allow_omit = true

This includes:

GrossMarketBasedScope2GreenhouseGasEmissions
GrossScope3GreenhouseGasEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
GHG intensity datapoints

Important:

Current product state:

Scope 3 and Scope 3-dependent totals and intensities participate in normal B3 completion semantics according to their effective answer state and completion eligibility.

Current completion eligibility:

GrossScope3GreenhouseGasEmissions, TotalGrossLocationBasedGHGEmissions and TotalGrossMarketBasedGHGEmissions are completion-eligible; they are no longer excluded by the former temporary Scope 3 exclusion.

The two Scope 1 + Scope 2 + Scope 3 intensity datapoints are completion-eligible and follow normal completion semantics according to scope, activation and effective answer state:

TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

They are computed, rendered and persisted; their former completion exclusion was removed by database/enable_b3_total_ghg_intensity_completion.sql.

B3 Energy breakdown calculation inputs remain intentionally excluded from CTA completion:

EnergyConsumptionFromElectricity
EnergyConsumptionFromSelfGeneratedElectricity
EnergyConsumptionFromFuels

These are optional calculation inputs supporting TotalEnergyConsumption.

TotalEnergyConsumption remains the completion-driving Energy disclosure datapoint.

21.1 Numeric Formatting

Large numeric values use readability formatting.

Edit mode:

1000
10000
1000000

Read mode:

1 000
10 000
1 000 000

Decimals:

1234.56

↓

1 234.56

Rules:

- formatting applies on blur
- raw value is shown while editing
- no formatting while typing
- persisted values remain unchanged

Formatting is presentation-only.

The stored numeric value remains authoritative.

Additional clarification:

Migrated editable numeric inputs use lossless formatting on blur: every significant decimal digit is kept (no rounding), thousands are space-grouped and the decimal separator is a dot; only insignificant trailing zeros may be dropped for display.

A comma or a dot may be typed as the decimal separator.

An invalid typed value is shown as typed, never as a different valid number.

General and calculated displays, and inputs not yet migrated, keep the existing formatting, which rounds to two decimals.

Contract: docs/04_answer_contract.md, Section 1A.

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

For derived values, the user should understand when a value cannot be calculated because required source inputs are missing, N/A, omitted, or otherwise invalid for the specific calculation.

Zero is a valid numeric input for additive B3 GHG totals.

Zero blocks calculation only where the datapoint-specific formula requires a non-zero value, such as Turnover used as the denominator for GHG intensity.


Scope 3 input helper:

Enter your total Scope 3 GHG emissions for the reporting year, if applicable to your undertaking. Otherwise, mark this disclosure as Not applicable.

For all four B3 derived totals (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based), the current UI shows one shared helper message when no persisted value exists:

Not yet calculated. This value is calculated automatically when all required emissions data is available.

For all four B3 derived intensities (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based), the current UI shows one shared helper message when no persisted value exists:

Not yet calculated. This value requires the corresponding GHG emissions total and a positive turnover value from section B1.

These helpers are shown only when the derived target has no persisted value, is not marked N/A or Omitted, and synchronization of the derived values is not pending or failed (see 20.5).

The derived totals no longer show a "Computed automatically from …" helper line when a value is present.

Relationship to the computation rules:

The helper copy is shorter than the computation contract. The computation rules in Section 20 remain authoritative:

a total is not computable when Scope 1, the relevant Scope 2 value or (for Scope 1 + Scope 2 + Scope 3 totals) Scope 3 is Missing, N/A or Omitted
zero is a valid emissions value and is not a reason for the helper
an intensity is not computable when the effective state of its corresponding total is not numeric (including a user N/A or Omitted override on the total), or when Turnover is Missing, N/A, Omitted, zero or negative
a user may mark a derived target as N/A or Omitted only where its Answer State Policy permits it

The current helper copy does not name the specific blocking source values, does not mention N/A or Omitted, and does not link to section B1.

Visual treatment:

the totals helper uses neutral secondary text and the intensity helper uses amber text; neither is blocking (visual details in docs/13_ui_visual_pattern.md, Section 24).



23. Sensitive / Confidential Omission UX

Question-level answer-state controls may include marking a datapoint as sensitive / confidential, where allowed by its Answer State Policy.

Expected UX behavior:

for questions, the action is a visible Omit switch; for repeatable rows and table-level actions, it is offered in the row / table options menu (⋯) as "Mark as sensitive/confidential"
if N/A is already active, user must confirm replacing N/A with Omitted
when Omitted is active:
the normal answer input is hidden
the N/A control cannot be used: on standard question cards a visible N/A switch (policy-enabled or policy-disabled) remains visible but disabled; on desktop B3 the N/A switch also remains visible but disabled; compact and other specialized layouts may hide it (visual details in docs/13_ui_visual_pattern.md, Section 5)
the question is displayed as readonly in normal answering flow
inline feedback may explain that the answer was marked sensitive / confidential

Standard question card N/A visibility:

Where a standard full-mode question card renders Omit but its effective policy prohibits N/A, the N/A switch may be visible in a disabled state. It does not permit the N/A answer state and cannot initiate an N/A mutation. When both policy actions are prohibited, neither control is introduced under this standard presentation rule. The detailed visibility matrix and structural exceptions are defined in docs/13_ui_visual_pattern.md, Section 13.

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

23.1 Omitted Disclosure Summary

Current datapoint:

ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation

Location:

B1

Current behavior:

- generated automatically
- derived from current omitted disclosure_answer rows
- displays reporting sections
- each section appears only once
- ordered by reporting structure

Example output:

B6 – Water
B10 – Workforce – Remuneration, collective bargaining and training

If no omitted disclosures exist:

None

The summary displays reporting sections rather than technical datapoint identifiers.

24. Omitted Summary Datapoint

Current datapoint:

ListOfOmittedDisclosuresDeemedToBeClassifiedOrSensitiveInformation

Current behavior:

- auto-generated
- stored in value_text
- displays reporting sections containing omitted disclosures
- each reporting section appears only once
- ordered according to reporting structure

Example:

B6 – Water
B10 – Workforce – Remuneration, collective bargaining and training

If no omitted disclosures exist:

None

The summary is generated from current disclosure_answer rows where:

value_jsonb.omitted_sensitive = true

The summary intentionally displays reporting sections rather than technical datapoint identifiers.

The omitted-disclosures summary uses a dedicated stable section-label mapping:

`OMITTED_DISCLOSURES_SECTION_LABELS`.

These labels intentionally retain their existing longer-form disclosure wording and are independent of the shortened user-facing section titles.

The mapping participates in persisted summary text and must not be changed as part of presentation-only section renaming.

Existing historical answer values must remain compatible.

Application-owned Additional Information sections retain their established summary labels.

Example:

Additional information — Environment

Internal application section codes, such as BENA, must not be exposed in the omitted-disclosures summary.

Important:

The old longer-form title in this example is intentional.

Do not replace it with "Additional info – Environment".

Synchronization outcome (current implementation):

The client summary synchronization reports success only after the summary was persisted; an unresolved summary question is a failure.
B7 Waste and Relevant Materials use this outcome to keep their recovery Retry; other existing callers have not migrated to it.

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
25.1.1 Lookup-backed Selection Pattern

Large controlled-value datasets use the shared lookup architecture.

Current lookup-backed datasets include:

- Country
- NACE
- Waste Type
- Pollutant

Persistence model:

- UI displays translated labels
- disclosure_answer stores canonical option_code values

Examples:

Country:

Display:
Slovakia

Stored:
SK

NACE:

Display:
C2562 – Machining

Stored:
C2562

Important:

Translated labels are presentation-only.

Canonical option_code remains the authoritative stored answer value.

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

25.4 B4 Pollutant Table Product Pattern

B4 pollutant disclosure uses a repeatable table-style UX pattern with projection-based completion semantics.

The pollutant table is backed by these datapoints:

- TypeOfPollutant
- AmountOfEmissionToAir
- AmountOfEmissionToWater
- AmountOfEmissionToSoil

Lookup source:

pollutant
EFRAG_VSME_2025

Product behavior:

- pollutant selection uses shared lookup architecture
- users search by label
- persistence stores canonical pollutant code
- display uses lookup label

Additional public metadata datapoints remain outside the pollutant-table projection:

- PubliclyAvailableDisclosure
- URLOrLinkToThePubliclyAvailableDisclosure

Their completion behavior follows their own interaction rules, including conditional-child activation for URLOrLinkToThePubliclyAvailableDisclosure.

Important product rule:

The pollutant table behaves as one logical disclosure flow for UX purposes,
but persistence authority remains datapoint-based.

Completion semantics are projection-based and are intentionally different from raw datapoint counting.

25.4.1 ACTIVE Medium Semantics

Air / Water / Soil become completion-active only when at least one COMPLETE repeatable pollutant row exists for the corresponding medium.

A COMPLETE row requires:

- TypeOfPollutant answered
- corresponding medium datapoint answered
- same repeatable_instance_id

Examples:

Air row:

- TypeOfPollutant
- AmountOfEmissionToAir

Water row:

- TypeOfPollutant
- AmountOfEmissionToWater

Soil row:

- TypeOfPollutant
- AmountOfEmissionToSoil

Partial rows must not activate completion scope.

25.4.2 Partial Draft Rows

Incomplete rows are treated as transient draft editing state.

Examples:

- pollutant selected but amount missing
- amount entered but medium missing
- partially edited row not yet persisted

Such rows:

- do not count as Missing
- do not count as Answered
- do not activate Air/Water/Soil completion scope
- may disappear after refresh if not persisted

Important clarification:

Completion semantics apply only to persisted completion-bearing disclosure state.

25.4.3 Empty Table Projection

If:

- no COMPLETE pollutant rows exist
AND
- all three media are not explicit N/A

then the pollutant table contributes one synthetic Missing projection.

Result:

- Total +1
- Missing +1

Purpose:

represent “pollutant disclosure not started yet” without forcing all three media datapoints into Missing state.

This synthetic projection exists only in completion semantics.

No synthetic disclosure_answer row is stored.

25.4.4 Table-Level N/A

If all three media datapoints are explicitly marked N/A:

- AmountOfEmissionToAir
- AmountOfEmissionToWater
- AmountOfEmissionToSoil

then completion semantics become:

- Air = N/A
- Water = N/A
- Soil = N/A

Result:

- Total +3
- N/A +3
- Missing +0

This differs intentionally from the synthetic empty-table projection because explicit N/A represents deliberate user intent.

25.4.5 Medium Aggregation Semantics

Multiple rows for the same medium do not multiply completion totals.

Example:

Three Air rows still count as:

- Air Total +1
- Air Answered +1

Completion semantics track disclosure coverage per medium, not row count.

25.4.5.1 Pollutant Reuse Across Media

The same pollutant may be reported across multiple media.

Examples:

- Benzene + Air
- Benzene + Water
- Benzene + Soil

This is intentional.

Duplicate-prevention applies only within the same logical row.

No global pollutant uniqueness rule exists across media.

25.4.6 Public Metadata and Conditional URL

PubliclyAvailableDisclosure remains a normal independent completion-bearing datapoint outside the pollutant-table projection.

URLOrLinkToThePubliclyAvailableDisclosure also remains outside the pollutant-table projection, but it is a conditional child of PubliclyAvailableDisclosure.

The URL becomes completion-active only when the effective factual parent answer activates it.

Example:

PubliclyAvailableDisclosure = Yes
URL empty

Result:

- parent Answered
- URL Missing

If the effective parent answer does not activate the URL, the URL is INACTIVE and excluded from completion.

Approved content interpretation (informed by VSME B4, paragraph 32; EFRAG does not explicitly define the Yes / No answer mapping for partial publication):

PubliclyAvailableDisclosure may be answered Yes when some or all of the required pollutant emissions information is publicly available
the user then provides the relevant references and reports the remaining required information in the pollutant table
the URL child retains its existing conditional activation

The catalogue content migration database/update_b4_public_disclosure_content.sql changed question and helper wording only; it did not change activation, policy or completion. Visual and content-ownership details: docs/13_ui_visual_pattern.md, Section 23.1.

The documented CTA projection rules above are unchanged. Whether reference-only reporting (all required information already publicly available, no populated table) should satisfy B4 completion remains an open product decision.

25.4.7 Current UX Nuance

B4 repeatable pollutant table may temporarily require refresh/revalidation before sticky-header and section counters visually reconcile with authoritative CTA RPC totals.

Authoritative RPC state remains correct.

This is currently treated as acceptable UI synchronization debt rather than completion-authority inconsistency.

Manual QA after the B4 desktop redesign again observed that counters may require a page refresh after a new medium is added. The redesign did not change or resolve this synchronization behavior.

25.4.8 Amount Input and Medium Change

Amount uses the shared numeric contract (docs/04_answer_contract.md, Section 1A) in both B4 rendering paths:

- validated before any instance creation, clear or save
- invalid input keeps the draft with field feedback
- zero is valid; the existing negative-value behavior is preserved (negative values are accepted)
- empty input on an unpersisted draft row creates no instance
- clearing a persisted Amount uses the existing save_repeatable_b4_pollutant_answer clear (p_clear)
- the value is saved under the selected medium's datapoint (AmountOfEmissionToAir / Water / Soil)
- a failed save is shown as not saved and is never marked as saved

Medium change:

- active (non-grouped) path: validate, clear the previous medium's Amount, then save under the new medium. This is not atomic: a failed clear keeps the previous selection; if the clear succeeded and the new save failed, the previous value is not restored and the new medium is kept for a subsequent Amount retry.
- legacy grouped path: validate (invalid input reverts the selection), then save under the new medium. The previous medium's answer is not cleared (docs/09_known_limits.md, item 33).

The pollutant lookup, repeatable identity, synthetic completion, ACTIVE medium rules, table N/A, public disclosure metadata and the desktop layout are unchanged.

25.5 B5 Biodiversity-Sensitive Sites Product Pattern

B5 biodiversity-sensitive sites use a repeatable table-style UX pattern linked to B1 Sites.

The B5 biodiversity table behaves as a custom logical disclosure flow for UX purposes,
while persistence authority remains datapoint-based.

The table currently consumes these datapoints:

- AreaOfSiteInBiodiversitySensitiveArea
- SiteLocatedInABiodiversitySensitiveArea
- SiteLocatedNearABiodiversitySensitiveArea

These datapoints are intentionally projected into a custom table UX rather than standalone question cards.

All other B5 fact datapoints continue through normal generic rendering flow.

This avoids section-specific allowlist rendering for ordinary facts.

Guidance integration:

The active grouped B5 table uses the real AreaOfSiteInBiodiversitySensitiveArea question as its Guidance context.

This is a presentation-only selection mechanism. It does not turn the table into a new datapoint, merge its three underlying datapoints or alter the specialized CTA completion projection.

Visual and alignment contracts: docs/13_ui_visual_pattern.md, Sections 25 and 33.5.

25.5.1 B1-linked Site Selection

B5 biodiversity rows are linked to existing B1 Site repeatable rows.

Users do not manually type site names.

Selection source:

B1 Sites repeatable instances

Current product rules:

- one B1 site may only be linked once in B5
- duplicate site assignment is not allowed
- if all B1 sites are already used:
  - Add Site action becomes disabled

Expected helper behavior:

If no B1 sites exist yet:

“New sites can be added in B1 – Basis for preparation.”

If all sites are already linked:

“All available B1 sites are already selected.”

25.5.2 Relation Semantics

Each B5 biodiversity row represents exactly one biodiversity relation.

Supported relations:

- In biodiversity-sensitive area
- Near biodiversity-sensitive area

The same row must not simultaneously represent both relations.

Reason:

The VSME/EFRAG interpretation treats these as mutually exclusive disclosure relationships for one logical site relation entry.

Product behavior:

relation is implemented as mutually exclusive single-select state.

25.5.3 Repeatable Persistence Model

B5 rows use repeatable persistence semantics.

Persistence entities:

- report_repeatable_instance
- disclosure_answer.repeatable_instance_id

Each logical B5 row may persist multiple underlying disclosure_answer rows sharing the same repeatable_instance_id.

Important clarification:

The logical table row is a UX projection only.

Persistence authority remains per datapoint answer row.

25.5.4 Delete Behavior

Delete semantics depend on persistence state.

Draft/local rows:

- may be deleted client-side only
- do not require server delete

Persisted rows:

- must be deleted through authoritative RPC flow
- delete removes:
  - report_repeatable_instance
  - associated disclosure_answer rows

Important product expectation:

Deleted persisted rows must not reappear after refresh/revalidation.

25.5.5 Omitted / N/A Semantics

B5 supports both:

- N/A
- Omitted (Sensitive / Confidential)

Normal answer-state priority remains:

Omitted > N/A > Answered > Missing

Important product behavior:

Omitted preserves underlying typed values by default.

Removing Omitted restores normal answer-state interpretation of preserved values.

Additional product rule:

Table-level N/A interaction may be disabled when omitted rows exist.

Reason:

avoid conflicting disclosure semantics inside one logical disclosure flow.

25.5.6 Land Use Grouped Block

B5 Land Use disclosures use grouped-card rendering similar to the Company Size pattern.

Current grouped disclosures include:

- Total sealed area
- Total nature-oriented area on-site
- Total nature-oriented area off-site
- Total use of land

Important clarification:

This is a visual grouping pattern only.

Persistence remains datapoint-based.

Completion authority remains get_vsme_ctas_for_report_v2 and uses the specialized B5 completion projection.

25.5.7 B5 Completion Philosophy

B5 biodiversity-sensitive site disclosures use a specialized CTA completion projection.

Repeatable site instances do not multiply the completion denominator.

Persistence remains datapoint-based, but completion represents disclosure coverage rather than the number of persisted site rows.

Land-use disclosures remain separate generic completion-bearing datapoints.

Land-use disclosures are optional under the current product interpretation.

The MVP does not introduce a fifth Optional answer state.

Where the user chooses not to report an optional land-use disclosure, the existing Not applicable state is used according to the current product guidance.
25.5.8 B5 UX Philosophy

B5 is intentionally lighter-weight than B2/B4.

Target UX feeling:

- simpler
- calmer
- low-friction
- still structurally consistent with the platform

The goal is to guide SMEs through biodiversity disclosure without creating heavy table-management complexity.

25.5.9 Persistence Coordination (current implementation)

- one coordinator per report orders each logical row's actions; the row keeps a stable identity when a draft row becomes a persisted instance, and at most one instance is created per row
- Site, Relation, Area, N/A, Omit and delete are separate actions, each planned from the row's accepted (persisted) values, never from another field's unconfirmed draft
- Site assignment and unlinking use the dedicated set_b5_site_link RPC
- Area is validated with the shared numeric contract before any instance creation or write; an unchanged Area, or an empty Area on an untouched draft, writes nothing
- clearing Area uses the Area-only clear while the row still has a Site or a Relation; a row that would become entirely empty uses the existing full-row clear
- a field error is shown on its own field and is not cleared by an unrelated successful action; a failed Site / Relation / N/A / Omit write reverts that field unless the user edited it again
- a newer edit is never overwritten by an older write's rollback or settlement
- N/A and Omit remain datapoint states; a partial failure is reconciled by a scoped read-back, and a failed read-back is shown as unconfirmed, never as a rollback
- a successful write stays successful when the following CTA or summary refresh fails

Delete:

- an untouched local draft is removed locally
- a delete is ordered after the row's previously admitted actions
- a failed delete keeps the row
- after a confirmed delete, actions queued later for the row do not run, so the row is not recreated

Ordering is client-side only; there is no cross-session serialization and no atomicity across a whole B5 action.
Relation exclusivity, completion rules, the Answer State Policy and the visual design are unchanged.

25.6 B7 Waste Generated Product Pattern

B7 Waste Generated uses a repeatable table-style UX pattern.

The table captures waste generated during the reporting period.

Current waste categories are selected using the shared lookup architecture.

Lookup source:

waste_type
EFRAG_VSME_2025

Persistence model:

- UI displays waste labels (Hazard status · Description · Code)
- the canonical Waste Type code is stored in report_repeatable_instance.axis_identifier and its label in report_repeatable_instance.label; the Waste Type is not a disclosure_answer value

Current raw repeatable waste datapoints include:

- WasteDivertedToRecycleOrReuseMass
- WasteDirectedToDisposalMass
- WasteDivertedToRecycleOrReuseVolume
- WasteDirectedToDisposalVolume

Mass and Volume are separate taxonomy branches.

Unit routing:

- kg / t → Mass branch
- m3 → Volume branch

No separate measurement_mode is persisted.

Mixed Mass / Volume rows are supported.



Product behavior:

- users may add multiple waste rows
- duplicate waste types are prevented
- lookup-backed search is used for waste selection
- repeatable persistence remains datapoint-based

Current derived totals:

- TotalHazardousWasteGeneratedMass
- TotalHazardousWasteGeneratedVolume
- TotalNonHazardousWasteGeneratedMass
- TotalNonHazardousWasteGeneratedVolume
- TotalWasteGeneratedMass
- TotalWasteGeneratedVolume

The legacy datapoints:

- TotalWasteRecycledReusedAndDirectedToDisposalMass
- TotalWasteRecycledReusedAndDirectedToDisposalVolume

are excluded from current CTA completion.

Derived totals are recalculated automatically and persisted as report datapoints.

Completion authority remains CTA v2.

Repeatable rows remain a UX pattern only and do not create a second answer-state model.
Household-type waste exception:

If the business generates only household-type waste, the user may mark the Waste Generated section as Not applicable.

The MVP uses the existing block-level N/A state for this product behavior.

No separate household_waste_only datapoint or metadata flag is persisted.

25.6.1 Waste Aggregation and Confidentiality

Per branch (Mass in t, kg converted; Volume in m3):

- Hazardous total: rows whose persisted label classifies as Hazardous; 0 when only Non-hazardous rows have values; otherwise empty
- Non-hazardous total: rows whose label classifies as Non-hazardous; otherwise empty
- overall total: every value of the branch; otherwise empty
- known non-N/A numeric values of a branch contribute to its sum, including values marked Omitted; zero is a valid value
- an ordinary missing quantity does not invalidate an otherwise calculable total; without any eligible numeric value the total normally stays NULL
- an Omitted raw input propagates confidentiality: the affected derived total(s) of its branch are persisted with value_jsonb.omitted_sensitive = true
- an Omitted raw input without a known numeric value makes the affected total(s) of its branch NULL and Omitted
- the other Mass / Volume branch is independent
- a stored total value may coexist with omitted_sensitive; the UI and export never disclose it
- an Omitted raw input protects all three totals of its branch

25.6.2 Waste Table N/A

- activation marks the raw answers and all six totals N/A and removes conflicting Omitted flags; rows and values are preserved
- removal clears N/A and the server recomputes once; previous Omitted flags are not restored
- the confirmed result is applied; there is no second client recompute

25.6.3 Waste Persistence and Recovery

- quantities need a unit, are non-negative (zero is valid) and use the shared numeric input contract; a unit change relabels accepted quantities without converting them
- row Omit / unomit is one atomic server RPC (both raw answers of the row's branch plus the recompute); success requires a confirmed true response
- an unconfirmed Omit / unomit (lost response or refusal) keeps the row's values concealed and shows the recovery Retry; a successful unrelated operation does not clear it
- totals are concealed while an operation is pending, data is loading, or a synchronization / recovery error is shown
- Retry reads the authoritative raw Omitted state first; if that read fails, nothing else runs. After a confirmed read it recomputes and refreshes only when table N/A is confirmed inactive (refresh-only when table N/A is active or unknown) and then synchronizes the Omitted summary. It never replays the original action
- every confirmed deletion of a persisted row synchronizes the Omitted summary, whatever the local row's Omitted flag

25.6.4 Waste Type Selection

- the selection shown while saving is pending; the accepted Waste Type changes only after the row context update returns the row's own ID
- a new row is created blank first and then receives the Waste Type through the context update, which rejects a code already used in another row
- selecting the same code again, or leaving the selector, saves nothing
- Waste Type changes are refused while the row or table is N/A or the row is Omitted
- a confirmed change runs the existing recompute and refresh
- an ambiguous outcome is checked by one read-back of the row context; if that read-back fails, the row's selector is locked with a reload message until the rows are reloaded (queued selections and Retry do not unlock it)

25.7 B7 Relevant Materials Product Pattern

B7 Annual mass-flow of relevant materials uses a repeatable table-style UX pattern.

The table is intended for undertakings that operate in sectors with significant material use (for example manufacturing, construction, packaging, or similar material-intensive activities).

If the disclosure is not relevant, the user may mark the table as Not applicable.

The table is backed by repeatable persistence semantics while disclosure authority remains datapoint-based.

Current datapoints:

- NameOfMaterialUsed
- WeightOfMaterialUsed
- VolumeOfMaterialUsed

Derived datapoints:

- TotalMassOfMaterialUsed
- TotalVolumeOfMaterialUsed

25.7.1 Repeatable Table Structure

The table is implemented using:

- report_repeatable_instance
- disclosure_answer.repeatable_instance_id

Each logical table row represents one key material used by the undertaking.

Current columns:

- Row ID
- Name of key material
- Unit
- Amount
- Actions

Users may:

- add rows
- edit rows
- delete rows
- mark rows as Omitted

The table supports standard table-level Not applicable behavior.

25.7.2 Unit Semantics

Supported units:

- kg
- t
- m3

Mass branch:

- WeightOfMaterialUsed
- units: kg or t

Volume branch:

- VolumeOfMaterialUsed
- unit: m3

Product rule:

A row belongs to exactly one branch.

kg and t are treated as Mass inputs.

m3 is treated as a Volume input.

25.7.3 Derived Totals

The table maintains two derived totals:

Mass:

- TotalMassOfMaterialUsed

Volume:

- TotalVolumeOfMaterialUsed

Mass and Volume totals remain separate derived taxonomy branches.

Unit routing determines the applicable branch:

- kg / t → Mass
- m3 → Volume

Numeric zero remains a valid value.

Unit normalization and canonical aggregation behavior must follow the deployed server-side recompute contract and must not be inferred client-side.
Derived metadata:

{
  "source": "system",
  "derived": true,
  "derived_from": "B7_RELEVANT_MATERIALS_TABLE"
}

Derived totals are persisted server-side and are part of the report snapshot.

25.7.4 Omitted Semantics

Rows support Omitted (Sensitive / Confidential).

Product behavior:

- omitted values remain preserved
- removing Omitted restores normal answer-state interpretation
- known non-N/A numeric values of a branch contribute to its sum, including values marked Omitted; zero is a valid value
- an ordinary missing quantity does not invalidate an otherwise calculable total; without any eligible numeric value the total normally stays NULL
- an Omitted raw input propagates confidentiality: the affected derived total(s) of its branch are persisted with value_jsonb.omitted_sensitive = true
- an Omitted raw input without a known numeric value makes the affected total(s) of its branch NULL and Omitted
- the other Mass / Volume branch is independent
- a stored total value may coexist with omitted_sensitive; the UI and export never disclose it

Examples (overall branch total):

100 + 50 → 150, answered
100 + 50 (Omitted) → 150, Omitted
100 + unknown (Omitted, no value) → NULL, Omitted
100 + ordinary Missing → 100, answered
0 → 0, answered

This behavior is B7-specific and must not be generalized to other derived datapoints.
25.7.5 Not Applicable Semantics

The table supports table-level Not applicable.

Behavior:

- rows are hidden
- stored values are preserved
- repeatable rows are preserved
- derived totals receive na = true

Removing Not applicable restores the preserved values and rows and recomputes the totals once; Omitted flags replaced by N/A at activation are not restored.

25.7.6 UX Behavior

Current UX behavior:

- Add row action available
- Row-level actions menu available
- clicking outside an open row menu closes the menu
- Row ID displayed for user orientation
- totals displayed below the table

Current helper guidance:

The table should be completed only when material-flow reporting is relevant to the undertaking.

If not relevant, the user should mark the table as Not applicable.

25.7.6.1 Persistence (current implementation)

- one optional material name and one quantity per row; the quantity goes to WeightOfMaterialUsed (kg / t) or VolumeOfMaterialUsed (m3)
- the name and the quantity are written by one RPC; because an empty name deletes the stored name, amount, clear and unit writes always pass the latest confirmed name, never an unsaved draft
- a unit change relabels the confirmed amount through the same RPC, which removes the other branch's answer
- name changes update the row context (duplicate names are rejected) and then the name answer; a partial outcome is reconciled by read-back
- Omit / unomit writes the branch answer's flag, then the server recomputes and the Omitted summary is synchronized; this sequence is not atomic, and while its outcome is unconfirmed the affected totals stay concealed
- every confirmed deletion of a persisted row synchronizes the Omitted summary, also when the row was not marked Omitted; a later recompute or summary failure does not undo the deletion
- the row Retry reads back and reconciles the affected persisted row, without replaying the write or recomputing the totals
- the table-sync Retry recomputes and refreshes the totals when table N/A is confirmed inactive (refresh-only when table N/A is active or unknown) and synchronizes the Omitted summary; it never repeats a row write

25.7.7 Completion Philosophy

B7 Relevant Materials uses a datapoint-specific CTA completion projection.

Raw repeatable datapoints:

- NameOfMaterialUsed
- WeightOfMaterialUsed
- VolumeOfMaterialUsed

do not directly drive CTA completion.

Completion-bearing outputs are the eligible derived datapoints:

- TotalMassOfMaterialUsed
- TotalVolumeOfMaterialUsed

Mass and Volume branch eligibility is based on whether the corresponding raw numeric branch has been used.

A raw numeric value of 0 still activates the branch.

Because N/A and Omitted preserve underlying typed values, those overlays do not by themselves deactivate a branch that has already been used.

If neither Mass nor Volume branch has been used, both derived branches remain in scope as Missing.

If only one branch has been used, only that branch remains completion-active.

If both branches have been used, both remain completion-active.

An explicit N/A or Omitted state on a derived total remains authoritative according to normal answer-state precedence.

Completion authority remains get_vsme_ctas_for_report_v2.

25.8 B8 Workforce Product Pattern
Employee Basis

B8 workforce disclosures must use the same employee basis selected in Section B1.

The selected basis is displayed through a read-only banner showing:

Employee metric (Headcount or FTE)
Counting method (End of reporting period (EOP) or Average during reporting period (AOP))

The banner is informational and does not automatically populate workforce disclosures. B1 remains authoritative for the basis.

Contract Type

Workforce is split between:

Permanent contract employees
Temporary contract employees

Users provide the number of permanent contract employees.

Temporary contract employees are calculated automatically using the employee count reported in Section B1 (B1 total − Permanent).

The derived value is persisted by the server: Omitted when B1 or Permanent is Omitted, otherwise N/A when either is N/A, otherwise Missing when an input is missing or Permanent exceeds the B1 total, otherwise calculated (docs/04_answer_contract.md).

Permanent cannot exceed an available Answered B1 total.

Gender

Workforce is split into:

Male
Female
Other
Not reported

Users provide Male, Female and Other counts.

Not reported is calculated automatically using the employee count reported in Section B1 (B1 total − Male − Female − Other).

The derived value is persisted by the server with the same precedence (Omitted > N/A > calculated or Missing); missing inputs or a breakdown above the B1 total persist Missing, never a stale value.

A new or worsening excess above the B1 total is refused; an already excessive accepted breakdown may be reduced step by step, and the warning remains until the sum fits.

Country of Employment

Country of employment is collected through a repeatable table.

Rules:

Multiple countries may be reported.
Duplicate countries are not allowed.
Country values use canonical country codes.
Country breakdown is reported only when employees are present in more than one country.

For a single-country workforce, Country may be marked N/A.
N/A and Omit apply to the whole Country table (never to individual countries); N/A is an explicit choice, not inferred from the rows entered.
Employee counts may be decimal (non-negative, at most four decimal places).
The allocation summary compares the exact sum of complete rows with the B1 employee count; it is informational and never blocks saving.
The last populated or drafted row can be deleted; one empty row remains.
Users may continue completing the table even if B1 employee count is unavailable.
Country completion follows the existing CTA rule (at least one saved row with both a country and an employee count, subject to the table state), not allocation equality and not the completeness of every visible row.
Employee Turnover Rate

The official VSME disclosure is EmployeeTurnoverRate.

To improve usability, the UI collects:

Employees at the beginning of the reporting period
Employees at the end of the reporting period
Employees who left during the reporting period

The platform calculates:

Average employees
Employee turnover rate

The calculated turnover rate is stored as the official disclosure value.

Average employees = (beginning + end) / 2; turnover rate = left / average × 100. A missing input or a non-positive average gives no rate; there is no 100% cap. The displayed rate is the persisted official value; Average employees is display-only.
Applicability rule:

EmployeeTurnoverRate is required when the undertaking has at least 50 employees according to the B1 employee-count method.

Below that threshold, N/A is allowed.

Average employees is displayed for transparency and consistency checks but is not itself a reported disclosure.

Consistency Check

The turnover card includes a non-blocking consistency check against workforce data reported in Section B1.

The consistency check is informational only and does not affect:

completion status
validations
exports

Its purpose is to help users identify potentially inconsistent workforce reporting across sections.

Comparison: with the AOP counting method, beginning + end is compared with twice the B1 employee count; with EOP, end is compared with the B1 employee count; with an unknown method the check remains undetermined. Comparisons are exact.

The consistency feedback does not independently participate in completion and is not exported.

Country and Turnover do not automatically become Omitted when the B1 employee count is Omitted; the UI shows the existing advisory warning.

25.9 B9 Workforce Health & Safety Product Pattern

B9 Workforce Health & Safety collects basic health and safety indicators for the reporting period.

Current datapoints:

* Number of recordable work-related accidents
* Number of fatalities as a result of work-related injuries and work-related ill health
* Rate of recordable work-related accidents in the reporting period

Accident Count

Users provide the number of recordable work-related accidents.

This is a normal integer disclosure datapoint.

It supports:

* Answered
* N/A
* Omitted
* Missing

Fatalities

Users provide the number of fatalities as a result of work-related injuries and work-related ill health.

This is a normal integer disclosure datapoint.

It supports:

* Answered
* N/A
* Omitted
* Missing

Hours/FTE Parameter

The UI collects:

* Number of hours worked by one full-time employee in the reporting period

This is a calculation parameter only.

It is not:

* a disclosure_question
* a completion datapoint
* an exported datapoint

Default value:

2000

The value is persisted inside the derived accident-rate datapoint metadata.

Example:

{
"source": "system",
"derived": true,
"hours_per_fte": 1900,
"b1_workforce_value": 120,
"total_hours_worked": 228000
}

Derived Accident Rate

The official derived datapoint is:

RateOfRecordableWorkRelatedAccidentsInTheReportingPeriod

Formula:

Accident rate =
(Number of recordable accidents / Total hours worked) × 200,000

Total hours worked =
B1 workforce × Hours/FTE

EFRAG basis:

200,000 hours =
100 FTE × 2,000 hours/FTE/year

The derived accident rate is persisted in disclosure_answer.value_numeric.

NA / Omit Behavior

The accident rate has no separate user-facing NA or Omit toggle.

Its effective state is derived from source values.

Rate becomes N/A when:

* recordable accidents are marked N/A
* B1 workforce source is N/A

Rate becomes Omitted when:

* recordable accidents are Omitted
* B1 workforce source is Omitted

Priority:

Omitted > N/A > Calculated > Missing

If required inputs are missing or NULL, the derived rate becomes Missing.

The previous calculated value must not remain active when required inputs are unavailable.

Expected helper message:

The accident rate cannot be calculated because one or more required source values are unavailable (Section B1 workforce data or recordable accidents).

25.10 B10 Workforce Remuneration, Training and Collective Bargaining Product Pattern

B10 covers workforce remuneration, training hours and collective bargaining disclosures.

Current B10 disclosures:

* Pay gap between female and male employees
* Annual training hours by gender
* Collective bargaining coverage
* Minimum wage compliance

EmployeeTurnoverRate is not part of B10.

Employee turnover is implemented in B8.

25.9.1 Pay Gap

The official datapoint is:

PercentageGapInPayBetweenFemaleAndMaleEmployees

To improve usability, the UI collects calculation parameters:

* Average hourly pay level of male employees
* Average hourly pay level of female employees

These inputs are calculation parameters only.

They are not:

* standalone disclosure questions
* completion datapoints
* exported datapoints

Formula:

Pay gap (%) =
((Male hourly pay − Female hourly pay) / Male hourly pay) × 100

The calculated pay gap is stored in:

PercentageGapInPayBetweenFemaleAndMaleEmployees.value_numeric

Calculation inputs are stored in value_jsonb.

Example:

{
"source": "system",
"derived": true,
"male_hourly_pay": 15,
"female_hourly_pay": 20
}

The Pay Gap card shows:

* calculation inputs
* calculated pay gap
* methodology

If NA or Omit is active:

* calculation inputs are hidden
* calculated result is hidden
* methodology is hidden
* state message is shown

Expected messages:

Marked as Not applicable (answer preserved).

Omitted due to sensitive/confidential information.

25.9.2 Training Hours by Gender

Training hours are reported by gender category.

Current datapoints:

* AverageNumberOfAnnualTrainingHoursPerMaleEmployee
* AverageNumberOfAnnualTrainingHoursPerFemaleEmployee
* AverageNumberOfAnnualTrainingHoursPerOtherGenderEmployee
* AverageNumberOfAnnualTrainingHoursPerNonReportedGenderEmployee

The UI renders these as a compact table.

Rows:

* Male
* Female
* Other
* Not reported

Each row supports:

* numeric input
* unit from RPC, expected hours
* row-level N/A
* row-level Omit

Training-hour gender categories follow the workforce breakdown reported in Section B8.

No overall average annual training-hours datapoint is currently represented in the platform catalog.

Therefore, the platform does not currently calculate, store or export an overall company-wide average training-hours value.

25.9.3 Collective Bargaining Coverage

The official datapoint is:

PercentageOfEmployeesCoveredByCollectiveBargainingAgreements

To improve usability, the UI collects:

* Number of employees covered by collective bargaining agreements

This input is a calculation parameter only.

It is not:

* a standalone disclosure question
* a completion datapoint
* an exported datapoint

The denominator comes from Section B1 workforce.

Formula:

Coverage (%) =
(Employees covered by collective bargaining agreements / Total workforce provided in Section B1) × 100

The calculated percentage is stored in:

PercentageOfEmployeesCoveredByCollectiveBargainingAgreements.value_numeric

Calculation inputs are stored in value_jsonb.

Example:

{
"source": "system",
"derived": true,
"covered_employees": 10,
"b1_workforce_value": 120
}

If B1 workforce is missing, NULL, N/A or Omitted, the coverage rate cannot be calculated.

If the number of covered employees is missing, the derived coverage value becomes Missing.

If covered employees exceed B1 workforce, the UI may show a calm non-blocking warning.

If NA or Omit is active:

* calculation inputs are hidden
* calculated result is hidden
* methodology is hidden
* state message is shown

25.9.4 Minimum Wage Compliance

The official datapoint is:

EmployeesReceivePayEqualOrAboveMinimumWageDeterminedByNationalLawOrCollectiveAgreement

This is a standalone select disclosure.

Allowed values:

* Yes
* No

Not applicable is not a dropdown value.

N/A is handled only through the normal N/A toggle.

Omitted is handled through the normal Omit action.

25.9.5 B10 Catalog Alignment

B10 datapoint catalog alignment:

* PercentageGapInPayBetweenFemaleAndMaleEmployees belongs to B10.
* PercentageOfEmployeesCoveredByCollectiveBargainingAgreements belongs to B10.
* Minimum wage compliance belongs to B10.
* All four training-hour gender datapoints belong to B10.
* EmployeeTurnoverRate belongs to B8.

25.11 B11 Convictions and Fines Product Pattern

B11 covers convictions and fines related to violations of anti-corruption and anti-bribery laws.

Current datapoints:

* TotalNumberOfConvictionsForTheViolationOfAntiCorruptionAndAntiBriberyLaws
* TotalAmountOfFinesForTheViolationOfAnticorruptionAndAntibriberyLaws

Implementation

B11 uses standard question-card rendering.

There is:

* no gate question
* no wrapper card
* no repeatable table
* no parent-child logic
* no derived datapoints

Users report the values directly.

Convictions

Users provide the total number of convictions related to violations of anti-corruption and anti-bribery laws during the reporting period.

If no convictions occurred, the expected value is:

* 0

Fines

Users provide the total amount of fines related to violations of anti-corruption and anti-bribery laws during the reporting period.

If no fines occurred, the expected value is:

* 0

Units

Current units:

* TotalNumberOfConvictionsForTheViolationOfAntiCorruptionAndAntiBriberyLaws → count
* TotalAmountOfFinesForTheViolationOfAnticorruptionAndAntibriberyLaws → report currency (currently EUR in the catalog)

NA / Omit Behavior

Both datapoints support normal answer-state behavior:

* Answered
* N/A
* Omitted
* Missing

Completion semantics follow standard CTA v2 rules.

B11 completion total = 2.

25.12 Additional Information Product Pattern

The four VSME "Disclosure of any other..." datapoints are presented as
independent product sections.

Current sections:

- Additional info – General
- Additional info – Environment
- Additional info – Social
- Additional info – Governance

These sections use normal section navigation, completion tracking and
report persistence.

Each section currently contains a single narrative disclosure.

Rendering uses the standard question-card layout.

The input control is a multiline textarea to support longer narrative
disclosures.

The sections participate in completion exactly like every other reporting
section.

Answer-state semantics remain unchanged:

- Answered
- N/A
- Omitted
- Missing

Completion authority remains CTA v2.

END OF DOCUMENT