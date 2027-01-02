/**
 * B8 Phase 3B.1 -- regression guard for the synthetic_completion_answer_states
 * SQL artifacts of get_vsme_ctas_for_report_v2.
 *
 *   node --test lib/vsme/ctaV2SyntheticCompletionAnswerStates.test.ts
 *
 * Database behaviour is verified by
 * database/expose_vsme_cta_v2_synthetic_completion_answer_states_dryrun.sql
 * (rollback-only). These tests pin the artifacts: the deployed CTA.2 basis
 * (unchanged historical files), the minimal additive body change (only the
 * existing Country row gets the 'b8_country' key), unchanged security
 * properties / ACL / comment, the migration guards, the dry-run matrix and
 * transaction safety -- and that the existing client projection ignores the
 * new property.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import * as nodeModule from 'node:module';

type ResolveResult = { url: string; format?: string | null; shortCircuit?: boolean };
type ResolveNext = (specifier: string, context?: unknown) => ResolveResult;
const { registerHooks } = nodeModule as unknown as {
  registerHooks: (hooks: { resolve: (specifier: string, context: unknown, next: ResolveNext) => ResolveResult }) => void;
};
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});
// @ts-expect-error -- Node's native TypeScript runner needs the explicit .ts extension.
const projectionMod: typeof import('./ctaCompletionProjection') = await import('./ctaCompletionProjection.ts');

const read = (file: string) => fs.readFileSync(new URL(`../../database/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const md5 = (text: string) => crypto.createHash('md5').update(text).digest('hex');
const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
const functionBody = (sql: string) => {
  const match = /AS \$function\$([\s\S]*?)\$function\$/.exec(sql);
  assert.ok(match, 'function body not found');
  return match[1];
};
/** SQL without -- comments (statement-level checks). */
const code = (sql: string) => sql.split('\n').map((line) => line.replace(/--.*$/, '')).join('\n');

const CTA2_LF = 'bbaf291eb5f085877a318e0d1cfa9ce2';
const CTA2_CRLF = '1b64fee2e41bef8d4b50ca5492440b96';
const NEW_LF = 'cf0b91ebe0f380c7e1d2ea496d30abc9';
const NEW_CRLF = 'a2df738be576390c3be5a88de9005f76';
const ACL = '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}';
const COMMENT_MD5 = '5bbe1b643be383e86df6b844714ee953';

const cta2Migration = read('expose_vsme_cta_v2_completion_answer_states.sql');
const migration = read('expose_vsme_cta_v2_synthetic_completion_answer_states.sql');
const dryrun = read('expose_vsme_cta_v2_synthetic_completion_answer_states_dryrun.sql');
const oldBody = functionBody(cta2Migration);
const body = functionBody(migration);

/** The exact 3B.1 additions; reverting them must give back the CTA.2 body. */
const ADDITIONS: Array<[string, string]> = [
  [`      end as answer_state,
      -- Phase 3B.1: exposed synthetic item key; NULL for every real item.
      null::text as synthetic_key
    from in_scope_questions q`, `      end as answer_state
    from in_scope_questions q`],
  [`      answer_state,
      -- Phase 3B.1: the B4 synthetic item is counted but not exposed.
      null::text
    from b4_table_empty_projection`, `      answer_state
    from b4_table_empty_projection`],
  [`      b8_country_projection.answer_state,
      -- Phase 3B.1: the existing (at most one, authorized-only) Country row.
      'b8_country'::text
    from b8_country_projection`, `      b8_country_projection.answer_state
    from b8_country_projection`],
  [`
      -- Phase 3B.1: the authoritative state of each exposed SYNTHETIC item of
      -- the section (only 'b8_country'), in a separate map so no key can
      -- collide with a question id; '{}' when the section has none. The
      -- Country row is structurally single (b8_country_projection has no
      -- FROM-driven multiplicity), so no new failure condition is added.
      coalesce(
        jsonb_object_agg(synthetic_key, answer_state)
          filter (where synthetic_key is not null),
        '{}'::jsonb
      ) as synthetic_completion_answer_states,
`, ''],
  [`          'completion_answer_states', completion_answer_states,
          'synthetic_completion_answer_states', synthetic_completion_answer_states
`, `          'completion_answer_states', completion_answer_states
`],
];

