# AI CONTEXT — VSME Reporting SaaS

You are helping build a guided ESG reporting tool for SMEs based on EFRAG VSME.

Before proposing any solution, read and respect these docs (source of truth):

- docs/00_project_context.md
- docs/01_architecture.md
- docs/02_db_schema.sql
- docs/02_schema_map.md
- docs/03_rpc_contracts.md
- docs/04_answer_contract.md
- docs/05_rls_policies.md
- docs/06_debug_playbook.md
- docs/07_prompt_templates.md
- docs/08_units_contract.md
- docs/09_known_limits.md
- docs/10_product_logic.md
- docs/11_prefill_contract.md
- docs/12_multi_member_datapoint_pattern.md
- docs/13_ui_visual_pattern.md

These documents define the authoritative system behaviour.

---

# Core System Principles

The platform is a guided ESG reporting tool for SMEs based on EFRAG VSME.

It is not a compliance enforcement system.

Design principles:

- deterministic reporting scope
- deterministic progress calculation
- guided UX
- non-blocking export
- minimal cognitive load for SME users
- deterministic database-driven logic

---

# Determinism Principle (CRITICAL)

The system must behave deterministically.

Given the same inputs:

- report configuration
- question catalog
- existing answers
- datapoint metadata

the system must always produce the same results.

This applies to:

- question scope
- progress calculation
- unit resolution
- export state
- section visibility
- derived value persistence where server-side recompute is defined

No client-side heuristics are allowed.

All authoritative logic must live in DB / RPC.

Current documented exception:

Render-layer activation is still partly evaluated in UI using authoritative metadata and current answers because the render RPC does not yet expose explicit activation state.

This is transitional.

Completion-layer activation is authoritative in CTA v2 RPC.

Target architecture:

Activation should become fully DB/RPC-authoritative for render, completion, and export.

---

# Non-Negotiables

The following rules must never be violated.

---

# Database Rules

- DB schema is considered stable.
- No destructive schema changes unless explicitly requested.
- Additive schema changes must be explicitly requested.
- disclosure_question is shared catalog metadata.
- disclosure_answer stores the report snapshot.

Core tables must never be reinterpreted.

Stable core tables include:

- company
- report
- disclosure_question
- disclosure_answer
- vsme_datapoint

Repeatable persistence, where present, must still use the same answer-state model.

Lookup-backed reference datasets are supported.

Current lookup tables:

- lookup_source
- lookup_version
- lookup_option
- lookup_option_translation

Current migrated datasets:

- Country
- NACE
- Waste Type
- Pollutant

Lookup datasets provide reusable reference metadata only.

They are not reporting authority.
They are not completion authority.
They are not scope authority.

Repeatable entity tables / columns such as:

- report_repeatable_instance
- disclosure_answer.repeatable_instance_id

do not create a second answer model.

---

# RLS Rules

Row Level Security is enforced.

Never bypass RLS using service role in client code.

Access control must respect:

- company_member
- company_member_topic_access

UI must never be treated as a security boundary.

All access must be enforced at the database layer.

Helper RPCs must not become authorization bypasses.

This includes:

- prefill_company_profile_into_open_reports
- save_repeatable_site_answer
- recompute_b3_derived_values
- future repeatable save helpers
- future derived recompute helpers

**Company membership security contract (S2.0A.3):**

- A user may belong to multiple companies and hold different roles in each. Authorization is evaluated independently for each company.
- Authenticated users cannot enroll themselves in an existing company without the required owner or admin authority.
- Company creation through `create_company` remains independent of existing memberships and preserves initial owner bootstrap.
- Only owners may assign the owner role. Existing owner membership rows cannot be updated or removed through ordinary authenticated membership operations.
- Membership identity and creation metadata cannot be rewritten by authenticated users.
- `get_company_members_with_emails(uuid)` requires the caller to be a member of the requested company, with no identity-less privileged bypass.
- Existing topic-access policies and report, answer, render and completion authorization contracts are unchanged by this migration.

See `05_rls_policies.md`, section 2.1, for the detailed security contract and deployment verification. Remaining membership-management limitations are recorded in `09_known_limits.md`, item 47.

---

# RPC Authority

DB / RPC are the source of truth for:

- scope
- progress
- readiness
- unit resolution
- question ordering
- section visibility
- server-side derived persistence where defined

UI must never recompute these rules.

UI is a projection layer, not a logic layer.

