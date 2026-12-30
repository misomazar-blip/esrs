/**
 * W2.1 -- static regression guard for the B7 Waste server-side confidentiality
 * and atomic row Omit SQL artifacts.
 *
 *   node --test lib/vsme/b7WasteAtomicOmitSql.test.ts
 *
 * Database behaviour is verified by database/atomic_b7_waste_omitted_dryrun.sql
 * (rollback-only, run against the database). These tests only pin the
 * artifacts: the verified baseline, the three approved function bodies, the
 * common lock, restricted security properties and grants, the guarded
 * single-transaction migration and the rollback-only dry-run.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';

const read = (file: string) => fs.readFileSync(new URL(`../../database/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');
/** SQL without -- comments (statement-level checks). */
const code = (sql: string) => sql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');
const functionBody = (sql: string, name: string) => {
  const match = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?\\nAS \\$\\$([\\s\\S]*?)\\$\\$;`).exec(sql);
  assert.ok(match, `${name} body not found`);
  return match[1];
};
const functionHeader = (sql: string, name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${name} header not found`);
  return sql.slice(start, sql.indexOf('\nAS $$', start));
};

const BASELINE: Record<string, { file: string; lf: string; crlf: string }> = {
  recalculate_b7_waste_totals: { file: 'add_b7_recalculate_waste_totals.sql', lf: 'c6633364a64566cea6cba111324d0e8e', crlf: '07dd90000a32d44cecc1f8388a24b52f' },
  save_b7_waste_generated_table_na: { file: 'save_b7_waste_generated_table_na.sql', lf: '0e90d2c708880a8f2ceb9de65fea84de', crlf: '7cc78279d7d0402cfc1fb60c333d84c3' },
  create_b7_waste_row: { file: 'add_b7_repeatable_waste_row_context.sql', lf: 'c8b6315d11e01e3a93c2c0d64ff447d6', crlf: 'e2370bbbeb88eb7aea9034b848ccb9c5' },
  delete_b7_waste_row: { file: 'add_b7_repeatable_waste_row_context.sql', lf: 'ff26c67f3a13d0fc8c274757d827243c', crlf: '9f1a778dd2196510a34d5faad0bd3747' },
  update_b7_waste_row_context: { file: 'add_b7_repeatable_waste_row_context.sql', lf: 'f2f413e798154b4b8fb99a8899c24cbe', crlf: '4965e46c1ded6119e57206fdfb88f14b' },
  save_b7_waste_diverted_answer: { file: 'add_b7_repeatable_waste_row_context.sql', lf: '74eff4579e57c46292684f9f25f02fb0', crlf: 'b5e4783083636fab51e8d669b1d384cf' },
  save_b7_waste_disposal_answer: { file: 'add_b7_repeatable_waste_row_context.sql', lf: 'd90229435b8849eabeac4a4b8f33fe4a', crlf: '5249c7687c81f6345ce108022b713854' },
};
const NEW_LF = {
  recalculate_b7_waste_totals: '6b79fa197ede2ce6155f9132b8ac8406',
  save_b7_waste_row_omitted: 'e3f1764fa76d02244597c7a4d66aacb5',
  save_b7_waste_generated_table_na: '5b318e7d584b62b1e839cb22c01938b5',
};
const APPROVED = Object.keys(NEW_LF);
const UNTOUCHED = ['create_b7_waste_row', 'delete_b7_waste_row', 'update_b7_waste_row_context', 'save_b7_waste_diverted_answer', 'save_b7_waste_disposal_answer'];
const LOCK = "PERFORM pg_advisory_xact_lock(720007, ('x' || substr(md5(p_report_id::text), 1, 8))::bit(32)::int);";
const LOCK_ADDITION = `  -- W2.1 common report-scoped B7 Waste transaction lock.\n  ${LOCK}\n\n`;

const migration = read('atomic_b7_waste_omitted.sql');
const dryrun = read('atomic_b7_waste_omitted_dryrun.sql');
const recompute = functionBody(migration, 'recalculate_b7_waste_totals');
const rowOmit = functionBody(migration, 'save_b7_waste_row_omitted');
const tableNa = functionBody(migration, 'save_b7_waste_generated_table_na');

