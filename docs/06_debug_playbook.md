06 – DEBUG PLAYBOOK (VSME SaaS)

This document defines how to debug safely and systematically.
No random fixes. No emotional coding.

When something breaks, follow this order:

Reproduce
Identify layer (UI vs RPC vs RLS vs DB)
Minimal diagnostics
Minimal fix
Verify with role matrix

0. Quick triage (2 minutes)

Answer these first:

Does the bug happen for all users or only certain roles?
Is the data missing in UI only or also missing in DB?
Is it a frontend crash, an RPC error, or an RLS denial?
Is this report on the expected vsme_taxonomy_version?
Is the issue related to report snapshot data or company master data?
Is the issue in render dataset, completion dataset, or both?
Is the datapoint ACTIVE or INACTIVE right now?
Is the issue about stored state in DB, or effective runtime state in UI / completion?
Is this a prefilled field, user-owned field, or legacy row without source?
Is this a repeatable entity field or normal single-answer field?

Fast checks:

Browser console → errors + Network tab
Supabase logs → API / policy errors
SQL editor → verify rows actually exist
Compare render RPC vs completion RPC for the same report
Check whether parent / child activation is involved
Check value_jsonb metadata: na, omitted_sensitive, source
Check whether repeatable_instance_id is involved

Never guess the layer. Identify it first.

1. FRONTEND ERRORS

1.1 “X is not defined”

Typical causes:

Missing import
Function declared after usage in closure context
Wrong hook import (useCallback vs useCallBack)
Stale dev server cache

Checklist:

Verify import spelling
Verify function scope
Confirm correct React hook imports
Restart clean:

stop dev server
delete .next
run npm run dev

1.2 React Hook issues

Symptoms:

Infinite re-render
Stale state
Dependency warnings

Rules:

Functions used in useEffect must be:

defined inside effect OR
wrapped in useCallback

Never silence eslint warnings blindly.

1.3 Next.js App Router param hydration

Symptoms:

params undefined
sectionCode empty

Fix:

Normalize params before usage.

Example pattern:

const params = useParams<{ locale: string; id: string; sectionCode: string }>();

const reportId = typeof params.id === 'string' ? params.id : '';
const sectionCode =
typeof params.sectionCode === 'string'
? params.sectionCode.toUpperCase()
: '';

Never assume params are immediately hydrated.

1.4 Sticky navigation debugging

Sticky nav visibility depends on:

scroll threshold AND footer visibility.

Debug checklist:

Verify scroll handler
Verify IntersectionObserver
Verify state logic

Sticky must depend on:

scrolledPastThreshold && !footerNavVisible

Never rely on raw scrollY guesses.

1.5 Sections header / layout debugging

If the Sections panel header looks wrong:

Check:

header layout container
row layout container
whether header and rows use the same grid/flex column structure

Current intended header convention:

left: Sections
right: Completion

No global numeric total should be shown in the header.

If Completion is visually misaligned, fix layout only.
Do not touch progress logic.

2. DATA LOADING ISSUES

2.1 Questions not rendering

Check RPC output first:

select section_code, count(*)
from public.get_vsme_questions_for_report_v2('<report_id>')
group by section_code;

If RPC returns rows → frontend issue
If RPC empty → DB or scope issue

Also verify report configuration:

select framework, vsme_mode, vsme_pack_codes, vsme_taxonomy_version
from report
where id='<report_id>';

Never debug UI before verifying RPC.

Additional check:

If the missing question is a child / conditional datapoint, verify whether it is:

present in render dataset
logically hidden by UI activation evaluation
excluded from completion because INACTIVE

Do not assume “not visible” means “not returned by RPC”.

2.2 Progress not recalculating

Progress source of truth = RPC.

Checklist:

Save mutation success
Refetch progress RPC
Verify value stored correctly

Test directly:

select *
from get_vsme_ctas_for_report_v2('<report_id>');

Important:

New UI progress debugging must use:

get_vsme_ctas_for_report_v2

Legacy get_vsme_ctas_for_report is retained only for backward compatibility.

Additional rule:

If render rows look correct but progress still looks wrong,
compare:

get_vsme_questions_for_report_v2
get_vsme_ctas_for_report_v2

This is often a render-vs-completion dataset mismatch, not a save bug.

Additional check:

Confirm that completion is using:

completed
answered_count
na_count
omitted_count
missing_count

not legacy answered semantics.

2.3 Saved answer disappears

Most common causes:

Wrong upsert key
Wrong value column
NA overwrite
Omitted overwrite logic
Framework mismatch
Type mismatch rejected by trigger
Parent / child activation made the datapoint INACTIVE
UI is reading render visibility, not stored DB state
Clear behavior deleted row that should have preserved metadata
Prefill overwrote or restored a user-cleared value due to missing source metadata

Verify:

base answer identity: report_id + question_id
repeatable_instance_id where repeatable flow is involved
exact DB uniqueness / upsert strategy for the affected flow
Correct typed column
value_jsonb merge logic
source metadata

Also check trigger errors in logs:

enforce_answer_framework_match
enforce_vsme_question_type_match

Additional rule:

If the saved value “disappears”, verify whether it is actually gone from DB
or only hidden because the datapoint became INACTIVE.

A hidden value is not the same as a deleted value.

2.4 Help text not visible (guidance_text / example_answer)

Check in order:

Does DB contain values?
Does RPC v2 return values?
Is frontend calling correct RPC?

Must call:

get_vsme_questions_for_report_v2

Browser console diagnostic

If missing → RPC mismatch
If present → rendering issue

Never patch UI before verifying RPC output.

2.4.1 Lookup value displays incorrectly

Symptoms:

selected value exists in DB
dropdown appears empty
wrong label displayed
lookup search finds option but selection is not restored

Check:

stored value_text
stored option_code
lookup_source
lookup_version
lookup_option
lookup_option_translation

Verify:

stored answer contains canonical option_code

not translated label

