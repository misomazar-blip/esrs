# 11 – PREFILL CONTRACT

This document defines deterministic prefill behaviour for VSME reports.

Prefill is a convenience feature that assists users by copying
known company profile data into report answers.

Prefill must never modify the reporting logic.

---

# 1. Purpose

Prefill populates missing answers using data from the company profile.

Example:

company.name → reporting entity legal name

Prefill improves UX by reducing duplicate manual entry.

Prefill is not a reporting authority.

Scope, progress, and readiness are determined entirely by RPC logic.

---

# 2. Prefill RPC

Current implementation:

prefill_company_profile_into_open_reports(company_id)

This RPC scans open reports belonging to the company and fills
missing answers when appropriate.

The RPC operates deterministically using predefined mappings between:

- company profile fields
- VSME datapoints
- disclosure_question entries

Mappings are datapoint-driven.

This means:

company field → vsme_datapoint → disclosure_question

Client code must never implement its own prefill logic.

Prefill logic must remain server-controlled and catalog-driven.

---

# 3. Eligibility Rules

Prefill applies only when:

- report.framework = 'VSME'
- report.status != 'submitted'
- the target field is eligible for prefill

A field is eligible when:

- no effective typed value exists and the field is not protected by user ownership

OR

- value_jsonb.source = 'company_profile'

A field is not eligible when:

- value_jsonb.source = 'user'
- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true
- a legacy row without source already contains a typed value

Typed value columns include:

- value_text
- value_numeric
- value_integer
- value_date
- value_boolean

Empty string and NULL are treated as no typed value.

Prefill must never run on submitted reports.

Submitted reports are treated as immutable snapshots.

Rows explicitly marked as N/A or Omitted are not eligible for prefill,
even when a typed value remains preserved underneath the active answer state.

---

## 3.1 Field-Level Eligibility (CRITICAL UPDATE)

Prefill eligibility is evaluated **per field**, not per row / instance.

A field is eligible for prefill if:

- no effective value exists
OR
- value_jsonb.source = 'company_profile'

A field is NOT eligible if:

- value_jsonb.source = 'user'
- value_jsonb.na = true
- value_jsonb.omitted_sensitive = true

This applies even within the same repeatable instance.

Example:

Site row:

- address → prefilled
- city → user edited

→ prefill may update address, but must not touch city

Additional clarification:

Some prefill flows may use section-specific eligibility rules.

Example:

B1 NACE prefill evaluates the effective state of the NACE disclosure group rather than individual NACE codes.

Such exceptions must be explicitly documented and remain deterministic.

---

## 3.2 Legacy Row Handling

Legacy rows are rows without value_jsonb.source.

Rules:

Case A:

- no source
- no typed value

→ eligible for prefill

Case B:

- no source
- has typed value

→ treat as user-entered → NOT eligible for prefill

Important:

- empty string is treated as no value
- NULL is treated as no value

---

# 4. Overwrite Protection (CRITICAL)

Prefill must never overwrite existing user answers.

Allowed:

- create answer row if none exists
- populate typed value column when empty
- overwrite values previously set by prefill (source = company_profile)

Not allowed:

- replace user-entered values
- overwrite fields where source = 'user'

If any typed value exists and is owned by user, prefill must skip that field.

User answers always take precedence.

Important clarification:

If an answer is marked Omitted and an underlying typed value still exists,
prefill must still skip that answer.

Prefill must never replace preserved hidden values.

---

# 5. Prefill must not create N/A states

Prefill is only allowed to populate typed value columns.

Prefill must never:

- set value_jsonb.na
- remove value_jsonb.na
- set value_jsonb.omitted_sensitive
- remove value_jsonb.omitted_sensitive

The N/A flag represents a deliberate user decision.

The Omitted flag represents a deliberate sensitive / confidential disclosure decision.

Prefill must not simulate user intent.

---

# 6. Provenance Tracking

Prefilled values must include metadata:

value_jsonb.source = "company_profile"

Example:

{
  "source": "company_profile"
}

This metadata allows the UI to display informational hints such as:

Prefilled from company profile.

This metadata does not affect:

- completion logic
- validation
- export readiness
- scope determination

---

## 6.1 Ownership Model (NEW)

Prefill establishes **ownership** of a field.

Ownership states:

- source = company_profile → system-owned (prefill-controlled)
- source = user → user-owned (locked from prefill)

Rules:

- prefill may overwrite only system-owned fields
- prefill must never overwrite user-owned fields
- user edit must switch ownership to user

This ensures prefill is:

- idempotent
- predictable
- non-destructive

---

# 7. JSON Merge Rule

When writing metadata, JSON must always be merged.

Correct pattern:

coalesce(existing_jsonb,'{}'::jsonb)  
|| jsonb_build_object('source','company_profile')

Incorrect pattern:

value_jsonb = '{ "source": "company_profile" }'

Overwriting JSON would destroy other metadata such as:

- na flag
- omitted_sensitive flag
- existing source metadata
- future metadata fields

JSON metadata must always be treated as a mergeable object.

---

# 8. Report Snapshot Principle

Reports represent historical reporting snapshots.

Company profile data may update eligible prefill-controlled fields in open reports according to the deterministic prefill rules.

User-owned report answers must not be modified automatically by company profile changes.

Prefill is a convenience mechanism for eligible fields in open reports, not a live synchronization authority.

Once a field becomes user-owned, its report value is authoritative and must not be overwritten by prefill.

Additional clarification:

Some prefill flows may use section-specific eligibility rules.

Example:

B1 NACE prefill evaluates the effective state of the NACE disclosure group rather than individual NACE codes.

Such exceptions must be explicitly documented and remain deterministic.

This also applies when a report answer is intentionally marked as Omitted:
the report snapshot remains authoritative and must not be changed by prefill.

---

# 9. Prefill Execution Timing

Prefill is typically triggered after a company profile update.

Typical flow:

1. User updates company profile  
2. Company row is saved  
3. Backend calls:

prefill_company_profile_into_open_reports(company_id)

4. Missing answers in open reports may be filled

Prefill is not executed continuously during normal report editing.

---

# 10. Prefill Scope (Current MVP)

Current mappings focus primarily on identity fields.

Typical examples:

- company legal name
- company address
- city
- postal code
- country code
- company identification number
- VAT number

These typically correspond to B1 onboarding questions.

Mapping is intentionally limited to avoid unintended overwrites.

## 10.1 B1 NACE Prefill

Current implementation supports company NACE prefill.

Source:

company_nace_code

Target:

B1 NACE reporting answers

Current behavior:

- report answers remain authoritative
- company profile acts as a convenience source only
- prefill executes only when B1 NACE report state is effectively empty
- existing report NACE answers must never be overwritten

Important clarification:

The existence of one populated B1 NACE answer is sufficient to treat the report NACE state as user-owned.

Partial synchronization is intentionally avoided.

Current rationale:

- preserve report snapshot ownership
- avoid accidental overwrite
- maintain deterministic prefill behavior

---

# 11. Future Prefill Extensions

Additional prefill mappings may include:

- employee count
- balance sheet total
- net turnover
- company size indicators

Implemented mappings already include:

- company identity fields
- company address fields
- registration identifiers
- company NACE classifications

All mappings must follow the same overwrite protection rules.

Future extensions must remain:

- deterministic
- datapoint-driven
- server-controlled

Client-side heuristics must never be introduced.

---

# 12. Determinism Requirement

Prefill must always produce the same result given the same inputs:

- company row
- report configuration
- question catalog
- existing answers

No randomness or heuristics are allowed.

This guarantees:

- predictable behaviour
- reproducible report state
- safe debugging

---

# 13. Separation of Responsibilities

Company profile (company table):

Stores current organization data.

Report answers (disclosure_answer):

Store report snapshot data.

Prefill bridges the two only for eligible prefill-controlled fields in open reports.

The two data domains must remain logically separate.

---

# 14. RPC Authority

Prefill must never influence:

- reporting scope
- progress calculation
- section visibility
- export readiness

These are determined exclusively by RPC functions such as:

get_vsme_questions_for_report_v2  
get_vsme_ctas_for_report_v2

Prefill only affects eligible prefill-controlled answer population in open reports.

Legacy note:

get_vsme_ctas_for_report remains only for backward compatibility and must not be used by new product flows.

---

# 15. Omitted / Sensitive Interaction Rule

If a question is marked as sensitive / confidential:

value_jsonb.omitted_sensitive = true

then prefill must always skip that answer.

Reason:

- Omitted is an explicit user / product-level disclosure decision
- Omitted counts as completed when Omitted is permitted by the question's effective answer_state_policy
- Omitted must not be overwritten by convenience automation
- Preserved hidden typed values must remain untouched

Prefill must treat Omitted with the same or stricter protection than N/A.

---

# 16. Clear vs Prefill Interaction (NEW)

For fields participating in prefill:

Clearing a value must not re-enable prefill.

Rules:

- clear must keep the row in DB
- clear must set source = 'user'
- clear must store empty value ("" or NULL depending on type)

Result:

- field becomes user-owned
- prefill must no longer apply

Rationale:

User must be able to intentionally remove prefilled data
without it being reintroduced by subsequent prefill runs.

---

END OF CONTRACT