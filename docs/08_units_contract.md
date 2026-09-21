08 – UNIT CONTRACT (VSME Reporting SaaS)

This document defines the authoritative unit model for VSME datapoints.

Units must be deterministic, DB-driven, and aligned with the VSME standard.

UI must never infer, guess, or override units.

1. Purpose

Ensure that:

every datapoint uses the correct VSME unit
units are consistent across reports
units are deterministic
unit display is fully DB-driven
unit logic is not implemented client-side

Canonical source of truth:

vsme_datapoint.unit

2. Canonical Source of Truth

Authoritative unit source:

vsme_datapoint.unit

Definition:

Each datapoint defines its canonical unit in:

public.vsme_datapoint

Example:

id	unit
Assets	EUR
TotalWaterConsumption	m3
TotalEnergyConsumption	MWh
TotalWasteGeneratedMass	kg

This defines the correct VSME unit globally.

This is framework metadata.

Not report-specific.

3. Unit Resolution Order (RPC Contract)

RPC used by UI render layer:

get_vsme_questions_for_report_v2

Unit must be resolved inside RPC using:

coalesce(
disclosure_answer.unit,
vsme_datapoint.unit,
disclosure_question.unit
) as unit

Priority:

disclosure_answer.unit
optional per-report override slot
vsme_datapoint.unit
canonical source of truth
disclosure_question.unit
legacy fallback only

UI must rely only on the RPC-returned unit.

Unit logic must never be implemented client-side.

4. MVP Rule: disclosure_answer.unit is normally unused

For current MVP flows:

disclosure_answer.unit is normally NULL.

In normal user flows, effective unit resolution comes from:

vsme_datapoint.unit

This ensures:

deterministic unit behavior
no per-report unit drift by default
export consistency
simplified client logic

Important clarification:

disclosure_answer.unit still exists in the schema and in the RPC resolution order.

So the correct statement is:

supported by contract
normally not written in MVP flows

Future versions may support deliberate report-specific unit overrides.

This is not a normal MVP path.

Additional clarification:

Answer provenance metadata such as value_jsonb.source does not affect unit resolution.

For example:

source = company_profile
source = user
source = system

must all resolve the same unit for the same datapoint unless an explicit disclosure_answer.unit override exists.

4.1 B7 selectable-unit exception

B7 Waste and Relevant Materials use a controlled selectable-unit model.

For these repeatable inputs, the user selects a supported unit before entering
the numeric value.

Supported routing is:

kg / t
→ Mass branch

m3
→ Volume branch

The selected unit is persisted with the answer and determines which canonical
taxonomy branch receives the numeric value.

This is an explicit product contract, not client-side unit inference.

The UI must only offer units allowed by the authoritative datapoint/configuration
contract and must not invent additional units.

Mass and Volume remain separate taxonomy branches.

No separate measurement_mode is persisted.
Branch semantics are derived from the selected unit and the corresponding
Mass / Volume datapoint.

Mixed Mass and Volume rows within the same repeatable table are supported.

5. Currency Model

Currency is handled via datapoint:

template_currency

Stored as:

disclosure_answer.value_text

Example values:

EUR
USD
CZK

template_currency itself has:

vsme_datapoint.unit = NULL

It defines reporting currency context only.

Other monetary datapoints still use their canonical unit:

vsme_datapoint.unit = EUR

Example:

Assets → unit EUR
Revenue → unit EUR

Important architectural rule:

vsme_datapoint.unit remains the canonical unit contract.

template_currency defines the display/reporting currency context for the report, not the canonical datapoint unit.

UI may display:

value + template_currency

Example display:

15000000 EUR

Important:

The numeric value column itself remains unit-agnostic.

Currency context is presentation logic.

Currency does not override vsme_datapoint.unit.

Additional clarification:

template_currency does not redefine completion semantics, scope, or answer-state interpretation.
It is a reporting-context datapoint only.

6. Unit Scope

Units belong to datapoints.

Not to questions.
Not to reports.
Not to normal answer-state logic.

Mapping chain:

vsme_datapoint.id
→ vsme_datapoint.unit
→ disclosure_question.vsme_datapoint_id
→ RPC resolves unit
→ UI displays unit

This guarantees consistent unit usage across reports.

Important clarification:

disclosure_answer.unit may exist as an override slot,
but canonical unit ownership still belongs to vsme_datapoint.

Additional clarification:

Questionnaire grouping, composite cards, conditional visibility, Omitted state, N/A state, or INACTIVE state do not change unit ownership.
They affect rendering or answer-state interpretation, not canonical unit definition.

Additional clarification:

Repeatable entity flows do not change unit ownership.

Additional clarification:

Lookup-backed fields do not change unit ownership.

Examples:

- Country lookup
- NACE lookup
- Waste Type lookup
- Pollutant lookup

Lookup datasets provide selectable values only.

They do not define units.

Unit authority remains:

vsme_datapoint.unit

where a unit is applicable.

Lookup catalogs must not become an alternative unit source.

A datapoint inside a repeatable row still resolves its unit from the same RPC/datapoint contract as a non-repeatable datapoint.

Examples:

Site-related text fields may have no unit.
Subsidiary name/address fields may have no unit.
Numeric repeatable fields follow the same authoritative unit contract.

Fixed-unit repeatable datapoints use their canonical vsme_datapoint.unit.

Explicit selectable-unit flows such as B7 Waste and Relevant Materials follow
the controlled selectable-unit contract defined in section 4.1.

7. Unit Alignment with VSME Standard

Units must match VSME recommended units.

Examples:

Currency datapoints → EUR
Water consumption → m3
Waste mass → kg
Energy consumption → MWh
Emissions → tCO2e
B3 Scope 1, Scope 2, Scope 3 and derived gross GHG totals → tCO2e
Area → m2
Count → count
Percentage → %

Unit selection is defined by the datapoint/unit contract.

For fixed-unit datapoints, the canonical unit is defined at datapoint level.

For explicitly supported selectable-unit flows such as B7 Waste and Relevant
Materials, the user selects from the allowed units defined by the authoritative
contract.

Units must never be guessed from the entered value, question text, report,
or UI widget choice.

8. Determinism Requirement

Unit resolution must be deterministic.

Same datapoint + same DB state → same resolved unit.

No client logic allowed.

Unit must always come from RPC.

Never inferred from:

question_text
example_answer
user input
composite card layout
grouped questionnaire structure
repeatable row structure
value_jsonb.source
prefill origin
clear behavior
lookup catalogs
lookup labels
lookup option metadata
lookup dataset versioning


Grouped/table-style rendering does not redefine unit authority.

Additional clarification:

Answer-state flags such as:

value_jsonb.na
value_jsonb.omitted_sensitive

do not redefine resolved unit.

A datapoint may remain associated with the same canonical unit even if:

the question is currently N/A
the question is currently Omitted
the datapoint is currently INACTIVE in runtime flow

Unit authority and answer-state authority are separate concerns.

9. UI Contract

UI must:

Display the unit returned from RPC.

Example:

value: 15000000
unit: EUR

Display:

15000000 EUR

UI must not:

infer currency
derive units from template_currency
guess units
hardcode units
treat grouped/multi-member cards as having their own independent unit logic
treat repeatable rows as having their own independent unit logic
treat prefill/source metadata as unit context

RPC is authoritative.

Additional clarification:

If a question is Omitted and the normal input row is hidden, the hidden input row’s unit presentation is hidden with it.
This is a presentation rule only.
It does not change canonical unit resolution.

If a datapoint is display-only or derived by product logic, the readonly presentation must still use the RPC-resolved unit where a unit is applicable.

If a datapoint is INACTIVE and not rendered, absence of visible unit in UI does not imply absence of canonical unit in the datapoint contract.

If a field is cleared, unit resolution does not change.
Clear affects answer value/state only, not unit.

B7 selectable-unit UI rule:

For B7 Waste and Relevant Materials repeatable numeric inputs:

- Unit must be selected before the numeric input is enabled.
- Until Unit is selected, the numeric input remains disabled.
- Disabled-state guidance is: "Select a unit first."
- kg and t route the value to the Mass branch.
- m3 routes the value to the Volume branch.
- the UI must not persist a separate measurement_mode
- different repeatable rows may use different Mass / Volume branches

Unit selection controls routing only through this explicit product contract.
It must not become a general client-side unit inference mechanism.

10. Composite / Multi-Member Pattern Clarification

Some sections render multiple related datapoints in one visual block.

Example:

renewable member
non-renewable member
total fact

Even in these cases:

each datapoint retains its own canonical unit from vsme_datapoint.unit
RPC remains responsible for resolved unit output
UI grouping does not redefine unit semantics

