/**
 * CTA.1 -- static regression guard for the get_vsme_ctas_for_report_v2 access
 * hardening SQL artifacts.
 *
 *   node --test lib/vsme/ctaV2AccessHardening.test.ts
 *
 * Database behaviour is verified by database/harden_vsme_ctas_v2_access_dryrun.sql
 * (rollback-only, run against the database). These tests pin the artifacts
 * themselves: the verified baseline, the hardened body, privileges, and the
 * dry-run / discovery transaction safety.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';

const read = (file: string) => fs.readFileSync(new URL(`../../database/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');
const functionBody = (sql: string) => {
  const match = /AS \$function\$([\s\S]*?)\$function\$/.exec(sql);
  assert.ok(match, 'function body not found');
  return match[1];
};
/** SQL without -- comments (statement-level checks). */
const code = (sql: string) => sql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');

const migration = read('harden_vsme_ctas_v2_access.sql');
const dryrun = read('harden_vsme_ctas_v2_access_dryrun.sql');
const discovery = read('harden_vsme_ctas_v2_access_discovery.sql');
const baseline = read('enable_b3_total_ghg_intensity_completion.sql');
const body = functionBody(migration);

test('the verified baseline (historical migration) is unchanged', () => {
  const baselineBody = functionBody(baseline);
  assert.equal(md5(baselineBody), 'cc9627b92223ec4151e09921aab5c03d');
  assert.equal(md5(baselineBody.replace(/\n/g, '\r\n')), '78b026738a502ffff5cfb1833021feb3', 'deployed raw (CRLF) form');
});

test('migration: one guarded transaction; exact baseline precondition; new body postcondition', () => {
  const statements = code(migration);
  assert.equal((statements.match(/^BEGIN;$/gm) ?? []).length, 1);
  assert.equal((statements.match(/^COMMIT;$/gm) ?? []).length, 1);
  assert.ok(statements.trimEnd().endsWith('COMMIT;'));
  assert.ok(migration.indexOf('$preflight$') < migration.indexOf('CREATE OR REPLACE FUNCTION'));
  assert.ok(migration.indexOf('CREATE OR REPLACE FUNCTION') < migration.indexOf('$postcondition$'));
  assert.match(migration, /IS DISTINCT FROM 'cc9627b92223ec4151e09921aab5c03d'/);
  assert.match(migration, /NOT IN \('78b026738a502ffff5cfb1833021feb3', 'cc9627b92223ec4151e09921aab5c03d'\)/);
  assert.equal(md5(body), '5856337edd7858a92522fbc1be40d095');
  assert.match(migration, /IS DISTINCT FROM '5856337edd7858a92522fbc1be40d095'/);
  assert.doesNotMatch(statements, /DROP FUNCTION/i);
});

test('migration: SECURITY INVOKER with unchanged signature, return shape and search_path', () => {
  const header = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION'), migration.indexOf('AS $function$'));
  assert.match(header, /public\.get_vsme_ctas_for_report_v2\(p_report_id uuid\)/);
  assert.match(header, /RETURNS TABLE\(continue_section_code text, suggested_section_code text, sections jsonb\)/);
  assert.match(header, /LANGUAGE plpgsql/);
  assert.match(header, /SECURITY INVOKER/);
  assert.doesNotMatch(header, /SECURITY DEFINER|STABLE|IMMUTABLE/);
  assert.match(header, /SET search_path TO 'public'/);
});

