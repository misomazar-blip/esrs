# 02 – DATABASE SCHEMA MAP (VSME Reporting SaaS)

This document explains how the database model is used by the application layer.

It is not a raw schema dump.

For physical schema definitions see:

- `02_db_schema.sql`

For RPC contracts see:

- `03_rpc_contracts.md`

---

# 1. DOMAIN OVERVIEW

The system contains four primary data domains.

### A) Tenant-owned operational data

Scoped per company.

Protected by Row Level Security (RLS).

Tables:

- company
- company_member
- company_member_topic_access
- report
- disclosure_answer

These contain company reporting data.

Tenant data represents customer-specific reporting state and must never be exposed across companies.

Additional note:

Repeatable entity persistence, where present, also belongs to tenant-owned operational data.

Example:

- report_repeatable_instance

Repeatable entity persistence is still part of report snapshot storage and must remain tenant-scoped.

---

### B) Shared framework/catalog metadata

Global reference data.

Readable by authenticated users.

Tables:

- disclosure_question
- topic
- vsme_datapoint
- report_pack
- vsme_datapoint_pack

These define the reporting framework itself.

They are not company-owned data.

They represent the static reporting catalog aligned with the VSME taxonomy.

### B2) Shared lookup/reference catalogs

Global reusable lookup datasets.

Readable by authenticated users.

Tables:

- lookup_source
- lookup_version
- lookup_option
- lookup_option_translation

These define reusable controlled-value lists used by the questionnaire UI.

Current migrated datasets include:

- Country
- NACE
- Waste Type
- Pollutant

Lookup catalogs are not company-owned data.

They are shared reference metadata.

Important rule:

The UI displays translated lookup labels, but persisted answers store canonical `option_code` values.

Lookup catalogs do not define scope.

Lookup catalogs do not define progress.

Lookup catalogs do not define export inclusion.

---

### C) Questionnaire UX metadata

Global metadata used only for questionnaire interaction behavior.

Tables:

- question_group
- question_group_item
- question_interaction_rule

These define:

- grouped questionnaire rendering
- conditional question behavior
- pair/group interaction patterns
- technical row handling for richer layouts

They do not define scope.

They do not define progress.

They do not define export logic.

They exist to support a better answering UX while keeping scope/progress logic in DB/RPC.

---

### D) Derived / progress computation domain

This is not a separate physical schema domain, but an important architectural domain.

It combines:

- render RPC dataset
- completion/progress RPC dataset
- derived datapoint calculations
- cross-section dependencies

Main RPCs:

- `get_vsme_questions_for_report_v2`
- `get_vsme_ctas_for_report_v2`

Main principle:

Render dataset and completion dataset are intentionally not identical.

Additional note:

Derived / progress logic must not infer answer state from UI-only row visibility.
Completion is based on the authoritative CTA dataset.

---

# 2. TENANT DOMAIN (Company Data)

These tables store company-owned reporting data.

---

## company

Represents a tenant organization.

Stores reusable company master data, such as:

- legal name
- address
- city
- postal_code
- country_code
- identification_number
- vat_number
- contact details

Important architectural principle:

Company data represents current master data, not report snapshots.

Reports store independent answer snapshots in `disclosure_answer`.

To reduce duplicate typing, company profile data may be used for prefilling missing report answers, but the report answer always becomes the authoritative snapshot.

Additional clarification:

Company profile data must never be treated as live report data.

Company profile data can only affect report answers through deterministic prefill helper flows and only for eligible open report fields.

---

## company_member

Defines membership and roles.

Roles:

- owner
- admin
- editor
- viewer

Membership determines report access.

Membership is scoped to a specific company.

Membership is unique per `(company_id, user_id)`, not per user globally. A user may hold independent memberships and different roles across multiple companies. Removing one membership does not revoke memberships in other companies.

The effective membership-management security contract is defined in `05_rls_policies.md`, section 2.1 (S2.0A.3). This hardening does not change the table schema.

---

## company_member_topic_access

Defines topic-level permissions.

Controls which users may:

- view
- edit

specific reporting topics.

This table is primarily used by Row Level Security policies.

If `access_type = all`, the user can access all topics.

If `access_type = selected`, access is determined by this table.

