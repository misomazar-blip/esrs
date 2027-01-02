# 09 – KNOWN LIMITS / INTENTIONAL DEBTS

This document records known architectural limits and intentional technical debts.

These items are documented consciously and are not bugs unless explicitly stated.

Do not “fix” them during normal feature work unless the change is explicitly approved and the architecture documents are updated.

---

# 1) Next.js App Router params hydration

Next.js App Router sometimes delivers params asynchronously in client components.

Current approach:

Client components normalize params defensively.

Example pattern:

```ts
const params = useParams<{ locale: string; id: string; sectionCode: string }>();

const reportId =
  typeof params.id === 'string'
    ? params.id
    : '';

const sectionCode =
  typeof params.sectionCode === 'string'
    ? params.sectionCode.toUpperCase()
    : '';
```

SSR purity is not currently a priority.

Goal:

- stable client-side behavior
- predictable hydration
- minimal runtime errors

This is acceptable for the current architecture.

# 2) disclosure_answer unique constraint duplication

2) disclosure_answer unique constraint duplication
The database currently contains two UNIQUE constraints on:
(report_id, question_id)
Example:


disclosure_answer_report_id_question_id_key


unique_disclosure_answer


These constraints are redundant but harmless.
Rules:


Do NOT add a third constraint


Do NOT attempt to “clean this up” during feature work


Do NOT drop constraints without full migration planning


Schema is considered stable.
Additional repeatable note:
If repeatable answer persistence uses repeatable_instance_id in the active schema,
the uniqueness strategy must be verified from DB introspection before modifying write logic.
Do not infer repeatable uniqueness rules client-side.

3) Attachments / comments RLS model
Tables affected:


question_attachment


question_comment


Some RLS policies currently gate access using:
company.user_id
instead of the newer membership model:
company_member
Impact:


access logic may not fully respect role-based membership


editors/admins may not always have expected access


access model is inconsistent with the rest of the system


Future fix should:


migrate policies to company_member-based access


optionally align with topic permissions if needed


Important:
Do not silently change RLS behavior without updating:


05_rls_policies.md


test matrix


migration plan



4) Company profile vs report snapshot model
Company data (table company) represents current master data.
Reports are snapshots.
Report answers live in:
disclosure_answer
Therefore:


changing company profile data does NOT update historical report answers


reports remain stable historical records


Company profile data may only be used for:
prefill of missing / eligible answers.
Prefill occurs via RPC:
prefill_company_profile_into_open_reports(company_id)
This preserves:


report integrity


auditability


deterministic exports


Additional clarification:
Open reports may receive deterministic prefills only for eligible fields.
Submitted reports must never be rewritten by prefill.
User-owned fields in open reports must still be treated as report snapshot data,
not live company profile data.

5) Prefill RPC scope limitations
Helper RPC:
prefill_company_profile_into_open_reports(company_id)
Currently pre-fills only selected overlapping company fields, primarily:


B1 identity fields


company address information


registration identifiers


The mapping between company fields and questions is intentionally:


limited


deterministic


datapoint-driven


Future extensions may expand coverage.
Requirements for expansion:


deterministic mapping


no client heuristics


never overwrite user-owned answers


respect N/A and Omitted


preserve source metadata


remain per-field, not per-instance


Additional current limitation:
Prefill ownership is tracked using lightweight value_jsonb.source metadata rather than a separate ownership table.
This is intentional for MVP.
Future improvement may introduce:


explicit provenance schema


audit trail of prefill events


field-level ownership reset mechanism

5.1 NACE prefill ownership model

Current B1 NACE implementation uses company_nace_code as a prefill source.

Current rule:

- company profile is a convenience source only
- report answers remain authoritative
- prefill executes only when report NACE state is effectively empty
- existing report NACE answers must never be overwritten

Known limitation:

The platform intentionally uses a conservative prefill model.

Changes to company NACE assignments do not automatically synchronize into reports that already contain report-specific NACE answers.

Current rationale:

- preserve report snapshot semantics
- avoid user-data overwrite
- maintain deterministic report ownership

Future improvement may introduce:

- explicit prefill reset actions
- user-controlled re-synchronization
- prefill audit visibility

6) Prefill does not affect submitted reports
Prefill RPC intentionally ignores reports where:
report.status = 'submitted'
Submitted reports are treated as immutable snapshots.
Changing company profile data must never modify:


submitted report answers


historical reporting state


This is a deliberate audit-safety rule.

7) value_jsonb metadata conventions
Answer metadata is stored in:
disclosure_answer.value_jsonb
Currently used keys include:


na


omitted_sensitive


source


Examples:
{ "na": true }{ "omitted_sensitive": true }{ "source": "company_profile" }
Example combined:
{ "na": true, "source": "company_profile" }{ "omitted_sensitive": true, "source": "user" }
This metadata model is intentionally lightweight.
It is not versioned.
Semantics:
na
Marks answer as Not Applicable.
Counts as completed in progress semantics when N/A is permitted by the
question's effective answer_state_policy.
omitted_sensitive
Marks datapoint as applicable but intentionally not disclosed due to confidential / sensitive reasons.
Counts as completed in progress semantics when Omitted is permitted by the
question's effective answer_state_policy.
Overrides typed value presence for answer-state interpretation.
N/A and Omitted are mutually exclusive.

Answer-state policy uses explicit-false semantics:

- missing answer_state_policy means both N/A and Omitted are allowed
- missing allow_na means N/A is allowed
- missing allow_omit means Omitted is allowed
- only explicit false disables the corresponding state

Setting N/A or Omitted preserves the existing typed value unless a
datapoint-specific contract explicitly requires otherwise.

The preserved typed value does not count as Answered while the corresponding
answer-state flag is active.
source
Indicates origin / ownership of the answer value.
Possible values:


company_profile


user


system


source does not affect:


scope


activation


completion


answer-state priority

Additional clarification:

Lookup-backed fields do not store translated labels inside value_jsonb.

Lookup display labels are resolved from lookup catalogs.

Canonical lookup option_code values remain stored in normal typed answer columns.

RLS


source does affect:


prefill overwrite protection


helper write ownership behavior


Future evolution may introduce:


stricter metadata schema


additional metadata keys


JSON schema validation


DB-level metadata constraints



8) JSON merge safety relies on application discipline
Correct metadata updates must merge JSON objects, not overwrite them.
Correct pattern:
coalesce(existing_jsonb,'{}'::jsonb) || new_jsonb
Incorrect pattern:
value_jsonb = '{...}'
Incorrect updates may destroy existing metadata.
Currently enforced by:


development discipline


code review


documentation


Future improvement possibility:
Introduce a DB trigger guardrail preventing destructive overwrites.
This is not implemented yet.
Additional risk:
NA / Omitted / source interactions are currently protected by application save-flow discipline.
Mutual exclusivity of:


value_jsonb.na


value_jsonb.omitted_sensitive


is treated as application-level behavior unless DB-level enforcement is explicitly added and documented elsewhere.

9) RPC helper coupling to question catalog
Prefill RPC logic depends on deterministic mapping between:


company fields


VSME datapoints


disclosure_question entries


If the question catalog changes (for example):


new datapoint codes


renamed datapoints


changed mappings


the prefill logic may require updates.
This coupling is intentional because it avoids:


client-side heuristics


fuzzy matching


non-deterministic behavior


Prefill must remain catalog-driven.
Additional current risk:
Repeatable prefill flows require field-level eligibility.
Instance-level gating caused previous instability and must not be reintroduced.

10) Deterministic scope authority lives in RPC
Scope determination is centralized in RPC functions, primarily:
get_vsme_questions_for_report_v2
UI must not:


infer scope


filter questions independently


recompute pack logic


infer section eligibility


All scope rules must live in DB/RPC.
This constraint simplifies:


debugging


auditability


deterministic exports


Known exception:
Render-layer activation is currently still evaluated in UI from authoritative metadata and current answers because render RPC does not expose explicit activation state.
This is documented as transitional architecture, not permission to implement broader client-side scope logic.

10.1 Lookup architecture rollout

Large controlled-value datasets have been migrated from hardcoded UI dropdowns to shared lookup catalogs.

Current migrated datasets:

- Country
- NACE
- Waste Type
- Pollutant

Current persistence model:

- UI displays translated labels
- disclosure_answer stores canonical option_code values

Known limitation:

Lookup datasets are currently maintained through seeded catalog data.

Changes to lookup datasets require catalog updates rather than frontend configuration changes.

Current rationale:

- translation support
- versioned datasets
- centralized maintenance
- deterministic persistence

Important:

Lookup catalogs are reference metadata only.

They are not:

- reporting authority
- scope authority
- completion authority

11) Render dataset vs completion dataset
Two RPC datasets exist and are intentionally different.
Render dataset:
get_vsme_questions_for_report_v2
Used for:


rendering question UI


loading question metadata


questionnaire interaction layer


Completion dataset:
get_vsme_ctas_for_report_v2
Used for:


section totals


completion metrics


progress indicators


report status card


sticky header progress


section navigation metrics


These datasets may legitimately differ.
Examples:
technical datapoints present in render dataset
datapoints excluded by explicit datapoint-specific CTA projection
datapoints that are INACTIVE due to interaction logic
known implementation debt explicitly documented in this file

Important clarification:
INACTIVE datapoints are excluded from completion dataset.
INACTIVE datapoints do not count toward total, completed, or missing.
INACTIVE datapoints may still exist in render dataset for deterministic UI behavior.
UI must never assume that render row count equals completion totals.
Completion logic must always use CTA RPC.
Legacy note:
get_vsme_ctas_for_report remains temporarily for backward compatibility only.
New UI must use get_vsme_ctas_for_report_v2.
Additional known risk:
Debug panels or support views may show stored rows from render dataset.
Such views must not be interpreted as authoritative completion output.

12) Pack expansion relies on datapoint mapping
Add-on packs rely on:
vsme_datapoint_pack
Mapping structure:
datapoint_id ↔ pack_code
If pack definitions change, the mapping table must be updated.
UI must never hardcode pack logic.
All pack expansion must happen via RPC joins.

13) Unit override column and B7 selectable-unit exception

For fixed-unit datapoints:

disclosure_answer.unit

remains an optional override slot and is normally NULL in current MVP flows.

Effective unit resolution normally comes from:

vsme_datapoint.unit

Known explicit exception:

B7 Waste and Relevant Materials use the controlled selectable-unit model.

For these repeatable inputs:

- the user selects an allowed unit before entering the numeric value
- kg / t route to the Mass branch
- m3 routes to the Volume branch
- the selected unit is persisted with the answer
- no separate measurement_mode is persisted
- mixed Mass / Volume rows are supported

This exception must not be generalized into client-side unit inference.

14) Legacy RPC functions remain temporarily
Legacy RPCs:


get_vsme_questions_for_report


get_vsme_ctas_for_report


Still exist for compatibility.
New features must use:


get_vsme_questions_for_report_v2


get_vsme_ctas_for_report_v2


Legacy RPCs may be removed later once all clients migrate.
Until then:
Do not delete legacy RPCs.
Important note:
get_vsme_ctas_for_report uses legacy naming and ambiguous completion semantics.
It must not be used by new progress/completion UI.

15) Questionnaire interaction metadata is UX-only
Questionnaire interaction metadata tables include:


question_group


question_group_item


question_interaction_rule


These tables define:


grouped rendering


pair layouts


conditional child questions


questionnaire UX improvements


Important limitation:
They do not define scope.
They do not define progress.
They do not influence export readiness.
They are purely UX structuring metadata.
Scope and progress remain controlled by RPC logic.
Current limitation:
Some render-layer activation behavior is still evaluated in UI using these metadata tables.
This is allowed only for the documented transitional render-activation flow.
It must not become a second source of truth for completion.

16) Cross-section derived datapoint coupling
Some datapoints depend on values from other sections.
Example:
B3 GHG intensity metrics depend on:


emissions values (B3)


turnover (B1)


This creates cross-section coupling.

Derived datapoints may:

- be persisted in disclosure_answer
- require recomputation when source values change
- use datapoint-specific server-side recompute logic where defined

For B3, persisted derived values are computed server-side through:

recompute_b3_derived_values(p_report_id uuid)

The UI may trigger this RPC, but it must not persist B3 derived totals or intensity directly.
B3 GHG derived totals and intensity values are rendered from authoritative persisted answer data; the UI does not calculate replacement values for them.

Current B3 limitation:

Recomputation is triggered by relevant UI save/state-change flows rather than by DB-native dependency triggers.

Therefore, a future write path that updates a B3 source datapoint but fails to invoke the recompute RPC could temporarily leave persisted derived values stale.

Future improvements may introduce:

- DB-level derived datapoint triggers
- centralized derived dependency handling

Known limitation:

Derived datapoint behavior is not globally standardized across all datapoints.

There is no universal answer-state propagation rule for derived datapoints.

Derived behavior must follow the datapoint-specific contract.

N/A or Omitted on a source input must not be assumed to propagate to the
derived datapoint unless that behavior is explicitly defined for the relevant
recompute contract.

18) Schema stability principle
The database schema is currently treated as stable.
Normal feature work should not introduce:


destructive migrations


column removals


semantic redefinitions of core tables


Allowed changes must be:


additive


backward compatible


migration-safe


Core tables considered stable:


company


report


disclosure_question


disclosure_answer


vsme_datapoint


Any schema-level refactor must be treated as an explicit architecture change.

19) Activation authority split (temporary)
Current implementation splits activation logic between layers.
Render RPC:
get_vsme_questions_for_report_v2
does NOT return explicit activation state (is_active).
Instead:
UI evaluates ACTIVE / INACTIVE based on:


parent answers


question_interaction_rule metadata


Completion RPC:
get_vsme_ctas_for_report_v2
applies authoritative activation filtering.
Implications:


a datapoint may exist in render dataset but be excluded from completion dataset


UI must not treat render presence as completion eligibility


This split is intentional but transitional.
Future improvement may introduce:


explicit is_active flag in render RPC


unified activation authority in DB


Until then:


render activation = UI responsibility


completion activation = RPC responsibility


Target direction:
DB/RPC should become the single activation authority for:


render


completion


export

19b) Additional Information application sections
The four VSME "Disclosure of any other..." datapoints are intentionally
implemented as application-owned sections rather than using the original
EFRAG chapter ownership.

Current application sections:

- BGEA
- BENA
- BSOA
- BGOA

Current rationale:

- native section ownership
- native routing
- native CTA ownership
- native navigation
- native export ownership

Known limitation:

These section codes are internal application identifiers and therefore differ
from official EFRAG section names.

The UI intentionally hides these codes and displays user-friendly section
titles instead.

Future direction:

If future taxonomy versions introduce official section identifiers for these
disclosures, the application ownership model may be revisited.

Until then:

Application section ownership remains authoritative.


20) Stored answer vs effective state
Answers stored in disclosure_answer may not reflect effective runtime state.
Examples:


a datapoint may have a stored typed value but be INACTIVE


a datapoint may have a stored typed value but be Omitted


Implications:
stored values must not be directly interpreted as Answered without considering:


activation state


value_jsonb flags


Effective answer-state must always be resolved using:
Omitted > N/A > Answered > Missing
and only for ACTIVE datapoints in completion dataset.

21) Clear vs delete behavior
Older simple answer flows may delete disclosure_answer rows when a value is cleared.
This remains acceptable only where no metadata or ownership state must be preserved.
Known limitation:
Prefillable / provenance-sensitive fields cannot use delete-row clear behavior,
because deletion may make the field eligible for prefill again.
Current rule:
For prefillable fields:


clear must keep row in DB


clear must set source = user


clear must store datatype-specific empty value


Datatype-specific clear representation:


text / string / select / enum → empty string


numeric / number → NULL


integer → NULL


date → NULL


boolean → NULL


For non-prefillable fields:
delete-row behavior may still be acceptable.
Future improvement:
standardize clear behavior across all save helpers.

22) Repeatable entity model
Repeatable entity flows are currently supported through UI/helper patterns.
Examples:


Sites


Subsidiaries


Where present, they may use:


report_repeatable_instance


disclosure_answer.repeatable_instance_id


Known limitation:
Repeatable entity support is still evolving.
Rules:


repeatables do not create a second answer-state model


completion remains CTA/RPC-authoritative


field-level answer state still uses disclosure_answer


empty repeatable rows are not reporting facts


fully empty repeatable rows should not export


Open areas:


export representation for explicit N/A / Omitted inside repeatable rows


validation strictness for partial rows


future parent activation for subsidiaries


repeatable uniqueness details if schema differs between environments



23) Subsidiaries MVP validation
Subsidiaries currently use a soft-validation MVP model.
Current datapoints:


NameOfTheSubsidiary


RegisteredAddressOfTheSubsidiary


Current product behavior:


repeatable UI block


no parent question required yet


no automatic implicit N/A when no row is added


no hard blocking for partial rows


field-level Answered / N/A / Missing semantics remain authoritative


