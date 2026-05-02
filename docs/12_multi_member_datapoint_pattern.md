MULTI-MEMBER DATAPOINT PATTERN

Purpose

Some VSME datapoints require dimensional breakdowns.

Example:

Energy consumption split into:

renewable
non-renewable
total

This pattern appears in multiple ESG areas:

energy
emissions
waste
water
revenue segmentation

The system implements this using member datapoints + aggregate datapoints.

This document defines the architecture pattern used across the platform.

1. Concept

A breakdown consists of:

member datapoints
aggregate datapoint

Member datapoints represent specific qualified facts.

Aggregate datapoint represents the combined value.

Example:

Electricity consumption.

Member datapoints:

EnergyConsumptionFromElectricity_RenewableEnergyMember
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromElectricity

2. Datapoint categories

Two datapoint categories exist.

2.1 Aggregate datapoint

Represents the total metric for a category.

Example:

EnergyConsumptionFromElectricity

Stored as:

value_numeric

Unit example:

MWh

Answer type:

numeric

Aggregate datapoints:

represent totals
are exported
may be computed from members
may also be entered directly depending on reporting mode

Additional clarification:

Aggregate datapoints are fact datapoints and:

may carry completion semantics
may be counted in CTA completion dataset if ACTIVE
may be marked as N/A or Omitted if product logic allows

2.2 Member datapoint

Represents a qualified numeric fact.

Example:

EnergyConsumptionFromElectricity_RenewableEnergyMember
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Stored as:

value_numeric

Unit example:

MWh

Important clarification:

Despite the name "Member", these datapoints are numeric facts, not text dimension labels.

They correspond to specific values in the VSME taxonomy.

Member datapoints:

contain numeric values
contribute to aggregates
are stored as standard answers
follow the same persistence rules as other datapoints

Additional clarification (CRITICAL):

Member datapoints may be:

fact datapoints (completion-bearing)
OR
technical datapoints (non-completion-bearing)

This distinction is determined by:

datapoint_kind

Rules:

fact datapoints → may count toward completion
xbrl_technical datapoints → must NOT count toward completion

Additional clarification:

Technical member datapoints may still be useful for deterministic render structure or XBRL-style dimensional layout,
but they must not become standalone completion-bearing questions merely because the UI renders them in a table.

3. Example — B3 Energy section

Rows:

Electricity purchased
Self-generated electricity
Fuels

Columns:

Renewable
Non-renewable
Total

Grand total displayed below the table.

Datapoint mapping

Electricity row:

Member datapoints:

EnergyConsumptionFromElectricity_RenewableEnergyMember
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromElectricity

Self-generated electricity row:

Member datapoints:

EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember
EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromSelfGeneratedElectricity

Fuels row:

Member datapoints:

EnergyConsumptionFromFuels_RenewableEnergyMember
EnergyConsumptionFromFuels_NonRenewableEnergyMember

Aggregate datapoint:

EnergyConsumptionFromFuels

Grand total datapoint:

TotalEnergyConsumption

4. UI input structure

The UI renders breakdowns as tables.

Example layout:

            Renewable   Non-renewable   Total  
Electricity x x x
Self-generated x x x
Fuels x x x

Total x

The UI internally tracks values as structured state.

Example UI state model:

{
electricity: {
renewable: number | null,
nonRenewable: number | null,
total: number | null
},
selfGenerated: {
renewable: number | null,
nonRenewable: number | null,
total: number | null
},
fuels: {
renewable: number | null,
nonRenewable: number | null,
total: number | null
}
}

Additional clarification:

This UI state is projection-only.

Source of truth remains:

disclosure_answer (per datapoint)
RPC datasets

UI state must never redefine:

completion
scope
answer-state

Additional clarification:

The table layout is a rendering abstraction.

It does not create a new storage model.

It does not create a row-level completion model.

It does not replace the underlying datapoint-level answer contract.

5. Calculation rules

Two interaction modes exist.

Detail mode

Members drive totals.

renewable + nonRenewable → subtotal