test('verified baseline: the historical Waste SQL files are unchanged', () => {
  for (const [name, { file, lf, crlf }] of Object.entries(BASELINE)) {
    const body = functionBody(read(file), name);
    assert.equal(md5(body), lf, `${name} LF`);
    assert.equal(md5(body.replace(/\n/g, '\r\n')), crlf, `${name} CRLF`);
    assert.ok(migration.includes(`'${lf}', '${crlf}'`), `${name} baseline pinned by the preflight`);
  }
});

test('the three approved bodies match the hashes pinned in the postcondition and header', () => {
  assert.equal(md5(recompute), NEW_LF.recalculate_b7_waste_totals);
  assert.equal(md5(rowOmit), NEW_LF.save_b7_waste_row_omitted);
  assert.equal(md5(tableNa), NEW_LF.save_b7_waste_generated_table_na);
  const post = migration.slice(migration.indexOf('DO $postcondition$'));
  for (const hash of Object.values(NEW_LF)) assert.ok(post.includes(`'${hash}')`), hash);
  assert.ok(migration.includes(`A ${NEW_LF.recalculate_b7_waste_totals} / B ${NEW_LF.save_b7_waste_row_omitted} / C ${NEW_LF.save_b7_waste_generated_table_na}`));
});

test('table N/A RPC: only the common lock is added; signature unchanged', () => {
  const baseline = functionBody(read('save_b7_waste_generated_table_na.sql'), 'save_b7_waste_generated_table_na');
  assert.equal(tableNa.split(LOCK_ADDITION).length - 1, 1);
  assert.equal(tableNa.replace(LOCK_ADDITION, ''), baseline, 'removing the lock restores the deployed body byte for byte');
  assert.ok(tableNa.indexOf(LOCK) < tableNa.indexOf('FROM public.report r'), 'lock before the first state read');
  assert.equal((tableNa.match(/PERFORM public\.recalculate_b7_waste_totals\(p_report_id\);/g) ?? []).length, 1, 'N/A removal recomputes exactly once');
  assert.equal(
    functionHeader(migration, 'save_b7_waste_generated_table_na'),
    functionHeader(read('save_b7_waste_generated_table_na.sql'), 'save_b7_waste_generated_table_na'),
  );
});

test('common lock: one transaction-scoped Waste lock, before state reads and writes, in all three', () => {
  for (const body of [recompute, rowOmit, tableNa]) {
    assert.equal(body.split(LOCK).length - 1, 1, 'exactly one identical lock statement');
    assert.doesNotMatch(code(body), /pg_advisory_lock|pg_advisory_unlock|pg_try_advisory|LOCK TABLE/i);
  }
  for (const body of [recompute, rowOmit]) {
    const lock = body.indexOf(LOCK);
    assert.ok(lock < body.indexOf('FROM public.disclosure_question q'), 'lock before the catalogue read');
    assert.ok(lock < body.indexOf('public.disclosure_answer'), 'lock before any answer read / write');
    assert.ok(lock < body.indexOf('public.report_repeatable_instance'), 'lock before any row read');
  }
});