Known limitation:
If the user does not add anything, the related datapoints may remain Missing unless explicitly marked N/A.
Future improvement may introduce:


parent question


explicit activation condition


stricter row validation


export-specific validation



24) Export behavior for INACTIVE datapoints
Export behavior for INACTIVE datapoints is not yet fully defined as a separate contract.
Confirmed today:


UI rendering excludes INACTIVE questions from normal active flow


Completion excludes INACTIVE datapoints from totals


Stored answers may remain preserved while INACTIVE


Not yet fully defined:


whether stored values for INACTIVE datapoints are exported


how INACTIVE + Omitted should appear in export


how INACTIVE repeatable rows should appear in export


whether export should use activation state, completion dataset, or separate export dataset


Current guidance:
Do not infer export behavior from render or completion behavior alone.
Define export behavior explicitly before building final export logic.

25) Empty repeatable rows and export
Current product direction:
Fully empty repeatable rows should not be exported.
Reason:


repeatable UI row ≠ reporting fact


empty rows are often UI placeholders


export should not contain ghost rows


Open detail:
Rows with explicit N/A or Omitted are not the same as fully empty rows.
Their export representation must be defined separately per export contract.

26) report_repeatable_instance RLS / policy confirmation
If report_repeatable_instance exists in the active schema,
its RLS policies must be confirmed from Supabase/Postgres introspection.
Required security stance:

SELECT must be limited to users with access to parent report/company

INSERT/UPDATE/DELETE must be limited to users with edit rights to the relevant report/topic flow

no global readability

no cross-company leakage


Known limitation:
This policy state may not yet be fully documented from introspection.
Do not expand repeatable functionality until access behavior is confirmed.

27) B3 derived recompute trigger model
Current B3 derived datapoints are persisted server-side via:
recompute_b3_derived_values(p_report_id uuid)
However, recomputation is currently trigger-invoked by UI save flows rather than DB-native triggers.
Current trigger model (authoritative reconciliation is always followed by authoritative CTA synchronization, according to the B3 synchronization contract in docs/01_ARCHITECTURE.md, 3.8.1):

- relevant source mutations (Turnover, Scope 1, Scope 2 location / market, Scope 3: save / clear / supported N/A / Omitted overrides) → recompute + authoritative reconciliation + CTA synchronization
- derived total overrides ON / OFF (N/A or Omitted) → recompute + authoritative reconciliation + CTA synchronization
- terminal intensity overrides OFF → recompute + authoritative reconciliation + CTA synchronization
- terminal intensity overrides ON → authoritative reconciliation + CTA synchronization, without recompute
- B3 load safety synchronization → recompute + authoritative reconciliation + CTA synchronization

These B3 operations are ordered by a report-keyed FIFO in the client runtime only (see docs/01_ARCHITECTURE.md, 3.8.1).
This improves client-side ordering but does not replace database-level dependency tracking and does not serialize independent sessions.

Known limitation:
If future save flows update relevant source datapoints but forget to invoke recompute RPC,
derived persisted values may temporarily become stale.
This is an intentional MVP tradeoff.
Current rationale:


simpler implementation


lower DB trigger complexity


easier debugging during evolving B3 logic


Future improvement may introduce:


DB-level recompute trigger


event queue / job recompute model


centralized derived dependency graph


Until then:
all relevant save flows must explicitly trigger recompute_b3_derived_values.

28) B3 persisted derived state and synchronization limitations
B3 GHG derived totals and intensity values are rendered from authoritative persisted derived values.
Independent client-side GHG fallback calculations are no longer part of the current contract.
Persisted disclosure_answer rows remain authoritative.
Known limitation:
Successful source persistence may precede successful derived synchronization.
While synchronization is in progress, the UI shows a pending state for the derived values; if synchronization fails, it shows a synchronization failure with a Retry action.
A synchronization failure does not establish that the original mutation failed to persist.
Retry resumes synchronization without replaying the original mutation.
The report-keyed FIFO coordinates operations only within the current client runtime.
Independent sessions and external writes are not globally serialized by this mechanism.
External writes outside the expected trigger paths may leave persisted derived values stale until appropriate synchronization occurs.
Not all possible synchronization races have been eliminated.
This is acceptable because:


completion authority lives in CTA RPC


export authority lives in persisted disclosure_answer


Future improvement may introduce:


live subscription reconciliation


derived-state streaming updates


DB-level dependency tracking (see item 27)



29) B3 Energy completion asymmetry
Current B3 Energy behavior intentionally separates:


rendered calculation inputs


completion-driving datapoints


Current model:


EnergyConsumptionFromElectricity


EnergyConsumptionFromSelfGeneratedElectricity


EnergyConsumptionFromFuels


may render and persist as helper calculation inputs,
but are excluded from CTA completion.
TotalEnergyConsumption remains the completion-driving datapoint.
Known limitation:
Users may see visible editable datapoints that do not affect progress totals.
This is intentional.
Reason:
The detailed breakdown is optional guidance input.
The reporting-facing requirement is currently anchored on TotalEnergyConsumption.
Future improvement may introduce:


conditional completion rules


expanded energy reporting modes


breakdown-required reporting profiles


Until then:
UI must not attempt to “fix” this asymmetry client-side.

Additional clarification (Energy persistence):

A breakdown save is a sequence of separate saveAnswer / clearAnswer writes without a transaction.
If a later write fails, earlier writes stay persisted; the client reads back the saved values and offers Retry.
If the read-back also fails, breakdown and manual total writes are blocked until Retry or a page refresh.
Ordering is client-side only (no cross-session serialization).

