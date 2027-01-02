# 05 – RLS POLICIES (Authoritative Rules)

This document defines how Row Level Security (RLS) behaves in the system.
UI is not trusted. Database enforces access.

Never weaken RLS without explicit architectural decision.

Current state reflects:

- removal of global `SELECT true` policies on company/report/topic
- RLS enabled on reference pack tables
- SECURITY DEFINER functions hardened with fixed `search_path`
- VSME-specific triggers enforcing framework/type consistency
- CTA/progress logic relying on completion-aware RPC, still under authenticated/RLS-safe access patterns

---

# 1. Core Principle

Access is granted based on:

- Company membership (`company_member`)
- Role (`owner`, `admin`, `editor`, `viewer`)
- Topic-level permissions (`company_member_topic_access`) when access is scoped to selected topics

All checks must happen in DB (RLS + helper functions).

No table containing company-owned data is globally readable.

Important architectural rule:

RLS governs access first.
Scope, render logic, completion logic, grouping logic, and UI composition are secondary and must never widen access.

Additional clarification:

Answer-state metadata such as `na`, `omitted_sensitive`, and `source` does not affect access rights.

RLS is based on company/report/topic authorization, not answer-state or provenance metadata.

---

# 2. Roles (semantics)

## owner

- Full access to company
- Full access to reports
- Full access to all topics
- Full read/write on answers
- Can manage company members (invite/update/remove), including:
  - can create another owner
  - self-removal is an intended product capability, but is currently blocked by the S2.0A.3 owner-protection contract; see section 2.1
- Can delete company

## admin

- Same as owner for day-to-day reporting access
- Not allowed to delete company

## editor

If `company_member.access_type = 'all'`:

- Can view/edit all topics

If `company_member.access_type = 'selected'`:

- Can view/edit only topics assigned in `company_member_topic_access` with:
  - `can_view = true`
  - `can_edit = true`

## viewer

If `company_member.access_type = 'all'`:

- Can view all topics

If `company_member.access_type = 'selected'`:

- Can view only assigned topics with `can_view = true`

Viewer cannot:

- insert answers
- update answers
- delete answers

Verified effective answer SELECT and CTA access (narrow clarification):

The role descriptions above describe the application model. For disclosure_answer SELECT and get_vsme_ctas_for_report_v2, the effective rule recorded in database/harden_vsme_ctas_v2_access.sql is: membership of the report's company AND (owner / admin OR an explicit company_member_topic_access row with can_view = true for the question's topic). access_type = 'all' alone does not grant answer or CTA topic access. This clarification does not describe every other policy.

## 2.1 Company membership management – effective S2.0A.3 security contract

Implemented and deployed on 2027-01-01.

Implementation commit: `6d8d408bde018d61c47b3aae519a31c90b5923b8`.

SQL files:

- `database/harden_company_membership_access.sql`
- `database/harden_company_membership_access_discovery.sql`
- `database/harden_company_membership_access_dryrun.sql`

### Multi-company membership

Membership is scoped to `(company_id, user_id)`. A user may belong to multiple companies with independent roles and topic permissions.

Authorization in one company does not confer authority in another company.

Removing a membership removes that membership's dependent topic-access rows through the existing foreign-key cascade. It must not remove memberships or topic-access rows belonging to other companies, or delete company or report data.

The existing `create_company` SECURITY DEFINER RPC remains unchanged. An authenticated user may create a new company and receive its initial owner membership, independently of any existing memberships or roles in other companies. Direct self-enrollment into an existing company is not permitted without the required management authority.

### Membership management authorization

The following matrix describes ordinary authenticated operations on membership rows in the target company:

| Operation | Owner | Admin | Editor / viewer |
|---|---|---|---|
| Add an owner | Allowed | Denied | Denied |
| Add an admin, editor or viewer | Allowed | Allowed | Denied |
| Update an existing owner membership | Denied | Denied | Denied |
| Promote a non-owner to owner | Allowed | Denied | Denied |
| Change a non-owner's role or access_type | Allowed | Allowed | Denied |
| Remove a non-owner membership | Allowed | Allowed | Denied |
| Remove an owner membership | Denied | Denied | Denied |

An admin may manage other admin memberships and may demote their own role. An admin cannot assign the owner role or modify an existing owner membership.