test('body: report authorization precedes the completion CTE; one generic 42501 everywhere', () => {
  const auth = body.indexOf("v_uid uuid := auth.uid();");
  const cte = body.indexOf('with report_cfg as (');
  assert.ok(auth > 0 && auth < cte);
  const denials = body.match(/raise exception 'permission denied' using errcode = '42501';/g) ?? [];
  assert.equal(denials.length, 3, 'missing identity, non-member / nonexistent report, unbound report: same message');
  assert.equal((body.match(/raise exception/g) ?? []).length, 3, 'no other (distinguishing) error');
  assert.match(body.slice(auth, cte), /from report r\s+where r\.id = p_report_id\s+and exists \(\s+select 1\s+from company_member cm\s+where cm\.company_id = r\.company_id\s+and cm\.user_id = v_uid/);
});

test('body: report_cfg and report_member are bound to the same report / company inside the completion statement', () => {
  const reportCfg = body.slice(body.indexOf('with report_cfg as ('), body.indexOf('report_member as ('));
  assert.match(reportCfg, /r\.company_id,/);
  assert.match(reportCfg, /from report r\s+where r\.id = p_report_id[\s\S]*?and r\.company_id = v_company_id\s+\),/);
  const finalSelect = body.slice(body.lastIndexOf('json_build_object('));
  assert.match(finalSelect, /exists \(select 1 from report_member\)\s+into v_result, v_bound/);
  assert.match(finalSelect, /if v_bound is not true then\s+raise exception 'permission denied' using errcode = '42501';\s+end if;\s+return query/);
});

