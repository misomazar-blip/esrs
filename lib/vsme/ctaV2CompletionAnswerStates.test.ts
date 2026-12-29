/**
 * CTA.2 -- static regression guard for the completion_answer_states SQL
 * artifacts of get_vsme_ctas_for_report_v2.
 *
 *   node --test lib/vsme/ctaV2CompletionAnswerStates.test.ts
 *
 * Database behaviour is verified by
 * database/expose_vsme_cta_v2_completion_answer_states_dryrun.sql
 * (rollback-only, run against the database). These tests pin the artifacts:
 * the CTA.1a basis, the minimal additive body change, unchanged security
 * properties and grants, and the dry-run transaction safety.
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

const CTA1A_LF = '5856337edd7858a92522fbc1be40d095';
const CTA1A_CRLF = '5e3d23e70284f4ab4957230ccce537e0';
const CTA2_LF = 'bbaf291eb5f085877a318e0d1cfa9ce2';

const cta1a = read('harden_vsme_ctas_v2_access.sql');
const migration = read('expose_vsme_cta_v2_completion_answer_states.sql');
const dryrun = read('expose_vsme_cta_v2_completion_answer_states_dryrun.sql');
const oldBody = functionBody(cta1a);
const body = functionBody(migration);

/** The exact CTA.2 additions; removing them must give back the CTA.1a body. */
const ADDITIONS: Array<[string, string]> = [
  ['  v_bound boolean;\n  v_duplicate_items boolean;\n', '  v_bound boolean;\n'],
  [`      -- CTA.2: the authoritative state of every REAL completion item of the
      -- section, keyed by disclosure_question.id. Synthetic B4 / B8 Country
      -- items carry no question_id and are counted above but not mapped.
      coalesce(
        jsonb_object_agg(question_id::text, answer_state)
          filter (where question_id is not null),
        '{}'::jsonb
      ) as completion_answer_states,

      -- CTA.2: a real question must never be a completion item twice
      -- (never silently deduplicated by the object aggregation).
      count(question_id) <> count(distinct question_id) as has_duplicate_question_items,

`, ''],
  [`          'last_updated_at', last_updated_at,
          'completion_answer_states', completion_answer_states
`, `          'last_updated_at', last_updated_at
`],
  [`    exists (select 1 from report_member),
    exists (select 1 from section_totals where has_duplicate_question_items)
  into v_result, v_bound, v_duplicate_items`, `    exists (select 1 from report_member)
  into v_result, v_bound`],
  [`

  -- CTA.2: fail loudly instead of returning an ambiguous state map.
  if v_duplicate_items then
    raise exception 'CTA completion dataset contains a duplicate question item' using errcode = 'XX000';
  end if;`, ''],
];

test('CTA.1a basis (deployed) is unchanged', () => {
  assert.equal(md5(oldBody), CTA1A_LF);
  assert.equal(md5(oldBody.replace(/\n/g, '\r\n')), CTA1A_CRLF);
});

test('the CTA.2 body is the CTA.1a body plus only the projection additions', () => {
  assert.equal(md5(body), CTA2_LF);
  let reverted = body;
  for (const [added, original] of ADDITIONS) {
    assert.equal(reverted.split(added).length - 1, 1, `addition present exactly once: ${added.slice(0, 60)}`);
    reverted = reverted.replace(added, original);
  }
  assert.equal(reverted, oldBody, 'removing the additions restores the deployed CTA.1a body byte for byte');
});

test('projection: from the existing answer_states, real question ids only, appended last', () => {
  const totals = body.slice(body.indexOf('section_totals as ('), body.indexOf('sections_json as ('));
  assert.match(totals, /jsonb_object_agg\(question_id::text, answer_state\)\s+filter \(where question_id is not null\)/);
  assert.match(totals, /from answer_states\s+group by section_code/);
  const sections = body.slice(body.indexOf('sections_json as ('), body.indexOf('continue_suggest as ('));
  assert.match(sections, /'last_updated_at', last_updated_at,\s+'completion_answer_states', completion_answer_states\s+\)/);
  // No additional answer reads or classification: still exactly the CTA.1a answer reads.
  assert.equal((code(body).match(/\bauthorized_answers\b/g) ?? []).length, (code(oldBody).match(/\bauthorized_answers\b/g) ?? []).length);
  assert.equal((code(body).match(/\bdisclosure_answer\b/g) ?? []).length, 1);
  assert.equal((body.match(/when coalesce\(ar\.has_omitted, false\) then 'omitted'/g) ?? []).length, 1);
});