test('security: SECURITY INVOKER, fixed search_path, no bypass, no swallowed errors', () => {
  for (const name of APPROVED) {
    const header = functionHeader(migration, name);
    assert.match(header, /\nSECURITY INVOKER\nSET search_path = public$/);
    assert.doesNotMatch(header, /SECURITY DEFINER|STABLE|IMMUTABLE/);
  }
  assert.doesNotMatch(code(migration), /SECURITY DEFINER/);
  for (const body of [recompute, rowOmit]) {
    const statements = code(body);
    assert.doesNotMatch(statements, /\bEXCEPTION\s+WHEN\b/i, 'no exception handler: errors roll back the whole call');
    assert.doesNotMatch(statements, /service_role|current_user|session_user|set_config|SET\s+(LOCAL\s+)?ROLE|access_type/i);
    assert.match(statements, /v_uid UUID := auth\.uid\(\);/);
    assert.match(statements, /IF v_uid IS NULL THEN\s+RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';/);
    assert.match(statements, /cm\.role IN \('owner', 'admin'\)/);
    assert.match(statements, /AND cm\.role = 'editor'\s+AND cmta\.topic_id = t\.topic_id\s+AND cmta\.can_view IS TRUE\s+AND cmta\.can_edit IS TRUE/);
    assert.match(statements, /IF v_status = 'submitted' THEN/);
    assert.match(statements, /IF v_n <> 10 OR v_keys <> 10 OR v_shape_ok IS NOT TRUE THEN/);
  }
  assert.doesNotMatch(code(tableNa), /\bEXCEPTION\s+WHEN\b/i);
});

test('row RPC: validation before writes; both raw answers; one recompute after the writes', () => {
  const firstWrite = rowOmit.indexOf('INSERT INTO public.disclosure_answer');
  for (const guard of [
    "IF p_report_id IS NULL OR p_repeatable_instance_id IS NULL OR p_unit IS NULL OR p_set_omitted IS NULL THEN",
    "IF v_unit NOT IN ('kg', 't', 'm3') THEN",
    "rri.group_code = 'B7_WASTE_GENERATED_TABLE'",
    "q.config_jsonb -> 'answer_state_policy' -> 'allow_omit' = 'false'::jsonb",
    'IF v_derived_na = 6 THEN',
    'carries an invalid or conflicting N/A / Omitted state',
  ]) {
    const at = rowOmit.indexOf(guard);
    assert.ok(at >= 0 && at < firstWrite, `guard before the first write: ${guard}`);
  }
  assert.match(rowOmit, /IF v_unit = 'm3' THEN\s+v_branch_raw := ARRAY\[v_q_div_volume, v_q_disp_volume\];/);
  assert.match(rowOmit, /ELSE\s+v_branch_raw := ARRAY\[v_q_div_mass, v_q_disp_mass\];/);
  assert.match(rowOmit, /SELECT p_report_id, b\.question_id, p_repeatable_instance_id, '\{"omitted_sensitive": true\}'::jsonb\s+FROM unnest\(v_branch_raw\)/);
  assert.match(rowOmit, /\(coalesce\(public\.disclosure_answer\.value_jsonb, '\{\}'::jsonb\) - 'na'\) \|\| '\{"omitted_sensitive": true\}'::jsonb/);
  assert.match(rowOmit, /SET value_jsonb = da\.value_jsonb - 'omitted_sensitive'/);
  assert.equal((rowOmit.match(/INSERT INTO public\.disclosure_answer/g) ?? []).length, 1, 'only Omit inserts (unomit never creates answers)');
  assert.doesNotMatch(code(rowOmit), /(\bSET|,)\s*(value_numeric|unit)\s*=|DELETE FROM/i, 'never writes quantities or units, never deletes');
  const recomputes = rowOmit.match(/PERFORM public\.recalculate_b7_waste_totals\(p_report_id\);/g) ?? [];
  assert.equal(recomputes.length, 1);
  assert.ok(rowOmit.indexOf('PERFORM public.recalculate_b7_waste_totals') > rowOmit.lastIndexOf('UPDATE public.disclosure_answer'));
  assert.match(rowOmit, /PERFORM public\.recalculate_b7_waste_totals\(p_report_id\);\s+RETURN TRUE;\s+END;\n$/);
});

test('recompute: one statement for state, values and flags; Omitted rule and N/A preservation', () => {
  const statements = code(recompute);
  assert.equal((statements.match(/INSERT INTO public\.disclosure_answer/g) ?? []).length, 1, 'all six totals in one upsert');
  assert.equal((statements.match(/\bUPDATE public\./g) ?? []).length, 0);
  const statement = recompute.slice(recompute.indexOf('  WITH derived (question_id, key, mode, unit) AS ('), recompute.indexOf('  IF v_raw_invalid > 0 THEN'));
  for (const part of ['derived_state AS (', 'raw_flags AS (', 'raw_totals AS (', 'computed AS (', 'upserted AS (', 'INTO v_raw_invalid, v_derived_invalid, v_derived_na, v_persisted, v_result, v_written']) {
    assert.ok(statement.includes(part), part);
  }
  assert.match(recompute, /coalesce\(raw\.j ->> 'omitted_sensitive' = 'true', false\) AS is_omitted/, 'boolean true and legacy "true"');
  assert.match(recompute, /coalesce\(bool_or\(is_omitted AND value_numeric IS NULL\) FILTER \(WHERE mode = 'mass'\), false\) AS mass_unknown/);
  assert.match(recompute, /WHEN \(d\.mode = 'mass' AND t\.mass_unknown\) OR \(d\.mode = 'volume' AND t\.volume_unknown\) THEN NULL/);
  assert.match(recompute, /CASE WHEN d\.mode = 'mass' THEN t\.mass_omitted ELSE t\.volume_omitted END AS omitted/, 'no sibling propagation');
  assert.doesNotMatch(statements, /NOT is_omitted/, 'known Omitted values are aggregated');
  assert.match(recompute, /WHERE t\.invalid_count = 0\s+AND s\.invalid_count = 0\s+AND s\.na_count = 0/);
  assert.match(recompute, /IF v_derived_na = 6 THEN\s+RETURN v_persisted;/);
  assert.match(recompute, /IF v_derived_na > 0 THEN\s+RAISE EXCEPTION 'B7 Waste derived totals are partially N\/A/);
  // Unchanged non-Omitted mathematics.
  assert.match(recompute, /WHEN b7\.label_lc ~ 'non\[ -\]\?hazardous' THEN 'nonhaz'\s+WHEN b7\.label_lc ~ 'hazardous' THEN 'haz'\s+ELSE 'other'/);
  assert.match(recompute, /WHEN lower\(coalesce\(da\.unit, ''\)\) = 'kg' THEN da\.value_numeric \/ 1000\.0/);
  assert.match(recompute, /WHEN t\.has_haz_mass THEN t\.haz_mass\s+WHEN t\.has_nonhaz_mass THEN 0\s+ELSE NULL/);
  assert.match(recompute, /value_jsonb = \(coalesce\(public\.disclosure_answer\.value_jsonb, '\{\}'::jsonb\) - 'na' - 'omitted_sensitive'\)\s+\|\| EXCLUDED\.value_jsonb/);
});

test('migration: guarded single transaction; only the three approved functions; no data changes', () => {
  const statements = code(migration);
  assert.equal((statements.match(/^BEGIN;$/gm) ?? []).length, 1);
  assert.equal((statements.match(/^COMMIT;$/gm) ?? []).length, 1);
  assert.ok(statements.trimEnd().endsWith('COMMIT;'));
  assert.doesNotMatch(statements, /DROP\s+(FUNCTION|TABLE|INDEX|POLICY|TRIGGER)|ALTER\s+(TABLE|POLICY)|CREATE\s+(TABLE|INDEX|POLICY|TRIGGER)/i);
  const created = [...statements.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g)].map((m) => m[1]);
  assert.deepEqual(created.sort(), [...APPROVED].sort());
  assert.ok(migration.indexOf('$preflight$') < migration.indexOf('CREATE OR REPLACE FUNCTION'));
  assert.ok(migration.lastIndexOf('CREATE OR REPLACE FUNCTION') < migration.indexOf('DO $postcondition$'));
  // Outside function bodies and guard blocks: no answer DML and no recompute.
  const outside = statements.replace(/\$\$[\s\S]*?\$\$/g, '').replace(/\$(preflight|postcondition)\$[\s\S]*?\$\1\$/g, '');
  assert.doesNotMatch(outside, /\b(INSERT INTO|UPDATE|DELETE FROM)\b|\b(SELECT|PERFORM)\s+(public\.)?recalculate_b7_waste_totals/i);
  assert.match(migration, /already exists \(% overloads\)\. No changes made\./);
  assert.match(migration, /uq_disclosure_answer_repeatable/);
  assert.match(migration, /uq_disclosure_answer_flat/);
  for (const name of UNTOUCHED) assert.ok(migration.slice(migration.indexOf('DO $postcondition$')).includes(`('${name}', `), `${name} verified unchanged`);
});

test('privileges: recompute and row RPC restricted; table N/A and other RPCs untouched', () => {
  const grants = [...code(migration).matchAll(/^(GRANT|REVOKE)[^\n]*$/gm)].map((m) => m[0]);
  assert.deepEqual(grants, [
    'REVOKE EXECUTE ON FUNCTION public.recalculate_b7_waste_totals(UUID) FROM PUBLIC, anon;',
    'GRANT EXECUTE ON FUNCTION public.recalculate_b7_waste_totals(UUID) TO authenticated, service_role;',
    'REVOKE EXECUTE ON FUNCTION public.save_b7_waste_row_omitted(UUID, UUID, TEXT, BOOLEAN) FROM PUBLIC, anon;',
    'GRANT EXECUTE ON FUNCTION public.save_b7_waste_row_omitted(UUID, UUID, TEXT, BOOLEAN) TO authenticated, service_role;',
  ]);
  const post = migration.slice(migration.indexOf('DO $postcondition$'));
  assert.match(post, /pg_get_userbyid\(a\.grantee\) NOT IN \('postgres', 'authenticated', 'service_role'\)/);
  assert.match(post, /current_setting\('w21\.pre\.save_b7_waste_generated_table_na\.acl', true\)/);
  assert.equal((migration.match(/IF v_p\.prosecdef IS NOT FALSE/g) ?? []).length, 2, 'INVOKER required before and after');
});

test('dry-run: embeds the migration core verbatim, never commits, ends with ROLLBACK', () => {
  const core = migration.slice(migration.indexOf('\nBEGIN;\n') + '\nBEGIN;\n'.length, migration.lastIndexOf('\nCOMMIT;')).trim();
  assert.ok(dryrun.includes(core), 'migration core embedded verbatim');
  const statements = code(dryrun);
  assert.doesNotMatch(statements, /^\s*COMMIT\b/im);
  assert.doesNotMatch(statements, /^\s*END\s+(TRANSACTION|WORK)\b/im);
  assert.equal((statements.match(/^BEGIN;$/gm) ?? []).length, 1);
  assert.ok(statements.trimEnd().endsWith('ROLLBACK;'));
  assert.ok(dryrun.indexOf('$baseline$') < dryrun.indexOf(core), 'baseline captured before the replacement');
  assert.ok(dryrun.indexOf('$isolation$') < dryrun.indexOf(core));
  assert.match(dryrun, /IF current_user <> p_role OR auth\.uid\(\) IS DISTINCT FROM v_uid::uuid THEN/, 'identity asserted in every call');
  assert.equal((statements.match(/gen_random_uuid\(\)/g) ?? []).length >= 4, true, 'fresh fixture identities');
  // The only catalogue write is the transaction-local policy override, restored.
  assert.equal((statements.match(/UPDATE public\.disclosure_question/g) ?? []).length, 2);
  assert.match(dryrun, /UPDATE public\.disclosure_question SET config_jsonb = v_original/);
});

test('dry-run: regression matrix', () => {
  for (const scenario of ['empty', 'rows_without_answers', 'hazardous_only', 'non_hazardous_only', 'mixed_hazard', 'volume_only',
    'mixed_branches', 'kg_t', 'zero_and_null', 'raw_na_and_false_flags', 'metadata']) {
    assert.ok(dryrun.includes(`ELSIF p_state = '${scenario}'`) || dryrun.includes(`IF p_state = '${scenario}'`), scenario);
  }
  for (const guard of [
    '[equivalence %] baseline',
    'known Omitted value 100 + 50 -> 150 Omitted',
    'Omitted zero treated as known',
    '100 + NULL (Omitted) -> NULL Omitted',
    'sibling Volume independent',
    'legacy string "true" protects the Volume branch',
    'last Omitted input removed restores Mass',
    'derived metadata not preserved with the flag',
    'raw N/A + Omitted conflict',
    'metadata-only answer not as expected',
    '[unomit] created an answer',
    'repeated Omit changed the state',
    'repeated unomit changed the state',
    'state changed after a failed Omit',
    'row of another report',
    'row of another repeatable group',
    'invalid unit',
    'NULL target state',
    'submitted report (RPC)',
    'policy refuses Omit',
    '[N/A on] differs from the baseline',
    'recompute wrote under table N/A',
    'Omit under N/A',
    'expected exactly one recompute',
    'an Omitted state was restored',
    'partial N/A recompute',
    'a denied call changed report A',
    'another report changed',
    'Relevant Materials changed',
    'does not hold the Waste lock of its report',
    'still held after rollback',
  ]) {
    assert.ok(dryrun.includes(guard), guard);
  }
  for (const user of ['viewer', 'editor_view_only', 'editor_edit_only', 'editor_other_topic', 'editor_all_no_grant', 'outsider']) {
    assert.ok(dryrun.includes(`'${user}'`), user);
  }
  assert.match(dryrun, /pg_temp\.w21_call\('anon', 'owner'/, 'anon cannot execute');
  assert.match(dryrun, /pg_temp\.w21_recalc\(NULL, a\)/, 'missing identity');
});