30) Strict B3 derived computation semantics
Current B3 Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3 derived totals intentionally use strict computation semantics.
Current behavior:
derived totals are computed only when all required source inputs are numeric and usable.
Missing, N/A, or Omitted source inputs block computation.
All four intensity calculations (Scope 1 + Scope 2 and Scope 1 + Scope 2 + Scope 3, location- and market-based) respect the effective state of their corresponding total: a user N/A or Omitted override on the total blocks the dependent intensity even when the underlying source inputs remain numeric.
Known limitation:
This may feel stricter than ordinary spreadsheet-style partial summation.
This is intentional.
Reason:


partial computation may create misleading ESG reporting outputs


N/A must not implicitly behave like zero


Omitted must not indirectly disclose hidden values


Future product decisions may revisit these semantics,
but frontend/UI logic must not reinterpret them independently.

31) Activation authority split may affect export alignment
Current architecture intentionally separates:


render activation


completion activation


export behavior


Known limitation:
Export semantics are not yet fully unified with completion activation semantics.
Examples of unresolved areas:


INACTIVE datapoints with preserved stored answers


INACTIVE + Omitted combinations


INACTIVE repeatable rows


future activation-driven export filtering


Current guidance:
Do not assume:


render visibility


completion inclusion


export inclusion


are identical concepts.
Future improvement target:
single DB/RPC-driven activation authority for:


render


completion


export



32) Repeatable row persistence may preserve structurally empty rows
Current repeatable save flows may preserve rows that contain:


empty-string cleared fields


ownership metadata


repeatable instance linkage


even when the row no longer contains effective reporting facts.
This is intentional for current ownership/prefill semantics.
Known limitation:
The database may contain structurally present but effectively empty repeatable rows.
Current mitigation:


fully empty repeatable rows should not export


completion authority remains CTA/RPC-based


UI should collapse or visually minimize empty-row noise where appropriate


Future improvement may introduce:


automatic cleanup rules


explicit row lifecycle states


soft-delete semantics for repeatables

33) B4 CTA projection and refresh reconciliation

B4 pollutant disclosure currently uses projection-based completion semantics inside:

get_vsme_ctas_for_report_v2

instead of direct raw datapoint counting.

Current behavior includes:

- synthetic empty-table Missing projection
- ACTIVE medium projection for Air / Water / Soil
- repeatable row completeness semantics
- medium-level aggregation instead of raw row-count semantics

Known limitation:

Sticky header and section counters may temporarily require refresh/revalidation before visually reconciling with the latest persisted B4 repeatable-row state.

Authoritative CTA RPC state remains correct.

This is currently treated as acceptable UI synchronization debt rather than completion-authority inconsistency.

Manual QA confirmed that B4 counters can still require refresh before reflecting the latest persisted repeatable-row state.
This limitation is not resolved by the B3 derived synchronization implementation, which applies only to B3.
User QA after the B4 desktop redesign (commit 9272f7a) again confirmed that adding a new medium can require a refresh before completion counters reflect the change. The redesign did not change this behavior.

Open B4 audit topics (not approved fixes; nothing below has been implemented):

1. Mixed Answered and Omitted rows (confirmed code finding, runtime behavior and product interpretation open): the current committed CTA SQL aggregates answer state by question_id and gives Omitted precedence, so a medium with one Omitted row and other answered rows may be classified as Omitted.
2. Fully publicly available pollutant information (open product decision): whether reference-only reporting should satisfy B4 completion without a populated table. No completion change has been approved or implemented.
3. Parent Yes with URL child N/A (user-observed behavior): user QA observed this combination with B4 showing 100% completion. The desired policy and completion interpretation require review.
4. Legacy grouped B4 rendering path (confirmed code finding): this path was not redesigned. Its URL field uses a hardcoded label ("Public report link or reference") and a comma-separated helper, a single-line input, and different activation and control presentation. These conflict with the active path and the updated catalogue wording.
5. Hardcoded content audit (planned): historical hardcoded question / helper content and catalogue overrides remain in parts of the application. A separate read-only report-wide audit is planned; it is not part of this documentation update.

Additional clarification:

Partial/incomplete pollutant rows are intentionally treated as transient draft UI state.

Such rows:

- do not count as Missing
- do not activate Air / Water / Soil completion scope
- may disappear after refresh if not persisted as COMPLETE rows

This is intentional product behavior.

Additional clarification (Amount and medium change):

In the active B4 path, a medium change clears the previous medium's Amount and then saves the new one in two RPC calls without a transaction; if the second call fails, the previous value is not restored automatically and the new medium is kept for a later Amount retry.

Code finding (not verified at runtime): the legacy grouped B4 path saves the Amount under the new medium without clearing the previous medium's answer, so a previous-medium value can remain stored. That path is used only when B4 question-group metadata exists.

34) B5 repeatable completion projection

B5 biodiversity-sensitive site disclosures use a specialized CTA completion
projection.

Repeatable site instances do not multiply the completion denominator.

The persistence model remains datapoint-based:

- repeatable site facts are stored through disclosure_answer
- repeatable_instance_id identifies the relevant site instance
- multiple persisted site rows may exist

However, completion authority remains:

get_vsme_ctas_for_report_v2

and completion represents disclosure coverage rather than the number of
persisted site rows.

Known architectural consequence:

the number of visible or persisted B5 site rows must not be interpreted as the
completion denominator.

B5 land-use disclosures remain separate from the repeatable sensitive-site
projection.

Land-use disclosures are optional under the current product interpretation.
The MVP does not introduce a fifth Optional answer state.

Where the user chooses not to report an optional land-use disclosure, the
existing Not applicable state is used according to the current product
guidance.

Additional clarification (persistence):

B5 row actions are ordered per logical row by a client-side coordinator, without cross-session serialization.
An N/A or Omit action spans several writes without a transaction; a failure is reconciled by a scoped read-back, and when that read-back fails the state is reported as unconfirmed.