test('migration: guarded single transaction; CTA.1a precondition; new body postcondition', () => {
  const statements = code(migration);
  assert.equal((statements.match(/^BEGIN;$/gm) ?? []).length, 1);
  assert.equal((statements.match(/^COMMIT;$/gm) ?? []).length, 1);
  assert.ok(statements.trimEnd().endsWith('COMMIT;'));
  assert.ok(migration.indexOf('$preflight$') < migration.indexOf('CREATE OR REPLACE FUNCTION'));
  assert.ok(migration.indexOf('CREATE OR REPLACE FUNCTION') < migration.indexOf('$postcondition$'));
  assert.match(migration, new RegExp(`IS DISTINCT FROM '${CTA1A_LF}'`));
  assert.match(migration, new RegExp(`NOT IN \\('${CTA1A_LF}', '${CTA1A_CRLF}'\\)`));
  assert.match(migration, new RegExp(`IS DISTINCT FROM '${CTA2_LF}'`));
  assert.doesNotMatch(statements, /DROP FUNCTION/i);
});

test('migration: security properties and grants unchanged (no GRANT / REVOKE), verified both sides', () => {
  const header = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION'), migration.indexOf('AS $function$'));
  assert.match(header, /public\.get_vsme_ctas_for_report_v2\(p_report_id uuid\)/);
  assert.match(header, /RETURNS TABLE\(continue_section_code text, suggested_section_code text, sections jsonb\)/);
  assert.match(header, /SECURITY INVOKER/);
  assert.doesNotMatch(header, /SECURITY DEFINER|STABLE|IMMUTABLE/);
  assert.match(header, /SET search_path TO 'public'/);
  const statements = code(migration);
  assert.doesNotMatch(statements, /^\s*(GRANT|REVOKE)\b/im);
  assert.equal((migration.match(/IF v_p\.prosecdef IS NOT FALSE/g) ?? []).length, 2, 'INVOKER required before and after');
  assert.equal((migration.match(/has_function_privilege\('anon', v_fn, 'EXECUTE'\)/g) ?? []).length, 4, 'effective EXECUTE checked before and after');
  assert.match(migration, /proacl::text, ''\) IS DISTINCT FROM current_setting\('cta2\.preflight_acl', true\)/);
  assert.doesNotMatch(migration, /restore SECURITY DEFINER(?! or broaden)/);
});

test('dry-run: embeds the migration verbatim, never commits, ends with ROLLBACK', () => {
  const core = migration.slice(migration.indexOf('\nBEGIN;\n') + '\nBEGIN;\n'.length, migration.lastIndexOf('\nCOMMIT;')).trim();
  assert.ok(dryrun.includes(core), 'migration core embedded verbatim');
  const statements = code(dryrun);
  assert.doesNotMatch(statements, /^\s*COMMIT\b/im);
  assert.doesNotMatch(statements, /^\s*END\s+(TRANSACTION|WORK)\b/im);
  assert.equal((statements.match(/^BEGIN;$/gm) ?? []).length, 1);
  assert.ok(statements.trimEnd().endsWith('ROLLBACK;'));
  assert.ok(dryrun.indexOf("cta2.out.pre_owner_base") < dryrun.indexOf(core), 'CTA.1a output captured before replacement');
});

test('dry-run: fail-closed comparison and the regression matrix', () => {
  assert.match(dryrun, /CREATE FUNCTION pg_temp\.cta2_ok\(p_key text, p_with_states boolean\)/);
  assert.match(dryrun, /pg_temp\.cta2_strip\(post\) IS DISTINCT FROM pre/);
  for (const scenario of ['base', 'mass_only', 'volume_only', 'mixed', 'activation_on', 'activation_off', 'core_plus', 'comprehensive', 'soc_changed']) {
    assert.ok(dryrun.includes(`SELECT pg_temp.cta2_state('${scenario}');`), scenario);
  }
  for (const user of ['owner', 'admin', 'editor_env', 'viewer_soc']) {
    assert.ok(dryrun.includes(`cta2.out.post_${user}_base`), user);
  }
  for (const guard of [
    'map does not reconcile with its counters',
    'B4 synthetic reconciliation failed',
    'B8 synthetic reconciliation failed',
    'unauthorized question % (topic %) in the map',
    'excluded / technical datapoint % in the map',
    'probe states wrong',
    'inactive children must be absent from the map',
    'mass total in, inactive volume total absent',
    'editor projection changed with a forbidden-topic (B8) answer',
    "expected 42501 permission denied",
    'anon must remain unable to execute',
  ]) {
    assert.ok(dryrun.includes(guard), guard);
  }
  // Identity simulation asserted in every call.
  const calls = (dryrun.match(/^SET LOCAL ROLE (authenticated|anon);$/gm) ?? []).length;
  assert.equal((dryrun.match(/IF current_user <> '(authenticated|anon)' THEN/g) ?? []).length, calls - 2, 'every call except the two perf loops asserts current_user explicitly');
  // Performance is reported, never asserted.
  assert.match(dryrun, /payload_bytes_before[\s\S]*avg_ms_after/);
});
