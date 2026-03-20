# PROJECT CONTEXT – VSME Reporting SaaS (SME-focused)

Architecture version: v0.5
Last structural update: Activation rules + render/completion dataset separation + CTA v2 completion semantics

---

## 1. Product Scope

Guided ESG reporting platform based on EFRAG VSME.
Target: SMEs without ESG experts.

This is NOT a full ESRS compliance platform.

Primary goals:

- simple answering UX
- deterministic scope & progress
- non-blocking export
- modular VSME structure (Core / Comprehensive / Add-ons)
- guided reporting via contextual help text
- deterministic unit handling based on VSME datapoint catalog
- pragmatic reuse of company profile data for report onboarding

Export is always allowed.
Missing answers are shown calmly.
N/A is valid and counts as complete (not missing).

---

## 2. VSME Module Strategy

Platform supports:

- VSME Core
- VSME Comprehensive
- VSME Core + selected incremental add-ons (Datapoint Packs)

Add-ons (Datapoint Packs):

- predefined bundles of VSME datapoints
- selectable on top of Core
- designed for specific reporting purposes (e.g. bank request, procurement, investor request)
- remain within VSME logic (not full ESRS)

DB representation:

Pack catalog stored in:

report_pack

Pack-to-datapoint mapping stored in:

vsme_datapoint_pack

Datapoint catalog stored in:

vsme_datapoint

Questions reference datapoints via:

disclosure_question.vsme_datapoint_id

Selected pack codes stored on:

report.vsme_pack_codes

Scope expansion is computed deterministically from report configuration.

---

## 3. Scope Rules (VSME)

For VSME flow, formal materiality assessment is NOT required.

All VSME questions are inherently applicable unless marked N/A by user.

A question/datapoint is considered in scope if:

- report.framework = 'VSME'
- included by report.vsme_mode
- OR included via selected datapoint packs (report.vsme_pack_codes)
- user has topic permission (enforced via RLS)

Topic permissions are backed by company_member_topic_access and enforced via RLS policies.

Materiality flags (if any legacy structures exist) are ignored in VSME flow.

Progress is computed only from in-scope questions.
N/A counts as complete.

N/A is an answer-state flag only.
It does not change scope.

---

## 4. Answer State Model

Each in-scope question/datapoint can be in one of these states:

Answered  
→ valid value stored in the correct typed column

N/A  
→ explicitly marked via value_jsonb -> { "na": true }

Missing  
→ no valid typed value and not marked N/A

Operationally, Missing means:

- no disclosure_answer row exists
- OR a row exists but all typed value columns are empty/null
- AND value_jsonb.na is not true

Progress formula:

Progress = (Answered + N/A) / (In-scope questions)

N/A counts as completed.

Important rule:

Completed = Answered + N/A  
Missing = Total − Completed

Answered means any typed value exists:

value_text  
value_numeric  
value_integer  
value_date  
value_boolean

Including:

0  
false

---

## 5. Question Metadata Model

Questions are defined in:

disclosure_question

Each question contains:

question_text  
guidance_text (optional)  
example_answer (optional)  
answer_type  
vsme_datapoint_id  
config_jsonb

guidance_text:

- explains what data is requested
- shown below question title
- informational only

example_answer:

- provides example input format
- shown below input field prefixed with "Example:"
- informational only

These fields:

- do NOT affect scope
- do NOT affect progress
- do NOT affect validation
- do NOT affect export readiness
- are read-only from UI perspective

They exist purely for guided reporting UX.

---

## 6. UNIT MODEL (CRITICAL)

Units are defined at the datapoint level.

Canonical source of truth:

vsme_datapoint.unit

This defines the correct unit for each VSME datapoint.

Examples:

Assets → EUR  
TotalWaterConsumption → m3  
EnergyConsumption → MWh

Unit may be null for datapoints where no display unit is needed.
UI must never invent a unit.

---

## 7. UNIT RESOLUTION CONTRACT (RPC)

RPC get_vsme_questions_for_report_v2 resolves unit using:

coalesce(disclosure_answer.unit, vsme_datapoint.unit, disclosure_question.unit)

Priority order:

1. disclosure_answer.unit  
2. vsme_datapoint.unit  
3. disclosure_question.unit

UI MUST rely on RPC-returned unit.
UI must never infer units independently.

---

## 8. TEMPLATE CURRENCY MODEL

Template currency datapoint:

vsme_datapoint_id = template_currency

Stored as:

disclosure_answer.value_text

Example:

EUR  
USD  
CZK

This defines the reporting currency for the report.

Template currency itself has no unit.

Other monetary datapoints have unit defined in:

vsme_datapoint.unit

Stored numeric values remain unit-agnostic.