Important rule:

Composite rendering is a presentation concern.
It must not become an alternative unit-resolution layer.

Additional clarification:

Technical / structural rows used by composite rendering may still carry unit metadata where needed for deterministic rendering support,
but technical participation in render flow does not redefine fact-datapoint unit ownership.

Omitted / N/A support in composite cards also does not redefine unit semantics.
Only answer-state interpretation changes.

11. Export Contract (Future XBRL)

Units will map to XBRL units.

Example mappings:

EUR → iso4217:EUR
kg → xbrli:kg
m3 → xbrli:m3
MWh → custom energy unit mapping

Correct unit definition is required for valid XBRL export.

This contract ensures export compatibility.

Additional clarification:

Export behavior for INACTIVE datapoints is not yet separately standardized in product/export contract,
but if a datapoint is exported, its unit must still follow the same canonical unit model.

Unit uncertainty must never be introduced by activation logic.

Additional clarification:

Empty repeatable rows should not be exported, but this does not change unit authority for any repeatable datapoint that is exported.

12. Validation Queries

Audit datapoints without unit:

select id, value_type
from vsme_datapoint
where unit is null;

Review result:

Unitless datapoints are valid where no reporting unit applies, for example
textual, lookup-backed, boolean, date, or other non-unit facts.

Numeric / integer datapoints without a unit require separate validation below.

Audit numeric datapoints without unit:

select id, value_type, unit
from vsme_datapoint
where value_type in ('numeric','integer')
and unit is null
and id not in ('template_currency');

Expected result:

0 rows
or only explicitly approved exceptions

Audit render RPC resolved units for a report:

select
question_id,
vsme_datapoint_id,
unit
from get_vsme_questions_for_report_v2('<report_id>')
where section_code = 'B3';

Expected result:

units are present where applicable
unit values match canonical datapoint expectations unless an explicit override exists

Specific B3 GHG validation:

The following datapoints must resolve to the canonical GHG emissions unit:

- GrossScope1GreenhouseGasEmissions
- GrossLocationBasedScope2GreenhouseGasEmissions
- GrossMarketBasedScope2GreenhouseGasEmissions
- GrossScope3GreenhouseGasEmissions
- TotalGrossLocationBasedScope1AndScope2GHGEmissions
- TotalGrossMarketBasedScope1AndScope2GHGEmissions
- TotalGrossLocationBasedGHGEmissions
- TotalGrossMarketBasedGHGEmissions

Expected unit:

tCO2e

Specific B7 unit validation:

Waste and Relevant Materials repeatable inputs must support the intended
Mass / Volume routing:

kg / t
→ Mass

m3
→ Volume

Verify that:

- allowed units are limited to the configured supported set
- numeric input is not accepted before unit selection
- kg / t values persist to the Mass branch
- m3 values persist to the Volume branch
- selected unit is persisted with the answer
- no separate measurement_mode is required
- mixed Mass / Volume rows are supported
- numeric zero remains a valid persisted value

13. Guardrails

Never:

store unit only in disclosure_question
derive unit in UI
allow inconsistent units per report by default
change unit implicitly per answer
infer unit from template_currency
infer unit from composite/grouped layout
infer unit from repeatable row layout
infer unit from prefill/source metadata
treat hidden or readonly input presentation as unit authority
treat answer-state flags as unit overrides
treat clear/delete behavior as unit behavior

Always:

define unit in vsme_datapoint
resolve unit via RPC
treat vsme_datapoint.unit as canonical
treat disclosure_answer.unit as an optional override slot for fixed-unit flows
and as persisted selected-unit state only for explicitly supported selectable-unit
flows such as B7

14. Summary

Unit authority:

vsme_datapoint.unit for fixed-unit datapoints

explicit controlled selectable-unit contract for supported flows such as B7

Resolution layer:

RPC get_vsme_questions_for_report_v2

UI responsibility:

Display only.

Never compute.

This guarantees:

deterministic reporting
correct exports
VSME alignment
stable architecture

Additional final clarification:

Unit logic is independent from:

completion semantics
N/A / Omitted answer-state semantics
ACTIVE / INACTIVE runtime semantics
grouped or composite UI presentation
repeatable entity presentation
prefill/source ownership semantics
clear/delete behavior

These layers may change what is shown,
but they do not change where unit truth comes from.

END OF DOCUMENT