test('historical CTA artifacts are unchanged (the deployed CTA.2 basis)', () => {
  assert.equal(md5(oldBody), CTA2_LF);
  assert.equal(md5(oldBody.replace(/\n/g, '\r\n')), CTA2_CRLF);
  assert.equal(sha256(cta2Migration), '0e38f39c14d258a7ba412187d8ed0db3a2e3b35ab9d41e1c673ec2d19f1eef7f');
  assert.equal(sha256(read('expose_vsme_cta_v2_completion_answer_states_dryrun.sql')), 'ae86212278d0e8e7fd2eb78974cf07998cda27b7f9c20b3f54fe9ab3ebc5912f');
  assert.equal(sha256(read('harden_vsme_ctas_v2_access.sql')), 'c77d6d823a79d678cdd92d0f8173a12ff9c22029127430e276b7a276f251e5d2');
  assert.equal(sha256(read('enable_b3_total_ghg_intensity_completion.sql')), '256f835938c438ab3cc8c547680ed1ee518a583467d42a7770fb8328462dd6a0');
});

test('the new body is the CTA.2 body plus only the synthetic projection additions', () => {
  assert.equal(md5(body), NEW_LF);
  assert.equal(md5(body.replace(/\n/g, '\r\n')), NEW_CRLF);
  let reverted = body;
  for (const [added, original] of ADDITIONS) {
    assert.equal(reverted.split(added).length - 1, 1, added.slice(0, 60));
    reverted = reverted.replace(added, original);
  }
  assert.equal(reverted, oldBody);
});

test('projection: only the existing Country row is keyed, in a separate map appended last', () => {
  assert.equal(code(body).split("'b8_country'").length - 1, 1);
  assert.equal(code(body).split('synthetic_key').length - 1, 3);
  assert.match(body, /jsonb_object_agg\(synthetic_key, answer_state\)\n\s*filter \(where synthetic_key is not null\),\n\s*'\{\}'::jsonb\n\s*\) as synthetic_completion_answer_states,/);
  // The Country state itself, its authorization and precedence are untouched (N/A before Omitted).
  const country = body.slice(body.indexOf('  b8_country_projection as ('), body.indexOf('-- END B8 COUNTRY CTA PROJECTION CTEs'));
  assert.equal(country, oldBody.slice(oldBody.indexOf('  b8_country_projection as ('), oldBody.indexOf('-- END B8 COUNTRY CTA PROJECTION CTEs')));
  assert.ok(country.indexOf("then 'na'") < country.indexOf("then 'omitted'"));
  assert.match(country, /where \(select is_authorized from b8_projection_authorized\)/);
  // No new failure condition for synthetic keys; the existing duplicate guard is unchanged.
  assert.doesNotMatch(code(body), /synthetic[^\n]*raise|raise[^\n]*synthetic/i);
  assert.equal(code(body).split('raise exception').length, code(oldBody).split('raise exception').length);
  // The new property is the last one of each section object.
  assert.match(body, /'completion_answer_states', completion_answer_states,\n\s*'synthetic_completion_answer_states', synthetic_completion_answer_states\n\s*\)\n\s*order by section_code/);
});

test('migration: guarded single transaction; CTA.2 precondition; new body postcondition', () => {
  const sql = code(migration);
  assert.equal((sql.match(/^BEGIN;$/gm) ?? []).length, 1);
  assert.equal((sql.match(/^COMMIT;$/gm) ?? []).length, 1);
  assert.ok(sql.indexOf('BEGIN;') < sql.indexOf('DO $preflight$'));
  assert.ok(sql.indexOf('$postcondition$;') < sql.indexOf('COMMIT;'));
  assert.match(migration, new RegExp(`IS DISTINCT FROM '${CTA2_LF}'\\n\\s*OR md5\\(v_p\\.prosrc\\) NOT IN \\('${CTA2_CRLF}', '${CTA2_LF}'\\)`));
  assert.match(migration, new RegExp(`IS DISTINCT FROM '${NEW_LF}' THEN`));
  assert.match(migration, /expected exactly one public\.get_vsme_ctas_for_report_v2\(uuid\)/);
  assert.match(migration, /function identity \(oid\) changed/);
});