35) B7 Waste and Relevant Materials derived-total semantics

B7 Annual mass-flow of relevant materials uses datapoint-specific derived-total
semantics.

Current derived datapoints:

- TotalMassOfMaterialUsed
- TotalVolumeOfMaterialUsed

Current persistence authority:

recalculate_b7_relevant_material_totals(p_report_id uuid)

Waste derived datapoints: TotalHazardousWasteGenerated{Mass,Volume}, TotalNonHazardousWasteGenerated{Mass,Volume}, TotalWasteGenerated{Mass,Volume} (recalculate_b7_waste_totals).

Current behavior (both tables):

- raw answers marked N/A are excluded from aggregation
- known non-N/A numeric values of a branch contribute to its sum, including values marked Omitted; zero is a valid value
- an ordinary missing quantity does not invalidate an otherwise calculable total; without any eligible numeric value the total normally stays NULL
- an Omitted raw input propagates confidentiality: the affected derived total(s) of its branch are persisted with value_jsonb.omitted_sensitive = true
- an Omitted raw input without a known numeric value makes the affected total(s) of its branch NULL and Omitted
- the other Mass / Volume branch is independent
- a stored total value may coexist with omitted_sensitive; the UI and export never disclose it
- derived totals remain persisted

This behavior must not be generalized to other derived datapoints.

Remaining limitations:

- Relevant Materials Omit / unomit is a client metadata write followed by a separate recompute and summary synchronization, without a transaction; an unknown outcome keeps the branch concealed until the row is confirmed again
- Waste quantity saves, unit changes, row deletion and Waste Type changes are separate RPCs followed by a separate recompute; they are outside the Waste advisory lock until that recompute runs
- cross-session concurrency of the client chains has not been verified; ordering is per browser session
- an ambiguous Waste Type update whose read-back fails locks that row's Waste Type selector until the rows are reloaded
- a blank Waste instance whose creation committed but whose response was lost may remain as an orphan row; creation is not replayed automatically
- the Relevant Materials recompute does not preserve table N/A; correctness relies on the client never recomputing through confirmed or unknown table N/A
- the Omitted summary lists answers flagged with JSON boolean true only; the legacy string "true" is protected by export and the B7 reads but not listed (code finding, not verified at runtime)
- the existing summary callers outside Waste and Relevant Materials do not use the summary synchronization outcome

Derived datapoint semantics remain datapoint-specific unless explicitly
standardized by architecture documentation.
36) B7 legacy waste totals excluded from CTA completion

The following B7 datapoints remain in the VSME datapoint catalogue:

- TotalWasteRecycledReusedAndDirectedToDisposalMass
- TotalWasteRecycledReusedAndDirectedToDisposalVolume

These datapoints are legacy artefacts from an earlier B7 waste aggregation model.

Current B7 Waste Generated implementation uses:

- TotalHazardousWasteGeneratedMass
- TotalNonHazardousWasteGeneratedMass
- TotalWasteGeneratedMass
- TotalHazardousWasteGeneratedVolume
- TotalNonHazardousWasteGeneratedVolume
- TotalWasteGeneratedVolume

The legacy datapoints:

- are not rendered in UI
- are not written by recalculate_b7_waste_totals()
- are not part of the current Waste Generated product model

Therefore they are intentionally excluded from:

get_vsme_ctas_for_report_v2()

This exclusion is intentional and must not be removed unless the B7 Waste Generated architecture is redesigned.

37) Completion counters vs visible UI fields

Completion metrics are intentionally based on official VSME datapoints rather than the number of visible UI inputs.

Examples:

- repeatable tables may contain multiple visible rows
- derived cards may expose helper inputs
- grouped UX patterns may represent multiple fields within a single disclosure

Current B8 example:

EmployeeTurnoverRate is a single official VSME datapoint.

However, the UI collects:

- Employees at the beginning of the reporting period
- Employees at the end of the reporting period
- Employees who left during the reporting period

These helper inputs contribute to one persisted disclosure datapoint:

- EmployeeTurnoverRate

Known UX consequence:

Users may observe more visible input fields than completion-bearing datapoints.

As a result:

- section completion counts
- sticky-header progress
- CTA metrics

may appear lower than the number of visible fields shown in the UI.

This is intentional.

Authoritative completion remains datapoint-based and is derived exclusively from:

get_vsme_ctas_for_report_v2()

UI must not attempt to normalize completion totals to visible field counts.

38) B9 Accident Rate uses estimated hours worked

The B9 accident-rate calculation currently uses estimated annual hours worked.

Current model:

Total hours worked =
B1 workforce × Hours/FTE parameter

Hours/FTE defaults to:

2000

Users may adjust the Hours/FTE parameter to better reflect their reporting practice.

Known limitation:

The platform does not currently collect actual hours worked.

As a result, the accident-rate calculation is based on an estimated workforce-hours model rather than recorded worked-hours data.

Current rationale:

- simpler data collection
- alignment with SME reporting expectations
- lower reporting burden

Future improvement may introduce:

- actual hours worked datapoints
- more granular workforce-hours reporting
- automatic workforce-hours calculation models

Until then:

the estimated-hours model remains authoritative.

39) B10 Overall Training Hours datapoint not implemented

The EFRAG spreadsheet template presents an overall average annual training-hours metric.

Current platform implementation stores training hours by gender category:

- AverageNumberOfAnnualTrainingHoursPerMaleEmployee
- AverageNumberOfAnnualTrainingHoursPerFemaleEmployee
- AverageNumberOfAnnualTrainingHoursPerOtherGenderEmployee
- AverageNumberOfAnnualTrainingHoursPerNonReportedGenderEmployee

Known limitation:

The platform currently does not calculate, persist or export a company-wide overall average training-hours value.

Reason:

No dedicated VSME datapoint currently exists in the active catalog for this aggregated metric.

Current rationale:

- avoid introducing synthetic datapoints
- preserve catalog-driven architecture
- keep completion and export logic aligned to official datapoints

Future improvement may introduce:

- a dedicated overall training-hours datapoint
- derived aggregation logic
- export support for company-wide average training hours

Until then:

only gender-level training-hours datapoints are persisted and exported.
40) B11 governance catalog cleanup

Historical catalog versions incorrectly assigned the following datapoints to B11:

- GenderDiversityRatioInGovernanceBody
- TotalRevenuesDerivedFromFossilFuelCoalOilAndGasSector
- UndertakingsAreExcludedFromAnyEuReferenceBenchmarksThatAreAlignedWithTheParisAgreement

These assignments were corrected.

Current mapping:

- GenderDiversityRatioInGovernanceBody → C9
- TotalRevenuesDerivedFromFossilFuelCoalOilAndGasSector → C8
- UndertakingsAreExcludedFromAnyEuReferenceBenchmarksThatAreAlignedWithTheParisAgreement → C8

Current B11 scope contains only:

- TotalNumberOfConvictionsForTheViolationOfAntiCorruptionAndAntiBriberyLaws
- TotalAmountOfFinesForTheViolationOfAnticorruptionAndAntibriberyLaws

Current CTA completion total for B11 = 2.

This reassignment is intentional and must not be reverted unless the VSME catalog mapping is explicitly redesigned.

41) B1 Subsidiaries flat/repeatable answer hydration collision

Observed symptom (manual QA):

The table-level Subsidiaries N/A state can be enabled in the UI but visually disappears after a page refresh or after navigating to another section and back.

Probable cause (repository investigation):

- The table-level N/A is carried on the flat answer row (repeatable_instance_id IS NULL) of NameOfTheSubsidiary, which is also the question used for each subsidiary instance's name.
- The repository definition of get_vsme_questions_for_report_v2 in database/add_detailed_guidance_text.sql joins disclosure_answer on report_id and question_id only, without the repeatable_instance_id IS NULL restriction.
- Earlier repository definitions of the render RPC contained that restriction.
- Multiple answer rows for the same question can consequently be returned, without repeatable identity, to the flat answer-map projection.
- The client answer-map construction keeps the last row per question_id, so a repeatable answer may overwrite the intended flat answer.

Not verified:

- the live database function definition
- the exact affected rows for any report
- whether the flat N/A row is persisted in every observed case (persistence failure has not been established)

This is not classified as a regression introduced by the recent B3 corrections.
Other repeatable flows that use a flat carrier on a repeatable question may require investigation, but are not confirmed affected.
Any future fix requires separate live verification and an impact analysis of all render RPC consumers.

Related: item 23 (Subsidiaries MVP validation).

42) B3 report-keyed synchronization store retention

The module-level report-keyed B3 synchronization store retains report entries for the lifetime of the client runtime.

No explicit eviction strategy has been implemented.

Long-lived sessions visiting many reports may accumulate retained entries.

This is deferred technical debt. No measured performance or memory incident has been established.

Any future cleanup must preserve in-flight operations, pending synchronization, Retry state and report isolation.

43) Non-atomic shared N/A metadata merge

Shared flat-answer N/A ON now reads the latest persisted value_jsonb before merging and writing (see docs/04_answer_contract.md, NA ON).

This preserves unrelated metadata and avoids the previously identified stale UI snapshot merge path.

Relevant B3 operations execute this sequence inside the report-keyed FIFO.

Known limitation:

- the read–merge–write sequence is not an atomic database metadata merge
- independent sessions can still write between the read and the write
- no general FIFO has been introduced for unrelated non-B3 flows

Metadata preservation is therefore not globally race-free.

Other mutation paths:

The fresh persisted read–merge–write was implemented for shared flat-answer N/A ON only. Other mutation paths do not necessarily use the same mechanism.

For example, the current normal value-save path in the section client constructs the value_jsonb payload from the loaded question metadata snapshot rather than from a fresh persisted read. This may retain a potential stale-snapshot metadata risk if persisted metadata changed after the question data was loaded.

This is a repository-supported potential risk, not a confirmed data-loss defect. Its affected scope and reproducibility require separate analysis.

Related: item 8 (JSON merge safety relies on application discipline).

44) Legacy numeric storage consistency

The general answer-storage contract still includes the legacy number → value_number mapping (docs/04_answer_contract.md).

Previously observed scenario:

A B1 clear / completion-counter inconsistency was observed in which a legacy numeric value appeared to remain in value_number after a clear operation affecting another typed storage column.

Stale legacy values may affect completion interpretation if a relevant completion path still considers them.

Repository evidence:

- the CTA completion SQL in database/fix_b3_scope3_completion.sql treats value_number IS NOT NULL as an answered value (in the general answer roll-up and in the B4 medium projection)
- the current section-client save payload never writes or clears value_number

This supports the risk mechanism: a legacy value_number may survive a clear that only affects value_numeric and could still be counted as answered. It does not establish a verified live-data defect; live data has not been inspected.

Not verified:

- the exact current root cause of the observed B1 inconsistency
- the full set of affected datapoints and completion paths

B3 derived rendering deliberately does not use value_number as a fallback.

The general legacy numeric storage problem is not resolved. No migration is proposed here.

Clarification (shared numeric input):

The shared numeric input and persistence contract (docs/04_answer_contract.md, Section 1A) is migrated incrementally, path by path.

It changes how migrated inputs parse, transport and confirm values. It does not resolve the legacy value_number mapping or this storage inconsistency, and no data migration was performed.

45) B3 total-GHG intensity completion exclusions (historical — resolved by commit 6e2237e)