Examples:

Country:

stored:
SK

display:
Slovakia

NACE:

stored:
C2562

display:
C2562 – Machining

Rule:

Lookup-backed answers persist option_code.

Display labels are resolved at render time.

2.5 Prefilled value not visible

Also check:

value_jsonb.omitted_sensitive = true

If true → prefill MUST skip.

Also check:

value_jsonb.na = true
target answer already has typed value
target answer has value_jsonb.source = 'user'
target answer is legacy row with typed value and no source
report is open / non-submitted
user is looking at report snapshot, not company master data
field is actually part of prefill mapping
for repeatables, whether field-level eligibility is being used instead of instance-level gating

2.6 Stored state vs effective state confusion

Symptoms:

answer row exists in disclosure_answer
user expects it in UI
progress does not count it
question is hidden

Check:

is the datapoint currently ACTIVE?
is the row only stored historically from an earlier ACTIVE state?

Rule:

Stored answer data may remain in DB while the datapoint is INACTIVE.
Completion and visible UI state follow effective runtime state, not merely row existence.

2.7 Source / ownership confusion

Symptoms:

prefill does not apply
prefill reapplies after user cleared value
prefill overwrites user-entered data
“Prefilled from company profile” label appears after user edit
user-cleared field reappears

Check:

select
  value_text,
  value_numeric,
  value_integer,
  value_date,
  value_boolean,
  value_jsonb
from disclosure_answer
where report_id = '<report_id>'
and question_id = '<question_id>';

Interpretation:

source = 'company_profile'
→ prefill-owned, may be overwritten by prefill if otherwise eligible

source = 'user'
→ user-owned, must not be overwritten by prefill

no source + no typed value
→ legacy empty, may be prefill-eligible

no source + typed value
→ legacy user-entered, protect from prefill overwrite

Important:

source affects overwrite protection only.
It does not affect completion or answer-state priority.

2.8 Clear behavior bug

Symptoms:

cleared prefilled field comes back
clear makes field prefilled again
clear deletes metadata unexpectedly
select field cannot remain empty
postal code / country value reappears after prefill

Check:

Was row deleted?
Was source set to 'user'?
Was correct datatype-specific empty value stored?
Was value_jsonb merged or overwritten?

Expected for prefillable fields:

text / string / select / enum → empty string
numeric / number → NULL
integer → NULL
date → NULL
boolean → NULL

Expected metadata:

value_jsonb.source = 'user'

Rule:

For prefillable fields, clear must preserve user intent and must not re-enable prefill.

3. REPORT SETTINGS DEBUGGING

The Report Settings page is a support/debug surface.

Use it to inspect:

render dataset behavior
question ordering
answer preview
answer state priority
mismatches between stored answers and visible UI

Important:

This panel is read-only.
It must not be treated as authoritative completion output.

Authoritative completion values must come from:

get_vsme_ctas_for_report_v2

If answer_state is shown, verify priority in this order:

Omitted > N/A > Answered > Missing

If a datapoint is currently INACTIVE, do not treat stored preview data as proof that it should count toward completion.

4. SUPABASE / RLS ISSUES

Always determine whether the problem is:

missing row
denied row
filtered row
wrong tenant / membership
policy mismatch

Checklist:

Reproduce with affected role
Inspect network response
Inspect Supabase logs
Verify company membership
Verify topic access
Verify report ownership / access path

Important:

Questionnaire Interaction Metadata must not override RLS.
Helper RPCs must not bypass tenant boundaries.

If SECURITY DEFINER is involved, verify explicit membership checks.

Never “fix” an RLS problem in UI.

Additional helper RPC checks:

If bug involves prefill or repeatable save, verify:

authenticated user has access to company/report
user has edit permission for target answer/topic
RPC is not writing across company boundary
RPC does not rely on source metadata as access control
SECURITY DEFINER function has fixed search_path and explicit membership checks where needed

5. RPC / SQL ISSUES

Debug in this order:

Verify function actually returns expected rows
Verify inputs are correct
Verify joins are not dropping rows unexpectedly
Verify datapoint_kind filtering
Verify activation filtering
Verify answer-state CASE logic
Verify aggregation logic
Verify return shape consumed by UI

Checklist:

avoid select * in RPC shapes
inspect exact CASE expressions
inspect COALESCE and JSON operators
verify row counts before and after filters
verify ACTIVE / INACTIVE exclusions in CTA v2
verify xbrl_technical exclusions in CTA v2
verify omitted_sensitive handling
verify source handling in helper write RPCs
verify repeatable_instance_id joins where repeatable flow is involved
verify B7 raw-input exclusions and derived-output completion projection
verify B7 Mass / Volume branch eligibility where applicable
verify obsolete B7 waste totals remain excluded from CTA completion

If totals are wrong, inspect SQL first.
Do not compensate in UI.

6. PROJECT-SPECIFIC ROOT CAUSES

6.1 Wrong typed column

Symptoms:

value appears stored
progress shows Missing
answer preview inconsistent

Cause:

Value written into wrong typed column.

Check:

answer_type
actual column written
trigger rejections

Fix storage, not rendering.

6.2 JSON overwrite

Symptoms:

source metadata disappears
N/A or Omitted mysteriously resets
unrelated metadata lost

Cause:

value_jsonb overwritten instead of merged.

Rule:

Always merge JSON.
Never replace blindly.

Check for bad patterns:

value_jsonb = '{...}'

Correct pattern:

coalesce(existing_jsonb,'{}'::jsonb) || new_jsonb

6.3 Company profile vs report snapshot confusion

Symptoms:

user changed company profile
report still shows old value
user thinks save failed

Cause:

Company profile and disclosure_answer are separate.

Check whether:

prefill ran
report answer already existed
report is using snapshot data as intended
answer is user-owned
answer is marked N/A or Omitted
report is submitted
field is part of deterministic prefill mapping

6.4 Wrong RPC used by UI

Symptoms:

old totals
missing omitted_count
inconsistent counters
help text missing

Check whether frontend is calling:

get_vsme_questions_for_report_v2 for render
get_vsme_ctas_for_report_v2 for completion

Do not mix legacy and current RPCs accidentally.

6.5 Technical datapoints rendered incorrectly

Symptoms:

strange rows visible
axes / helper rows appear as questions
completion looks inflated

Cause:

UI rendered technical / structural datapoints as normal cards.

Check:

datapoint_kind
grouping metadata
section render logic

Fix rendering logic, not scope logic.

6.51 Additional Information display mismatch

Symptoms:

- Additional Information section displays raw code (BGEA/BENA/BSOA/BGOA)
- sticky header and Sections panel show different titles
- routing works but displayed section name is incorrect

Check:

section_code
display-name override mapping
header rendering
Sections panel rendering

Verify:

routing still uses the original section_code

Display names are presentation-only.

Expected labels:

Additional information — General
Additional information — Environment
Additional information — Social
Additional information — Governance

Do not change section_code values.

Do not use display labels for routing, completion,
navigation or persistence.

6.6 Composite card mismatch

Symptoms:

one visible card, but counters look “too high” or “too low”
totals differ from user expectation

Cause:

UI visual grouping collapsed multiple datapoints into one visible block.

Rule:

Progress still counts underlying eligible fact datapoints from CTA scope.
Do not invent one-card = one-progress-row logic unless RPC explicitly defines it.

6.7 Parent / child state confusion

Symptoms:

child hidden
child still has DB row
user expects child to count
user thinks hidden child is Missing

Cause:

INACTIVE child with preserved stored state.

Rule:

INACTIVE child:

may retain stored values
is excluded from completion
is ignored while inactive

This is not a bug unless completion still counts it.

6.8 CTA v1 vs CTA v2 mismatch

Add check:

omitted_count missing or zero unexpectedly
completed using old answered semantics
sticky / sections / report status not aligned

Verify frontend is reading CTA v2 fields:

completed
answered_count
na_count
omitted_count
missing_count

Do not patch legacy semantics into new UI.

6.9 Omitted not counted as completed

Symptoms:

question marked Omitted but still shown as Missing
progress does not increase
sticky header shows incorrect Missing

Verify:

select
value_jsonb
from disclosure_answer
where report_id='<report_id>'
and question_id='<question_id>';

Check:

value_jsonb->>'omitted_sensitive' = 'true'

Then verify CTA:

select *
from get_vsme_ctas_for_report_v2('<report_id>');

Expected:

omitted_count increments
completed increments
missing_count decreases

If not:

→ bug is in CTA RPC, not UI

Also verify that the datapoint is currently ACTIVE.
An INACTIVE datapoint with stored omitted_sensitive must not count.

Also verify the question's Answer State Policy.

Check:

config_jsonb.answer_state_policy.allow_omit

Policy uses explicit-false semantics:

- missing answer_state_policy → Omitted is allowed
- missing allow_omit → Omitted is allowed
- allow_omit = false → Omitted is not allowed

6.10 Omitted + N/A both true

This must never happen.

Check:

select *
from disclosure_answer
where value_jsonb->>'na' = 'true'
and value_jsonb->>'omitted_sensitive' = 'true';

If rows exist:

→ UI or save logic bug

Fix:

enforce mutual exclusivity in save flow

Do not assume DB constraint exists unless separately confirmed.

6.11 Hidden questions counted as Missing

Symptoms:

progress stuck
missing_count too high
user cannot resolve missing

Cause:

INACTIVE questions still included in completion dataset.

Fix:

CTA RPC must exclude inactive datapoints

Never fix this in UI.

Also verify:

question is truly INACTIVE by current parent / interaction logic
you are not confusing “CSS hidden” with logical inactivity

6.12 Typed value lost after Omitted toggle

Symptoms:

user marks Omitted
removes Omitted
value gone

Check:

value columns vs value_jsonb

Rule:

Omitted must NOT delete typed value unless explicitly required.

If value is gone from DB:

→ save-flow bug

If value exists in DB but is hidden:

→ likely render / state-interpretation issue

6.12.1 Typed value lost after N/A toggle

Symptoms:

user enters a value
user marks the datapoint N/A
user removes N/A
previous value is gone

Check:

typed value columns vs value_jsonb

Expected behavior:

setting N/A preserves the existing typed value

while:

value_jsonb.na = true

the preserved typed value is ignored for answer-state interpretation.

When N/A is removed, the preserved typed value becomes available again.

If the typed value was cleared in DB when N/A was enabled:

→ save-flow bug

If the typed value still exists in DB but is not restored after N/A is removed:

→ likely render / state-interpretation issue

Also verify the question's Answer State Policy.

Check:

config_jsonb.answer_state_policy.allow_na

Policy uses explicit-false semantics:

- missing answer_state_policy → N/A is allowed
- missing allow_na → N/A is allowed
- allow_na = false → N/A is not allowed

For B3 derived targets, also verify that removing N/A triggers:

recompute_b3_derived_values(p_report_id uuid)

For the four B3 derived totals, enabling N/A or Omitted also triggers recompute. Enabling N/A or Omitted on a B3 derived intensity triggers authoritative reconciliation only, without recompute (see 6.22.1.1).

6.13 Sticky header mismatch with Sections

Check:

omitted_count included?
using completed vs answered?
using CTA v2 in both places?
stale optimistic state not reconciled?

Sticky and Sections must reconcile to the same CTA v2 payload.

6.14 Report status mismatch with Sections

Symptoms:

sections look correct
report status total or completed is wrong

Check:

sum(total)
sum(completed)
sum(na_count)
sum(omitted_count)

Report status must aggregate CTA section values, not raw render rows.

6.15 Question visible in render but absent from completion

This is often expected.

Possible reasons:

datapoint_kind = xbrl_technical
datapoint currently INACTIVE
datapoint explicitly excluded by the CTA v2 contract (for example B3 Energy breakdown inputs; see 03_rpc_contracts.md, get_vsme_ctas_for_report_v2)

Do not “fix” this by forcing UI counters from render rows.

6.16 Child value “returns” after parent becomes true again

This is expected if stored child data was preserved.

Rule:

Reactivation is not a restore operation.
The value was never supposed to be destroyed.
It only becomes effective again when the child becomes ACTIVE.

6.17 Prefill overwrite bug

Symptoms:

company profile update overwrites user-entered report answer
user-edited site field changes back after profile save
cleared field is refilled

Check:

value_jsonb.source
typed value presence
legacy row state
prefill eligibility logic

Expected:

source = 'user'
→ do not prefill

legacy no source + typed value
→ do not prefill

source = 'company_profile'
→ may prefill if otherwise eligible

no source + no typed value
→ may prefill

Also verify prefill is evaluated per field, not per repeatable instance.

6.18 Prefill label wrong

Symptoms:

“Prefilled from company profile” still shown after user edit
label missing for prefilled value

Check:

value_jsonb.source

Expected:

source = 'company_profile'
→ hint may show

source = 'user'
→ hint should not show as prefilled

Important:

This is visual provenance only.
It must not affect completion.

6.19 Country / select mismatch

Symptoms:

country select appears empty even though value exists
select saves but does not display
allowed option not selected

Likely cause:

stored value does not exactly match allowed_values / option value.

Check:

stored value_text
config_jsonb.allowed_values
UI option value mapping

Rule:

select / enum needs exact value match.

For cleared select:

empty string means no selection / placeholder,
not a valid selected option.

6.19.1 Lookup mismatch

Symptoms:

lookup field saved successfully
value exists in disclosure_answer
field appears empty after reload

Check:

stored option_code
active lookup version
lookup search RPC response
lookup dataset contents

Verify:

option_code exists in active lookup dataset

Possible causes:

lookup seed missing
wrong version_code
wrong source_code
option deleted from dataset
saved label instead of option_code

Rule:

Lookup datasets are display authorities.

Stored option_code is persistence authority.

6.20 Repeatable row bug

Symptoms:

wrong row updates
duplicate rows
field appears under wrong site/subsidiary
answer saved without visible row
row deleted but answers remain
answers deleted but row remains

Check:

report_repeatable_instance
disclosure_answer.repeatable_instance_id
row ordering / instance identity
question_id
datapoint_id
save helper payload

Rule:

Repeatable rows do not create a second answer model.
Each field still persists as disclosure_answer.

Do not debug repeatables as pure UI state.
Verify DB row identity.

6.20.1 Lookup-backed repeatable rows

Examples:

B1 NACE
B4 Pollutants
B7 Waste
B8 Workforce Countries

Symptoms:

selection disappears after refresh
duplicate-prevention behaves incorrectly
wrong row excluded
saved value not restored

Check:

repeatable_instance_id
stored option_code
excludedCodes computation
lookup dataset source/version

Verify:

row identity first
lookup rendering second

Do not debug these issues as pure UI dropdown problems.

6.20.2 B4 Amount and medium change

First check which B4 rendering path is active: the active (non-grouped) path or the legacy grouped path (docs/13_ui_visual_pattern.md, 23.1).

Amount feedback:

invalid Amount — the field keeps the typed text with its validation message; no instance is created and nothing is written
precision message — the value cannot be sent as an exact JSON number (docs/04_answer_contract.md, Section 1A)
"could not be saved" — the save RPC failed; the row is not marked as saved

Medium change (read-only checks):

active path — the previous medium's Amount answer is cleared first, then the Amount is saved under the new medium's datapoint (two RPC calls, not atomic)
  previous clear failed: the previous medium stays selected and its answer remains
  previous clear succeeded, new save failed: the previous value is not restored; the new medium stays selected so the next Amount blur saves there
legacy grouped path — the Amount is saved under the new medium's datapoint without clearing the previous medium's answer

For the row's repeatable_instance_id, inspect which of AmountOfEmissionToAir / AmountOfEmissionToWater / AmountOfEmissionToSoil hold a value.

6.20.3 B5 Site, Area and Relation persistence failures

Symptoms:

Site link missing or wrong
Area value reverts, or remains after a clear
Relation reverts
N/A / Omit state unclear

Check (read-only), per repeatable_instance_id:

report_repeatable_instance: report_id, section_code 'B5', group_code 'B5_BIODIVERSITY_TABLE'
linked Site: a B1 'sites' instance of the same report
value_jsonb.linked_site_id on the row's B5 answers (Site changes go through set_b5_site_link; Area and Relation upserts also assign it from the legacy parameter)
Area answer value_numeric (NULL after an Area-only clear; the answer row and metadata are kept)
Relation answers value_boolean (one true, one false)
na / omitted_sensitive on each answer

Expected client behavior:

a field error stays on its own field; an unrelated successful action does not clear it
a failed Site / Relation / N/A / Omit write reverts that field unless the user edited it again
an invalid Area keeps its draft and error; nothing is created or written
after a failed N/A / Omit write the row is read back; if the read-back fails, "The saved state could not be confirmed..." is shown and no rollback is claimed
"Saved, but the latest progress could not be refreshed..." means the write succeeded and only the refresh failed
a failed delete keeps the row; after a confirmed delete, actions queued later for that row do not run

6.20.4 B8 Workforce

Symptoms:

a value reverts after reload
Temporary contract or Not reported is missing or stale
a Country row cannot be saved, cleared or deleted
the turnover rate differs from the inputs
a B8 status icon is missing

Check:

accepted values versus drafts: drafts never reach answersById, derived values or completion; an invalid draft reverts on reload by design
B1-dependent recalculation: Temporary and Not reported are persisted by the recalculation RPCs after a source or B1 change; an excessive Gender breakdown persists Not reported as Missing (no stale value) until the breakdown fits
Country: duplicate countries are refused; instances are created lazily; clearing a value deletes that answer and removes an instance left without answers; the last populated or drafted row can be deleted and leaves one fresh placeholder
Turnover: value_jsonb.inputs holds the helper inputs and value_numeric the official rate; the displayed rate is the authoritative read-back
icons: question-level items are looked up in completion_answer_states by canonical question id, the Country item in synthetic_completion_answer_states.b8_country
suppression by design: a report-scoped pending operation of the icon's group, unsuccessful Country hydration or table-state load, a pending or failed CTA refresh, "saved, not synchronized" feedback, a disagreement with the displayed state, or an unresolved Country row recovery
an unresolved Country recovery marker clears only through the marked row's synchronized save, its deletion or report rehydration

Do not derive a B8 completion state from rows, drafts or counters.

6.21 Repeatable completion mismatch

Symptoms:

repeatable row exists but progress missing
empty row affects export expectation
partial subsidiary row looks unresolved
row count differs from completion count

Rule:

Repeatable row count is not completion authority.

Completion remains CTA v2 / datapoint-based.

Fully empty repeatable rows should not be treated as reporting facts.

Partial rows follow field-level answer-state semantics.

6.22 Derived datapoint unexpected state

Symptoms:

derived field becomes Missing unexpectedly
derived field does not become Omitted
computed total disappears
intensity not calculated

Check:

source inputs
input answer states
datapoint-specific product logic
whether input is Missing, N/A, or Omitted

There is no universal answer-state propagation rule for derived datapoints.

Derived behavior must be verified against the datapoint-specific contract.

Do not infer that N/A or Omitted on a source input automatically propagates
to the derived datapoint.

When debugging an unexpected derived state, verify:

- the datapoint-specific recompute contract
- which source rows are eligible for aggregation
- whether the derived datapoint itself has an explicit N/A or Omitted state
- whether numeric zero is being preserved as a valid value

6.22.1 B3 derived GHG total mismatch

Symptoms:

B3 derived total is Missing unexpectedly
B3 derived intensity is Missing unexpectedly
Scope 3 total is not updated
derived total is calculated from only some available inputs
zero input prevents calculation
displayed derived value differs from persisted derived value
derived value is correct only after refresh

Check:

GrossScope1GreenhouseGasEmissions
GrossLocationBasedScope2GreenhouseGasEmissions
GrossMarketBasedScope2GreenhouseGasEmissions
GrossScope3GreenhouseGasEmissions
Turnover (B1)

Then inspect all eight persisted derived targets:

TotalGrossLocationBasedScope1AndScope2GHGEmissions
TotalGrossMarketBasedScope1AndScope2GHGEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
Scope1AndScope2GreenhouseGasEmissionsIntensityValueLocationBased
Scope1AndScope2GreenhouseGasEmissionsIntensityValueMarketBased
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Typed storage check:

the four totals must be stored in value_numeric
the four intensities must be stored in value_text
legacy value_number is not a fallback for B3 derived rendering; a value present only in value_number does not count as a persisted B3 derived value

B3 additive totals are strict and non-partial.

Expected Scope 1 + Scope 2 behavior:

both required inputs numeric
→ numeric sum

any required input Missing, N/A, or Omitted
→ Missing

Expected Scope 1 + Scope 2 + Scope 3 behavior:

all three required inputs numeric
→ numeric sum

any required input Missing, N/A, or Omitted
→ Missing

Important:

numeric zero is a valid source value.

value_numeric = 0
must not be interpreted as Missing.

Only:

value_numeric = NULL

represents a missing numeric source value.

Expected intensity behavior:

each intensity = its corresponding persisted total / Turnover
(Scope 1 + Scope 2 location / market, Scope 1 + Scope 2 + Scope 3 location / market)

intensity numeric only when:

effective state of the corresponding total is numeric
Turnover is numeric and > 0
Turnover is neither N/A nor Omitted

Effective total-state check:

if the corresponding total itself carries value_jsonb.na = true or value_jsonb.omitted_sensitive = true,
the intensity is expected to be Missing even when Scope 1 / Scope 2 / Scope 3 inputs are numeric,
unless the intensity target itself has its own valid N/A or Omitted override, which the recompute RPC preserves.

A derived total whose required inputs are not computable is expected to be Missing unless the total itself has its own valid N/A or Omitted override (preserved by the recompute RPC). Blocking source states are not propagated as N/A or Omitted to the derived targets.

Turnover check:

Turnover = 0, Turnover < 0, Turnover NULL, Turnover N/A or Turnover Omitted
→ intensity Missing (unless the intensity target itself has a user N/A or Omitted override)

If persisted derived state is wrong:

first complete the read-only checks above and the synchronization diagnostics in 6.22.1.1.

recompute_b3_derived_values(p_report_id uuid) is a state-changing write RPC. Invoke it manually only with explicit authorization for the affected report, then re-inspect the persisted rows.

The RPC is persistence authority.

B3 GHG derived values are rendered from authoritative persisted answers.
Missing or stale persisted values must be investigated through the synchronization contract (6.22.1.1), not repaired or replaced through client-side calculation.

6.22.1.1 B3 derived synchronization and Retry diagnostics

Use this sequence when B3 derived values or B3 progress appear missing, stale or not synchronized.

1. Identify the affected report and the original mutation (which datapoint, which operation, which report_id).

2. Determine whether answer persistence succeeded: inspect the persisted source or override row directly (read-only). Successful persistence and successful synchronization are separate outcomes.

3. Inspect the report-keyed synchronization status and failure reason, as shown in the B3 UI:

idle → no synchronization in progress and no unresolved failure
pending → synchronization operations for the report are queued or running ("Synchronizing calculated values…")
failed → the last synchronization did not complete; a Retry action is offered. A failure is cleared only by a successful recompute + reconciliation + CTA refresh (a recompute call point, the load safety synchronization or Retry); a successful reconciliation-only operation (terminal intensity override ON) does not clear an existing failure

