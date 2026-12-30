# MULTI-MEMBER DATAPOINT PATTERN

## Purpose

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

---

# 1. Concept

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

Important clarification:

A visual row in a table may represent an aggregate datapoint plus related member values.

The visual row is not itself a separate storage or completion model.

The underlying datapoints remain the source of truth.

---

# 2. Datapoint categories

Two datapoint categories exist.

## 2.1 Aggregate datapoint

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

Important clarification:

Not every aggregate datapoint is automatically completion-driving.

Completion inclusion is determined by the authoritative completion dataset.

Some aggregate or row-total datapoints may act as calculation inputs inside a larger product flow and be intentionally excluded from completion.

## 2.2 Member datapoint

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

Additional clarification:

Fact datapoints may also be excluded from completion by explicit product logic.

This should be used sparingly and documented per flow.

Current example:

B3 Energy breakdown row datapoints are treated as optional calculation inputs for TotalEnergyConsumption and are excluded from CTA completion.

---

# 3. Example — B3 Energy section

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

Important current product behavior:

In the current B3 Energy UX, the row aggregate datapoints:

EnergyConsumptionFromElectricity
EnergyConsumptionFromSelfGeneratedElectricity
EnergyConsumptionFromFuels

act as optional calculation inputs for:

TotalEnergyConsumption

They are intentionally excluded from CTA completion.

They do not expose user-facing N/A controls.

They do not expose user-facing Omitted controls.

TotalEnergyConsumption is the completion-driving aggregate datapoint for the Energy card.

Reason:

The user-facing reporting obligation is the aggregate total energy consumption.

The breakdown is a calculation aid.

This avoids creating multiple answer-state decisions for a helper breakdown where one aggregate disclosure decision is expected.

Current persistence (B3 Energy only):

- member datapoints: value_text; row aggregate datapoints and TotalEnergyConsumption: value_numeric
- row aggregates and TotalEnergyConsumption are persisted; only the Renewable / Non-renewable column totals are presentation-only
- writes are planned client-side from the persisted values and executed sequentially through existing answer writes (docs/04_answer_contract.md, B3 Energy Breakdown Storage Contract; docs/01_ARCHITECTURE.md, 3.8.1)

This does not change the generic multi-member model.

---

# 4. UI input structure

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

Additional B3 Energy clarification:

The breakdown table is unnumbered because it is a helper input structure.

Question numbering and answer-state controls belong to the completion-driving TotalEnergyConsumption datapoint, not to the breakdown helper rows. Its visible question numbering is hidden at xl in the approved B3 desktop presentation; internal numbering and question identity remain unchanged.

---

# 5. Calculation rules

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

Additional B3 Energy clarification:

For the B3 Energy card, the modes are mutually exclusive from the user perspective:

If breakdown values exist:

TotalEnergyConsumption becomes computed / readonly.

If no breakdown values exist:

TotalEnergyConsumption can be manually entered.

This prevents two competing sources of truth for the same aggregate disclosure.

---

# 6. Aggregate calculation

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

Additional B3 Energy clarification:

In the current Energy card:

breakdown values compute TotalEnergyConsumption
TotalEnergyConsumption is readonly while breakdown values exist
the user must clear breakdown values to manually enter TotalEnergyConsumption
TotalEnergyConsumption retains its own answer-state controls according to its Answer State Policy (documented policy: allow_na = false, so its N/A control is rendered disabled; Omitted follows the applicable policy)
breakdown rows do not expose N/A or Omitted controls

Expected helper copy:

Computed from energy breakdown

To enter a total value manually, clear the breakdown values first.

---

# 7. Persistence strategy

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

Additional B3 Energy clarification:

Persisted breakdown values are not completion authority.

They may be used to compute and persist TotalEnergyConsumption,
but CTA completion still comes from get_vsme_ctas_for_report_v2.

---

# 8. Clear semantics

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

Additional B3 Energy clarification:

Clearing breakdown values may return the Energy card to manual TotalEnergyConsumption mode.

Clearing breakdown values must not automatically mark TotalEnergyConsumption as N/A or Omitted.

Clearing TotalEnergyConsumption must not automatically clear breakdown values unless a specific UI interaction explicitly defines such behavior.