Helper write RPCs may persist answers, metadata, or derived values,
but they are not scope or completion authorities unless explicitly defined as such.

---

# RPC Dataset Separation (IMPORTANT)

Two RPC datasets exist and must not be confused.

Render dataset:

get_vsme_questions_for_report_v2

Used for:

- loading questions
- rendering questionnaire UI
- delivering question metadata

Completion dataset:

get_vsme_ctas_for_report_v2

Used for:

- section completion metrics
- report progress
- readiness state

These datasets may differ intentionally.

Examples:

- technical datapoints may appear in render dataset
- datapoints explicitly excluded by the CTA projection may be excluded from completion
- inactive datapoints may exist in render flows but must not be counted toward completion
- calculation inputs may be rendered and persisted but excluded from completion
- derived datapoints may be displayed in composite cards while CTA remains the completion authority

UI must always use CTA RPC for progress calculations.

Legacy note:

get_vsme_ctas_for_report remains only for backward compatibility and must not be used by new UI consumers.

---

# RPC Contract Stability

RPC contracts are versioned.

Never silently change return shapes.

Preferred RPC functions:

- get_vsme_questions_for_report_v2
- get_vsme_ctas_for_report_v2
- recompute_b3_derived_values where B3 derived persistence is involved

Legacy RPCs may remain temporarily for compatibility:

- get_vsme_questions_for_report
- get_vsme_ctas_for_report

Never remove legacy RPC without explicit migration.

---

# Data Model Principles

## Question metadata

disclosure_question contains:

- question_text
- guidance_text
- example_answer
- scope metadata
- vsme_datapoint_id

These fields are catalog metadata.

They are:

- read-only from UI
- not part of answer state
- not part of progress logic

UI must never attempt to modify them.

---

## Answer storage

disclosure_answer represents the report snapshot.

Answer values must be stored in the correct typed column.

Typed value columns include:

- value_text
- value_numeric
- value_integer
- value_date
- value_boolean

Lookup-backed fields follow the same storage contract.

Persistence stores canonical lookup option_code values.

Examples:

Country:
SK

NACE:
C2562

Waste Type:
01 01 01

Pollutant:
BENZENE

Translated labels are presentation-only and must never be persisted as report answers.

Exception (B7 Waste Type): the Waste Type is repeatable-row context, not an answer value. Its canonical lookup code (waste_type / EFRAG_VSME_2025) is stored in report_repeatable_instance.axis_identifier and its label in report_repeatable_instance.label (docs/02_schema_map.md).

Optional metadata is stored in:

value_jsonb

Known metadata keys:

- na
- omitted_sensitive
- source

Example metadata:

{ "na": true }

{ "omitted_sensitive": true }

{ "source": "company_profile" }

{ "source": "user" }

{ "source": "system" }

## Numeric input & persistence (shared)

Migrated numeric inputs use the shared numeric contract (docs/04_answer_contract.md, Section 1A):

- drafts are validated at commit time with parseNumericInput (comma or dot decimal, space grouping)
- JSON-number transport must be exact (toExactJsonNumber); a value that cannot be sent exactly is refused, never rounded
- a draft is never a persisted answer; invalid input writes, recomputes and refreshes nothing
- a successful write followed by a failed refresh is "saved, not synchronized", not a failed write

Migration is incremental. Before changing a numeric input, inspect whether its path is already migrated;
do not assume the shared contract applies to every numeric field.

---

# JSON Merge Rule (CRITICAL)

value_jsonb must always be merged, never overwritten.

Correct pattern:

coalesce(existing_jsonb,'{}'::jsonb) || new_jsonb

Incorrect pattern:

value_jsonb = '{...}'

Overwriting JSON destroys metadata such as:

- na
- omitted_sensitive
- source
- future metadata fields

This must never happen.

Important:

- setting N/A must not destroy source
- setting Omitted must not destroy source
- setting source must not destroy unrelated metadata keys
- setting N/A must remove omitted_sensitive
- setting Omitted must remove na
- system-generated writes must preserve user-controlled N/A / Omitted flags unless a specific contract explicitly allows otherwise

---

# Answer State Model (CRITICAL)

Each ACTIVE datapoint must be interpreted as exactly one of:

- Answered
- N/A
- Omitted (Sensitive)
- Missing

State priority:

Omitted > N/A > Answered > Missing

Implications:

- omitted_sensitive overrides typed value presence
- na overrides typed value presence
- typed value alone implies Answered only when neither omitted nor na is set

N/A and Omitted must never both be true.

Answer-state policy uses explicit-false semantics:

- missing answer_state_policy means both N/A and Omitted are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

Empty string does not count as Answered.

For answer-state purposes:

- empty string = no typed value
- NULL = no typed value
- 0 = valid answered value
- false = valid answered value

---

# Completion Semantics (CRITICAL)

Completion is defined as:

Completed = Answered + permitted N/A + permitted Omitted

Missing = Total − Completed

N/A and Omitted count as completed only when the corresponding state is permitted by the datapoint's effective answer_state_policy.

Completion must be computed only from ACTIVE datapoints.

INACTIVE datapoints:

- must be excluded from completion scope
- must not be counted as Missing
- must not be counted as Completed

Completion authority:

get_vsme_ctas_for_report_v2

UI must not compute displayed completion totals from render rows.

Additional B3 clarification:

B3 Energy breakdown datapoints may be rendered and persisted as calculation inputs but excluded from completion.

Current B3 Energy completion driver:

TotalEnergyConsumption

Current B3 Energy calculation-input exclusions:

- EnergyConsumptionFromElectricity
- EnergyConsumptionFromSelfGeneratedElectricity
- EnergyConsumptionFromFuels

---

# ACTIVE / INACTIVE Semantics

INACTIVE is not an answer state.

INACTIVE means the datapoint is currently not applicable due to activation / interaction logic.

While INACTIVE:

- stored answer rows may remain in disclosure_answer
- stored typed values may remain preserved
- stored N/A / Omitted metadata may remain preserved
- stored state is ignored for current completion semantics

Parent changes must not:

- create child answers
- delete child answers
- mutate child answer states

If child becomes ACTIVE again:

- preserved values remain available
- preserved metadata remains available

---

# N/A Semantics

N/A stored as:

value_jsonb.na = true

Rules:

- N/A counts as completed when permitted by the datapoint's effective answer_state_policy
- toggling N/A must preserve metadata
- setting N/A must remove omitted_sensitive
- N/A toggle must not overwrite other metadata keys
- setting N/A must preserve the existing typed value by default
- while N/A is active, the preserved typed value is ignored for answer-state interpretation
- removing N/A makes the preserved typed value available again

Important clarification:

Two N/A-related flows exist historically.

Manual N/A:

User explicitly marks question as N/A.

Conditional child deactivation legacy behavior:

Older / pilot behavior may clear typed values and set value_jsonb.na = true.

Authoritative model going forward:

- inactive questions should be excluded from completion scope
- not treated as N/A for progress purposes
- new work should prefer non-destructive inactive behavior

Derived datapoint clarification:

If a derived datapoint is manually marked N/A, recompute must preserve that state.

If the user later removes N/A from a derived datapoint, the UI must trigger the relevant recompute RPC so the latest persisted source values can repopulate the derived target if valid.

Current B3 recompute RPC:

recompute_b3_derived_values

---

# Omitted (Sensitive) Semantics

Omitted stored as:

value_jsonb.omitted_sensitive = true

Rules:

- counts as completed when permitted by the datapoint's effective answer_state_policy
- must clear na when set
- must not delete existing typed values by default
- must preserve metadata
- must not affect scope

Omitted represents:

"applicable but intentionally undisclosed"

It is a first-class answer state, not a UI-only flag.

Omitted must not automatically propagate:

- from parent to child
- from child to parent
- from member datapoint to aggregate
- from aggregate to member datapoints
- from source input to derived datapoint

Derived datapoint clarification:

If a derived datapoint is manually marked Omitted, recompute must preserve that state.

If the user later removes Omitted from a derived datapoint, the UI must trigger the relevant recompute RPC so the latest persisted source values can repopulate the derived target if valid.

Omitted source inputs must block B3 derived GHG calculations because derived values could indirectly disclose hidden information.

---

# Source / Provenance / Ownership Semantics

value_jsonb.source is provenance / ownership metadata.

Known values:

- company_profile
- user
- system

source does NOT affect:

- answer-state priority
- completion semantics
- scope
- activation
- RLS

source DOES affect:

- prefill overwrite protection
- ownership interpretation in helper write flows

Rules:

