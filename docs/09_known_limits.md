09 – KNOWN LIMITS / INTENTIONAL DEBTS

This document records known architectural limits and intentional technical debts.

These items are documented consciously and are not bugs unless explicitly stated.

Do not “fix” them during normal feature work unless the change is explicitly approved and the architecture documents are updated.

1) Next.js App Router params hydration

Next.js App Router sometimes delivers params asynchronously in client components.

Current approach:

Client components normalize params defensively.

Example pattern:

const params = useParams<{ locale: string; id: string; sectionCode: string }>();

const reportId = typeof params.id === 'string' ? params.id : '';
const sectionCode =
typeof params.sectionCode === 'string'
? params.sectionCode.toUpperCase()
: '';

SSR purity is not currently a priority.

Goal:

stable client-side behavior
predictable hydration
minimal runtime errors

This is acceptable for the current architecture.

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

{ "na": true }

{ "omitted_sensitive": true }

{ "source": "company_profile" }

Example combined:

{ "na": true, "source": "company_profile" }

{ "omitted_sensitive": true, "source": "user" }

This metadata model is intentionally lightweight.

It is not versioned.

Semantics:

na

Marks answer as Not Applicable.
Counts as completed in progress semantics.

omitted_sensitive

Marks datapoint as applicable but intentionally not disclosed due to confidential / sensitive reasons.
Counts as completed in progress semantics.
Overrides typed value presence for answer-state interpretation.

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
optional branch datapoints
temporary exclusions from completion totals
datapoints that are INACTIVE due to interaction logic

Important clarification:

INACTIVE datapoints are excluded from completion dataset
INACTIVE datapoints do not count toward total, completed, or missing
INACTIVE datapoints may still exist in render dataset for deterministic UI behavior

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

13) Unit override column exists but is normally unused

disclosure_answer.unit exists as an optional override column.

However:

MVP rule:

disclosure_answer.unit normally remains NULL.

Unit resolution currently relies entirely on:

vsme_datapoint.unit

Future versions may support per-report overrides.

This is intentionally not implemented yet to maintain deterministic reporting.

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

be recomputed in UI
be persisted in disclosure_answer
require recomputation when source values change

This behaviour is intentional.

The architecture currently allows:

derived values stored in disclosure_answer
recalculation triggered by UI logic

Future improvements may introduce:

DB-level derived datapoint triggers
deterministic recomputation RPC

This is not implemented yet.

Known limitation:

Derived datapoint behavior is not globally standardized across all datapoints.

Default recommendation where no datapoint-specific rule exists:

all required inputs N/A
→ derived may become N/A

some inputs Missing and not all inputs are N/A
→ derived should be Missing

Omitted input blocks computation
→ derived should default to Missing unless explicitly defined otherwise

Omitted must not globally propagate into derived datapoints.

17) Temporary B3 completion exclusions

Some datapoints are currently excluded from completion totals.

Examples:

GrossScope3GreenhouseGasEmissions
TotalGrossLocationBasedGHGEmissions
TotalGrossMarketBasedGHGEmissions
TotalLocationBasedGreenhouseGasEmissionsIntensityValue
TotalMarketBasedGreenhouseGasEmissionsIntensityValue

Reasons:

conditional reporting requirements
incomplete Scope 3 flows
composite card handling

These exclusions exist in completion RPC logic.

Current authoritative implementation:

get_vsme_ctas_for_report_v2

Important clarification:

These exclusions apply only to completion dataset, not to render dataset.

Render RPC may still return these rows.

This mismatch is intentional until the B3 model stabilizes.

Important debugging note:

If B3 totals jump unexpectedly, verify both:

xbrl_technical exclusion
temporary Scope 3 exclusion list

before changing frontend logic.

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

UI rendering excludes INACTIVE questions from normal active flow.
Completion excludes INACTIVE datapoints from totals.
Stored answers may remain preserved while INACTIVE.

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

Required stance:

SELECT only for users with access to parent report/company
INSERT/UPDATE/DELETE only for users with edit rights to the relevant report/topic flow
no global readability
no cross-company leakage

Known limitation:

This policy state may not yet be fully documented from introspection.

Do not expand repeatable functionality until access behavior is confirmed.

END OF DOCUMENT