Existing owner rows are protected from authenticated UPDATE and DELETE, including an owner's own membership. This is a temporary ownership-protection rule, not implementation of a completed ownership-transfer or self-removal workflow.

Section 3.1 describes a data lifecycle invariant and must not be interpreted as authorization to remove an owner membership.

### RLS policies and column-level privileges

RLS remains enabled, without FORCE RLS, on `company_member` and `company_member_topic_access`.

The vulnerable `company_member_insert_self` policy was replaced by `company_member_insert_owner_admin`. The new policy requires `invited_by = auth.uid()` and the appropriate owner or admin role in the target company. Only an owner may insert an owner membership.

`company_member_update_owner_admin` now protects existing owner rows and restricts assignment of the owner role to owners.

The existing SELECT and DELETE policies on `company_member` remain unchanged.

For `authenticated`, the effective table-level privileges are SELECT and DELETE, subject to RLS. INSERT and UPDATE are restricted to explicit column grants:

- INSERT: `company_id`, `user_id`, `role`, `access_type`, `invited_by`, `invited_at`.
- UPDATE: `role`, `access_type`.

The database generates `id` and `created_at` through existing defaults. Authenticated users cannot explicitly supply or modify these columns.

Membership identity (`company_id`, `user_id`) and invitation provenance (`invited_by`, `invited_at`) cannot be rewritten through authenticated UPDATE. While `invited_at` is still caller-supplied on INSERT, `invited_by` must match the authenticated caller.

PUBLIC and anon have no effective table or column privileges on either membership table. Existing privileged table access for postgres and service_role is preserved.

All seven existing `company_member_topic_access` policies, their expressions and their grants remain unchanged. No table schema, existing membership data, report authorization policy or answer authorization policy is changed by this migration.

### Member listing with e-mails

`get_company_members_with_emails(uuid)` remains SECURITY DEFINER and retains its existing signature, JSON result shape and ordering.

Security contract:

- The function uses a fixed empty `search_path` and schema-qualified relations.
- `auth.uid()` is required.
- The caller must be a member of the requested company.
- Callers with EXECUTE privilege who have no identity, request an unknown or NULL company, or lack the required membership receive a uniform SQLSTATE 42501 authorization error.
- PUBLIC and anon EXECUTE are revoked.
- Authenticated and service_role retain EXECUTE; postgres remains the function owner.
- There is no identity-less privileged bypass, including for service_role and postgres.

Authorized members, including viewers, retain the existing same-company member-listing behavior.

### Deployment and regression verification

- Local PostgreSQL 17 verification: 218 dry-run assertions passed. Seven separate sensitivity variants failed at their targeted assertions as expected. The local CTA v2 implementation was a stand-in; the actual CTA function was exercised by the live dry-run.
- Live Supabase pre-migration discovery: BASELINE.
- Live rollback-only dry-run: PASSED.
- Post-dry-run discovery: all 54 result rows identical to the initial BASELINE discovery.
- Live migration committed successfully.
- Post-migration discovery: HARDENED, zero DRIFT rows; eight rows changed as expected and the remaining 46 were identical.
- The six recorded helper function definition checksums and all seven topic-access policy definitions remained identical.
- All eight existing memberships were preserved.

Application regression QA: six of six selected checks passed on the local application connected to live Supabase:

1. Login and dashboard.
2. Switching between existing companies.
3. Opening an existing report.
4. Navigation and progress counters.
5. Saving and reloading an answer outside the concurrently developed B8 section.
6. Settings → Members, including member e-mail visibility.

The full membership-management UI workflows, including creating companies, inviting members and changing roles, were not browser-tested in this phase. Their database-level scenarios were exercised by the rollback-only dry-run.

This hardening closes the identified direct membership self-enrollment, role-escalation, identity-rewrite and unrestricted member-listing paths. It does not certify the entire application as production-ready. Remaining limitations are recorded in `09_known_limits.md`, item 47.

---

# 3. Company lifecycle invariants (critical)

## 3.1 Removing owners does NOT delete company data

Deleting an owner membership row MUST NOT delete:

- company
- report
- disclosure_answer
- any other company-owned data

Even if no owner remains, the company and reports remain intact.

There is no cascade from `company_member` to `company`.

---

## 3.2 Company deletion is owner-only

Deleting a company (`DELETE` on `company`) is allowed only if:

- current user is `owner` for that company

Admins cannot delete a company.

Policy: `company_delete_owner_only`

---

# 4. Topic-level enforcement (authoritative)

Topic permissions are enforced via:

`company_member_topic_access(company_member_id, topic_id, can_view, can_edit)`

No UI-only filtering is trusted.
RLS must block unauthorized access even if UI is bypassed.

`topic_select_auth (USING true)` has been removed.
Topics are no longer globally readable by default.

Access to topics must derive from:

- company membership
- topic assignment (if `access_type = 'selected'`)

Important implication:

Even if a question exists in render RPC dataset by report scope,
the user must still be authorized to see its topic.

Question grouping metadata, composite-card logic, technical rows, repeatable row logic, and conditional rendering never override topic access.

---

# 5. Report access

A user can access a report only if:

- user is a `company_member` of `report.company_id`

`report_select_auth (USING true)` has been removed.

No cross-company leakage is possible via report table.

Report scope authority (`framework`, `mode`, `packs`, `taxonomy_version`)
does NOT override RLS. RLS applies first.

Important implication:

- `get_vsme_questions_for_report_v2`
- `get_vsme_ctas_for_report_v2`
- helper prefill RPCs
- repeatable helper RPCs

must all operate only within reports already visible to the authenticated user.

Legacy note:

`get_vsme_ctas_for_report` may still exist for backward compatibility, but new UI consumers must use `get_vsme_ctas_for_report_v2`.

---

# 6. Company access

A user can access a company only if:

- user is a `company_member` of that company

`company_select_auth (USING true)` has been removed.

Company table is no longer globally readable.

---

# 7. disclosure_answer access

Policies enforce:

## SELECT

Allowed if:

- user has access to the report’s company
AND
- user can view the question’s topic
OR
- user is owner/admin for the company

## INSERT / UPDATE

Allowed if:

- user is owner/admin
OR
- user is editor AND `can_edit = true` for that topic

## DELETE

Same rule as UPDATE.

Policies:

- `answer_select_topic_access`
- `answer_insert_topic_access`
- `answer_update_topic_access`
- `answer_delete_topic_access`

Additionally enforced by trigger:

`enforce_answer_framework_match()`

This prevents cross-framework writes (for example ESRS question written into a VSME report).

Important note for current UI patterns:

- grouped question rendering
- composite cards
- technical/member datapoints
- conditional child behavior
- repeatable entity flows
- derived datapoint synchronization

all still persist through `disclosure_answer` and therefore remain fully subject to the same topic/report/company access rules.

There is no special bypass for composite-card, repeatable, or cross-section behavior.

Additional clarification:

`value_jsonb.source` provenance metadata must never be used to grant or deny access.

For example:

- `source = 'company_profile'`
- `source = 'user'`
- `source = 'system'`

do not alter RLS.

RLS is based on report/company/topic access only.

---

# 8. disclosure_question protection (VSME integrity)

`disclosure_question` is treated as a shared catalog.

## SELECT

Authenticated-readable (global catalog).

## INSERT / UPDATE / DELETE

Must be restricted to:

- admin-level operations
- typically managed via migrations, not runtime UI

Additional integrity guard:

`enforce_vsme_question_type_match()` trigger

Ensures:

- referenced `vsme_datapoint_id` exists
- `answer_type` matches `vsme_datapoint.value_type`

This protects the VSME catalog from internal inconsistency.

Important clarification:

Because `disclosure_question` is catalog metadata, authenticated readability does not imply answer visibility.
Actual report access still depends on:

- report membership
- topic access
- answer/report RLS

---

# 9. Reference catalog tables (intentional stance)

Some tables contain framework metadata only (no company-owned data)
and are treated as catalogs.

## 9.1 Authenticated-readable catalogs

- `disclosure_question` (question catalog / framework metadata)
- `vsme_datapoint` (datapoint catalog)
- `vsme_question` (metadata catalog)

Rationale:

Catalog metadata is not company-owned data and is safe to reuse across tenants.

These tables must not expose sensitive tenant-specific data.

## 9.2 Pack catalogs (RLS enabled)

- `report_pack`
- `vsme_datapoint_pack`

RLS is enabled.

Current stance:

- SELECT allowed to authenticated users
- no client-side writes expected

