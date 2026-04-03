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

Fast checks:

Browser console → errors + Network tab
Supabase logs → API / policy errors
SQL editor → verify rows actually exist
Compare render RPC vs completion RPC for the same report
Check whether parent / child activation is involved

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

Verify:

(report_id, question_id) conflict key
Correct typed column
value_jsonb merge logic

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

2.5 Prefilled value not visible

Also check:

value_jsonb.omitted_sensitive = true

If true → prefill MUST skip.

Also check:

value_jsonb.na = true
target answer already has typed value
report is open / non-submitted
user is looking at report snapshot, not company master data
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
datapoint temporarily excluded by Scope 3 handling

Do not “fix” this by forcing UI counters from render rows.

6.16 Child value “returns” after parent becomes true again

This is expected if stored child data was preserved.

Rule:

Reactivation is not a restore operation.
The value was never supposed to be destroyed.
It only becomes effective again when the child becomes ACTIVE.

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
patch data manually before identifying root cause

If you must clean legacy artifacts, document exactly:

which rows
why
whether values were user-entered or system-generated
whether cleanup is idempotent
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

Possible cause:

Section has CTA-visible completion scope but current render page hides all child rows due to activation / grouping state.

10.3 Section counts unstable after save

Check:

optimistic state
CTA refetch timing
stale cache
mixed use of legacy/new RPCs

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