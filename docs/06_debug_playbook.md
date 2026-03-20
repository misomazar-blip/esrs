# 06 – DEBUG PLAYBOOK (VSME SaaS)

This document defines how to debug safely and systematically.  
No random fixes. No emotional coding.

When something breaks, follow this order:

1) Reproduce  
2) Identify layer (UI vs RPC vs RLS vs DB)  
3) Minimal diagnostics  
4) Minimal fix  
5) Verify with role matrix  

---

# 0. Quick triage (2 minutes)

Answer these first:

- Does the bug happen for all users or only certain roles?
- Is the data missing in UI only or also missing in DB?
- Is it a frontend crash, an RPC error, or an RLS denial?
- Is this report on the expected vsme_taxonomy_version?
- Is the issue related to report snapshot data or company master data?

Fast checks:

- Browser console → errors + Network tab  
- Supabase logs → API / policy errors  
- SQL editor → verify rows actually exist  

Never guess the layer. Identify it first.

---

# 1. FRONTEND ERRORS

## 1.1 “X is not defined”

Typical causes:

- Missing import  
- Function declared after usage in closure context  
- Wrong hook import (useCallback vs useCallBack)  
- Stale dev server cache  

Checklist:

1) Verify import spelling  
2) Verify function scope  
3) Confirm correct React hook imports  
4) Restart clean:

stop dev server  
delete .next  
run npm run dev

---

## 1.2 React Hook issues

Symptoms:

- Infinite re-render  
- Stale state  
- Dependency warnings  

Rules:

Functions used in useEffect must be:

- defined inside effect OR  
- wrapped in useCallback  

Never silence eslint warnings blindly.

---

## 1.3 Next.js App Router param hydration

Symptoms:

- params undefined  
- sectionCode empty  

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

---

## 1.4 Sticky navigation debugging

Sticky nav visibility depends on:

scroll threshold AND footer visibility.

Debug checklist:

- Verify scroll handler  
- Verify IntersectionObserver  
- Verify state logic  

Sticky must depend on:

scrolledPastThreshold && !footerNavVisible

Never rely on raw scrollY guesses.

---

## 1.5 Sections header / layout debugging

If the Sections panel header looks wrong:

Check:

- header layout container  
- row layout container  
- whether header and rows use the same grid/flex column structure  

Current intended header convention:

left: Sections  
right: Completion  

No global numeric total should be shown in the header.

If Completion is visually misaligned, fix layout only.  
Do not touch progress logic.

---

# 2. DATA LOADING ISSUES

## 2.1 Questions not rendering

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

---

## 2.2 Progress not recalculating

Progress source of truth = RPC.

Checklist:

- Save mutation success  
- Refetch progress RPC  
- Verify value stored correctly  

Test directly:

select *
from get_vsme_ctas_for_report_v2('<report_id>');

Important:

New UI progress debugging must use:

get_vsme_ctas_for_report_v2

Legacy get_vsme_ctas_for_report is retained only for backward compatibility.

---

## 2.3 Saved answer disappears

Most common causes:

- Wrong upsert key  
- Wrong value column  
- NA overwrite  
- Framework mismatch  
- Type mismatch rejected by trigger  

Verify:

- (report_id, question_id) conflict key  
- Correct typed column  
- value_jsonb merge logic  

Also check trigger errors in logs:

- enforce_answer_framework_match  
- enforce_vsme_question_type_match  

---

## 2.4 Help text not visible (guidance_text / example_answer)

Check in order:

1) Does DB contain values?

select guidance_text, example_answer
from disclosure_question
where id='<question_id>';

2) Does RPC v2 return values?

select guidance_text, example_answer
from get_vsme_questions_for_report_v2('<report_id>')
where question_id='<question_id>';

3) Is frontend calling correct RPC?

Must call:

get_vsme_questions_for_report_v2

Not legacy version.

4) Browser console diagnostic:

console.log(sectionQuestions[0])

If missing → RPC mismatch  
If present → rendering issue  

Never patch UI before verifying RPC output.

---

## 2.5 Prefilled value not visible

If a value should be prefilled from company profile but is not visible:

Step 1 — verify company data

select name
from company
where id='<company_id>';

Step 2 — check answer snapshot

select
value_text,
value_jsonb,
value_jsonb->>'source'
from disclosure_answer
where report_id='<report_id>'
and question_id='<question_id>';

Expected result:

value_jsonb.source = 'company_profile'

If missing → run prefill RPC manually:

select prefill_company_profile_into_open_reports('<company_id>'::uuid);

If still missing → mapping between datapoint and question likely incorrect.

---

# 3. REPORT SETTINGS DEBUGGING

Report settings control VSME scope.

UI: Report Settings page.

Fields:

- vsme_mode  
- vsme_pack_codes  
- vsme_taxonomy_version  

Verify settings:

select
vsme_mode,
vsme_pack_codes,
vsme_taxonomy_version
from report
where id='<report_id>';

If question scope seems incorrect, this is the first place to check.

---

# 4. SUPABASE / RLS ISSUES

## 4.1 Insert/Update fails

Most common cause: RLS denial

Verify membership:

select *
from company_member
where user_id = auth.uid();

Verify topic access:

select *
from company_member_topic_access;

---

## 4.2 User sees report but not answers

Cause:

Topic access missing OR topic not assigned for selected editor/viewer.

Fix:

Verify company_member_topic_access rows.

---

## 4.3 Unexpected data leakage (CRITICAL)

Check RLS:

select relrowsecurity
from pg_class
where relname='disclosure_answer';

Verify:

- relrowsecurity = true  
- No USING true policies  
- No service role usage  

Fix immediately.

---

# 5. RPC / SQL ISSUES

## 5.1 RPC returns empty list

Check report config:

select framework, vsme_mode, vsme_pack_codes
from report
where id='<report_id>';

Verify questions exist:

select count(*)
from disclosure_question
where framework='VSME';

Verify datapoint catalog:

select count(*)
from vsme_datapoint;

---

## 5.2 RPC return shape mismatch (CRITICAL)

Symptoms:

- Frontend receives undefined fields  
- Help text missing  
- TypeScript mismatch  

Diagnostic:

select *
from get_vsme_questions_for_report_v2('<report_id>')
limit 1;

Verify expected fields exist:

- guidance_text  
- example_answer  
- unit  
- vsme_datapoint_id  
- datapoint_kind  

If missing:

- RPC version mismatch  
- Frontend calling legacy RPC  

Fix:

Switch to correct RPC version.

Never patch UI to hide contract mismatch.

---

## 5.3 Multiple RPC versions present

Check available versions:

select proname
from pg_proc
where proname like 'get_vsme_questions_for_report%';

Ensure frontend calls correct version.

Preferred version:

get_vsme_questions_for_report_v2

Legacy version kept for compatibility.

Also check CTA versions:

select proname
from pg_proc
where proname like 'get_vsme_ctas_for_report%';

Preferred progress/completion version:

get_vsme_ctas_for_report_v2

Legacy version kept for compatibility:

get_vsme_ctas_for_report

---

## 5.4 Performance debugging

Use:

explain analyze
select *
from get_vsme_questions_for_report_v2('<report_id>');

Investigate:

- Seq scans  
- Large nested loops  

Add indexes only if proven necessary.  
Do not prematurely optimize.

---

# 6. PROJECT-SPECIFIC ROOT CAUSES

## 6.1 Framework mismatch

Verify:

report.framework='VSME'  
question.framework='VSME'

Mismatch causes trigger failures.

---

## 6.2 Datapoint type mismatch (trigger failure)

Error example:

VSME answer_type mismatch for datapoint ...

Cause:

disclosure_question.answer_type not aligned with vsme_datapoint.value_type.

Fix:

Align question definition to canonical datapoint.

Never bypass trigger.

---

## 6.3 NA JSON overwrite

Incorrect:

value_jsonb replaced entirely  

Correct:

jsonb_set(coalesce(value_jsonb,'{}'::jsonb), '{na}', 'true')

If previous values disappear → inspect JSON merge logic.

---

## 6.4 Help text write attempt (invalid)

guidance_text and example_answer must never be written via UI.

These fields belong to disclosure_question.

If UI attempts write → contract violation.

Fix UI immediately.

---

## 6.5 Unit confusion

If UI shows missing unit:

Check RPC output first.

Unit must come from:

coalesce(disclosure_answer.unit,
vsme_datapoint.unit,
disclosure_question.unit)

Never infer units from question text.

---

## 6.6 Taxonomy drift

If counts mismatch EFRAG taxonomy:

Check:

report.vsme_taxonomy_version

Then verify:

- vsme_datapoint catalog completeness
- datapoint ↔ pack mappings
- no stray legacy datapoints

Never silently add datapoints without updating mapping logic.

---

## 6.7 CTA v1 vs CTA v2 mismatch

Symptoms:

- Sticky header correct but Sections panel wrong  
- Report status totals much lower than expected  
- Answered / N/A / Missing labels show zeros despite visible progress  
- Section totals differ between UI surfaces  

Most common cause:

Frontend mixed legacy CTA v1 semantics with CTA v2 semantics.

Important:

CTA v2 fields are:

- total
- completed
- answered_count
- na_count
- missing_count
- progress_ratio

Correct UI mapping:

Sections panel:
- numerator = completed
- denominator = total

Sticky header:
- Answered = answered_count
- N/A = na_count
- Missing = missing_count
- Progress = progress_ratio

Report status card:
- Questions = sum(total)
- Completed = sum(completed)
- Progress = sum(completed) / sum(total)

If UI still expects section.answered from CTA v1, totals will be wrong.

Fix:

Use get_vsme_ctas_for_report_v2 and map fields explicitly.

Never patch UI by mixing render row counts with CTA totals.

---

## 6.8 Temporary B3 completion exclusions

Current completion logic intentionally excludes these B3 datapoints:

- GrossScope3GreenhouseGasEmissions
- TotalGrossLocationBasedGHGEmissions
- TotalGrossMarketBasedGHGEmissions
- TotalLocationBasedGreenhouseGasEmissionsIntensityValue
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue

If B3 totals unexpectedly jump:

- from 13 to 15
- or from 13 to 21

check whether:

- xbrl_technical datapoints were accidentally counted
- temporary Scope 3 exclusions were accidentally removed

Diagnostic:

select public.get_vsme_ctas_for_report_v2('<report_id>'::uuid);

If B3 total does not match expected counted-scope logic, inspect CTA v2 SQL first, not the frontend.

---

# 7. ROLE-BASED TEST MATRIX

Always test:

- Owner  
- Admin  
- Editor (all topics)  
- Editor (selected topics)  
- Viewer  

Verify:

- View access  
- Edit access  
- Save behavior  
- Progress calculation  
- RLS enforcement  

---

# 8. SAFE RESET PLAYBOOK

Frontend reset:

Stop dev server  
Delete .next  
Restart npm run dev

Session reset:

Sign out  
Sign in again  

Verify membership.

---

# 9. WHAT NOT TO DO

Do NOT disable RLS  
Do NOT use service role in browser  
Do NOT patch UI to hide RPC contract mismatch  
Do NOT modify schema casually  
Do NOT rewrite RPC without contract update  
Do NOT bypass triggers to “make it work”

---

# 10. SECTIONS PANEL DEBUGGING

Sections panel derived from:

get_vsme_ctas_for_report_v2

Never compute section completion in UI from raw render/question rows.

---

## 10.1 Missing sections

Run:

select *
from public.get_vsme_ctas_for_report_v2('<report_id>'::uuid);

Section must exist only if total > 0.

If a section appears in render dataset but not in CTA dataset, this may be valid.
Render dataset and completion dataset are intentionally different.

---

## 10.2 Incorrect grouping

Verify:

VSME_SECTION_META  
resolveSectionGroup()

Never infer grouping dynamically.

Layout/grouping bugs must not be “fixed” by changing completion totals.

---

## 10.3 Core vs Comprehensive mismatch

Check:

select vsme_mode
from report
where id='<report_id>';

Mode semantics:

core → B sections only  
core_plus → B + selected pack sections  
comprehensive → B + C sections  

If mismatch → fix RPC, not UI.

---

## 10.4 Section totals wrong but sticky correct

Likely cause:

Sticky header uses CTA v2 semantics correctly, but Sections panel or Report status still uses:

- legacy CTA v1 field mapping
- section.answered instead of section.completed
- raw question counts
- local filters over render rows

Fix:

Use CTA v2 as the only displayed completion source.

---

## 10.5 Report status wrong but sections correct

Likely cause:

Report-level totals are being aggregated from the wrong field.

Correct report-level aggregation under CTA v2:

- Questions = sum(total)
- Completed = sum(completed)
- Missing = sum(missing_count)
- N/A = sum(na_count)
- Progress = sum(completed) / sum(total)

Do not sum answered_count when you mean completion.

---

END OF DEBUG PLAYBOOK