If writes are ever needed:

- introduce explicit owner/admin-only policies
- update this document

## 9.3 Questionnaire UX metadata catalogs

- `question_group`
- `question_group_item`
- `question_interaction_rule`

These are shared metadata tables.

Current architectural stance:

- readable as shared questionnaire metadata
- not tenant-owned
- not a substitute for scope authority
- not a substitute for answer/report authorization

Even when these tables influence rendering or visibility,
they do not authorize data access.

### 9.3.1 Implemented access contract (S1.1)

S1.1 hardens `public.question_group`, `public.question_group_item` and `public.question_interaction_rule` as shared, platform-managed questionnaire metadata catalogs.

All three tables have RLS enabled without FORCE RLS.

Effective access:

| Database role | Access |
| --- | --- |
| PUBLIC | No table privileges |
| anon | No table privileges |
| authenticated | SELECT only |
| postgres | Existing administrative privileges preserved |
| service_role | Existing privileged access preserved |

Authenticated application users, including customer company owners and admins, have no direct INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER or MAINTAIN privileges on these tables.

Each table has one explicit permissive SELECT policy for the authenticated role with `USING (true)`:

- `question_group_select_authenticated`
- `question_group_item_select_authenticated`
- `question_interaction_rule_select_authenticated`

No application-role write policies are introduced.

Shared catalog readability is intentional and is independent of tenant membership. It does not grant access to report answers, reports or other tenant-owned data.

Catalog maintenance remains a trusted platform administration operation. No new application-level platform administrator role is introduced.

### 9.3.2 Architecture and dependency preservation

S1.1 preserves existing catalog content, table structures, constraints, foreign keys, triggers and database function definitions.

Authenticated catalog reads remain available to:

- questionnaire rendering and grouped question presentation
- conditional-child interaction metadata consumers
- `get_vsme_ctas_for_report_v2`
- `prefill_company_profile_into_open_reports`

No scope, activation, completion, answer-state, persistence or tenant authorization contract is changed.

Existing foreign-key cascade relationships are preserved.

### 9.3.3 Migration and deployment verification

Implementation commit:

`604591bdbefd9bbc5a5e15f73f2c00397f78e26f`

Versioned SQL files:

- `database/harden_questionnaire_metadata_access_discovery.sql`
- `database/harden_questionnaire_metadata_access.sql`
- `database/harden_questionnaire_metadata_access_dryrun.sql`

The standalone migration is transactional. The dry-run contains the same migration body and uses ROLLBACK instead of COMMIT.

The migration was successfully applied to the live Supabase project on 2027-01-01.

Recorded verification evidence:

- Pre-deployment discovery: BASELINE.
- Live database dry-run: PASSED; security and regression assertions held and the transaction was rolled back.
- Live migration: successfully executed.
- Post-deployment discovery: HARDENED.
- Anonymous catalog reads denied.
- Authenticated reads of the complete catalogs preserved.
- Catalog row counts preserved: 13 question groups, 74 group items and 7 interaction rules.
- Relevant database function definition hashes unchanged.
- Supabase Security Advisor: Errors reduced from 3 to 0; Warnings remained 40; Info remained 1.
- Manual application QA: 8 of 9 planned checks passed, with no observed regressions.
- New report creation UI test was deferred. Database prefill regression assertions passed during the live dry-run.

The recorded row counts are deployment evidence, not permanent catalog size constraints.

### 9.3.4 Residual risks and follow-up scope

The existing `disclosure_question` table has RLS enabled and an authenticated SELECT-only policy. Direct application-role DELETE operations are therefore blocked by RLS, despite broader table-level privileges observed during the audit.

Its foreign-key cascade relationships to the interaction metadata catalogs remain unchanged.

The following items remain outside the completed S1.1 migration scope:

- least-privilege review of other shared metadata catalogs, including `disclosure_question`
- review of broad default database privileges for future objects
- broader review of indirect access paths through privileged database functions
- deferred new report creation UI regression test

S1.1 does not establish that all indirect access paths or all platform security risks have been eliminated.

Zero Security Advisor errors after this migration does not imply that the platform is fully secured or production-ready.

## 9.4 Lookup catalogs

Lookup catalogs contain reusable reference datasets and are not tenant-owned data.

Current lookup tables:

- lookup_source
- lookup_version
- lookup_option
- lookup_option_translation

Current datasets include:

- Country
- NACE
- Waste Type
- Pollutant

Security stance:

- readable as shared reference metadata
- not company-owned
- not report-owned
- not a substitute for report authorization
- not a substitute for topic authorization

Important:

Visibility of lookup catalogs does not imply visibility of report answers.

Lookup catalogs provide selectable values only.

Actual answer access remains governed by:

- company membership
- topic permissions
- report authorization
- disclosure_answer RLS policies
---

# 10. RLS + RPC interaction rules

RPC functions must not bypass RLS unintentionally.

RPC functions must not assume visibility beyond RLS constraints.

If SECURITY DEFINER is used, explicit membership checks must be performed.

Allowed:

SECURITY DEFINER for helper boolean functions

Examples:

- `has_company_role()`
- `user_can_edit_topic()`

Disallowed:

SECURITY DEFINER functions returning unrestricted datasets
without access validation.

RPC must behave as if executed by the authenticated user.

Important rule for current architecture:

- render RPC (`get_vsme_questions_for_report_v2`)
- completion/progress RPC (`get_vsme_ctas_for_report_v2`)

may expose different datasets for the same report,
but both must remain bounded by the same tenant/topic access rules.

Different progress totals must never imply broader visibility.

CTA v2 hardening (CTA.1 / CTA.1a, database/harden_vsme_ctas_v2_access.sql):

- get_vsme_ctas_for_report_v2 is SECURITY INVOKER (formerly SECURITY DEFINER): caller RLS applies to every relation read
- auth.uid() and company membership are required; missing identity, nonexistent and unauthorized reports raise the same 42501; no privileged-role bypass
- completion inputs (questions, answers, activation, B4 / B8 synthetic items, continue / suggested) are restricted to the caller's authorized topics
- EXECUTE revoked from PUBLIC and anon; authenticated, service_role and postgres keep it
- CTA.2 (completion_answer_states) kept these properties and the ACL unchanged
- Phase 3B.1 (synthetic_completion_answer_states, database/expose_vsme_cta_v2_synthetic_completion_answer_states.sql) exposes the already authorized B8 Country synthetic completion state through an additive map; it preserves SECURITY INVOKER, the authorization predicates, owner, ACL and existing RLS behavior
The same principle applies to lookup helper RPCs.

Lookup search RPCs may expose shared lookup metadata,
but must never expose tenant-owned answer data,
report data, or company-specific information.

Legacy note:

`get_vsme_ctas_for_report` is retained only for backward compatibility and must not be extended for new access behavior.

---

# 10.1 Helper write RPCs

Helper write RPCs must follow the same access boundaries as direct answer writes.

Examples:

- prefill_company_profile_into_open_reports
- save_repeatable_site_answer
- recompute_b3_derived_values
- recalculate_b7_waste_totals
- recalculate_b7_relevant_material_totals
- any future repeatable answer save helper

Rules:

- must verify the authenticated user has access to the target company/report
- must not write across company boundaries
- must not bypass topic edit permissions where the helper writes `disclosure_answer`
- must respect report status rules, especially submitted reports
- must merge `value_jsonb` metadata rather than overwrite it
- must not use `source`, `na`, or `omitted_sensitive` as access-control substitutes

Important clarification:

Prefill ownership rules protect answer content from overwrite.
They do not grant write permission.

A user must still have the required company/report/topic access for the write path.

B5 repeatable write RPCs (repository-verified; deployment state is environment-specific):

set_b5_site_link(uuid, uuid, uuid):

- SECURITY INVOKER: RLS on report_repeatable_instance and disclosure_answer applies
- search_path set to '' with fully qualified relations
- owner postgres; EXECUTE for authenticated and service_role only; PUBLIC and anon explicitly revoked
- validates that the B5 instance and a linked Site belong to the requested report
- introduces no RLS policy change

upsert_b5_repeatable_row (eight-parameter form):

- SECURITY INVOKER, owner postgres, no function configuration
- the migration added report-scope validation of the B5 instance but preserved the existing ACL exactly, which still includes EXECUTE for PUBLIC and anon
- this is not a permission hardening; writes remain subject to RLS on the underlying tables

B7 write RPCs (repository-verified; deployment state is environment-specific):