Resolution: database/enable_b3_total_ghg_intensity_completion.sql removed the two intensity completion exclusions from get_vsme_ctas_for_report_v2. Both intensities now follow normal completion semantics; the verified scenario changed from 11 to 13 completion-eligible B3 datapoints, and B3 13/13 was subsequently observed in the application. The completion denominator must still not be hardcoded. The historical description below is retained for context.

The two Scope 1 + Scope 2 + Scope 3 intensities:

- TotalLocationBasedGreenhouseGasEmissionsIntensityValue
- TotalMarketBasedGreenhouseGasEmissionsIntensityValue

were computed, rendered and persisted, but were explicitly excluded from the CTA completion projection before commit 6e2237e.

The previously verified B3 scenario produced 11 completion datapoints.

At that historical stage, enabling the two intensities in completion was a separate planned change; the intended 11-to-13 scenario had not yet been implemented.

This was a temporary implementation-stage limitation, not a missing intensity calculation feature.

The completion denominator must not be hardcoded in the UI.

46) Stale CTA RPC function description (historical — resolved by commit 6e2237e)

Resolution: database/enable_b3_total_ghg_intensity_completion.sql replaced the function comment and removed the obsolete total-GHG intensity clause. The historical migration file was not edited. The live function comment was not separately re-read after deployment, so no independent live verification of that metadata is claimed. The historical description below is retained for context.

database/fix_b3_scope3_completion.sql contains a historical change explanation and a COMMENT ON FUNCTION for get_vsme_ctas_for_report_v2 describing the two total-GHG intensity datapoints as lacking render/persistence implementation.

This explanation is obsolete following the subsequent intensity RPC and application implementation commits.

Before the migration, the actual completion exclusion remained intentional and unchanged (see item 45); it was subsequently removed by commit 6e2237e.

At the time of that documentation audit, the live database function comment had not been independently re-read.

At that stage, any live metadata correction required separate approval; the correction was subsequently made by the approved migration. Historical SQL migration files must not be edited for this purpose.

47) Company membership management – remaining limitations after S2.0A.3

The membership security hardening is implemented and deployed by commit `6d8d408bde018d61c47b3aae519a31c90b5923b8`. See `05_rls_policies.md`, section 2.1, for the effective database contract and verification results.

The following limitations remain intentionally open:

**Ownership lifecycle**

Existing owner membership rows are protected from ordinary authenticated UPDATE and DELETE, including owner self-removal. A safe ownership-transfer and self-removal workflow requires separate product and security decisions before implementation. This protection must not be weakened as an incidental UI change.

**Invitation lifecycle and membership-management UI**

Membership-management UI and the complete invitation lifecycle are not finalized. The current hardening preserves legitimate database membership operations, but does not implement a complete invitation acceptance, ownership-transfer or user-management lifecycle.

Full browser QA of company creation, invitation, membership role changes and removal remains deferred. Database-level verification passed and Settings → Members listing was manually verified.

**Invitation timestamp provenance – S2.0A.4**

`invited_by` is bound to the authenticated caller, while `id` and `created_at` are generated by the database and protected from authenticated changes.

`invited_at` remains caller-supplied on INSERT for compatibility with the current invitation route. It cannot be changed through authenticated UPDATE. Server-generated invitation timestamps require a separate approved change.

**Concurrent authorization revocation – S3**

Local PostgreSQL 17 concurrency tests showed that under READ COMMITTED, a statement started before a membership or role revocation commits may still finish using its earlier authorization snapshot. Statements started after the revocation commit use the new authorization state.

Longer-lived transaction snapshots at higher isolation levels can retain earlier authorization for longer. The practical application exposure depends on the hosted request-transaction behavior and configuration; local tests alone do not prove all hosted concurrency guarantees.

No additional locking or concurrency-hardening mechanism was introduced by S2.0A.3. Immediate cancellation of already authorized in-flight operations is not guaranteed.

**Remaining authorization-helper risks – S3**

The existing authorization helper functions were preserved in this migration. Further review of SECURITY DEFINER helper functions and arbitrary-user authorization helpers remains a separate security task. Preservation of existing function definitions is not a certification of their overall security.

**Historical migration header**

`database/harden_company_membership_access.sql` retains its original pre-deployment approval warning. The migration was subsequently approved, deployed and verified. The historical SQL file must not be edited merely to update that warning.

48) B8 Workforce – remaining limitations after Phases 1–3B.4

**Client-side ordering**

The B8 numeric chains (Permanent, Gender, Country, Turnover) order operations within one browser session only. They do not provide cross-session serialization or database transactions.

**Ambiguous failed writes**

An apparent failed write can have committed remotely despite a transport error. Within B8, only the Country row-recovery path marks such outcomes (it suppresses the Country status icon); other B8 writes report them as not saved. General application-wide reconciliation of ambiguous writes remains deferred.

**Shared question-keyed UI state**

Some question-keyed UI error, saved-time and confirmation states (errorById, savedAtById, pendingSensitiveConfirmById) remain shared across reports. A systemic review is deferred.

**Legacy value_number on Country rows**

The Country row upsert does not generally clear the legacy value_number column when it updates an existing employee answer. See item 44 for the general legacy numeric storage limitation; no verified live-data defect is claimed.

**B1 Omitted values in internal consistency feedback**

When B1 NumberOfEmployees is Omitted but a numeric value is retained, the internal Country allocation summary and the turnover consistency feedback can still display that value. This is an existing internal confidentiality-presentation risk, not a demonstrated tenant-isolation breach or export defect.

**Country recovery and synchronization suppression**

A suppressed Country status icon (unresolved row recovery or unsynchronized save) may require the affected row to be saved with a successful refresh, deleted, or the report to be reloaded. No general in-page recovery / retry workflow has been added.

END OF DOCUMENT