test('body: authorization projection mirrors the live answer policy (no access_type shortcut)', () => {
  const projection = body.slice(body.indexOf('report_member as ('), body.indexOf('END CTA.1 AUTHORIZATION PROJECTION'));
  assert.match(projection, /from report_cfg rc\s+join company_member cm\s+on cm\.company_id = rc\.company_id\s+and cm\.user_id = v_uid/);
  assert.doesNotMatch(code(projection), /cm\.company_id = v_company_id/, 'membership is never taken from the preliminary company alone');
  assert.match(projection, /m\.role in \('owner', 'admin'\)/);
  assert.match(projection, /cmta\.company_member_id = m\.id\s+and cmta\.topic_id = q\.topic_id\s+and cmta\.can_view is true/);
  assert.doesNotMatch(code(projection), /access_type/);
  assert.doesNotMatch(code(body), /user_can_view_topic/);
  assert.match(projection, /authorized_answers as not materialized \(\s+select da\.\*\s+from disclosure_answer da\s+where da\.report_id = p_report_id\s+and da\.question_id in \(/);
});

test('body: every answer read uses authorized_answers; ordinary items are authorized questions only', () => {
  const reads = code(body).match(/\bdisclosure_answer\b/g) ?? [];
  assert.equal(reads.length, 1, 'only the projection itself reads disclosure_answer');
  assert.equal((code(body).match(/\bauthorized_answers\b/g) ?? []).length, 10, 'projection + 9 completion reads');
  const inScope = body.slice(body.indexOf('in_scope_questions as ('), body.indexOf('answer_rollup as ('));
  assert.match(inScope, /and q\.id in \(\s+select aq\.question_id\s+from authorized_questions aq\s+\)/);
});

test('body: synthetic B4 and B8 items are gated on all driver questions being authorized', () => {
  assert.match(body, /b4_table_empty_projection as \([\s\S]*?where \(select is_authorized from b4_projection_authorized\)/);
  assert.match(body, /b8_country_projection as \([\s\S]*?where \(select is_authorized from b8_projection_authorized\)\s+\),/);
  const b8 = body.slice(body.indexOf('b8_country_driver_questions as ('), body.indexOf('b8_projection_authorized as ('));
  for (const dp of ['CountryOfEmploymentContractAxis', 'NumberOfEmployeesForCountryOfEmploymentContract', 'NumberOfEmployeesForCountryOfEmploymentContractTable']) {
    assert.ok(b8.includes(`'${dp}'`), dp);
  }
});

test('migration: EXECUTE revoked from PUBLIC and anon; authenticated / service_role kept; effective privileges verified', () => {
  const statements = code(migration);
  assert.match(statements, /REVOKE EXECUTE ON FUNCTION public\.get_vsme_ctas_for_report_v2\(uuid\) FROM PUBLIC;/);
  assert.match(statements, /REVOKE EXECUTE ON FUNCTION public\.get_vsme_ctas_for_report_v2\(uuid\) FROM anon;/);
  assert.match(statements, /GRANT EXECUTE ON FUNCTION public\.get_vsme_ctas_for_report_v2\(uuid\) TO authenticated, service_role;/);
  assert.doesNotMatch(statements, /GRANT[^;]*\b(anon|PUBLIC)\b/);
  assert.match(migration, /has_function_privilege\('anon', v_fn, 'EXECUTE'\)/);
  assert.match(migration, /a\.grantee = 0 AND a\.privilege_type = 'EXECUTE'/);
});

test('dry-run: embeds the migration verbatim, never commits, ends with ROLLBACK', () => {
  const core = migration.slice(migration.indexOf('\nBEGIN;\n') + '\nBEGIN;\n'.length, migration.lastIndexOf('\nCOMMIT;')).trim();
  assert.ok(dryrun.includes(core), 'migration core embedded verbatim');
  const statements = code(dryrun);
  assert.doesNotMatch(statements, /^\s*COMMIT\b/im);
  assert.doesNotMatch(statements, /^\s*END\s+(TRANSACTION|WORK)\b/im);
  assert.ok(statements.trimEnd().endsWith('ROLLBACK;'));
  assert.equal((statements.match(/^BEGIN;$/gm) ?? []).length, 1);
  // The original function is captured before the migration in the same transaction.
  assert.ok(dryrun.indexOf("cta1.out.pre_owner_base") < dryrun.indexOf(core));
  // Identity simulation is asserted in every call.
  const calls = (dryrun.match(/^SET LOCAL ROLE (authenticated|anon|service_role);$/gm) ?? []).length;
  assert.ok(calls >= 30);
  assert.equal((dryrun.match(/IF current_user <> '(authenticated|anon)' THEN/g) ?? []).length, calls - 1, 'every call except the explicit service_role probe asserts current_user');
});

test('migration: recovery guidance never reopens the vulnerability', () => {
  assert.doesNotMatch(migration, /^-- REVERT/m);
  assert.match(migration, /do NOT restore SECURITY DEFINER\n-- or re-grant EXECUTE to PUBLIC \/ anon/);
  const withoutWarning = migration.replace(/do NOT restore SECURITY DEFINER\n-- or re-grant EXECUTE to PUBLIC \/ anon/, '');
  assert.doesNotMatch(withoutWarning, /re-grant EXECUTE to PUBLIC/i);
});

test('dry-run: every expected success is validated fail-closed; new scenarios present', () => {
  assert.match(dryrun, /CREATE FUNCTION pg_temp\.cta1_ok\(p_key text\) RETURNS jsonb/);
  assert.match(dryrun, /v \? 'sqlstate'/);
  assert.match(dryrun, /jsonb_typeof\(v->'sections'\) <> 'array'/);
  for (const who of ['owner', 'admin', 'editor', 'viewer']) {
    assert.ok(dryrun.includes(`pg_temp.cta1_ok('post_${who}_' || st)`), who);
  }
  assert.ok(dryrun.includes("IS DISTINCT FROM pg_temp.cta1_ok('pre_owner_' || st)"), 'pre-change results validated too');
  assert.ok(dryrun.includes("x := pg_temp.cta1_ok('all_member');"));
  assert.ok(!dryrun.includes("out_->'sections' <> '[]'"), 'the NULL-tolerant all_member check is gone');
  for (const scenario of ['core_plus', 'comprehensive', 'activation_on', 'activation_off', 'waste_mass_derived', 'soc_changed', 'mass_only', 'volume_only', 'mixed', 'zero', 'na', 'omitted']) {
    assert.ok(dryrun.includes(`SELECT pg_temp.cta1_state('${scenario}');`), scenario);
  }
  for (const guard of [
    'editor CTA changed with a forbidden-topic (B8) answer',
    'editor CTA depends on forbidden-topic activation parents',
    'viewer CTA changed with forbidden-topic (B4/B7) answers',
    'activation: activating the parents did not add completion items',
    'waste_mass_derived: B7 branch behaviour not exercised',
    'did not change scope as expected',
  ]) {
    assert.ok(dryrun.includes(guard), guard);
  }
});

test('discovery: read-only transaction without writes', () => {
  const statements = code(discovery);
  assert.match(statements, /^BEGIN READ ONLY;$/m);
  assert.ok(statements.trimEnd().endsWith('ROLLBACK;'));
  assert.doesNotMatch(statements, /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE)\b/i);
});