test('migration: security properties, ACL and comment verified and preserved; no privilege statements', () => {
  const sql = code(migration);
  assert.doesNotMatch(sql, /\b(GRANT|REVOKE|DROP|ALTER|SECURITY DEFINER)\b/i);
  assert.doesNotMatch(sql, /COMMENT ON/i);
  assert.match(migration, /SECURITY INVOKER\n SET search_path TO 'public'/);
  assert.equal(migration.split('IF v_p.prosecdef IS NOT FALSE').length - 1, 2);
  assert.equal(migration.split("has_function_privilege('anon', v_fn, 'EXECUTE')").length - 1, 4);
  assert.ok(migration.includes(`IS DISTINCT FROM '${ACL}'`));
  assert.ok(migration.includes(`IS DISTINCT FROM '${COMMENT_MD5}'`));
  assert.match(migration, /current_setting\('cta3b\.preflight_acl', true\)/);
  assert.match(migration, /current_setting\('cta3b\.preflight_comment_md5', true\)/);
});

test('migration: B8 Country catalogue preconditions (one topic, technical axis / table, fact member)', () => {
  assert.match(migration, /IF v_n <> 3 OR v_n_dp <> 3 OR v_n_topic <> 1 THEN/);
  assert.ok(migration.includes("'CountryOfEmploymentContractAxis=xbrl_technical,NumberOfEmployeesForCountryOfEmploymentContract=fact,NumberOfEmployeesForCountryOfEmploymentContractTable=xbrl_technical'"));
});

test('dry-run: embeds the migration verbatim, never commits, ends with ROLLBACK', () => {
  const core = migration.slice(migration.indexOf('BEGIN;\n') + 'BEGIN;\n'.length, migration.lastIndexOf('COMMIT;')).trim();
  assert.ok(dryrun.includes(core));
  assert.equal(dryrun.split(core).length - 1, 1);
  assert.doesNotMatch(code(dryrun), /^\s*COMMIT\s*;/m);
  assert.equal((code(dryrun).match(/^ROLLBACK;$/gm) ?? []).length, 1);
  assert.ok(dryrun.indexOf("SELECT pg_temp.cta3b_capture('pre');") < dryrun.indexOf(core));
  assert.ok(dryrun.indexOf(core) < dryrun.indexOf("SELECT pg_temp.cta3b_capture('post');"));
});

test('dry-run: the regression matrix (states, users, denials, B4, no extra item, exact comparison)', () => {
  for (const scenario of ['empty', 'country_only', 'employees_only', 'complete_zero', 'complete_fraction', 'na', 'omitted', 'both']) {
    assert.ok(dryrun.includes(`'${scenario}'`), scenario);
  }
  assert.match(dryrun, /WHEN 'both' THEN 'na' END;/);
  assert.match(dryrun, /CASE p_state WHEN 'complete_zero' THEN 0 WHEN 'employees_only' THEN 5 ELSE 12\.5 END/);
  assert.match(dryrun, /current_setting\('cta3b\.q_b1_total'\)::uuid, NULL, 100/);
  for (const user of ['owner', 'admin', 'editor_soc', 'restricted']) assert.ok(dryrun.includes(`'${user}'`), user);
  for (const denial of ['outsider_on_report', 'owner_on_other_report', 'non_member', 'nonexistent_report', 'no_identity', 'anon']) {
    assert.ok(dryrun.includes(`'${denial}'`), denial);
  }
  assert.match(dryrun, /IF pg_temp\.cta3b_strip\(post\) IS DISTINCT FROM pre THEN/);
  assert.match(dryrun, /s - 'synthetic_completion_answer_states'/);
  assert.match(dryrun, /section % exposes synthetic states %/);
  assert.match(dryrun, /B8 total % is not real items \+ 1 synthetic item/);
  assert.match(dryrun, /synthetic key exposed/);
  assert.match(dryrun, /B8 projection varies with Country data/);
  assert.match(dryrun, /current_user and auth\.uid\(\) asserted/);
  assert.match(dryrun, /IF auth\.uid\(\) IS DISTINCT FROM v_uid::uuid THEN|ELSIF auth\.uid\(\) IS DISTINCT FROM v_uid::uuid THEN/);
});

test('existing client projection ignores the additive property (compatibility)', () => {
  const { ctaCompletionSectionsFrom, normalizeCtaCompletionAnswerStates } = projectionMod;
  const questionId = '11111111-1111-4111-8111-111111111111';
  const section = {
    section_code: 'B8',
    completion_answer_states: normalizeCtaCompletionAnswerStates({ [questionId]: 'answered' }),
    synthetic_completion_answer_states: { b8_country: 'answered' },
  };
  const sections = ctaCompletionSectionsFrom([section]);
  assert.deepEqual({ ...sections.B8 }, { [questionId]: 'answered' });
  assert.equal(Object.prototype.hasOwnProperty.call(sections.B8, 'b8_country'), false);
});