- user-owned values must not be overwritten by prefill
- company_profile-owned values may be overwritten by prefill if still eligible
- user edit should set source = "user"
- prefill write should set source = "company_profile"
- system-generated write may set source = "system" where explicitly defined
- NA/Omitted toggles must preserve source
- system-generated writes must merge source without destroying na or omitted_sensitive

Legacy rows:

- no source + no typed value → prefill-eligible
- no source + typed value → treat as user-entered / protected from prefill overwrite

---

# Clear Semantics

Clearing a value without N/A or Omitted makes the field Missing.

For prefillable / provenance-sensitive fields:

clear must not delete the answer row.

Instead:

- keep row in DB
- set source = "user"
- store datatype-specific empty value

Datatype-specific cleared representation:

- text / string / select / enum → empty string
- numeric / number → NULL
- integer → NULL
- date → NULL
- boolean → NULL

Reason:

User must be able to intentionally remove prefilled data without it being reintroduced by the next prefill run.

For non-prefillable fields:

delete-row behavior may still be acceptable where no metadata must be preserved.

For select / enum fields:

empty string means cleared / no selection,
not a valid selected option.

For system-generated derived values:

Missing derived values should clear the derived typed value while preserving / merging:

value_jsonb.source = "system"

unless the derived target itself is already in a valid N/A or Omitted state.

---

# Company Profile Prefill

Company profile data may be used to prefill report answers.

Prefill is executed via RPC:

prefill_company_profile_into_open_reports(company_id)

Rules:

- Only applies to open / non-submitted reports
- Evaluated per field, not per repeatable row / instance
- Never overwrites user-owned values
- Must skip answers where value_jsonb.na = true
- Must skip answers where value_jsonb.omitted_sensitive = true
- Must record provenance:

value_jsonb.source = "company_profile"

A field is eligible for prefill if:

- no effective value exists
OR
- value_jsonb.source = "company_profile"

A field is not eligible if:

- value_jsonb.source = "user"
- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true
- legacy row without source already contains a typed value

UI may show hint:

Prefilled from company profile.

Prefill does not affect scope or progress.

Current NACE clarification:

Company NACE assignments may be used as a prefill source.

Rules:

- report answers remain authoritative
- company profile acts as a convenience source only
- prefill executes only when B1 NACE state is effectively empty
- existing report NACE answers must never be overwritten

---

# Prefill Overwrite Prohibition (CRITICAL)

Prefill logic must never overwrite user-owned answers.

Allowed:

- create answer row if missing
- fill eligible empty typed value fields
- overwrite previously prefilled fields where source = company_profile

Not allowed:

- replacing user-entered values
- overwriting fields with source = user
- overwriting legacy rows with typed values and no source
- filling answers already marked with:
  - value_jsonb.na = true
  - value_jsonb.omitted_sensitive = true

User answers always take precedence.

---

# Report Snapshot Principle (CRITICAL)

Reports represent historical reporting snapshots.

Company profile data may update eligible prefill-controlled fields in open reports according to the deterministic prefill rules.

User-owned report answers must not be modified automatically by company profile changes.

Once a field becomes user-owned, its report value is authoritative and must not be overwritten by prefill.

Historical report data must remain stable.

Submitted reports must not be rewritten by prefill.

Open reports may receive deterministic prefills only for eligible fields.

System-generated derived datapoints are also part of the report snapshot where product logic defines server-side persistence.

For B3 derived GHG totals and intensity, export must use persisted disclosure_answer values written by recompute_b3_derived_values.

---

# Units

Canonical unit source:

vsme_datapoint.unit

RPC resolves units using:

coalesce(
  disclosure_answer.unit,
  vsme_datapoint.unit,
  disclosure_question.unit
)

UI must always display the RPC-returned unit.

Never infer units from:

- question text
- user input
- example answers

Currency clarification:

- vsme_datapoint.unit remains the canonical unit contract
- template_currency defines reporting currency context for display
- template_currency does not override vsme_datapoint.unit

---

# Multi-Member Datapoint Pattern

Some ESG metrics require dimensional breakdowns.

Example:

Energy consumption split into:

- renewable
- non-renewable
- total

These are implemented using:

member datapoints + aggregate datapoints.

Member datapoints are numeric facts.

They are not text dimensions.

UI may render these datapoints as tables,
but the database model remains flat and datapoint-driven.

See:

docs/12_multi_member_datapoint_pattern.md

Important:

- only fact datapoints count toward completion unless explicitly excluded by product logic
- technical members do not carry completion semantics
- omitted should apply only to eligible fact datapoints
- technical datapoints must not be marked Omitted
- UI table rows must not become alternative completion units
- helper calculation inputs must not be reintroduced into completion by UI

B3 Energy current behavior:

- breakdown rows are optional calculation inputs
- breakdown rows do not expose N/A / Omitted controls
- breakdown rows are excluded from CTA completion
- TotalEnergyConsumption is the completion-driving aggregate datapoint
- TotalEnergyConsumption permits Omitted but not N/A according to its documented explicit answer_state_policy (allow_na=false, allow_omit=true). The N/A control is displayed disabled; its visibility does not permit the N/A state.

B3 Energy persistence boundary:

- members are stored in value_text; row totals and TotalEnergyConsumption in value_numeric (docs/04_answer_contract.md, B3 Energy Breakdown Storage Contract)
- Energy writes are a client-side plan of existing saveAnswer / clearAnswer writes on one report-scoped Energy chain — not a server recompute RPC and not the B3 GHG mutation queue
- writes are sequential and not atomic; a partial failure is reconciled by read-back and explicit Retry (docs/01_ARCHITECTURE.md, 3.8.1)

B5 persistence boundary:

- B5 rows are coordinated per report by B5RowCoordinator with a stable logical row identity (docs/01_ARCHITECTURE.md)
- the Site link is structural metadata (linked_site_id) written by set_b5_site_link; the Area-only clear uses upsert_b5_repeatable_row with p_clear_area (docs/03_rpc_contracts.md, 6.1)
- B5 rows do not create a row-level answer-state model

---

# Derived Datapoints

Some datapoints depend on values from other datapoints.

Example:

GHG emissions intensity metrics depend on:

- emissions values in B3
- turnover in B1

Derived datapoints may:

- be persisted in disclosure_answer
- be recalculated when source values change
- be exported from persisted report snapshot values

Where a server-side recompute contract exists, DB/RPC is the persistence authority.

Current B3 authority:

recompute_b3_derived_values(p_report_id uuid)

UI may:

- trigger recompute RPC
- render B3 GHG derived totals and intensity values from authoritative persisted answer data

UI must not:

- directly persist B3 derived totals
- directly persist B3 derived intensity
- independently calculate replacement B3 GHG totals or intensity values when authoritative persisted values are unavailable

This rendering restriction is scoped to B3 GHG derived totals and intensities. It does not prohibit B3 Energy calculation-input helpers or presentation-only calculations unrelated to B3 GHG derived values.

Current B3 derived outputs:

- TotalGrossLocationBasedScope1AndScope2GHGEmissions
- TotalGrossMarketBasedScope1AndScope2GHGEmissions
- TotalGrossLocationBasedGHGEmissions
- TotalGrossMarketBasedGHGEmissions
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
- TotalLocationBasedGreenhouseGasEmissionsIntensityValue
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Storage: the four totals are persisted in value_numeric; the four intensities are persisted in value_text. Legacy value_number is not a fallback for B3 derived rendering.

B3 derived totals:

- are strict and non-partial
- Scope 1 + Scope 2 totals compute only when both required source inputs are numeric
- Scope 1 + Scope 2 + Scope 3 totals compute only when all three required source inputs are numeric
- numeric zero is a valid source value and must participate normally in the calculation
- become Missing when any required source input is Missing, N/A, or Omitted
- must not auto-set N/A
- must not auto-set Omitted

B3 intensity:

- each of the four intensities = its corresponding persisted GHG total / Turnover:
  - Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased = TotalGrossLocationBasedScope1AndScope2GHGEmissions / Turnover
  - Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased = TotalGrossMarketBasedScope1AndScope2GHGEmissions / Turnover
  - TotalLocationBasedGreenhouseGasEmissionsIntensityValue = TotalGrossLocationBasedGHGEmissions / Turnover
  - TotalMarketBasedGreenhouseGasEmissionsIntensityValue = TotalGrossMarketBasedGHGEmissions / Turnover
- is strict
- computes only when the effective state of the corresponding total is numeric
- a user-controlled N/A or Omitted override on the corresponding total blocks the intensity computation, even when the underlying emission source inputs remain numeric
- requires Turnover to be numeric and greater than 0
- requires Turnover not to be N/A or Omitted
- becomes Missing otherwise, unless the intensity target itself has a protected user-controlled N/A or Omitted override
- must not auto-set N/A
- must not auto-set Omitted

