# 10 – PRODUCT LOGIC (VSME Reporting)

This document defines the product-level rules for the VSME reporting experience.

It describes how the reporting UI behaves from the user perspective.

Technical architecture and DB schema are documented elsewhere.

---

# 1. Core Reporting Principle

The platform is a guided ESG reporting tool for SMEs, not a compliance enforcement engine.

Key design goals:

- simple answering UX
- deterministic progress
- non-blocking export
- proportional reporting logic aligned with VSME

Users can always export their report.

Missing answers are visible but do not block export.

The system guides completion but does not enforce compliance gates.

---

# 2. Question States

Each question can be in one of three states.

### Answered

User provided a valid typed value.

Detected when any typed value exists:

- value_text
- value_numeric
- value_integer
- value_date
- value_boolean

Important clarification:

Typed Answered is not the same thing as overall Completed.

Completed also includes explicit N/A rows.

---

### Not Applicable (N/A)

User explicitly marks the question as not applicable.

Stored as:

value_jsonb → { "na": true }

N/A counts as completed.

---

### Missing

Question has:

- no typed value
- not marked as N/A

Missing means the question still requires user attention.

---

# 3. Completion Logic

Completion is calculated as:

Completed = Answered + N/A

Missing = Total − Completed

Progress % = Completed / Total

Important rule:

N/A counts as completed.

Completion logic is derived from DB state only.

Current authoritative completion fields in CTA v2:

- answered_count
- na_count
- completed
- missing_count
- total
- progress_ratio

---

# 4. Progress Scope

Progress is computed at multiple levels.

### Section level

Example:

B1 – Basis for preparation

Completion uses only questions belonging to that section’s completion dataset.

---

### Group level

Example group:

General Information

Group progress aggregates section-level completion totals.

Group progress is derived from section progress.

---

### Report level

Report progress uses all in-scope completion-eligible questions.

Displayed in the Report status card.

---

# 5. Progress Authority

Progress logic is computed in RPC:

get_vsme_ctas_for_report_v2

UI must not recompute progress independently.

UI may optimistically update local state but must reconcile with RPC results.

RPC remains the authoritative source of truth.

Legacy RPC:

get_vsme_ctas_for_report

is retained for compatibility only and must not be used by new UI consumers.

---

# 6. Render Dataset vs Completion Dataset

Two datasets exist in the system.

Render dataset:

get_vsme_questions_for_report_v2

Used for:

- loading questions
- rendering questionnaire UI
- providing question metadata

Completion dataset:

get_vsme_ctas_for_report_v2

Used for:

- progress calculations
- section totals
- report completion
- report status card
- sticky header progress
- section navigation progress

These datasets are intentionally not identical.

Examples:

- render dataset may include technical datapoints
- optional datapoints may not count toward completion
- temporary exclusions may exist

UI must always use CTA RPC for completion totals.

---

# 7. Live Progress Updates

Progress updates immediately when:

- answer is saved
- answer is deleted
- N/A is toggled

UI updates local state immediately.

After refresh or navigation, progress is reloaded from RPC.

Authoritative refreshed values come from:

get_vsme_ctas_for_report_v2

---

# 8. Save Strategy

Answers are saved using:

onBlur

Behavior:

1. User edits field
2. Field loses focus
3. Save request is sent
4. Local UI updates completion
5. UI reconciles with RPC-confirmed completion state

This keeps the UI fast and reduces explicit save actions.

---

# 9. Section Navigation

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

---

# 10. Sticky Section Header

Each section page includes a sticky header with:

- Section title
- Answered count
- N/A count
- Missing count
- Completion %

The header stays visible while scrolling.

Sticky header is informational only.

Progress values are derived from CTA RPC state.

Current sticky header mapping:

- Answered count → answered_count
- N/A count → na_count
- Missing count → missing_count
- Completion % → progress_ratio

Important:

Sticky header must not compute counts from raw render/question rows.

---

# 11. Units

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

---

# 12. Export Philosophy

Export is always available.

Before export the system may show:

- Completion %
- Missing items
- Major reporting gaps

But export remains possible.

Goal:

guidance rather than enforcement.

Exports always reflect the current report snapshot.

---

# 13. Company Profile Prefill

Some questions overlap with company profile information.

Examples:

- company legal name
- address
- city
- postal code
- country
- registration number
- VAT number

If these fields exist in the company profile, the system may prefill missing report answers.

Prefill behavior:

- only applies to missing answers
- never overwrites typed answers
- applies only to open / non-submitted reports

Prefill is executed via RPC:

prefill_company_profile_into_open_reports

---

# 14. Prefill Indicator

If an answer originates from company profile data, the UI may show:

Prefilled from company profile.

Indicator is based on metadata:

value_jsonb.source = "company_profile"

This is informational only.

It does not affect progress.

---

# 15. Editing Prefilled Answers

Users may freely edit prefilled values.

When edited:

- the value becomes a normal user answer
- user-entered value takes precedence

Prefill never locks inputs.

---

# 16. Report Snapshot Principle

Reports represent a snapshot of answers at the time of reporting.

Changing company profile data later does not modify existing report answers.

This guarantees:

- historical consistency
- reproducible reports
- stable exports

Company profile data assists only with initial report population.

---

# 17. Section Visibility Rules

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

---

# 18. Deterministic Scope

Question scope is determined exclusively by report configuration:

- report.framework
- report.vsme_mode
- report.vsme_pack_codes
- report.vsme_taxonomy_version

Scope computation happens in RPC:

get_vsme_questions_for_report_v2

UI must not infer scope.

UI must not filter questions independently.

Important distinction:

Render scope and completion scope are related but not identical.

---

# 19. Questionnaire Interaction Metadata

Questionnaire UX behavior may be influenced by metadata tables:

- question_group
- question_group_item
- question_interaction_rule

These define:

- grouped question layouts
- conditional child questions
- paired question rendering
- UX interaction rules

Important:

These tables do not define scope.

They do not define progress.

They do not influence export readiness.

They only shape how in-scope questions are rendered.

---

# 20. Derived / Cross-Section Datapoints

Some datapoints depend on values from other sections.

Example:

GHG emissions intensity metrics depend on:

- emissions values (B3)
- turnover (B1)

These datapoints may be:

- recomputed in UI
- persisted in disclosure_answer
- recalculated when source values change

This creates cross-section coupling.

The architecture currently allows derived datapoints to exist as normal answers.

Future improvements may introduce:

- DB-level derived datapoint triggers
- deterministic recomputation RPC

This is not implemented yet.

---

# 21. Temporary B3 Completion Exclusions

Some B3 datapoints are intentionally excluded from current completion totals.

Examples:

- GrossScope3GreenhouseGasEmissions
- TotalGrossLocationBasedGHGEmissions
- TotalGrossMarketBasedGHGEmissions
- TotalLocationBasedGreenhouseGasEmissionsIntensityValue
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Reason:

Scope 3 branch activation is not fully implemented yet.

These datapoints may still be present in render dataset and B3 UI flows, but they do not count toward completion until the branch activation model is completed.

This is intentional product behavior, not a bug.

---

# 22. UX Design Principle

The reporting experience should feel:

- simple
- calm
- transparent

The user should always understand:

- what is missing
- what is completed
- what is optional

The system guides the user toward completion without introducing compliance barriers.

---

END OF DOCUMENT