- recalculate_b7_waste_totals, save_b7_waste_row_omitted: SECURITY INVOKER, search_path = public; explicit auth.uid(), company membership and Waste-topic edit authorization (owner / admin, or editor with can_view and can_edit); submitted reports refused; EXECUTE for authenticated / service_role / postgres, PUBLIC and anon revoked
- save_b7_waste_generated_table_na: SECURITY INVOKER, same EXECUTE set; no explicit membership check of its own (RLS applies; removal runs the authorized recompute)
- Waste row / quantity RPCs and all Relevant Materials RPCs: SECURITY INVOKER, search_path = public, EXECUTE granted to authenticated; no explicit membership, topic or report-status checks (RLS applies)

---

# 11. Function Security Hardening

All SECURITY DEFINER functions in `public` schema:

- explicitly set `search_path = public`
- do not rely on implicit schema resolution
- avoid dynamic SQL unless necessary

Current state:

All SECURITY DEFINER functions have `search_path=public`.

Any new SECURITY DEFINER function must follow the same pattern.

---

# 12. Trigger / integrity interaction with RLS

RLS controls WHO may read/write rows.

Triggers control WHETHER the row content is internally valid.

Current important triggers include:

- `enforce_answer_framework_match()`
- `enforce_vsme_question_type_match()`
- `set_updated_at()`

Important rule:

Triggers do not replace RLS.
RLS does not replace triggers.

Both layers are required:

- RLS for access control
- triggers for data integrity

This is especially important for:

- shared ESRS/VSME catalogs
- typed answer enforcement
- grouped/composite section flows
- repeatable entity flows
- derived / synchronized datapoints

---

# 13. Known deviations / TODOs (documented on purpose)

## 13.1 Attachments / comments currently use `company.user_id` gating

`question_attachment` and `question_comment` policies currently gate access via:

- report belongs to company where `company.user_id = auth.uid()`

This does NOT fully align with membership roles in `company_member`.

Impact:

- admins/editors may be blocked even if they should have access by role/topic permission

Future tightening plan:

- gate by `company_member` membership
- optionally align to topic permissions if needed

This change must not be made silently.

If implemented:

- update this document
- update the security test matrix

---

## 13.2 Shared metadata readability vs render behavior

Some shared metadata tables are intentionally readable,
including technical/questionnaire metadata.

This can be surprising because certain rows:

- may exist in render dataset
- may be hidden in UI
- may not count toward progress

This is expected.

Security stance:

Readability of shared metadata does not weaken tenant isolation,
because actual report answers and report-linked data remain RLS-protected.

---

## 13.3 Repeatable instance policies

report_repeatable_instance is part of the active repeatable-answer model.

Its access policy must align with the parent report/company access model.

Required security stance:

- SELECT must be limited to users who can access the parent report/company
- INSERT / UPDATE / DELETE must be limited to users who can edit the relevant report/topic flow
- no global readability
- no cross-company leakage

If exact policies are not yet documented from introspection,
confirm them before expanding repeatable functionality.

---

# 14. Non-negotiables

- No disabling RLS in production
- No service role usage in browser/client code
- All writes use authenticated Supabase client
- Policies reference `auth.uid()`
- No client-side authorization as primary enforcement
- No cross-tenant data leakage under any scenario
- No render/completion logic may widen access beyond report/topic membership
- Shared questionnaire metadata must never be treated as access authority
- Helper write RPCs must not become authorization bypasses
- Repeatable entity flows must inherit report/company/topic access constraints

---

# 15. Practical test checklist

For each role scenario verify:

- User sees only their companies
- User sees only reports of their companies
- User sees only topics they are allowed to see
- Viewer cannot modify answers
- Editor can modify only assigned topics
- Admin cannot delete company
- Owner can delete company
- Removing last owner does not delete data
- No cross-company data leakage
- RPC question list respects topic permissions
- Progress RPC reflects only visible / authorized in-scope questions
- CTA v2 progress reflects only authorized completion scope
- Composite / grouped UI does not expose unauthorized answer data via helper rows
- Repeatable UI does not expose unauthorized row/answer data
- Prefill helper does not write across companies
- Prefill helper does not overwrite user-owned values
- Repeatable save helper respects company/report/topic permissions
- Derived / synchronized datapoints still respect normal answer permissions

---

END OF DOCUMENT