failure reasons:

recompute → the answer was saved, but the recompute RPC failed ("calculated values could not be updated")
reconcile → the answer was saved, but retrieval of the persisted derived answers failed ("calculated values could not be synchronized")
cta → calculated values were updated, but the CTA refresh failed ("report progress could not be refreshed")
initial_load → the B3 load safety synchronization or a Retry failed; no answer was saved in this operation

4. Check whether the operation requires recompute or reconciliation only:

relevant source mutation (save / clear / N/A / Omitted on Turnover, Scope 1, Scope 2 location / market, Scope 3) → recompute + reconciliation
derived total override ON / OFF (N/A or Omitted) → recompute + reconciliation
terminal intensity override ON (N/A or Omitted) → reconciliation only, no recompute
terminal intensity override OFF (N/A or Omitted) → recompute + reconciliation
B3 load safety synchronization → recompute + reconciliation

5. Inspect the persisted derived answer rows and their effective answer states (read-only), using the checks in 6.22.1.

6. Check whether authoritative reconciliation completed: after a successful reconciliation the UI projection of all eight derived targets matches the persisted rows.

7. Check whether CTA refresh completed: compare displayed B3 progress with get_vsme_ctas_for_report_v2 output (read-only).

8. Distinguish:

stale UI projection (persisted rows and CTA are correct; UI not yet reconciled)
incorrect persisted derived data (persisted rows contradict the recompute contract)
incorrect CTA result (CTA output contradicts the completion contract)

9. Where appropriate, use the existing Retry action. Retry resumes synchronization for the report (recompute, reconciliation and CTA refresh).

10. Verify that Retry did not replay the original mutation: the source / override row must not be rewritten by Retry, only derived targets (by recompute) and the UI projection.

The FIFO that orders these operations is local to the current client runtime. It does not serialize writes from other sessions or external writers.

Read-only inspection query (example):

select q.vsme_datapoint_id, a.value_numeric, a.value_text, a.value_number, a.value_jsonb, a.updated_at
from disclosure_answer a
join disclosure_question q on q.id = a.question_id
where a.report_id = '<REPORT_ID>'
  and a.repeatable_instance_id is null
  and upper(q.vsme_datapoint_id) in (
    'TURNOVER','GROSSSCOPE1GREENHOUSEGASEMISSIONS',
    'GROSSLOCATIONBASEDSCOPE2GREENHOUSEGASEMISSIONS','GROSSMARKETBASEDSCOPE2GREENHOUSEGASEMISSIONS',
    'GROSSSCOPE3GREENHOUSEGASEMISSIONS',
    'TOTALGROSSLOCATIONBASEDSCOPE1ANDSCOPE2GHGEMISSIONS','TOTALGROSSMARKETBASEDSCOPE1ANDSCOPE2GHGEMISSIONS',
    'TOTALGROSSLOCATIONBASEDGHGEMISSIONS','TOTALGROSSMARKETBASEDGHGEMISSIONS',
    'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUELOCATIONBASED',
    'SCOPE1ANDSCOPE2GREENHOUSEGASEMISSIONSINTENSITYVALUEMARKETBASED',
    'TOTALLOCATIONBASEDGREENHOUSEGASEMISSIONSINTENSITYVALUE',
    'TOTALMARKETBASEDGREENHOUSEGASEMISSIONSINTENSITYVALUE')
order by q.vsme_datapoint_id;

Completion diagnostic note:

check the authoritative get_vsme_ctas_for_report_v2 output for B3
verify that GrossScope3GreenhouseGasEmissions, TotalGrossLocationBasedGHGEmissions and TotalGrossMarketBasedGHGEmissions are completion-eligible
verify that TotalLocationBasedGreenhouseGasEmissionsIntensityValue and TotalMarketBasedGreenhouseGasEmissionsIntensityValue are completion-eligible and follow their effective answer state (their former exclusion was removed by database/enable_b3_total_ghg_intensity_completion.sql)
verify that the B3 Energy breakdown helper inputs remain excluded and TotalEnergyConsumption remains completion-active
do not interpret the visible card count as the completion denominator
do not treat the 13 completion-eligible B3 datapoints observed in the verified scenario as a hardcoded constant

6.22.1.2 B3 Energy edits cause unrelated answers to disappear

Status: historical regression, corrected in commit 92db020. It is not an outstanding known defect.

Symptoms:

editing Energy breakdown inputs causes unrelated answers on the section page to disappear
GHG source values, derived values and answer-state flags may temporarily disappear
refreshing the page restores the persisted answers

Verified root cause:

The pre-fix clearAnswer() implementation replaced the in-memory answersById map with an object containing only the cleared question.

Energy breakdown persistence called clearAnswer() for empty breakdown members, so the issue could occur during ordinary edits, not only when clearing values.

The database delete remained scoped to the intended answer (report_id and question_id). The reported disappearance was caused by the incorrect client-side state update, not by deletion of the other database answers.

Fix:

Commit 92db020 preserves the previous answer map by spreading ...prev before updating the single cleared question entry.

The persistence operation, CTA refresh and B3 recompute / synchronization contracts are unchanged.

Diagnostic procedure:

1. Inspect the UI before and after the Energy breakdown edit.

2. Verify the relevant persisted rows and answer-state metadata using read-only inspection.

3. Distinguish an incorrect local projection from actual persisted data loss.

4. Inspect clearAnswer() and confirm that unrelated answer-map entries are preserved.

5. Exercise ordinary partial breakdown entry, clearing, row totals, mode transitions and zero values without refreshing the page.

6. Verify that unrelated GHG inputs, answer states, derived values and CTA presentation remain consistent.

Do not invoke a write RPC merely to diagnose this issue.

6.22.1.3 B3 Energy partial writes and conflicting Retry

Card messages:

"Some energy values could not be saved..." — a breakdown save stopped after earlier writes succeeded; the table shows the read-back (saved) values; earlier writes were not rolled back
"The saved energy values could not be confirmed..." — the read-back failed; breakdown and manual total commits are refused until Retry succeeds
"The incomplete save could not be finished because the saved values have changed..." — Retry found a newer value in the affected row and wrote nothing
"The saved totals do not match the saved breakdown values." — offered "Recalculate totals"

Check (read-only):

member answers in value_text; row totals and TotalEnergyConsumption in value_numeric
whether each detail-mode row total equals the sum of its members and TotalEnergyConsumption the sum of the row totals (exact decimals)
stored values that cannot be read as numbers block recalculation and are never treated as zero

Energy recovery is not the B3 GHG Retry (6.22.1.1).

6.22.2 B7 derived total / branch mismatch

Symptoms:

B7 Waste or Relevant Materials total is incorrect
Mass or Volume branch appears unexpectedly in completion
a branch is missing from completion
block-level N/A is not reflected after reload
zero-valued input does not activate the expected branch

Check:

repeatable raw disclosure_answer rows
repeatable_instance_id
stored unit
raw Mass and Volume value_numeric columns
raw-row N/A / Omitted state
persisted derived totals
derived-total N/A / Omitted state
CTA v2 branch eligibility

Important:

Mass and Volume are separate branches.

Branch usage is inferred from preserved raw numeric values using:

value_numeric IS NOT NULL

Therefore:

value_numeric = 0
→ branch is used

value_numeric = NULL
→ does not by itself activate the branch

N/A or Omitted overlays on a raw value do not erase the preserved numeric
value and therefore do not deactivate an already-used branch.

Raw repeatable facts are not completion authority.
Eligible derived totals carry completion semantics.

Do not infer branch activity from UI row visibility or from a separately
persisted measurement_mode.

For Waste derived-total persistence, inspect:

recalculate_b7_waste_totals(p_report_id uuid)

For Relevant Materials derived-total persistence, inspect:

recalculate_b7_relevant_material_totals(p_report_id uuid)

CTA branch eligibility remains authoritative in:

get_vsme_ctas_for_report_v2

B7 confidentiality and recovery (read-only checks):

expected totals: known non-N/A values of a branch, Omitted included, are summed; an Omitted raw input sets omitted_sensitive on the branch total(s); an Omitted input without a value makes them NULL (docs/04_answer_contract.md)
a total shown as "—" or replaced by the Omitted message while a row is Omitted, an operation is pending, data is not loaded or a recovery / synchronization error is shown is expected fail-closed presentation
Retry differs by path; none of them replays the original mutation:
  Waste Retry — reads the authoritative raw Omitted metadata of the report; if that read fails, nothing else runs (no write, no recompute, no refresh, no summary); after a confirmed read it recomputes and refreshes only when table N/A is confirmed inactive, uses refresh-only (derived answers and CTA) when table N/A is active or unknown, and then synchronizes the Omitted summary
  Materials row Retry — reads back the affected persisted row and reconciles it (releasing its unconfirmed concealment); it does not replay the write and does not recompute the derived totals
  Materials table-sync Retry — recomputes and refreshes the derived totals when table N/A is confirmed inactive, refreshes the derived answers and CTA without recompute when table N/A is active or unknown, then synchronizes the Omitted summary
Retry is not a reload: a Waste row whose Waste Type could not be confirmed stays locked with "...Reload the page before making further changes." until the rows are loaded again
Waste: inspect raw answers of both branches per row (value_numeric, unit, na, omitted_sensitive, including metadata-only Omitted answers) and the six totals; a raw / derived Omitted mismatch on load shows the recovery Retry and writes nothing automatically
Waste Type: inspect report_repeatable_instance.axis_identifier and label (section_code 'B7', group_code 'B7_WASTE_GENERATED_TABLE'), not disclosure_answer
Materials: an unconfirmed Omit outcome keeps the branch concealed until the row is confirmed again (read-back, reload or confirmed deletion)
do not call recalculate_b7_waste_totals or any write RPC merely to diagnose

6.23 Omitted summary mismatch

Symptoms:

B1 omitted summary still shows section after unomit
section disappears only after refresh
summary contains stale sections

Check:

select
  value_jsonb
from disclosure_answer
where report_id = '<report_id>'
and value_jsonb->>'omitted_sensitive' = 'true';

Verify:

section still contains at least one active omitted datapoint

Important:

Summary is generated from current omitted disclosure_answer rows.

Expected behavior:

- section appears once
- section disappears when last omitted datapoint is cleared

Additional checks:

the summary query matches value_jsonb omitted_sensitive as JSON boolean true; an answer flagged with the legacy string "true" is protected by export and the B7 reads but not listed by the summary
the client summary synchronization returns false when the summary question cannot be resolved; Waste and Relevant Materials keep their recovery Retry in that case

6.23.1 CTA access and completion_answer_states

Symptoms:

progress unavailable (permission denied, SQLSTATE 42501)
a section or count differs between users
a B7 total shows no status icon

Check (read-only):

the caller's company membership, role and company_member_topic_access rows (can_view); access_type alone does not grant CTA topic access
the section's completion_answer_states contains the total's question ID (synthetic items are not in this map; B8 Country is exposed in synthetic_completion_answer_states.b8_country, B4 remains unmapped)
B8 icons: see 6.20.4
B7 icons are suppressed by design while the CTA request is pending or failed, a table operation is pending, the table is N/A, a sync / recovery error is shown, the value is concealed, or the displayed value and the published state disagree
- output shows reporting sections, not datapoint IDs

If omitted state is correct in DB but summary is stale:

→ sync issue

If omitted rows still exist:

→ persistence issue

6.24 Numeric formatting confusion

Symptoms:

value changes from:

1000

to:

1 000

after blur

User assumes value changed.

Check:

stored numeric value
input focus state
read mode vs edit mode

Rule:

Formatting is presentation-only.

Persistence remains unchanged.

Examples:

stored:
1000