Clarification (verified answer and CTA access only): for disclosure_answer SELECT and get_vsme_ctas_for_report_v2, the recorded effective rule is company membership AND (owner / admin OR an explicit row in this table with can_view = true for the question's topic); access_type = 'all' alone does not grant answer or CTA topic access (database/harden_vsme_ctas_v2_access.sql). This does not describe every other policy.

---

## report

Represents a reporting instance for:

- company_id
- reporting_year

A report represents a snapshot of ESG reporting answers for a specific company and year.

Important configuration fields:

- framework
- vsme_mode
- vsme_pack_codes
- vsme_taxonomy_version

These fields define the scope model of the report.

Each report has its own independent scope configuration.

Important note:

Report configuration drives deterministic render scope through RPC.
UI must never hardcode scope itself.

Additional clarification:

Submitted reports are immutable from the perspective of helper prefill flows.

Open reports may receive deterministic prefills only for eligible fields.
This does not make company profile data live report data.

---

## disclosure_answer

Stores answers to reporting questions.

Base identity pattern:

`(report_id, question_id)`

For non-repeatable questions, each question has at most one answer per report.

For repeatable entity flows, answer identity may additionally include
`repeatable_instance_id` according to the active DB uniqueness strategy.

Repeatable uniqueness must be confirmed from the physical schema and must not
be inferred independently by UI.

Answers represent the report snapshot.

Even if the company profile later changes, existing report answers remain unchanged.

This ensures historical report stability.

Typed value columns include:

- value_text
- value_numeric
- value_integer
- value_date
- value_boolean
- value_number

Optional metadata is stored in `value_jsonb`.

`value_jsonb` is NOT NULL.

Empty metadata state is `{}`.

Important note:

For some advanced questionnaire/table patterns, multiple related datapoints may be rendered together in one visual block, but persistence still happens per `question_id` / `datapoint`.

Additional answer-state rules:

- `0` is a valid answered value
- `false` is a valid answered value
- empty string is NOT a valid answered value
- `value_jsonb.na = true` means N/A
- `value_jsonb.omitted_sensitive = true` means Omitted / Sensitive
- if `omitted_sensitive = true`, the row is treated as Omitted, not as Answered
- if `na = true`, the row is treated as N/A, not as Answered
- Missing means no typed value and not N/A and not Omitted
- State priority is: Omitted > N/A > Answered > Missing
- Completed = Answered + N/A + Omitted

Additional metadata rules:

- `value_jsonb.source` may store provenance / ownership metadata
- current known source values include:
  - `company_profile`
  - `user`
  - `system`
- source does not affect completion semantics
- source does affect prefill overwrite protection
- JSON metadata must always be merged, not overwritten

Repeatable answer note:

Where repeatable entity flows are enabled, `disclosure_answer` may be associated with a repeatable instance using `repeatable_instance_id`.

This does not change answer-state semantics.

Each field still resolves through the same Answered / N/A / Omitted / Missing model while ACTIVE.

Lookup-backed answer note:

Some text/select answers may store lookup `option_code` values.

In these cases:

- the stored value remains the canonical answer value
- translated labels are resolved only for presentation
- UI must not persist translated labels
- answer-state semantics remain unchanged

Examples:

- country code
- NACE code
- waste type code
- pollutant code

Exception: the B7 Waste Type is not stored in disclosure_answer. It is repeatable-row context of a report_repeatable_instance with section_code 'B7' and group_code 'B7_WASTE_GENERATED_TABLE': axis_identifier = canonical lookup code (waste_type / EFRAG_VSME_2025), label = lookup label. A row without a Waste Type carries a generated internal axis_identifier (waste_...).
---

## report_repeatable_instance

Represents a repeatable entity instance where present in the current schema.

Examples:

- Site 1
- Site 2
- Subsidiary 1
- Subsidiary 2

Purpose:

- stable identity for repeatable UI rows
- grouping related answer rows into one repeatable entity
- preserving repeatable row order / instance identity where implemented

Important rules:

- repeatable instances do not define a second answer model
- answer state remains per field / per disclosure_answer row
- empty repeatable rows are not reporting facts
- fully empty repeatable rows should not be exported
- repeatable UI row count is not completion scope authority

---

# 3. FRAMEWORK CATALOG DOMAIN

Framework catalog tables define what is asked, not what is answered.

They represent the reporting taxonomy and metadata.

---
## Lookup catalog tables

Lookup catalog tables provide reusable, versioned reference datasets for large controlled-value selections.

Tables:

- `lookup_source`
- `lookup_version`
- `lookup_option`
- `lookup_option_translation`

Current sources include:

- `country`
- `nace`
- `waste_type`
- `pollutant`

Current versions include:

- `ISO_3166_1_ALPHA2_CURRENT`
- `NACE_REV2_2025`
- `EFRAG_VSME_2025`

Persistence rule:

- UI displays translated labels
- `disclosure_answer` stores canonical `option_code`

This ensures:

- stable persistence
- translation support
- centralized dataset maintenance
- consistent search UX
- dataset versioning

Lookup-backed fields remain normal report answers.

They do not introduce a second answer model or second persistence model.


## disclosure_question

Master catalog of questions.

Shared by:

- ESRS
- VSME

Key fields:

- framework
- question_text
- topic_id
- section_code
- vsme_datapoint_id


Additional UX metadata:

- guidance_text
- example_answer
- config_jsonb

These fields:

- do NOT affect scope
- do NOT affect validation
- do NOT affect progress
- do NOT affect export readiness

They exist purely for guided reporting UX.

Important note:

`answer_type` remains the storage/type contract.

UI may choose a richer widget based on metadata in `config_jsonb`.
`config_jsonb` may also define per-question Answer State Policy:

- `config_jsonb.answer_state_policy.allow_na`
- `config_jsonb.answer_state_policy.allow_omit`

The implicit/default policy is:

- `allow_na = true`
- `allow_omit = true`

Only deviations from this default need to be stored explicitly.

Policy resolution uses explicit-false semantics:

- missing `answer_state_policy` means both states are allowed
- missing `allow_na` means N/A is allowed
- missing `allow_omit` means Omitted is allowed
- only explicit `false` disables the corresponding state

Answer State Policy controls which answer states are available for a question.
It does not control scope or activation.

Example:

- `UndertakingsLegalForm` remains `answer_type = text`
- but UI may render it as a dropdown because `config_jsonb.allowed_values` is present

This preserves compatibility with datapoint/value-type enforcement in DB triggers.

Additional note:

Some `disclosure_question` rows may represent technical or structural datapoints connected to XBRL layout concepts. These rows may still exist in render RPC datasets but should not automatically be treated as standalone user-facing question cards.

Additional clarification:

Standalone rendering, grouped rendering, composite rendering, and repeatable rendering are all UI interpretations of the catalog.

They do not change the fact that `disclosure_question` remains the atomic question/datapoint prompt model.

### section_code ownership

`section_code` is an application section ownership identifier.

It is not limited to official EFRAG chapter names.

The application may introduce additional first-class sections when this results
in cleaner ownership of rendering, navigation, completion and export.

Current examples:

- BGEA
- BENA
- BSOA
- BGOA

These sections own the four "Disclosure of any other..." datapoints.

Visible section names are a presentation concern and may differ from the
internal `section_code`.

---

## topic

Logical grouping of questions.

Topics are used for:

- navigation
- access control
- reporting organization

Topics also serve as the authorization boundary used by RLS.

---

## vsme_datapoint

Defines canonical datapoints aligned with the VSME taxonomy.

Each datapoint defines:

- semantic meaning
- value type
- canonical unit
- datapoint kind
- level

Units are defined in `vsme_datapoint.unit`.

This is the canonical source of truth for units.

The UI must never infer units independently.

Important architectural note:

Some reporting patterns use:

- member datapoints
- fact datapoints

within one logical visual block.

Example:

- renewable member
- non-renewable member
- total fact

The catalog remains flat even when the UI renders a grouped table.

Important datapoint classification:

- `fact`
- `xbrl_technical`

Current rule:

- `xbrl_technical` datapoints may still appear in render dataset when needed by grouped/composite UI
- `xbrl_technical` datapoints never count toward completion/progress totals
- `xbrl_technical` datapoints must not become Omitted / Sensitive answer targets

---

## report_pack

Catalog of VSME add-on packs.

Packs represent bundles of datapoints that extend the reporting scope.

Example purposes:

- financing
- supply-chain requests
- investor ESG questionnaires

---

## vsme_datapoint_pack

Mapping table connecting datapoints to packs.

Structure:

`datapoint_id ↔ pack_code`

This table allows deterministic scope expansion.

---

# 4. QUESTIONNAIRE UX METADATA DOMAIN

These tables support questionnaire interaction only.

They do not decide what is in scope.

They do not decide completion.

They do not participate in export calculation.

---

## question_group

Defines visible questionnaire blocks inside a section.

Example in B1:

- Company identity
- Company size
- Reporting basis
- Report continuity
- Sites
- Subsidiaries

Key fields:

- framework
- taxonomy_version
- section_code
- code
- title
- group_kind
- sort_order
- is_active
- config_jsonb

Used by UI to render grouped blocks.

Supported `group_kind` values currently include:

- block
- pair

Typical meaning:

- `block` = vertical grouped questions
- `pair` = two-column paired rendering

Additional clarification:

Some repeatable flows may be rendered through dedicated UI logic instead of direct question_group binding.

That is a UI structuring choice only and does not define scope or completion.

---

## question_group_item

Maps `disclosure_question` rows into groups.

Key fields:

- group_id
- question_id
- sort_order
- role
- config_jsonb

Typical `role` values include:

- primary
- secondary
- parent
- child
- supporting
- entry
- technical

Important convention:

Rows marked as `technical` may exist in metadata but are hidden from the main questionnaire flow.

This is used for technical XBRL-oriented helper rows such as typed-axis fields, table anchors, or structural helper rows.

Important clarification:

This metadata-layer `technical` role is a render convention.
It is not the same thing as `vsme_datapoint.kind = 'xbrl_technical'`, although they often overlap conceptually.

---

## question_interaction_rule

Defines interactive questionnaire behavior.

Current rule types:

- pair
- conditional_child
- conditional_group

Typical examples:

- identifier scheme + identifier value as a pair
- legal form -> legal form other
- previous-report boolean -> follow-up explanation fields
- basis for reporting -> subsidiaries group

Important principle:

These rules affect rendering and answer-state UX only.

They do not affect scope.

They do not define authoritative progress.

Additional clarification:

The current system still evaluates some render-layer activation in UI using this metadata and current answers.

This is transitional.

Completion-layer activation is authoritative in CTA v2 RPC.

Target architecture is DB/RPC-authoritative activation for render, completion, and export.

---

# 5. VSME SCOPE MODEL

The scope of render questions in a report is determined deterministically from:

- report.framework
- report.vsme_mode
- report.vsme_pack_codes
- report.vsme_taxonomy_version
- vsme_datapoint_pack
- disclosure_question.section_code
- disclosure_question.vsme_datapoint_id

Scope logic is implemented only in RPC functions.

The UI must never compute scope itself.

Important distinction:

- render scope
- completion/progress scope

are related but not identical.

Additional clarification:

Activation can make a render-eligible datapoint ACTIVE or INACTIVE in the current runtime flow.

INACTIVE is not an answer state.

INACTIVE datapoints are excluded from completion scope.

Stored answer data may remain preserved while inactive.

---

## 5.1 VSME Modes

### core

Includes sections:

`B*`

These sections contain the baseline VSME dataset.

This intentionally includes application-owned B sections such as:

- BGEA
- BENA
- BSOA
- BGOA

Core scope is therefore derived from application section ownership rather than
strictly from official EFRAG chapter names.

---

### core_plus

Includes:

- core sections (B*)
- datapoints from selected add-on packs

Packs are selected via `report.vsme_pack_codes`.

---

### comprehensive

Includes:

- core sections (B*)
- all comprehensive sections (C*)

Add-on packs are ignored in comprehensive mode.

---

## 5.2 Add-on Packs

Add-on packs extend reporting scope.

Tables involved:

### report_pack

Catalog of packs.

### vsme_datapoint_pack

Mapping between `datapoint_id ↔ pack_code`.

Questions link to datapoints via `disclosure_question.vsme_datapoint_id`.

Scope expansion is always computed in database logic.

UI must never compute pack scope.

---

## 5.3 Conditional / optional scope branches

Some datapoints may be optional or conditional.

Historical documentation or migration artifacts may reference activation concepts such as:

- always_active
- if_applicable
- if_parent_yes
- manual_optional

These concepts are not currently implemented as a generic live render-RPC activation mechanism.

They must not be treated as authoritative deployed behavior.

Current B3 Scope 3 behavior:

Scope 3 is supported as an optional B3 disclosure branch.

GrossScope3GreenhouseGasEmissions may be entered when applicable to the undertaking.

Scope 3 participates in server-side B3 derived recomputation when a valid numeric value is present.

Scope 3-dependent derived totals remain governed by the B3 derived recompute contract and must not be calculated or persisted independently by UI.

Under the current CTA contract, GrossScope3GreenhouseGasEmissions, TotalGrossLocationBasedGHGEmissions and TotalGrossMarketBasedGHGEmissions are completion-eligible.

The two Scope 1 + Scope 2 + Scope 3 intensity datapoints (TotalLocationBasedGreenhouseGasEmissionsIntensityValue, TotalMarketBasedGreenhouseGasEmissionsIntensityValue) are computed, rendered and persisted, and follow normal CTA completion semantics; their former completion exclusion was removed by `database/enable_b3_total_ghg_intensity_completion.sql` (see `03_rpc_contracts.md`).

---

# 6. RPC SOURCE OF TRUTH

Application logic relies on RPC functions for deterministic behavior.

---

## get_vsme_questions_for_report_v2(report_id)

Responsible for:

- computing render scope
- expanding datapoint packs
- ordering questions
- returning existing answers
- resolving units
- returning guidance_text
- returning example_answer
- returning datapoint_kind

This RPC is the single source of truth for:

- render question list
- section membership in render dataset
- in-scope render questions

UI must not recompute scope.

Important implementation note:

The RPC may return both:

- normal fact datapoints
- technical / structural datapoints needed for richer layouts

The UI is responsible for rendering decisions based on metadata, but not for redefining scope.

Important note:

This is a render/question dataset.
It is not the authoritative source for displayed completion totals.

Additional clarification:

Row presence in render dataset does not imply:

- current ACTIVE state
- completion inclusion
- standalone visible card rendering
- export inclusion

---

## Lookup search helper RPC

Helper RPC used by lookup-backed search components.

Purpose:

- search reusable lookup datasets
- return option codes and display labels
- support dataset versioning
- support translated UI labels where available

Current usage includes:

- Country
- NACE
- Waste Type
- Pollutant

Important:

This RPC is a lookup helper only.

It does not define scope.

It does not define completion.

It does not define activation.

It does not change answer-state semantics.

Selected lookup values are persisted as canonical `option_code` values in normal `disclosure_answer` rows.

--- 

## get_vsme_ctas_for_report_v2(report_id)

Responsible for:

- computing completion percentage
- section totals
- section answered/completed totals
- section progress ratio
- continue section
- suggested section
- readiness / progress signals

Used by:

- report-level completion indicator
- report section navigation
- sticky header / section navigation
- report settings sections overview
- progress indicators

Current architectural rule:

This RPC defines the authoritative completion/progress dataset.

Current counted-scope behavior excludes:

- datapoints where `datapoint_kind = 'xbrl_technical'`
- INACTIVE datapoints

These general exclusions are not exhaustive. Datapoint-specific CTA exclusions and projections (for example B3 Energy breakdown inputs, B7 raw inputs, and the B4 / B8 projections) are defined authoritatively in `03_rpc_contracts.md`.

Returned completion fields per section include:

- total
- completed
- answered_count
- na_count
- omitted_count
- missing_count
- progress_ratio
- last_updated_at

Completion semantics:

Additional property per section (additive):

- completion_answer_states — real, authorized, eligible completion question IDs mapped to answered | missing | na | omitted (synthetic B4 / B8 items are counted but not mapped; see 03_rpc_contracts.md, Section 4)
- synthetic_completion_answer_states — a separate map of exposed synthetic completion items (database/expose_vsme_cta_v2_synthetic_completion_answer_states.sql): currently only b8_country in B8; every other emitted section receives an empty object. The B4 empty-table item remains counted by its existing projection but is not exposed. No schema change was introduced.

The function is SECURITY INVOKER and bound to the caller's authorized company and topics (05_rls_policies.md, Section 10).

Completion semantics:

- `answered_count` = typed answers only
- `na_count` = explicit N/A rows
- `omitted_count` = explicit Omitted / Sensitive rows
- `completed = answered_count + na_count + omitted_count`
- `missing_count = total - completed`

### B7-specific completion projection

B7 repeatable Waste and Relevant Materials inputs use a raw-input / derived-output model.

Current answer structure:

- Waste rows: report_repeatable_instance (B7_WASTE_GENERATED_TABLE) with the Waste Type context; raw answers WasteDivertedToRecycleOrReuse{Mass,Volume} and WasteDirectedToDisposal{Mass,Volume} (value_numeric, unit)
- Waste derived totals (flat answers): TotalHazardousWasteGenerated{Mass,Volume}, TotalNonHazardousWasteGenerated{Mass,Volume}, TotalWasteGenerated{Mass,Volume}
- Relevant Materials rows: report_repeatable_instance (B7_RELEVANT_MATERIALS_TABLE); answers NameOfMaterialUsed (value_text), WeightOfMaterialUsed or VolumeOfMaterialUsed (value_numeric, unit)
- Materials derived totals (flat answers): TotalMassOfMaterialUsed, TotalVolumeOfMaterialUsed
- an Omitted raw answer may be metadata-only (value_numeric NULL, value_jsonb.omitted_sensitive = true)

- repeatable raw input facts are excluded from CTA completion
- derived totals are the completion-bearing outputs
- Mass and Volume are separate sibling branches
- branch usage is inferred from preserved raw `value_numeric IS NOT NULL`
- numeric zero is a valid used-branch value
- if neither branch has been used, both derived branches remain in scope
- if only one branch has been used, the unused sibling branch is excluded
- if both branches have been used, both remain in scope
- N/A / Omitted overlays on raw values do not deactivate a previously used branch
- explicit N/A / Omitted state on a derived total remains respected
- no separately persisted `measurement_mode` is part of this model

Legacy RPC:

- `get_vsme_ctas_for_report`

is retained temporarily for backward compatibility only and must not be used by new UI consumers.

---

## prefill_company_profile_into_open_reports(company_id)

Helper RPC used for onboarding convenience.

Purpose:

- copy overlapping company profile fields into open VSME reports
- fill missing answers only

Typical overlapping fields include:

- company name
- address
- city
- postal code
- country code
- registration number
- VAT number

Rules:

- only open / non-submitted reports are targeted
- user-owned answers are never overwritten
- rows explicitly marked N/A are skipped
- rows explicitly marked Omitted are skipped
- provenance is recorded in `value_jsonb.source = "company_profile"`

This RPC is a helper action only.

It does not influence scope, progress, or question selection.

### Prefill eligibility

Prefill eligibility is evaluated per field.

A field is eligible if:

- no effective value exists
- OR `value_jsonb.source = "company_profile"`

A field is not eligible if:

- `value_jsonb.source = "user"`
- `value_jsonb.na = true`
- `value_jsonb.omitted_sensitive = true`
- legacy row has a typed value but no source metadata

Legacy interpretation:

- no source + no typed value → eligible
- no source + typed value → user-owned / protected from overwrite

### Determinism Requirement

Same report configuration plus same database state must always produce the same RPC output.

Client-side filtering or recomputation is not allowed.

---

## save_repeatable_site_answer(...)

Helper RPC used for repeatable site answer persistence where implemented.

Purpose:

- persist a field inside a repeatable site instance
- preserve deterministic provenance / ownership metadata
- support site-specific prefill and clear behavior

Current important parameter:

- `p_source TEXT`

Source behavior:

- `p_source = 'company_profile'` → prefill-owned write
- `p_source = 'user'` → manual user write
- `p_source = NULL` → preserve existing source metadata

This RPC is a helper write action only.

It does not influence scope, progress, activation, or question selection.

---

# 7. ANSWER STORAGE MODEL

Answers are stored in `disclosure_answer`.

Typed value columns:

- value_text
- value_numeric
- value_integer
- value_date
- value_boolean
- value_number

Optional metadata:

- unit
- notes
- data_quality
- source_document
- confidence_level

## 7.1 Metadata storage

Additional metadata is stored in `value_jsonb`.

`value_jsonb` is NOT NULL.

Empty metadata state:

`{}`

Common metadata keys include:

- na
- omitted_sensitive
- source

Examples:

- `{ "na": true }`
- `{ "omitted_sensitive": true }`
- `{ "source": "company_profile" }`
- `{ "source": "user" }`

Metadata must always be merged, not blindly replaced.

Important rules:

- setting N/A must not destroy source
- setting Omitted must not destroy source
- setting source must not destroy unrelated metadata keys
- setting N/A must remove Omitted
- setting Omitted must remove N/A

## 7.2 N/A representation

N/A is stored as:

`value_jsonb -> { "na": true }`

When `na = true`, typed value columns do not count as Answered.

The row is treated as N/A.
Existing typed values may remain preserved underneath the N/A state.

Removing N/A makes the preserved typed value available again under normal
answer-state interpretation.

## 7.3 Omitted / Sensitive representation

Omitted is stored as:

`value_jsonb -> { "omitted_sensitive": true }`

When `omitted_sensitive = true`, typed value columns do not count as Answered.

The row is treated as Omitted.

Omitted counts as completed.

Existing typed values may remain preserved underneath the Omitted state.
Removing Omitted makes the preserved typed value available again under normal
answer-state interpretation.

## 7.4 Conditional child stored-state pattern

Older / pilot conditional-child flows may have stored inactive child state by:

- clearing typed value columns
- setting `value_jsonb.na = true`

Current architecture uses a non-destructive conditional-child model.

Conditional-child eligibility is based on the parent's EFFECTIVE factual answer.

A child is ACTIVE only when the parent's effective factual answer matches
the rule's `show_when_parent_value`.

Therefore:

- matching factual parent value → child ACTIVE
- non-matching factual parent value → child INACTIVE
- parent Missing → child INACTIVE
- parent N/A → child INACTIVE
- parent Omitted → child INACTIVE

N/A and Omitted may preserve the parent's underlying typed/raw value.
Activation logic must inspect the effective parent answer state and must not
activate a child solely from a preserved raw value.

When a child becomes INACTIVE:

- parent change must not create child answers
- parent change must not delete child answers
- parent change must not mutate child answer states
- stored child values and metadata may remain preserved
- stored child state is ignored while inactive for completion
- the child must not be automatically marked N/A or Omitted

When the child becomes ACTIVE again:

- preserved values and metadata remain available

This keeps answer state deterministic while preserving user input.

## 7.5 Unit Resolution

Units are resolved in RPC.

Canonical source:

`vsme_datapoint.unit`

Resolution order:

`coalesce(disclosure_answer.unit, vsme_datapoint.unit, disclosure_question.unit)`

UI must always use the RPC-returned unit.

## 7.6 Multi-member datapoint pattern

Some visual questionnaire blocks represent multiple related datapoints.

Typical structure:

- member datapoint A
- member datapoint B
- aggregated fact datapoint
- optional grand total fact

Example pattern:

- renewable
- non-renewable
- total

Storage principle:

- member datapoints may persist separately from fact datapoints
- aggregated totals remain separate stored facts
- the UI may render them together in one table/block
- the DB model remains flat and deterministic

This pattern is documented in more detail in:

- `12_multi_member_datapoint_pattern.md`

## 7.7 Cross-section derived datapoints

Some datapoints are derived from values stored in other sections.

Example:

- B1 turnover
- B3 emissions
- B3 intensity datapoints derived from emissions / turnover

Important principles:

- derived datapoints still persist in `disclosure_answer`
- they remain part of report snapshot state
- they are not automatically equivalent to technical rows
- persisted/exported derived datapoints must be computed and persisted through explicit server-side RPC / DB logic
- UI may compute helper previews for presentation, but must not be the persistence authority for derived datapoints
- exception: B3 GHG derived totals and intensity values are rendered only from authoritative persisted answer data; UI must not calculate replacement values for them

This pattern is important for B3 GHG cards including Scope 3.

Current B3 derived persistence authority:

- `recompute_b3_derived_values(p_report_id uuid)`

This RPC computes and persists four B3 GHG totals (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based) and four GHG intensity values (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based).

Storage: the four totals use `value_numeric`; the four intensities use `value_text` under the current compatibility contract. Legacy `value_number` is not a fallback for B3 derived rendering.

The full target list, intensity formulas and call points are defined in `03_rpc_contracts.md` and `04_answer_contract.md`; synchronization architecture is described in `01_ARCHITECTURE.md` (3.8.1).

System-generated derived values use:

- `value_jsonb.source = "system"`

Derived additive totals are strict and non-partial.

They are computed only when all required source inputs are valid numeric values.

For the current B3 recompute contract, Missing, N/A, or Omitted required
source inputs block computation of the affected derived value.

Derived answer-state behavior must be defined by the explicit datapoint-specific
or recompute contract; there is no universal derived-state propagation rule.

Numeric zero is a valid source value and participates normally in additive calculations.

## 7.8 Clear semantics

Clearing a value without setting N/A or Omitted makes the field Missing.

For prefillable fields:

- clear must not delete the row
- clear should set `value_jsonb.source = "user"`
- clear should use datatype-specific empty representation

Datatype-specific cleared representation:

- text / string / select / enum → empty string
- numeric / number → NULL
- integer → NULL
- date → NULL
- boolean → NULL

For non-prefillable fields:

- row deletion may still be acceptable where no metadata must be preserved

---

# 8. ANSWER STATE MODEL

Question state definitions.

### Answered

Valid typed value present.

This includes:

- non-empty text
- numeric value
- integer value
- date value
- boolean value
- zero
- false

### N/A

`value_jsonb.na = true`

### Omitted

`value_jsonb.omitted_sensitive = true`

Omitted means:

- applicable but intentionally not disclosed
- completed
- higher priority than typed value presence
- preserved typed value may exist underneath

### Missing

No typed value stored and not marked N/A or Omitted.

Operationally, Missing means:

- no disclosure_answer row exists
- OR typed value columns are empty
- AND `value_jsonb.na` is not true
- AND `value_jsonb.omitted_sensitive` is not true

### State priority

`Omitted > N/A > Answered > Missing`

### Progress Rule

Completion ratio:

`(Answered + N/A + Omitted) / total_in_scope_active`

### Completion formulas

`Completed = Answered + N/A + Omitted`

`Missing = Total - Completed`

N/A counts as completed.

Omitted counts as completed.

### INACTIVE clarification

INACTIVE is not an answer state.

If a datapoint is INACTIVE:

- it is excluded from completion total
- stored answer data may remain preserved
- stored answer state is ignored for current completion semantics

---

# 9. UI PAGE → DATA MODEL MAP

## Report Sections page

Route:

`/reports/[id]/sections/[sectionCode]`

Uses:

- `get_vsme_questions_for_report_v2`
- `get_vsme_ctas_for_report_v2`
- lookup search helper RPCs for lookup-backed fields where applicable

Responsible for:

- rendering questions
- saving answers
- displaying progress
- section navigation
- sticky header completeness state

For B1, it also uses:

- question_group
- question_group_item
- question_interaction_rule

for grouped questionnaire rendering and conditional behavior.

For B3 and similar richer sections, the UI may also construct a local render model from:

- disclosure_question
- question_group
- question_group_item
- interaction metadata
- datapoint mappings
- local composite-card helpers

For B3 GHG derived totals and intensities, this local render model projects authoritative persisted answer data and does not calculate replacement values.

For repeatable entity flows such as Sites and Subsidiaries, the UI may construct repeatable row render models from:

- render dataset rows
- repeatable instances
- answer rows linked by repeatable_instance_id
- product-specific row helpers

For lookup-backed fields, the UI may render specialized search components such as:

- Country search
- NACE search
- Waste type search
- Pollutant search

These components are presentation helpers.

They resolve labels for users but persist canonical codes in `disclosure_answer`.

Important:

These metadata tables and local models shape the UX, not the authoritative completion totals.

Displayed section totals must come from CTA/progress dataset, not local raw question counts.


Additional Information sections use the same page architecture as every other
section.

The only presentation difference is that the UI may replace internal
application section codes with user-friendly display names.

This does not affect routing, persistence or completion logic.
---

## Report Settings page

Route:

`/reports/[id]/settings`

Allows user to change:

- report.vsme_mode
- report.vsme_pack_codes

Packs loaded from `report_pack`.

After saving scope, questions are recalculated via `get_vsme_questions_for_report_v2`.

Section overview / section counts should use `get_vsme_ctas_for_report_v2`.

---

## Profile / Company page

Route:

`/[locale]/profile`

Used for editing company master data.

After successful company update, the app may call `prefill_company_profile_into_open_reports`.

This may create or update eligible overlapping answers in open VSME reports.

Important:

Prefill is per-field and source-aware.
It must not overwrite user-owned fields.

---

## Questions debug panel

Report Settings page contains a collapsible Questions overview panel.

Purpose:

- support/debug view
- export troubleshooting

Shows:

- question_text
- section_code
- answer_state
- answer_preview

This panel is not part of the normal user flow.

It may inspect render dataset rather than completion dataset.

Important:

If the panel shows stored data for INACTIVE datapoints,
that data must be interpreted as stored/debug information only,
not current completion state.

---

## Report-level completion indicator

Report-level completion UI must use completion-aware totals.

Expected source:

- `get_vsme_ctas_for_report_v2`

It must not compute totals from raw render/question rows.

---

# 10. SECTION STRUCTURE

Sections are derived from the active completion-aware section list.

Rules:

Show section only if `total_questions > 0`.

Hide sections with `0 / 0 questions`.

Section ordering follows deterministic `section_code` ordering.

Prev / Next navigation uses the same in-scope section list.

For rendering within a section, the UI may construct an internal render model that separates:

- grouped blocks
- standalone questions
- hidden technical rows
- conditionally hidden child rows
- composite-card-consumed rows
- repeatable entity blocks

This affects presentation only.

It must not redefine authoritative completion totals.

### Additional Information sections

The four "Disclosure of any other..." datapoints are implemented as native
application sections.

Current section ownership and user-facing display titles:

- BGEA → Additional info – General
- BENA → Additional info – Environment
- BSOA → Additional info – Social
- BGOA → Additional info – Governance

These display titles are presentation metadata.

The underlying section identifiers, database ownership, routing, completion scope and persistence contracts remain unchanged.

These sections participate in:

- routing
- section navigation
- CTA/progress
- render scope
- export

exactly like standard B/C sections.

No virtual sections, synthetic completion buckets or cross-section rendering
are used.

---

# 11. B1 QUESTIONNAIRE STRUCTURE (PHASE 1 PILOT)

B1 is the first section using the questionnaire interaction layer.

Current B1 behavior includes:

- grouped rendering by `question_group`
- group membership via `question_group_item`
- technical rows hidden from main flow
- legal form rendered as dropdown via `config_jsonb.allowed_values`
- boolean questions rendered as dropdown:
  - `— Select —`
  - `Yes`
  - `No`
- conditional child visibility using `question_interaction_rule`


Current conditional-child architecture uses non-destructive parent-child behavior.

When a child becomes INACTIVE:

- stored values may remain preserved
- stored flags may remain preserved
- completion ignores the child while inactive

Parent changes should not mutate child answers.

---

# 12. TABLE-STYLE QUESTIONNAIRE PATTERN (B3 PILOT)

B3 is the first section using a richer table-style questionnaire pattern.

Current B3 behavior establishes these principles:

- one visual row may represent multiple related datapoints
- member values and aggregated totals persist separately
- UI may keep local editing state for stable subtotal/grand-total behavior
- final persistence remains per datapoint / per answer row
- deterministic DB state remains the source of truth

Current B3 pattern includes:

- Energy composite card
- GHG composite card
- cross-section dependency on B1 turnover for intensity calculations
- optional Scope 3 input
- server-side persistence of derived B3 totals and intensity through `recompute_b3_derived_values`
- rendering of B3 GHG derived totals and intensity from authoritative persisted answer data (B3 Energy calculation-input helpers are unaffected)

The table-style pattern does not change:

- scope logic
- completion logic authority
- unit resolution authority
- report snapshot semantics

It changes only the interaction and rendering model.

Current B3 Energy typed storage (no schema change):

- Renewable / Non-renewable member inputs (..._RenewableEnergyMember, ..._NonRenewableEnergyMember): value_text, holding the canonical decimal
- row totals (EnergyConsumptionFromElectricity, EnergyConsumptionFromSelfGeneratedElectricity, EnergyConsumptionFromFuels): value_numeric
- TotalEnergyConsumption: value_numeric

Row totals and TotalEnergyConsumption are persisted answers; only the Renewable / Non-renewable column totals are presentation-only.
This storage model applies to B3 Energy only; B3 GHG derived datapoints follow their own contract (docs/04_answer_contract.md).

Additional clarification:

If Omitted / Sensitive is supported in composite cards,
it applies only to eligible fact datapoints.

Technical / structural datapoints must not become completion-bearing due to UI composition.

---

# 13. REPEATABLE ENTITY PATTERN

Some sections use repeatable entity flows.

Current examples:

- Sites
- Subsidiaries

Repeatable entity flows allow multiple rows of related datapoints.

Storage model:

- report_repeatable_instance may provide row identity
- disclosure_answer.repeatable_instance_id may link answer rows to the instance
- each field still persists as a normal disclosure_answer row

Important rules:

- repeatables do not create a second answer-state model
- each field follows Answered / N/A / Omitted / Missing semantics while ACTIVE
- empty repeatable rows are not reporting facts
- fully empty repeatable rows should not export
- completion remains CTA/RPC-authoritative

Repeatable rows may contain lookup-backed fields.

Examples:

- B1 Sites may use Country lookup
- B1 NACE rows use NACE lookup
- B4 pollutant rows use Pollutant lookup
- B7 waste rows use Waste Type lookup
- B8 workforce country rows use Country lookup

B5 biodiversity rows (repeatable instances with section_code 'B5' and group_code 'B5_BIODIVERSITY_TABLE') carry the linked B1 Site as structural metadata: value_jsonb.linked_site_id on the row's B5 answers.
It is not a completion-bearing datapoint and is maintained by set_b5_site_link (docs/03_rpc_contracts.md, 6.1).
A Site linkage on a row without answers is carried by a metadata-only Area answer (value_numeric NULL, value_jsonb with unit and linked_site_id), which remains Missing.

Lookup-backed repeatable fields still persist normal `disclosure_answer` rows linked to `repeatable_instance_id` where applicable.

Sites:

Current site fields include:

- AddressOfSite
- CityOfSite
- PostalCodeOfSite
- CountryOfSite
- GPSLocationOfSite

Sites may use field-level prefill.

GPS is not prefilled because it is not part of company profile / Settings.

Subsidiaries:

Current VSME datapoints include:

- NameOfTheSubsidiary
- RegisteredAddressOfTheSubsidiary

MVP behavior:

- repeatable UI block
- no parent question required yet
- soft validation
- no hard blocking for partial rows
- no automatic implicit N/A when no row is added

---

# 14. SECURITY MODEL

Tenant isolation enforced via Row Level Security (RLS).

Access determined by:

- company_member
- company_member_topic_access

No cross-company access is permitted.

Catalog tables remain readable to authenticated users.

Questionnaire UX metadata is shared metadata, not tenant data.

Helper RPCs must respect tenant boundaries.

SECURITY DEFINER functions must include explicit membership checks where needed and must not bypass intended RLS behavior.

---

# 15. DESIGN PRINCIPLES

Application architecture follows these rules:

1. DB defines structure
2. RPC defines scope and progress logic
3. UI renders state
4. Interaction metadata shapes UX only
5. Render dataset and completion dataset are separate concepts
6. Lookup datasets provide reusable reference values, not reporting authority

UI must not redefine:

- scope
- progress
- completion totals
- unit resolution
- taxonomy alignment
- lookup persistence values

All business logic for reporting state must remain in the database layer.

Interaction metadata may shape:

- grouping
- visibility
- pair rendering
- table rendering
- conditional child behavior
- technical row hiding
- composite-card layout
- repeatable entity rendering

but must never become a second source of truth for scope or progress.

Additional current architecture note:

Render activation is currently partially evaluated in UI from authoritative metadata and current answers.

Completion activation is authoritative in CTA v2 RPC.

Target architecture is DB/RPC-authoritative activation for render, completion, and export.

Additional lookup principle:

Large controlled-value lists should use the shared lookup architecture instead of section-specific hardcoded dropdown datasets.

Specialized UI components may wrap the shared lookup search pattern, but they must follow the same persistence model:

- display label
- persist `option_code`
---

END OF SCHEMA MAP