---

# 9. Zero handling

Zero is a valid value.

Important rule:

'0' != ''

Examples:

0 + 0 → subtotal = 0

Zero values must always be persisted.

Additional clarification:

0 must not be confused with NULL.

false-like numeric checks must not be used to determine whether a numeric answer exists.

---

# 10. Deterministic DB states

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

Additional B3 Energy clarification:

B3 Energy breakdown rows can be partially filled as helper data.

They must not appear as completion Missing items merely because the user chose to provide only TotalEnergyConsumption.

---

# 11. Debounced persistence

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

---

# 12. Technical datapoints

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

---

# 13. Completion semantics (CRITICAL ADDITION)

Multi-member pattern does NOT define its own completion model.

Completion is always derived from:

get_vsme_ctas_for_report_v2

Rules:

only ACTIVE datapoints count
only fact datapoints count
technical datapoints are excluded
Omitted counts as completed when permitted by the datapoint's effective answer_state_policy

N/A counts as completed when permitted by the datapoint's effective answer_state_policy

Important:

A single visual table row may represent multiple datapoints.

Completion is still calculated per datapoint, not per row.

UI must never collapse multiple datapoints into a single completion unit.

Additional clarification:

Completed means:

Answered + N/A + Omitted
N/A and Omitted contribute to completion only when the corresponding state is permitted by the datapoint's effective answer_state_policy.

Answer-state policy uses explicit-false semantics:

- missing answer_state_policy means both N/A and Omitted are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

Missing means:

Total − Completed

where Total is the authoritative CTA completion denominator.

Additional clarification:

A composite table may contain values that are visually grouped together,
but CTA v2 remains the only authority for displayed progress counts.

Additional B3 Energy clarification:

The following B3 Energy breakdown datapoints are currently excluded from CTA completion:

EnergyConsumptionFromElectricity
EnergyConsumptionFromSelfGeneratedElectricity
EnergyConsumptionFromFuels

They are optional calculation inputs for:

TotalEnergyConsumption

TotalEnergyConsumption remains completion-active.

This means:

empty breakdown rows do not create Missing completion items
breakdown rows do not need N/A or Omitted controls
completion for the Energy card is driven by TotalEnergyConsumption

---

# 14. Omitted / N/A behavior in composite cards

Omitted and N/A apply per datapoint.

Rules:

may be applied to aggregate datapoints
may be applied to fact member datapoints
must NOT be applied to technical datapoints

Omitted behavior:

hides input
preserves underlying value
counts as completed when Omitted is permitted by the datapoint's effective answer_state_policy

N/A behavior:

marks datapoint as not applicable
preserves underlying typed value
counts as completed when N/A is permitted by the datapoint's effective answer_state_policy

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

Additional B3 Energy clarification:

B3 Energy breakdown rows intentionally do not expose user-facing N/A or Omitted controls.

This is a product-specific exception for helper calculation inputs.

TotalEnergyConsumption exposes its own answer-state controls because it is the completion-driving aggregate disclosure datapoint. Their availability follows its Answer State Policy: the documented policy is allow_na = false (the N/A control is rendered disabled) and Omitted follows the applicable policy. The live catalog policy value has not been independently verified in this documentation review.

---

# 15. Derived / computed datapoints in multi-member flows

Some aggregate or total datapoints may be computed from member datapoints.

Examples:

row total from renewable + non-renewable
grand total from row totals
GHG totals from Scope 1 / Scope 2 inputs
intensity from emissions / turnover

Current rule:

Derived behavior is not globally standardized across all datapoints.

There is no universal N/A or Omitted propagation rule for derived datapoints.

Derived answer-state and recomputation behavior must be defined by the datapoint-specific product and persistence contract.

N/A or Omitted on a source datapoint must not automatically propagate to a derived datapoint unless that behavior is explicitly defined for the specific flow.

Important B3 GHG clarification:

B3 additive GHG derived totals follow a strict datapoint-specific recomputation contract.

Scope 1 + Scope 2 totals:

- TotalGrossLocationBasedScope1AndScope2GHGEmissions
- TotalGrossMarketBasedScope1AndScope2GHGEmissions

