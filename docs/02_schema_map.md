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

---

## disclosure_answer

Stores answers to reporting questions.

Identity constraint:

`(report_id, question_id)`

Each question has at most one answer per report.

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
- `value_jsonb.na = true` means N/A
- if `na = true`, the row is treated as N/A, not as Answered
- Missing means no typed value and not N/A

---

# 3. FRAMEWORK CATALOG DOMAIN

Framework catalog tables define what is asked, not what is answered.

They represent the reporting taxonomy and metadata.

---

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

Example:

- `UndertakingsLegalForm` remains `answer_type = text`
- but UI may render it as a dropdown because `config_jsonb.allowed_values` is present

This preserves compatibility with datapoint/value-type enforcement in DB triggers.

Additional note:

Some `disclosure_question` rows may represent technical or structural datapoints connected to XBRL layout concepts. These rows may still exist in render RPC datasets but should not automatically be treated as standalone user-facing question cards.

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

---

## 5.1 VSME Modes

### core

Includes sections:

`B*`

These sections contain the baseline VSME dataset.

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

Some datapoints are optional or conditional.

These are product concepts such as:

- always_active
- if_applicable
- if_parent_yes
- manual_optional

Important architectural rule:

These activation concepts should first affect completion/progress dataset, not automatically reshape render dataset if doing so would break grouped/composite UI.

Current important case:

Scope 3 in B3 is treated as an optional branch.

Until full branch activation is implemented, Scope 3-dependent datapoints are excluded from completion/progress counts.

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

- report status card
- sections card
- sticky header / section navigation
- report settings sections overview
- progress indicators

Current architectural rule:

This RPC defines the authoritative completion/progress dataset.

Current counted-scope behavior excludes:

- datapoints where `datapoint_kind = 'xbrl_technical'`
- temporary Scope 3-dependent B3 datapoints until branch activation exists

Temporary B3 exclusions:

- `GrossScope3GreenhouseGasEmissions`
- `TotalGrossLocationBasedGHGEmissions`
- `TotalGrossMarketBasedGHGEmissions`
- `TotalLocationBasedGreenhouseGasEmissionsIntensityValue`
- `TotalMarketBasedGreenhouseGasEmissionsIntensityValue`

Returned completion fields per section include:

- total
- completed
- answered_count
- na_count
- missing_count
- progress_ratio
- last_updated_at

Completion semantics:

- `answered_count` = typed answers only
- `na_count` = explicit N/A rows
- `completed = answered_count + na_count`
- `missing_count = total - completed`

These exclusions are temporary and must be revisited when Scope 3 activation is implemented.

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
- existing typed answers are never overwritten
- provenance is recorded in `value_jsonb.source = "company_profile"`

This RPC is a helper action only.

It does not influence scope, progress, or question selection.

### Determinism Requirement

Same report configuration plus same database state must always produce the same RPC output.

Client-side filtering or recomputation is not allowed.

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
- source

Examples:

- `{ "na": true }`
- `{ "source": "company_profile" }`

Metadata must always be merged, not blindly replaced.

## 7.2 N/A representation

N/A is stored as:

`value_jsonb -> { "na": true }`

When `na = true`, typed value columns do not count as Answered.

The row is treated as N/A.

## 7.3 Conditional child auto-NA pattern

For currently implemented conditional-child flows, when a child becomes inactive:

- typed value columns are cleared
- `value_jsonb.na = true`

When it becomes active again:

- `na` is removed
- user may answer again

This keeps the answer state deterministic and prevents hidden invalid values from persisting.

This behavior is currently piloted in B1.

## 7.4 Unit Resolution

Units are resolved in RPC.

Canonical source:

`vsme_datapoint.unit`

Resolution order:

`coalesce(disclosure_answer.unit, vsme_datapoint.unit, disclosure_question.unit)`

UI must always use the RPC-returned unit.

## 7.5 Multi-member datapoint pattern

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

## 7.6 Cross-section derived datapoints

Some datapoints are derived from values stored in other sections.

Example:

- B1 turnover
- B3 emissions
- B3 intensity datapoints derived from emissions / turnover

Important principles:

- derived datapoints still persist in `disclosure_answer`
- they remain part of report snapshot state
- they are not automatically equivalent to technical rows
- they may be updated by UI synchronization logic or DB-triggered logic depending on implementation phase

This pattern is important for B3 GHG cards and future Scope 3 expansion.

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

### Missing

No typed value stored and not marked N/A.

Operationally, Missing means:

- no disclosure_answer row exists
- OR typed value columns are empty
- AND `value_jsonb.na` is not true

### Progress Rule

Completion ratio:

`(Answered + N/A) / total_in_scope`

### Completion formulas

`Completed = Answered + N/A`

`Missing = Total - Completed`

N/A counts as completed.

---

# 9. UI PAGE → DATA MODEL MAP

## Report Sections page

Route:

`/reports/[id]/sections/[sectionCode]`

Uses:

- `get_vsme_questions_for_report_v2`
- `get_vsme_ctas_for_report_v2`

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

Important:

These metadata tables and local models shape the UX, not the authoritative completion totals.

Displayed section totals must come from CTA/progress dataset, not local raw question counts.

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

This may create or update missing overlapping answers in open VSME reports.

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

---

## Report status card

Top report status UI must use completion-aware totals.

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

This affects presentation only.

It must not redefine authoritative completion totals.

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
- pilot auto-NA behavior for inactive child questions

This pilot establishes the pattern for future sections.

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

Temporary current limitation:

Scope 3 branch is not yet fully activated in UI/progress logic.

Therefore some Scope 3-dependent B3 datapoints are excluded from completion counts until activation flow is implemented.

The table-style pattern does not change:

- scope logic
- completion logic authority
- unit resolution authority
- report snapshot semantics

It changes only the interaction and rendering model.

---

# 13. SECURITY MODEL

Tenant isolation enforced via Row Level Security (RLS).

Access determined by:

- company_member
- company_member_topic_access

No cross-company access is permitted.

Catalog tables remain readable to authenticated users.

Questionnaire UX metadata is shared metadata, not tenant data.

---

# 14. DESIGN PRINCIPLES

Application architecture follows these rules:

1. DB defines structure
2. RPC defines scope and progress logic
3. UI renders state
4. Interaction metadata shapes UX only
5. Render dataset and completion dataset are separate concepts

UI must not redefine:

- scope
- progress
- completion totals
- unit resolution
- taxonomy alignment

All business logic for reporting state must remain in the database layer.

Interaction metadata may shape:

- grouping
- visibility
- pair rendering
- table rendering
- conditional child behavior
- technical row hiding
- composite-card layout

but must never become a second source of truth for scope or progress.

---

END OF SCHEMA MAP