display:
1 000

stored:
1234.56

display:
1 234.56

Additional diagnostics for migrated numeric inputs (contract: docs/04_answer_contract.md, Section 1A; read-only checks):

First check whether the input is migrated (FormattedNumberInput with losslessDisplay / enterConfirm and the shared parser). Non-migrated inputs keep the older two-decimal formatting and save behaviour.

Invalid draft:

the field keeps the typed text and shows validation feedback
check the typed text against the parser grammar, not the stored value
expected: no write, no recompute, no CTA refresh; the previously persisted value is unchanged

Decimal separators and grouping:

"1,234" and "1.234" both mean 1.234 (a single separator is always decimal)
"1 234,56" is valid; "1,234.56" (mixed separators) and "12 34" (malformed grouping) are invalid
typed exponent ("1e3") and hexadecimal ("0x10") input is invalid

Transport precision refusal:

message "This number has more digits than can be saved exactly." (or the field's precision message)
the value cannot be sent as an exact JSON number; it is refused, never rounded

Accepted versus persisted value:

compare the draft, the accepted (persisted) value in the client and the stored typed column
a hydrated value in exponent notation (for example "1e-7") is shown as stored and is trusted while untouched

Duplicate blur / Enter concerns:

Enter performs a real blur; onBlur remains the only commit path
held Enter (key repeat) is swallowed
check the commits of one migrated question are ordered (NumericCommitCoordinator), not raced

Saved but not synchronized:

message "Saved. Related values or progress could not be refreshed; reload the page to update them."
the value is persisted; check the recompute / derived refresh / CTA refresh, not the write

6.25 Omitted Summary Timing Dependency

Symptoms:

- reporting section remains visible in omitted summary after unomit
- issue disappears after refresh
- disclosure_answer state appears correct in DB
- summary remains stale

Root cause pattern:

syncOmittedSensitiveSummary executed before derived datapoint recalculation completed.

Examples:

- B8 Temporary Contracts
- B9 Accident Rate

Problem sequence:

unomit source datapoint
↓
syncOmittedSensitiveSummary
↓
derived datapoint still has omitted_sensitive = true
↓
section incorrectly remains in summary
↓
derived recalculation executes

Correct sequence:

derived recalculations
↓
syncOmittedSensitiveSummary

Verification:

Check derived datapoint rows directly in disclosure_answer.

If a derived datapoint still contains:

value_jsonb.omitted_sensitive = true

during summary generation,

the section may incorrectly remain present in the omitted summary.

Rule:

Summary synchronization must execute only after all relevant derived-state recalculations have completed.

7. ROLE-BASED TEST MATRIX

Always verify with at least:

Owner / Admin
Editor with topic access
Viewer
user without topic access where relevant

Check for each role:

can see report
can see expected sections
can edit where allowed
gets correct progress totals
does not see unauthorized data
cannot access repeatable rows across companies
cannot trigger helper RPC writes without access
cannot use prefill or repeatable helpers to bypass topic/report permissions

Never validate a fix using only owner role.

8. SAFE RESET PLAYBOOK

Use safe resets only.

Allowed:

clear local component state
refetch render RPC
refetch CTA RPC
refresh page
restart dev server
delete .next if needed
remove only clearly bad test rows in dev

Not allowed:

mass-delete answer rows casually
“reset” production-like reports without understanding state
remove rows to hide a logic bug
delete prefillable rows to clear values
patch data manually before identifying root cause

If you must clean legacy artifacts, document exactly:

which rows
why
whether values were user-entered or system-generated
whether cleanup is idempotent
whether source metadata should be preserved
whether repeatable_instance_id is involved

9. WHAT NOT TO DO

Do NOT treat Omitted as Missing
Do NOT compute completion client-side
Do NOT include inactive datapoints in completion
Do NOT delete values when setting Omitted
Do NOT treat render-row presence as proof of completion-scope inclusion
Do NOT treat hidden child as deleted child
Do NOT fix RLS in UI
Do NOT patch over CTA bugs with local counters
Do NOT assume derived datapoint behavior globally if not defined
Do NOT conflate stored state with effective runtime state
Do NOT overwrite value_jsonb
Do NOT lose source metadata during NA/Omitted toggles
Do NOT allow prefill to overwrite source=user
Do NOT delete prefillable rows as clear behavior
Do NOT treat repeatable UI row count as completion denominator
Do NOT delete typed values when setting N/A
Do NOT treat numeric zero as Missing
Do NOT compute partial B3 Scope 1 + Scope 2 totals
Do NOT compute partial B3 Scope 1 + Scope 2 + Scope 3 totals
Do NOT persist B3 derived totals or intensity directly from UI
Do NOT calculate replacement B3 GHG totals or intensity values client-side to repair missing persisted values
Do NOT treat Retry as a repeat save of the original mutation

10. SECTIONS PANEL DEBUGGING

10.1 Section missing entirely

Check:

CTA section total = 0?
section excluded by completion rules?
user lacks access by RLS / topic access?
report configuration excludes it?

Rule:

Sections with total = 0 must not be shown in navigation.

10.2 Section visible but empty render page

Check:

CTA says section exists
render RPC rows for section
grouping / composite logic
hidden-by-activation behavior
repeatable renderer consumed standalone rows

Possible cause:

Section has CTA-visible completion scope but current render page hides all child rows due to activation / grouping state.

10.3 Section counts unstable after save

Check:

optimistic state
CTA refetch timing
stale cache
mixed use of legacy/new RPCs
local repeatable state not reconciled with DB
debounced composite-card persistence still pending

Final displayed counts must reconcile to CTA v2.

10.4 Section totals wrong but sticky correct

Also check:

omitted_count included in sticky but not in sections
sections using completed?
sections reading stale legacy field names?

10.5 Report status wrong but sections correct

Add:

omitted_count must be included in completed
report status must aggregate from CTA sections, not raw questions

END OF DEBUG PLAYBOOK