Computation is allowed only when both required source inputs are numeric.

Scope 1 + Scope 2 + Scope 3 totals:

- TotalGrossLocationBasedGHGEmissions
- TotalGrossMarketBasedGHGEmissions

Computation is allowed only when all three required source inputs are numeric.

For both calculation types, anything else results in Missing, including:

- Missing required source input
- N/A required source input
- Omitted required source input

The derived total must not be partially computed from only the available numeric inputs.

Numeric zero is a valid source value and must participate normally in the calculation.

Only a missing numeric value, represented by value_numeric = NULL, is treated as a missing numeric source.

The derived total must not be automatically set to N/A.

The derived total must not be automatically set to Omitted.

User-set N/A or Omitted on the derived target itself must still be preserved.

Additional B3 intensity clarification:

B3 intensity is also strict.

Four intensities are covered, each = its corresponding persisted total / Turnover:

- Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased (Scope 1 + Scope 2, location-based)
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased (Scope 1 + Scope 2, market-based)
- TotalLocationBasedGreenhouseGasEmissionsIntensityValue (Scope 1 + Scope 2 + Scope 3, location-based)
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue (Scope 1 + Scope 2 + Scope 3, market-based)

Intensity is computed only when:

effective state of the corresponding total is numeric
Turnover is numeric
Turnover > 0
Turnover is not N/A
Turnover is not Omitted

A user N/A or Omitted override on the corresponding total blocks the intensity computation, even when the underlying source inputs remain numeric.

Otherwise intensity becomes Missing unless the intensity target itself is already in a valid N/A or Omitted state.

Additional recompute clarification:

If a derived target is marked N/A or Omitted, recompute must preserve that state.

When the user removes N/A or Omitted from the derived target, recompute must run again so the latest persisted source values can repopulate the derived target if valid.

B3 persistence authority:

recompute_b3_derived_values(p_report_id uuid)

is the authoritative server-side persistence mechanism for B3 derived GHG totals and intensity values.

B3 GHG derived totals and intensity values are rendered from authoritative persisted answer data, without independent client-side replacement calculation. The UI must not persist these derived values directly.

Storage, target list and call points follow the B3 contracts in docs/03_rpc_contracts.md and docs/04_answer_contract.md (totals in value_numeric, intensities in value_text).

This B3 GHG strictness and rendering rule is datapoint-specific and does not apply to B3 Energy calculation-input helpers or to other multi-member or derived patterns.

# 15.1 B5 Biodiversity Repeatable Pattern

B5 biodiversity-sensitive sites use a repeatable composite-row pattern.

Unlike B3 Energy, the B5 pattern is entity-linked rather than member-breakdown oriented.

The B5 table projects multiple datapoints into one logical biodiversity disclosure row.

Current underlying datapoints:

- AreaOfSiteInBiodiversitySensitiveArea
- SiteLocatedInABiodiversitySensitiveArea
- SiteLocatedNearABiodiversitySensitiveArea

Important clarification:

The logical row is a UI abstraction only.

Persistence authority remains:

disclosure_answer
+
repeatable_instance_id

The table does not create a row-level storage model.

---

## B1-linked entity model

Each B5 biodiversity row references one B1 Site repeatable instance.

The user selects an existing B1 site instead of typing a site name manually.

Current product rules:

- one B1 site may only be linked once
- duplicate site assignment is not allowed
- all B5 biodiversity rows are entity-linked

This differs from B3-style member breakdowns because the row represents:

one entity relationship

rather than:

one dimensional numeric decomposition

---

## Relation exclusivity

Each B5 row represents exactly one biodiversity relation.

Supported relations:

- In biodiversity-sensitive area
- Near biodiversity-sensitive area

The same persisted row must not represent both relations simultaneously.

Reason:

The row models one logical biodiversity relationship for one site.

Product/UI logic therefore treats relation selection as mutually exclusive.

Persistence still remains datapoint-based.

---

## Repeatable persistence semantics

Persistence uses:

report_repeatable_instance
disclosure_answer.repeatable_instance_id

A single logical row may persist multiple disclosure_answer rows sharing the same repeatable_instance_id.