Template currency is a report-level value.
It does not override vsme_datapoint.unit.

---

## 9. Determinism Principle

All scope, progress, and unit calculations must be deterministic:

- based only on DB state
- no implicit client-side filtering
- no hidden heuristics

Scope authority:

- report.framework
- report.vsme_mode
- report.vsme_pack_codes
- report.vsme_taxonomy_version
- vsme_datapoint_pack
- vsme_datapoint
- RLS permissions

RPC functions are the single source of truth for:

- in-scope question list
- progress calculation
- unit resolution

UI may update optimistically but must reconcile with RPC state.

---

## 10. RPC Contract Versioning

Preferred RPC:

get_vsme_questions_for_report_v2

Includes:

- guidance_text
- example_answer
- resolved unit
- datapoint_kind

Completion authority:

get_vsme_ctas_for_report_v2

Provides explicit completion semantics:

total  
completed  
answered_count  
na_count  
missing_count  
progress_ratio  
last_updated_at

Utility RPC:

prefill_company_profile_into_open_reports

Used for deterministic prefill of missing B1 answers from company profile.

---

## 11. Taxonomy Versioning (VSME)

Platform aligned with VSME XBRL taxonomy **1.2.0**.

Stored on:

report.vsme_taxonomy_version

Ensures:

- auditability
- deterministic exports
- forward compatibility.

---

## 12. Tech Stack

Frontend:

Next.js (App Router)  
React 19  
TypeScript  
Tailwind CSS

Backend:

Supabase  
Postgres  
Supabase Auth  
Row Level Security  
RPC functions

Architecture principles:

RPC-driven  
Deterministic  
No client-side scope logic

---

## 13. Core Database Model (STABLE)

Core tables:

company  
company_member  
company_member_topic_access  
topic  
report  
disclosure_question  
disclosure_answer  
report_pack  
vsme_datapoint  
vsme_datapoint_pack

Strict separation:

Company profile ≠ report answers.

Report-facing values always live in disclosure_answer.

---

## 14. Role Model

Owner / Admin → full access  
Editor → edit allowed topics  
Viewer → read-only

Permissions enforced via RLS.

---

## 15. Guardrails

DB schema is stable.

Never:

- implement unit logic in UI
- derive unit from question_text
- bypass RPC
- duplicate unit logic client-side
- treat company profile as live report data

Always:

- use RPC-returned unit
- treat vsme_datapoint.unit as canonical
- treat disclosure_answer as the report snapshot

---

## 16. Sections Panel – Scope-Derived Structure

Sections panel uses **CTA dataset** as the authoritative source.

RPC:

get_vsme_ctas_for_report_v2

Frontend must use:

cta.sections[].total  
cta.sections[].completed  
cta.sections[].answered_count  
cta.sections[].na_count  
cta.sections[].progress_ratio

UI must NOT recompute section totals client-side.

This guarantees:

- consistent progress
- correct exclusion of technical datapoints
- deterministic completion counts.

---

## 17. Render Dataset vs Completion Dataset (CRITICAL)

Two different datasets exist.

### Render dataset

RPC:

get_vsme_questions_for_report_v2

Used for:

- rendering questions
- composite cards
- conditional logic
- grouping
- prefill
- AI assist

Dataset may include:

- fact datapoints
- selected xbrl_technical datapoints

Technical datapoints may exist in DB and RPC output.

They are never rendered as standalone questions.

---

### Completion dataset

RPC:

get_vsme_ctas_for_report_v2

Used for:

- section totals
- report progress
- sticky navigation
- report overview

Completion dataset excludes:

datapoint_kind = 'xbrl_technical'

These datapoints:

- may exist in render dataset
- never count toward completion.

---

## 18. Temporary B3 Scope-3 Handling

Scope-3 dependent datapoints are currently excluded from completion dataset until full activation logic is implemented.

Temporarily excluded datapoints:

GrossScope3GreenhouseGasEmissions  
TotalGrossLocationBasedGHGEmissions  
TotalGrossMarketBasedGHGEmissions  
TotalLocationBasedGreenhouseGasEmissionsIntensityValue  
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Reason:

These datapoints require conditional activation based on Scope-3 reporting.

They remain in render dataset but are excluded from completion counts.

Marked as TEMPORARY until activation rules are fully implemented.

---

## 19. Question Grouping Model

Questions remain **atomic datapoint prompts** stored in:

disclosure_question

UI layout and interaction structure are defined through grouping metadata.

Tables:

question_group  
question_group_item

Purpose:

- visual grouping of questions
- paired question layouts
- parent → child dependencies
- structural rows used for XBRL tables

---

### question_group

Defines logical UI blocks.