Subtotal contributes to grand total.

Total entry mode

User may enter total directly.

Member values may remain empty.

This allows simplified reporting when detailed data is unavailable.

Additional clarification:

The UI may guide the user into one mode at a time to avoid conflicting data entry,
but the database itself still stores values per datapoint.

6. Aggregate calculation

Row subtotal logic:

subtotal = renewable + nonRenewable

Grand total logic:

sum of all row subtotals

Rows with NULL subtotal are ignored.

If totals are entered directly, member sums are not enforced.

The system prioritizes user-entered values.

Additional rule (IMPORTANT – current product behavior)

If member values exist:

→ aggregate datapoint becomes computed / readonly

If aggregate value is manually entered:

→ member inputs may be disabled until cleared

This ensures:

no conflicting data states
deterministic calculation behavior
predictable persistence

Additional clarification:

Computed / readonly presentation is a UI behavior.

The persisted aggregate datapoint remains a normal disclosure_answer row when saved.

7. Persistence strategy

Persistence occurs per datapoint.

Helper abstraction:

persistByDatapoint(datapointId, value)

Logic:

If value == ''
→ clearAnswer()

If value != ''
→ saveAnswer()

All datapoints follow the same answer contract.

Additional rule:

Persistence must NOT:

recompute scope
recompute completion
infer units
modify other datapoints implicitly (except controlled derived sync logic)

Additional clarification:

When composite-card logic updates a derived or aggregate datapoint,
that update must still be treated as a normal answer write to the correct typed column.

Any derived sync must be explicit and deterministic.

It must not be hidden inside generic rendering logic.

8. Clear semantics

Empty string represents clear datapoint.

Implementation:

delete from disclosure_answer
where report_id = ...
and question_id = ...

This ensures deterministic DB state.

Important clarification:

Clearing must NOT:

set N/A automatically
set Omitted automatically

Those are explicit user actions.

Updated clarification:

The historical delete-row behavior above is acceptable only for datapoints where no metadata or ownership state must be preserved.

Current broader answer contract distinguishes between:

non-prefillable fields
prefillable / provenance-sensitive fields

For non-prefillable numeric composite datapoints:

clearing may delete the row
OR may keep a row with NULL typed value

Both are Missing if no N/A or Omitted flag is present.

For prefillable or provenance-sensitive fields:

clearing must NOT delete the row.

Instead:

row remains in DB
typed value is cleared according to datatype
value_jsonb.source = 'user' where the user intentionally cleared the field

Datatype-specific cleared representation:

text / string / select / enum → empty string
numeric / number → NULL
integer → NULL
date → NULL
boolean → NULL

Important clarification:

Most B3 multi-member numeric datapoints are not currently company-profile prefilled.
For those datapoints, delete-row clear behavior may still be acceptable.

However, future reusable multi-member patterns must check whether the datapoint participates in prefill / ownership logic before using delete-row clear behavior.

9. Zero handling

Zero is a valid value.

Important rule:

'0' != ''

Examples:

0 + 0 → subtotal = 0

Zero values must always be persisted.

Additional clarification:

0 must not be confused with NULL.

false-like numeric checks must not be used to determine whether a numeric answer exists.

10. Deterministic DB states

Valid states:

Case A

renewable = 3
nonRenewable = 4
subtotal = 7

Case B

renewable = null
nonRenewable = null
subtotal = null

Case C

renewable = 0
nonRenewable = 0
subtotal = 0

The system allows partial entry.

Example:

renewable = null
nonRenewable = 4
subtotal = null

The UI handles subtotal calculation dynamically.

Additional clarification:

DB does NOT enforce consistency between:

members
aggregate

Consistency is handled at:

UI layer (interaction rules)
optional derived logic

Additional clarification:

A partially entered composite row may be visually incomplete,
but completion semantics must still come from CTA v2 rather than local table interpretation.

11. Debounced persistence

Detail inputs use debounce persistence.

Typical delay:

350 ms

Reasons:

avoid race conditions
reduce DB writes
ensure stable subtotal calculations

Additional clarification:

Debounced persistence must still converge to deterministic DB state.

UI debounce timing must not affect final answer-state classification.

12. Technical datapoints

Some datapoints represent structural XBRL elements.

Examples:

BreakdownOfEnergyConsumptionAxis
BreakdownOfEnergyConsumptionTable

These may appear in RPC datasets but:

are not rendered as UI questions
exist for export structure
may be referenced in grouping metadata

Additional rule:

Technical datapoints:

must have datapoint_kind = 'xbrl_technical'
must NOT count toward completion
must NOT be marked as Omitted
may be required for deterministic render structure

Additional clarification:

Technical datapoints must also not be treated as N/A targets unless explicitly defined by a future product contract.

They are structural, not user answer-state units.

13. Completion semantics (CRITICAL ADDITION)

Multi-member pattern does NOT define its own completion model.

Completion is always derived from:

get_vsme_ctas_for_report_v2

Rules:

only ACTIVE datapoints count
only fact datapoints count
technical datapoints are excluded
Omitted counts as completed
N/A counts as completed

Important:

A single visual table row may represent multiple datapoints.

Completion is still calculated per datapoint, not per row.

UI must never collapse multiple datapoints into a single completion unit.

Additional clarification:

Completed means:

Answered + N/A + Omitted

Missing means:

Total − Completed

where Total is the authoritative CTA completion denominator.

Additional clarification:

A composite table may contain values that are visually grouped together,
but CTA v2 remains the only authority for displayed progress counts.

14. Omitted / N/A behavior in composite cards

Omitted and N/A apply per datapoint.

Rules:

may be applied to aggregate datapoints
may be applied to fact member datapoints
must NOT be applied to technical datapoints

Omitted behavior:

hides input
preserves underlying value
counts as completed

N/A behavior:

marks datapoint as not applicable
counts as completed

Important:

Omitted / N/A must NOT:

propagate automatically across members
propagate automatically to aggregate
redefine calculation logic

Additional clarification:

If a user marks an aggregate datapoint as Omitted,
member datapoints are not automatically Omitted.

If a user marks a member datapoint as Omitted,
the aggregate datapoint is not automatically Omitted.

Any derived reaction must be explicitly defined per product flow.

15. Derived / computed datapoints in multi-member flows

Some aggregate or total datapoints may be computed from member datapoints.

Examples:

row total from renewable + non-renewable
grand total from row totals
GHG totals from Scope 1 / Scope 2 inputs
intensity from emissions / turnover

Current rule:

Derived behavior is not globally standardized across all datapoints.

Default recommendation where no explicit flow-specific rule exists:

If all required inputs are N/A:

→ derived datapoint may become N/A

If some inputs are Missing and not all required inputs are N/A:

→ derived datapoint should be Missing

If an input is Omitted and the value is required for computation:

→ derived datapoint should default to Missing unless datapoint-specific logic says otherwise

Important semantic distinction:

N/A means not applicable.

Omitted means applicable but intentionally withheld.

Therefore:

Omitted must not globally auto-propagate to derived datapoints.

16. Reusability

This pattern is reusable for:

Energy consumption
Water consumption
Waste generation
Scope emissions breakdowns
Revenue segmentation

Future table-style questionnaire inputs should follow this pattern.

Additional reusable implementation rule:

Before reusing this pattern for a new section, confirm:

which datapoints are fact vs xbrl_technical
which datapoints are completion-bearing
which values are user-entered vs computed
whether Omitted / N/A are allowed per datapoint
whether clear should delete row or preserve metadata
whether any fields participate in prefill / ownership logic

Final principle

Breakdown structure is represented by qualified datapoints.

Aggregate datapoints represent totals.

The UI may present them as tables, but the database model remains:

→ flat
→ deterministic
→ datapoint-driven

Additional final rule:

Multi-member UI patterns must never:

redefine scope
redefine completion
redefine answer-state logic

They are purely a rendering abstraction over deterministic datapoint storage.