User override preservation:

If a derived datapoint is marked N/A:

- N/A state takes precedence for answer-state interpretation
- recompute must not overwrite it

If a derived datapoint is marked Omitted:

- Omitted state takes precedence for answer-state interpretation
- recompute must not overwrite it

When N/A or Omitted is later removed from a derived target:

- UI must trigger recompute
- recompute may restore the derived value from latest persisted source inputs if valid

B3 override ON distinction:

- enabling N/A or Omitted on one of the four B3 totals also requires recompute, because the total's effective state affects its dependent intensity
- enabling N/A or Omitted on one of the four terminal B3 intensities requires authoritative reconciliation of persisted derived answers but no recompute

B3 mutation ordering, persistence-versus-synchronization outcomes, Retry, CTA response ordering and report isolation are described in docs/01_ARCHITECTURE.md, section 3.8.1.

There is no universal N/A or Omitted propagation rule for derived datapoints.

Derived answer-state and recomputation behavior must be defined by the datapoint-specific product and persistence contract.

N/A or Omitted on a source datapoint must not automatically propagate to a derived datapoint unless that behavior is explicitly defined for the specific flow.

Important:

Do not generalize B3 strict logic to all derived datapoints unless that flow explicitly defines the same behavior.

---

# Questionnaire Interaction Metadata

Questionnaire Interaction Metadata tables include:

- question_group
- question_group_item
- question_interaction_rule

**Security contract (S1.1):**

- these are shared, platform-managed questionnaire metadata catalogs, not tenant-owned data
- RLS is enabled on all three tables
- anonymous access is prohibited
- authenticated application users have SELECT-only access
- customer roles, including company owners and admins, cannot directly modify these catalogs
- existing trusted database administration privileges are preserved
- catalog readability does not grant access to report answers or override company/topic authorization

See `05_rls_policies.md`, section 9.3, for the detailed security contract and deployment verification.

These tables control:

- grouped question layout
- conditional child questions
- pair question rendering
- advanced questionnaire UX

Important rule:

These tables do not independently define report scope or progress.

For conditional-child rules, interaction metadata participates in activation semantics.

The render layer may currently use this metadata together with current effective answers to determine ACTIVE / INACTIVE presentation.

Completion-layer activation is authoritative in get_vsme_ctas_for_report_v2.

For conditional_child:

- the child is ACTIVE only when the parent's effective factual answer matches show_when_parent_value
- factual non-match, Missing, N/A, or Omitted makes the child INACTIVE
- INACTIVE children are excluded from completion
- stored child answers and metadata remain preserved

Long-term target is DB/RPC-authoritative activation for render as well.

---

# Repeatable Entity Pattern

Some UI flows use repeatable entity rows.

Examples:

- Sites
- Subsidiaries

Repeatable flows may use:

- report_repeatable_instance
- disclosure_answer.repeatable_instance_id

Rules:

- repeatables do not create a second answer-state model
- each field remains a normal disclosure_answer-backed datapoint answer
- field states still resolve as Answered / N/A / Omitted / Missing while ACTIVE
- repeatable UI row count is not completion authority
- empty repeatable rows are not reporting facts
- fully empty repeatable rows should not export
- completion remains CTA/RPC-authoritative

Some repeatable flows may contain lookup-backed fields.

Examples:

- B1 NACE
- B4 Pollutants
- B7 Waste Type
- B8 Workforce Country

Rules:

- display label
- persist option_code
- repeatable rows remain projection-only UI structures
- answer authority remains disclosure_answer

Sites:

- may use field-level prefill
- GPS is not prefilled because it is not part of company profile / Settings
- field-level ownership matters

Subsidiaries:

- current datapoints are NameOfTheSubsidiary and RegisteredAddressOfTheSubsidiary
- MVP uses repeatable UI block
- no automatic implicit N/A when no row is added
- soft validation only
- no hard blocking for partial rows

B8 Workforce:

- Contract Type and Gender use allow_na = false and allow_omit = true
- Country uses allow_na = true; N/A and Omit apply to the whole Country table as an explicit table-level state (never inferred from the rows entered)
- Country breakdown is reported only when employees are present in more than one country
- a single-country workforce may mark Country N/A
- EmployeeTurnoverRate is required when the undertaking has at least 50 employees according to the B1 employee-count method
- below that threshold, N/A is allowed
- turnover is derived from beginning employees, end employees and employees who left
- numeric zero is a valid answered value
- the B1 employee metric (Headcount / FTE) and counting method (AOP / EOP) remain authoritative; B8 shows them read-only
- Permanent, Male, Female, Other, the Country employee counts and the three turnover helper inputs use the shared numeric architecture (docs/04_answer_contract.md, Section 1A)
- Temporary contract and Not reported are server-derived (docs/03_rpc_contracts.md, B8 Workforce RPC contracts)
- Country has its own table-level answer state; EmployeeTurnoverRate has its own disclosure-level answer state (its helper inputs have none)
- B8 status icons read only the CTA projection: seven question-level items and one synthetic Country item; there is no local completion classification

---

# Preferred RPC

## get_vsme_questions_for_report_v2

Returns:

- in-scope questions
- existing answers
- resolved unit
- guidance_text
- example_answer
- datapoint_kind
- answer metadata value_jsonb

This RPC defines the authoritative render/question dataset.

UI must rely on this dataset for rendering,
but must not use it to compute completion totals.

---

## get_vsme_ctas_for_report_v2

Returns:

- section totals
- completed counts
- answered_count
- na_count
- omitted_count
- missing_count
- progress_ratio
- continue_section_code
- suggested_section_code

This RPC defines the authoritative completion state.

UI may optimistically update local progress state,
but must reconcile with RPC results.

Authorization (database/harden_vsme_ctas_v2_access.sql): SECURITY INVOKER; the caller must be authenticated and a member of the report's company, otherwise a generic permission denied (42501) is raised. Completion inputs are limited to questions and answers the caller may see (owner / admin, or an explicit company_member_topic_access row with can_view = true; access_type alone grants nothing). EXECUTE is revoked from PUBLIC and anon.

Each section also carries completion_answer_states (database/expose_vsme_cta_v2_completion_answer_states.sql): real, authorized, eligible completion question IDs mapped to answered | missing | na | omitted from the existing answer states. Synthetic items (B4 empty table, B8 Country) are counted but not mapped there.

Each section also carries synthetic_completion_answer_states (database/expose_vsme_cta_v2_synthetic_completion_answer_states.sql): a separate map of exposed synthetic items — currently only b8_country in B8, an empty object in every other emitted section; the B4 empty-table item is counted but not exposed. Both maps are published together by the same CTA request. Current consumers: the eight B7 derived-total status icons and the eight B8 status icons (seven question-level items, one synthetic Country item). Neither map is a state for every rendered question; an absent entry means no icon, never Missing (docs/03_rpc_contracts.md, Section 4).

Current B3 completion exclusions include:

- B3 Energy breakdown calculation inputs:
  - EnergyConsumptionFromElectricity
  - EnergyConsumptionFromSelfGeneratedElectricity
  - EnergyConsumptionFromFuels

TotalEnergyConsumption must remain completion-active.

The two Scope 1 + Scope 2 + Scope 3 intensities (TotalLocationBasedGreenhouseGasEmissionsIntensityValue, TotalMarketBasedGreenhouseGasEmissionsIntensityValue) participate in normal completion; their former exclusion was removed by database/enable_b3_total_ghg_intensity_completion.sql.

GrossScope3GreenhouseGasEmissions, TotalGrossLocationBasedGHGEmissions and TotalGrossMarketBasedGHGEmissions are no longer excluded by the former temporary Scope 3 exclusion and participate in normal completion.

---

## recompute_b3_derived_values

Helper recompute RPC.

Purpose:

- persist B3 Scope 1 + Scope 2 derived totals
- persist B3 Scope 1 + Scope 2 + Scope 3 derived totals
- persist B3 Scope 1 + Scope 2 intensity values
- persist B3 Scope 1 + Scope 2 + Scope 3 intensity values
- preserve user-set N/A / Omitted on derived targets
- set / merge source = "system" for system-generated values

Current source datapoints:

- GrossScope1GreenhouseGasEmissions
- GrossLocationBasedScope2GreenhouseGasEmissions
- GrossMarketBasedScope2GreenhouseGasEmissions
- GrossScope3GreenhouseGasEmissions
- Turnover

Current derived targets:

- TotalGrossLocationBasedScope1AndScope2GHGEmissions
- TotalGrossMarketBasedScope1AndScope2GHGEmissions
- TotalGrossLocationBasedGHGEmissions
- TotalGrossMarketBasedGHGEmissions
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
- Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
- TotalLocationBasedGreenhouseGasEmissionsIntensityValue
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Trigger expectations:

- run after relevant source value saves
- run after relevant source N/A / Omitted toggles
- run after enabling or removing N/A / Omitted on a B3 derived total
- run after removing N/A / Omitted from a B3 derived intensity
- not required after enabling N/A / Omitted on a B3 derived intensity (authoritative reconciliation still runs)
- run on B3 load safety sync where implemented

Must not:

- overwrite user-set N/A on derived targets
- overwrite user-set Omitted on derived targets
- compute partial Scope 1 + Scope 2 or Scope 1 + Scope 2 + Scope 3 totals
- treat numeric zero as Missing
- auto-propagate N/A or Omitted to derived targets
- bypass RLS / tenant boundaries

---

## prefill_company_profile_into_open_reports

Helper write RPC.

Purpose:

- deterministic company-profile prefill into eligible open report fields

Must not:

- overwrite user-owned fields
- bypass RLS / tenant boundaries
- affect scope or completion

---

## save_repeatable_site_answer

Helper write RPC where implemented.

Purpose:

- persist repeatable site answer fields
- preserve provenance / ownership metadata

Important parameter:

p_source TEXT

Rules:

- p_source = "company_profile" for prefill-owned writes
- p_source = "user" for user writes
- p_source = NULL preserves existing source
- metadata must be merged
- clear for prefillable fields must preserve row and set source = user

---
## B7 Repeatable Mass / Volume Pattern

B7 Waste and Relevant Materials use repeatable raw persistence with separate canonical Mass and Volume taxonomy branches.

Core rules:

- kg / t route to the Mass branch
- m3 routes to the Volume branch
- no separate measurement_mode is persisted
- mixed Mass / Volume rows are supported
- numeric zero is valid
- raw repeatable facts are not completion authority
- eligible derived totals represent completion outputs
- row-level Omitted preserves the raw value; known non-N/A values (Omitted included) contribute to the branch sum
- a raw Omitted input propagates omitted_sensitive to the derived total(s) of its branch; an Omitted input without a known value makes them NULL and Omitted; the other branch is independent
- the UI and export never disclose a protected total; these are B7-specific rules and do not change generic derived-datapoint or B3 GHG Omitted rules
- Waste row Omit / unomit and the Waste recompute are atomic server RPCs; Relevant Materials Omit remains a client-side sequence (docs/03_rpc_contracts.md, 7.1 and 7.2)
- the Waste Type is stored on the repeatable instance (axis_identifier / label), not in disclosure_answer
- table-level N/A preserves repeatable data
- branch eligibility and completion projection are authoritative in get_vsme_ctas_for_report_v2

Detailed persistence, aggregation, unit-routing, branch-eligibility, and UI behavior are defined in the dedicated product, RPC, unit, multi-member, and UI contracts.

---

# Output Requirements for AI Patches

When proposing changes:

- produce minimal diff-style patches
- do not refactor unrelated files
- keep changes deterministic
- keep changes testable
- respect existing RPC contracts
- never move completion logic to client side
- never reinterpret omitted or na logic in UI
- preserve value_jsonb metadata
- preserve source ownership semantics
- preserve lookup option_code persistence
- never replace option_code persistence with label persistence
- avoid destructive parent-child mutations
- avoid destructive clear behavior for prefillable fields
- do not persist B3 derived values directly in UI
- use recompute_b3_derived_values for B3 derived persistence
- do not reintroduce partial B3 GHG total computation
- do not reintroduce client-side replacement calculation of B3 GHG derived totals or intensities
- do not reintroduce B3 Energy breakdown inputs into completion


Always include verification steps.

Example verification sequence:

1. SQL check
2. RPC output check
3. UI rendering check
4. Progress calculation check
5. Derived recompute check where applicable

---

# Documentation Update Workflow

Documentation may be updated through GPT to reduce manual editing.

Rules:

- updates must remain lightweight
- no structural rewrites
- only reflect real implemented behaviour
- preserve document structure where possible

Returned files should be copied into:

/docs

Documentation must remain consistent with:

- DB schema
- RPC contracts
- answer storage contract
- unit contract
- RLS policies

Docs act as the single architectural reference for the system.

---

END OF CONTEXT