Fields:

id  
framework  
taxonomy_version  
section_code  
code  
title  
description  
group_kind  
sort_order  
is_active  
config_jsonb

Supported group kinds:

block  
pair

Meaning:

block → vertical group  
pair → two-column layout

Example:

Base year | Target year

---

### question_group_item

Defines group membership.

Fields:

group_id  
question_id  
sort_order  
role  
config_jsonb

Supported roles:

primary  
secondary  
parent  
child  
entry  
technical

Meaning:

primary → main question  
secondary → paired question  
parent → controlling question  
child → dependent question  
entry → normal group item  
technical → hidden structural row

---

### Technical questions

Some XBRL datapoints represent:

- tables
- axes
- structural rows

Examples:

BreakdownOfEnergyConsumptionAxis  
BreakdownOfEnergyConsumptionTable

These use:

role = technical

Technical rows:

- exist in DB
- may be returned by RPC
- are never rendered as question cards
- never count toward completion totals.

---

### Parent → child behaviour

Parent questions may control child visibility.

Example:

Has the undertaking set a GHG reduction target?

Children:

Base year  
Target year

If parent = false:

children are hidden.

Hidden children:

- remain in DB
- are excluded from UI
- do not count toward visible question counts.

---

## 20. Multi-Member Datapoint Pattern (Composite Cards)

Some VSME datapoints use XBRL member structures.

Example: Energy consumption

EnergyConsumptionFromElectricity  
EnergyConsumptionFromElectricity_RenewableEnergyMember  
EnergyConsumptionFromElectricity_NonRenewableEnergyMember

Rendering model:

- composite UI card
- main datapoint = fact datapoint
- member datapoints = technical entries

Completion counting rule:

Only the fact datapoint counts toward completion.

Technical member datapoints:

- may be stored
- may be returned by RPC
- are excluded from completion totals.

---

## 21. disclosure_answer JSONB metadata conventions

value_jsonb is NOT NULL.

Empty metadata:

{}

Keys used:

na  
source

Example:

source = "company_profile"

Metadata must always be merged, not overwritten.

---

## 22. Company Profile vs Report Snapshot Model

Company profile:

- editable master data

Report answers:

- immutable snapshot for that report

Rules:

- company profile never rewrites submitted reports
- open reports may receive deterministic prefills
- users may override prefills

---

## 23. VSC AI

Coding is done via VSC AI.

Prompt structure:

STEP 1 (context):

Read docs/AI_CONTEXT.md and respect it.

STEP 2 (task):

We are modifying:
<exact file path>

Constraints:

- DB schema stable
- RLS enforced
- Use existing RPC contracts
- No client-side scope logic
- No client-side unit logic

Goal:
<single precise goal>

Return:

- minimal diff-like patch
- side effects
- verification steps

Scope must never be implemented client-side.

---

## 24. Docs Update Workflow

Docs maintenance process:

1) Paste relevant docs into GPT.
2) GPT performs light updates only.
3) GPT returns the full updated file.
4) Replace file in /docs.
5) VSC AI reads /docs as source of truth.

---

## 25. System Data Flow (Mental Model)

This section describes the high-level data flow of the reporting system.

It exists to provide a quick mental model for developers and AI agents.

The system is datapoint-driven and RPC-authoritative.

vsme_datapoint (canonical datapoint catalog)  
↓  
disclosure_question (question catalog metadata)  
↓  
get_vsme_questions_for_report_v2  
↓  
UI rendering (VsmeSectionClient / composite cards)  
↓  
user input  
↓  
disclosure_answer (report snapshot answers)  
↓  
get_vsme_ctas_for_report_v2  
↓  
Sections panel / Report status card  
↓  
Export layer (future XBRL export)

Important architectural rule:

The UI is a projection layer.

The database and RPC layer are the source of truth for:

scope  
progress  
unit resolution  
question ordering  
section visibility

UI must never recompute these rules.

---

## 26. RPC Responsibility Map

The system uses a small set of authoritative RPC functions.

Each RPC has a clearly defined responsibility.

RPC | Responsibility  
get_vsme_questions_for_report_v2 | Returns the authoritative render dataset: in-scope questions, answers, units, metadata  
get_vsme_ctas_for_report_v2 | Returns the authoritative completion dataset: section totals, report progress  
prefill_company_profile_into_open_reports | Deterministic initial population of missing answers from company profile

Important separation:

Render dataset and completion dataset are not identical.

Render dataset may include:

fact datapoints  
selected xbrl_technical datapoints

Completion dataset excludes:

datapoint_kind = 'xbrl_technical'

RPC layer is responsible for enforcing this separation.

UI must never implement these filtering rules independently.