Important clarification:

The repeatable row itself is not a disclosure_answer object.

Underlying datapoints remain authoritative.

---

## Site linkage and persistence coordination

- the linked B1 Site is structural metadata (value_jsonb.linked_site_id) maintained by set_b5_site_link, not a completion-bearing datapoint
- row actions (Site, Relation, Area, N/A, Omit, delete) are planned and ordered per logical row (docs/10_Product_logic.md, 25.5.9)
- an Area-only clear keeps the row's other datapoints and its metadata

---

## Omitted / N/A behavior

Omitted and N/A semantics remain datapoint-based.

Rules:

- Omitted preserves typed values
- removing Omitted restores preserved values
- N/A and Omitted remain mutually exclusive
- answer-state priority remains:
  Omitted > N/A > Answered > Missing

Important clarification:

The logical B5 table row does not create a row-level Omitted or N/A state model.

Underlying datapoint rows remain authoritative.

---

## Completion semantics

B5 uses a specialized CTA completion projection.

Repeatable biodiversity-sensitive site instances do not multiply the completion denominator.

Persistence remains datapoint-based:

- disclosure_answer
- repeatable_instance_id

but completion represents disclosure coverage rather than the number of persisted site rows.

The authoritative completion projection remains:

get_vsme_ctas_for_report_v2

Land-use disclosures remain separate generic completion-bearing datapoints and are not converted into a fifth Optional answer state.
---

## Difference vs B3 Energy Pattern

B3 Energy pattern:

- dimensional numeric breakdown
- member datapoints
- aggregate datapoints
- calculation-driven composite behavior

B5 biodiversity pattern:

- entity-linked repeatable rows
- mutually exclusive relation semantics
- no subtotal/grand-total logic
- no member/aggregate computation model

The patterns share:

- repeatable composite rendering
- datapoint-based persistence
- flat disclosure_answer authority

But they solve different UX problems and must not be treated as the same architectural subtype.

# 15.2 B7 Relevant Materials Repeatable Pattern

B7 Annual mass-flow of relevant materials uses a repeatable composite-row pattern.

Unlike B3 Energy, the B7 pattern is not a member-breakdown structure.

The table represents individual material records entered by the user.

Current row datapoints:

* NameOfMaterialUsed
* WeightOfMaterialUsed
* VolumeOfMaterialUsed

Current derived datapoints:

* TotalMassOfMaterialUsed
* TotalVolumeOfMaterialUsed

Important clarification:

The logical row is a UI abstraction only.

Persistence authority remains:

disclosure_answer
+
repeatable_instance_id

The table does not create a row-level storage model.

Additional clarification:

The duplicate-prevention pattern used by repeatable flows is reusable.

Typical implementations compute a set of excluded values from existing rows and prevent duplicate selection within the same logical table.

Examples:

- B5 Site assignment
- B1 NACE assignment
- B7 Waste type assignment

The exclusion mechanism is a UI concern only.

It must not redefine persistence semantics or completion logic.

---

## Unit-driven branch model

The B7 pattern uses two logical branches.

Mass branch:

* WeightOfMaterialUsed
* units:

  * kg
  * t

Volume branch:

* VolumeOfMaterialUsed
* unit:

  * m3

Product rule:

A row belongs to exactly one branch.

kg and t are treated as Mass inputs.

m3 is treated as a Volume input.

---

## Repeatable persistence semantics

Persistence uses:

report_repeatable_instance
disclosure_answer.repeatable_instance_id

A single logical row may persist multiple disclosure_answer rows sharing the same repeatable_instance_id.

Important clarification:

The repeatable row itself is not a disclosure_answer object.

Underlying datapoints remain authoritative.

---

## Derived totals

The table maintains two derived totals:

* TotalMassOfMaterialUsed
* TotalVolumeOfMaterialUsed

Unit routing:

- kg / t → Mass branch
- m3 → Volume branch

Mass and Volume remain separate taxonomy branches.

Numeric zero remains a valid value.

Unit normalization and canonical aggregation behavior must follow the deployed server-side recompute contract and must not be inferred by this generic pattern.

Derived totals are persisted server-side.

Metadata:

{
"source": "system",
"derived": true,
"derived_from": "B7_RELEVANT_MATERIALS_TABLE"
}

---

## Omitted semantics

Rows support Omitted.

Rules:

- omitted values remain preserved
- removing Omitted restores normal answer-state interpretation
- known non-N/A numeric values of a branch contribute to its sum, including values marked Omitted; zero is a valid value
- an ordinary missing quantity does not invalidate an otherwise calculable total; without any eligible numeric value the total normally stays NULL
- an Omitted raw input propagates confidentiality: the affected derived total(s) of its branch are persisted with value_jsonb.omitted_sensitive = true
- an Omitted raw input without a known numeric value makes the affected total(s) of its branch NULL and Omitted
- the other Mass / Volume branch is independent
- a stored total value may coexist with omitted_sensitive; the UI and export never disclose it

This behavior is B7-specific and must not be generalized to other derived datapoints.

---

## B7 Waste Generated vs Relevant Materials persistence

Both tables use separate Mass / Volume branches, the shared numeric input contract, one report-scoped operation chain each and server-side recompute authority.

Waste Generated:

- two quantities per row (diverted to recycle or reuse, directed to disposal), written by separate RPCs
- the Waste Type is row context (report_repeatable_instance axis_identifier / label), not an answer
- row Omit / unomit is atomic with the recompute (save_b7_waste_row_omitted)
- three derived totals per branch (Hazardous, Non-hazardous, overall)

Relevant Materials:

- one optional material name and one quantity per row, written together by save_b7_relevant_material_answer
- the material name is an answer (NameOfMaterialUsed) and row context
- row Omit / unomit is a client flag write followed by a separate recompute (not atomic)
- one derived total per branch

Details: docs/03_rpc_contracts.md, 7.1 and 7.2; docs/10_Product_logic.md, 25.6 and 25.7.
---

## N/A semantics

The table supports table-level Not applicable.

Rules:

* rows are hidden
* stored values are preserved
* repeatable rows are preserved
* derived totals receive na = true

Removing Not applicable clears the N/A markers and recomputes the derived totals from the preserved inputs.
Omitted flags removed when table-level N/A was activated are not automatically restored.

## Completion branch eligibility

Raw repeatable datapoints:

- NameOfMaterialUsed
- WeightOfMaterialUsed
- VolumeOfMaterialUsed

do not directly drive CTA completion.

Completion-bearing outputs are the eligible derived datapoints:

- TotalMassOfMaterialUsed
- TotalVolumeOfMaterialUsed

Mass and Volume branch eligibility is based on preserved raw numeric values:

- WeightOfMaterialUsed.value_numeric IS NOT NULL → Mass branch has been used
- VolumeOfMaterialUsed.value_numeric IS NOT NULL → Volume branch has been used

Numeric zero counts as branch use.

Because N/A and Omitted preserve underlying typed values, those overlays do not by themselves deactivate a branch that has already been used.

Branch projection:

- neither branch used → both derived branches remain in scope as Missing
- Mass only used → Mass branch is completion-active; Volume branch is excluded
- Volume only used → Volume branch is completion-active; Mass branch is excluded
- both branches used → both derived branches are completion-active

An explicit N/A or Omitted state on a derived total remains authoritative according to normal answer-state precedence.

Completion authority remains get_vsme_ctas_for_report_v2.

---

## Difference vs B3 Energy Pattern

B3 Energy pattern:

* dimensional member breakdown
* aggregate datapoints
* calculation-driven decomposition

B7 Relevant Materials pattern:

* repeatable material records
* unit-driven branch selection
* derived mass and volume totals
* no member-dimension structure

The patterns share:

* repeatable persistence
* derived datapoints
* datapoint-based authority

But they solve different reporting problems and must not be treated as the same architectural subtype.


---

# 16. Reusability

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
whether a fact datapoint is a completion-driving disclosure or only a calculation input
whether derived outputs are partial-tolerant or strict
whether derived outputs are persisted server-side or only displayed as UI helpers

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

They are a UI/composition abstraction over deterministic datapoint storage and may include explicitly defined calculation, relation, or branch logic without creating a separate answer-state model.