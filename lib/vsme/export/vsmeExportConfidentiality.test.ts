/**
 * Export confidentiality regression tests (P5A.2b).
 *
 *   node --test lib/vsme/export/vsmeExportConfidentiality.test.ts
 *
 * Runs the real getVsmeExportSnapshot() + renderVsmeHtml() against an
 * injected in-memory client and asserts that confidential persisted values
 * never appear in the rendered export HTML (the PDF is printed from it).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

type ResolveResult = { url: string; format?: string | null; shortCircuit?: boolean };
type ResolveNext = (specifier: string, context?: unknown) => ResolveResult;
const { registerHooks } = nodeModule as unknown as {
  registerHooks: (hooks: { resolve: (specifier: string, context: unknown, next: ResolveNext) => ResolveResult }) => void;
};
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
// The browser client is never created here (the client is injected); stub
// the module so its dependencies are not loaded.
const supabaseClientStub = `data:text/javascript,${encodeURIComponent(
  "export function createSupabaseBrowserClient() { throw new Error('not available in tests'); }",
)}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/supabase/client') return { url: supabaseClientStub, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      return { url: pathToFileURL(path.join(projectRoot, `${specifier.slice(2)}.ts`)).href, shortCircuit: true };
    }
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});

// @ts-expect-error -- Node's native TypeScript runner needs the explicit .ts extension.
const snapshotMod: typeof import('../getVsmeExportSnapshot') = await import('../getVsmeExportSnapshot.ts');
// @ts-expect-error -- see above.
const renderMod: typeof import('./renderVsmeHtml') = await import('./renderVsmeHtml.ts');
const { getVsmeExportSnapshot, resolveB7MaterialTotalsToConceal } = snapshotMod;
const { renderVsmeHtml, EXPORT_OMITTED_TEXT } = renderMod;

const REPORT = 'report-1';
const Q = {
  turnover: 'q-turnover',
  secretText: 'q-secret-text',
  totalMass: 'q-total-mass',
  totalVolume: 'q-total-volume',
  weight: 'q-weight',
  volume: 'q-volume',
};

const questions = [
  { question_id: Q.turnover, section_code: 'B1', code: 'B1_TURNOVER', vsme_datapoint_id: 'Turnover', question_text: 'Turnover' },
  { question_id: Q.secretText, section_code: 'B2', code: 'B2_TEXT', vsme_datapoint_id: 'SomeText', question_text: 'Practices' },
  { question_id: Q.totalMass, section_code: 'B7', code: 'B7_MASS', vsme_datapoint_id: 'TotalMassOfMaterialUsed', question_text: 'Total mass' },
  { question_id: Q.totalVolume, section_code: 'B7', code: 'B7_VOLUME', vsme_datapoint_id: 'TotalVolumeOfMaterialUsed', question_text: 'Total volume' },
];

type Row = Record<string, unknown>;

/** PostgREST-like row cap applied to every unbounded read of the fake. */
const MAX_ROWS = 1000;
type Fail = { answersRaw?: boolean; rawQuestions?: boolean; rawBranch?: string };
type QueryLog = { table: string; selected: string; filters: string[]; limit: number | null; inValues: unknown[] };

/**
 * A minimal stand-in for the query builder: filters applied in memory
 * (including the server-side JSON text filter `col->>key`), `limit`, a row
 * cap, a query log and failures per table / raw branch.
 */
const makeClient = (tables: { disclosure_answer: Row[]; disclosure_question: Row[] }, fail: Fail = {}, log: QueryLog[] = []) => {
  const from = (table: 'disclosure_answer' | 'disclosure_question') => {
    const filters: Array<(row: Row) => boolean> = [];
    const entry: QueryLog = { table, selected: '', filters: [], limit: null, inValues: [] };
    type Builder = Record<string, (...args: never[]) => unknown>;
    const builder: Builder = {
      select(columns: string) { entry.selected = columns; return builder; },
      eq(column: string, value: unknown) {
        entry.filters.push(`${column}=${String(value)}`);
        const json = /^(\w+)->>(\w+)$/.exec(column);
        filters.push(json
          // ->> yields text: JSON true and the string "true" both read as 'true'.
          ? (row) => {
            const doc = row[json[1]] as Record<string, unknown> | null | undefined;
            const v = doc?.[json[2]];
            return v !== undefined && v !== null && String(v) === value;
          }
          : (row) => row[column] === value);
        return builder;
      },
      in(column: string, values: unknown[]) { entry.filters.push(`${column} in`); entry.inValues = values; filters.push((row) => values.includes(row[column])); return builder; },
      is(column: string, value: unknown) { filters.push((row) => (row[column] ?? null) === value); return builder; },
      not(column: string, _op: string, value: unknown) { entry.filters.push(`${column} not ${String(value)}`); filters.push((row) => (row[column] ?? null) !== value); return builder; },
      limit(n: number) { entry.limit = n; return builder; },
      then(resolve: (result: { data: Row[] | null; error: unknown }) => unknown, reject?: (error: unknown) => unknown) {
        log.push(entry);
        const isRawAnswerRead = table === 'disclosure_answer' && !entry.selected.includes('value_numeric');
        const branchFails = fail.rawBranch !== undefined && entry.inValues.includes(fail.rawBranch);
        if ((isRawAnswerRead && (fail.answersRaw || branchFails)) || (table === 'disclosure_question' && fail.rawQuestions)) {
          return Promise.resolve({ data: null, error: { message: 'read failed' } }).then(resolve, reject);
        }
        if (isRawAnswerRead) {
          // The confidentiality check reads metadata only -- never amounts.
          assert.equal(/value_numeric|value_text|value_number|value_integer/.test(entry.selected), false, entry.selected);
        }
        const columns = entry.selected.split(',').map((c) => c.trim());
        const data = tables[table].filter((row) => filters.every((f) => f(row)))
          .slice(0, entry.limit ?? MAX_ROWS)
          .map((row) => Object.fromEntries(columns.map((c) => [c, row[c] ?? null])));
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return builder;
  };
  return {
    rpc: async () => ({ data: questions, error: null }),
    from,
  } as unknown as import('../getVsmeExportSnapshot').ExportSnapshotClient;
};

const flat = (questionId: string, extra: Row): Row => ({ report_id: REPORT, question_id: questionId, repeatable_instance_id: null, ...extra });
const raw = (questionId: string, instance: string, extra: Row): Row => ({ report_id: REPORT, question_id: questionId, repeatable_instance_id: instance, ...extra });
const rawQuestions: Row[] = [
  { id: Q.weight, section_code: 'B7', vsme_datapoint_id: 'WeightOfMaterialUsed' },
  { id: Q.volume, section_code: 'B7', vsme_datapoint_id: 'VolumeOfMaterialUsed' },
];

const render = async (answers: Row[], fail: Fail = {}, catalog: Row[] = rawQuestions, log: QueryLog[] = []) => {
  const snapshot = await getVsmeExportSnapshot(REPORT, makeClient({ disclosure_answer: answers, disclosure_question: catalog }, fail, log));
  return { snapshot, html: renderVsmeHtml({ questions: snapshot.questions, answers: snapshot.answers, completion_pct: snapshot.completion_pct }) };
};

test('an Omitted numeric / text answer and its metadata are never serialized; disclosed values still render', async () => {
  const { html } = await render([
    flat(Q.turnover, { value_numeric: 4321987, value_jsonb: { source: 'user' } }),
    flat(Q.secretText, { value_text: 'TOP-SECRET-PLAN', value_jsonb: { omitted_sensitive: true, source: 'user', note: 'internal-note' } }),
    flat(Q.totalMass, { value_numeric: 150.25, unit: 't', value_jsonb: { omitted_sensitive: true, derived: true, source: 'system' } }),
  ]);
  assert.match(html, /4321987/, 'normal disclosed value renders');
  assert.equal(html.includes('TOP-SECRET-PLAN'), false);
  assert.equal(html.includes('150.25'), false);
  assert.equal(html.includes('omitted_sensitive'), false);
  assert.equal(html.includes('internal-note'), false);
  assert.equal(html.split(EXPORT_OMITTED_TEXT).length - 1, 2);
});

test('the compatible string flag "true" is recognized; completion counts are unchanged by the guard', async () => {
  const { html, snapshot } = await render([
    flat(Q.totalVolume, { value_numeric: 98765, unit: 'm3', value_jsonb: { omitted_sensitive: 'true' } }),
  ]);
  assert.equal(html.includes('98765'), false);
  assert.match(html, new RegExp(EXPORT_OMITTED_TEXT));
  // Legacy completion semantics are untouched (the row still counts as before).
  assert.equal(snapshot.answeredCount, 1);
});

test('renderer guard alone: an Omitted row handed in directly is never serialized (also over N/A)', () => {
  const html = renderVsmeHtml({
    questions,
    answers: {
      [Q.turnover]: { question_id: Q.turnover, value_numeric: 555111, value_jsonb: { omitted_sensitive: true, na: true } },
      [Q.secretText]: { question_id: Q.secretText, value_jsonb: { omitted_sensitive: true, secret: 'json-secret' } },
    },
    completion_pct: 0,
  });
  assert.equal(html.includes('555111'), false);
  assert.equal(html.includes('json-secret'), false);
  assert.equal(html.includes('Not applicable'), false, 'Omitted takes precedence');
});

test('stale derived flag: a persisted Omitted raw Materials input protects its total (and only its branch)', async () => {
  const { html } = await render([
    // The recompute failed after the raw Omit: the derived totals carry no omitted flag.
    flat(Q.totalMass, { value_numeric: 150, unit: 't', value_jsonb: { derived: true, source: 'system' } }),
    flat(Q.totalVolume, { value_numeric: 777, unit: 'm3', value_jsonb: { derived: true, source: 'system' } }),
    raw(Q.weight, 'i1', { value_numeric: 100, unit: 't', value_jsonb: { source: 'user' } }),
    raw(Q.weight, 'i2', { value_numeric: 50, unit: 't', value_jsonb: { source: 'user', omitted_sensitive: true } }),
    raw(Q.volume, 'i3', { value_numeric: 777, unit: 'm3', value_jsonb: { source: 'user' } }),
  ]);
  assert.equal(html.includes('>150<'), false, 'the protected mass total is concealed');
  assert.match(html, />777</, 'the unrelated volume total still renders');
  assert.equal(html.split(EXPORT_OMITTED_TEXT).length - 1, 1);
});

test('fail closed: when the protection cannot be verified, the Materials totals are concealed', async () => {
  const answers = [
    flat(Q.totalMass, { value_numeric: 150, unit: 't', value_jsonb: { derived: true } }),
    flat(Q.totalVolume, { value_numeric: 777, unit: 'm3', value_jsonb: { derived: true } }),
    flat(Q.turnover, { value_numeric: 4321987, value_jsonb: {} }),
  ];
  for (const fail of [{ answersRaw: true }, { rawQuestions: true }]) {
    const { html, snapshot } = await render(answers, fail);
    assert.equal(html.includes('>150<'), false, JSON.stringify(fail));
    assert.equal(html.includes('>777<'), false, JSON.stringify(fail));
    assert.match(html, /4321987/, 'other sections unaffected');
    // No persisted Omitted state is invented: only an export-only marker.
    assert.equal(snapshot.answers[Q.totalMass].value_jsonb, undefined);
    assert.equal(snapshot.answers[Q.totalMass].exportConcealed, true);
  }
});

test('Materials protection set: metadata only, report-scoped, branch-specific', async () => {
  const client = makeClient({
    disclosure_answer: [
      raw(Q.volume, 'i1', { value_jsonb: { omitted_sensitive: true } }),
      { ...raw(Q.weight, 'other', { value_jsonb: { omitted_sensitive: true } }), report_id: 'other-report' },
    ],
    disclosure_question: rawQuestions,
  });
  const concealed = await resolveB7MaterialTotalsToConceal(client, REPORT, questions);
  assert.deepEqual([...concealed], [Q.totalVolume]);
  // No Materials totals in scope: nothing to decide.
  assert.deepEqual([...(await resolveB7MaterialTotalsToConceal(client, REPORT, questions.slice(0, 2)))], []);
});

// =============================================================================
// P5A.2c -- independent, bounded, server-filtered branch existence checks
// =============================================================================

test('existence checks: one bounded, server-filtered query per branch; many omitted Mass answers never mask Volume', async () => {
  const many = Array.from({ length: 5000 }, (_, i) => raw(Q.weight, `m${i}`, { value_jsonb: { omitted_sensitive: true } }));
  const log: QueryLog[] = [];
  const { html } = await render([
    flat(Q.totalMass, { value_numeric: 111, unit: 't', value_jsonb: { derived: true } }),
    flat(Q.totalVolume, { value_numeric: 222, unit: 'm3', value_jsonb: { derived: true } }),
    ...many,
    raw(Q.volume, 'v-last', { value_jsonb: { omitted_sensitive: 'true' } }), // after the 5000 Mass rows
  ], {}, rawQuestions, log);
  assert.equal(html.includes('>111<'), false);
  assert.equal(html.includes('>222<'), false, 'Volume detected despite 5000 omitted Mass answers');
  const checks = log.filter((q) => q.table === 'disclosure_answer' && q.selected === 'question_id');
  assert.equal(checks.length, 2, 'one check per branch');
  for (const check of checks) {
    assert.equal(check.limit, 1);
    assert.ok(check.filters.includes('value_jsonb->>omitted_sensitive=true'), 'omitted_sensitive filtered on the server');
    assert.ok(check.filters.includes(`report_id=${REPORT}`));
    assert.ok(check.filters.includes('repeatable_instance_id not null'));
    assert.equal(check.inValues.length, 1, 'branch-specific raw question ids');
  }
  assert.deepEqual(checks.map((c) => c.inValues[0]).sort(), [Q.volume, Q.weight].sort());
});

test('existence checks: boolean and string flags; one branch omitted while the other stays visible', async () => {
  for (const flag of [true, 'true'] as const) {
    const { html } = await render([
      flat(Q.totalMass, { value_numeric: 333, unit: 't', value_jsonb: { derived: true } }),
      flat(Q.totalVolume, { value_numeric: 444, unit: 'm3', value_jsonb: { derived: true } }),
      raw(Q.weight, 'i1', { value_jsonb: { omitted_sensitive: flag } }),
      raw(Q.volume, 'i2', { value_jsonb: { omitted_sensitive: false } }),
      raw(Q.volume, 'i3', { value_jsonb: { source: 'user' } }),
    ]);
    assert.equal(html.includes('>333<'), false, String(flag));
    assert.match(html, />444</, 'Volume (no omitted input) stays visible');
  }
});

test('existence checks: a failed branch check conceals only that branch; unresolved metadata conceals its branch', async () => {
  const answers = [
    flat(Q.totalMass, { value_numeric: 555, unit: 't', value_jsonb: { derived: true } }),
    flat(Q.totalVolume, { value_numeric: 666, unit: 'm3', value_jsonb: { derived: true } }),
  ];
  const failedVolume = await render(answers, { rawBranch: Q.volume });
  assert.match(failedVolume.html, />555</, 'verified Mass branch (no omitted input) visible');
  assert.equal(failedVolume.html.includes('>666<'), false, 'a failed check is never read as "no Omitted input"');

  const log: QueryLog[] = [];
  const missingVolumeQuestion = await render(answers, {}, [rawQuestions[0]], log);
  assert.match(missingVolumeQuestion.html, />555</);
  assert.equal(missingVolumeQuestion.html.includes('>666<'), false, 'unresolved raw question: Volume cannot be verified');
  assert.equal(log.filter((q) => q.table === 'disclosure_answer' && q.selected === 'question_id').length, 1, 'only the resolvable branch is queried');

  const noRawQuestions = await render(answers, {}, []);
  assert.equal(noRawQuestions.html.includes('>555<'), false);
  assert.equal(noRawQuestions.html.includes('>666<'), false);
  // Completion counts are computed before, and independent of, concealment.
  assert.equal(noRawQuestions.snapshot.answeredCount, 2);
  assert.equal(failedVolume.snapshot.answeredCount, 2);
});

// =============================================================================
// W1 -- B7 Waste Generated: an Omitted raw input protects all three totals of
// its branch (stale derived flags, metadata-only checks, fail closed)
// =============================================================================

const W = {
  hazMass: 'q-w-haz-mass', nonHazMass: 'q-w-nonhaz-mass', totalMass: 'q-w-total-mass',
  hazVol: 'q-w-haz-vol', nonHazVol: 'q-w-nonhaz-vol', totalVol: 'q-w-total-vol',
  divMass: 'q-w-div-mass', dispMass: 'q-w-disp-mass', divVol: 'q-w-div-vol', dispVol: 'q-w-disp-vol',
};
const wasteQuestions = [
  ...questions,
  { question_id: W.hazMass, section_code: 'B7', code: 'B7_W_HM', vsme_datapoint_id: 'TotalHazardousWasteGeneratedMass', question_text: 'Hazardous mass' },
  { question_id: W.nonHazMass, section_code: 'B7', code: 'B7_W_NM', vsme_datapoint_id: 'TotalNonHazardousWasteGeneratedMass', question_text: 'Non-hazardous mass' },
  { question_id: W.totalMass, section_code: 'B7', code: 'B7_W_TM', vsme_datapoint_id: 'TotalWasteGeneratedMass', question_text: 'Total mass' },
  { question_id: W.hazVol, section_code: 'B7', code: 'B7_W_HV', vsme_datapoint_id: 'TotalHazardousWasteGeneratedVolume', question_text: 'Hazardous volume' },
  { question_id: W.nonHazVol, section_code: 'B7', code: 'B7_W_NV', vsme_datapoint_id: 'TotalNonHazardousWasteGeneratedVolume', question_text: 'Non-hazardous volume' },
  { question_id: W.totalVol, section_code: 'B7', code: 'B7_W_TV', vsme_datapoint_id: 'TotalWasteGeneratedVolume', question_text: 'Total volume' },
];
const wasteRawQuestions: Row[] = [
  ...rawQuestions,
  { id: W.divMass, section_code: 'B7', vsme_datapoint_id: 'WasteDivertedToRecycleOrReuseMass' },
  { id: W.dispMass, section_code: 'B7', vsme_datapoint_id: 'WasteDirectedToDisposalMass' },
  { id: W.divVol, section_code: 'B7', vsme_datapoint_id: 'WasteDivertedToRecycleOrReuseVolume' },
  { id: W.dispVol, section_code: 'B7', vsme_datapoint_id: 'WasteDirectedToDisposalVolume' },
];
// Distinct, easily searchable stored totals (the deployed recompute strips the derived flags).
const wasteTotals = [
  flat(W.hazMass, { value_numeric: 1101, unit: 't', value_jsonb: { derived: true, source: 'system' } }),
  flat(W.nonHazMass, { value_numeric: 1202, unit: 't', value_jsonb: { derived: true, source: 'system' } }),
  flat(W.totalMass, { value_numeric: 2303, unit: 't', value_jsonb: { derived: true, source: 'system' } }),
  flat(W.hazVol, { value_numeric: 3404, unit: 'm3', value_jsonb: { derived: true, source: 'system' } }),
  flat(W.nonHazVol, { value_numeric: 3505, unit: 'm3', value_jsonb: { derived: true, source: 'system' } }),
  flat(W.totalVol, { value_numeric: 6909, unit: 'm3', value_jsonb: { derived: true, source: 'system' } }),
];
const renderWaste = async (answers: Row[], fail: Fail = {}, catalog: Row[] = wasteRawQuestions, log: QueryLog[] = []) => {
  const client = makeClient({ disclosure_answer: answers, disclosure_question: catalog }, fail, log);
  const snapshot = await getVsmeExportSnapshot(REPORT, { ...client, rpc: async () => ({ data: wasteQuestions, error: null }) } as unknown as typeof client);
  return { snapshot, html: renderVsmeHtml({ questions: snapshot.questions, answers: snapshot.answers, completion_pct: snapshot.completion_pct }) };
};
const shows = (html: string, value: number) => html.includes(`>${value}<`);
const MASS = [1101, 1202, 2303];
const VOLUME = [3404, 3505, 6909];

test('W1 export: stale derived flags -- an Omitted raw Mass input conceals all three Mass totals, Volume stays visible', async () => {
  for (const omittedQuestion of [W.divMass, W.dispMass]) {
    const { html, snapshot } = await renderWaste([
      ...wasteTotals,
      raw(W.divMass, 'i1', { value_numeric: 999, unit: 't', value_jsonb: { source: 'user' } }),
      raw(omittedQuestion, 'i2', { value_numeric: 888, unit: 't', value_jsonb: { omitted_sensitive: true } }),
      raw(W.divVol, 'i3', { value_numeric: 777, unit: 'm3', value_jsonb: { source: 'user' } }),
    ]);
    for (const value of MASS) assert.equal(shows(html, value), false, `${omittedQuestion}: ${value}`);
    for (const value of VOLUME) assert.ok(shows(html, value), `${omittedQuestion}: volume ${value} visible`);
    for (const id of [W.hazMass, W.nonHazMass, W.totalMass]) assert.equal(snapshot.answers[id].exportConcealed, true);
    // Completion counts are computed before, and independent of, concealment.
    assert.equal(snapshot.answeredCount, 6);
  }
  // The Volume branch alone; the string flag is recognized.
  const volumeOnly = await renderWaste([...wasteTotals, raw(W.dispVol, 'i9', { value_jsonb: { omitted_sensitive: 'true' } })]);
  for (const value of MASS) assert.ok(shows(volumeOnly.html, value));
  for (const value of VOLUME) assert.equal(shows(volumeOnly.html, value), false);
  // No Omitted raw input: all six totals render.
  const clean = await renderWaste([...wasteTotals, raw(W.divMass, 'i1', { value_jsonb: { omitted_sensitive: false } })]);
  for (const value of [...MASS, ...VOLUME]) assert.ok(shows(clean.html, value));
});

test('W1 export: metadata-only, report-scoped, bounded branch checks covering both raw questions of a branch', async () => {
  const log: QueryLog[] = [];
  await renderWaste([
    ...wasteTotals,
    { ...raw(W.divVol, 'x', { value_jsonb: { omitted_sensitive: true } }), report_id: 'other-report' },
  ], {}, wasteRawQuestions, log);
  const wasteChecks = log.filter((q) => q.table === 'disclosure_answer' && q.selected === 'question_id' && q.inValues.length === 2);
  assert.equal(wasteChecks.length, 2, 'one check per Waste branch');
  assert.deepEqual(wasteChecks.map((c) => [...c.inValues].sort()).sort(), [[W.dispMass, W.divMass].sort(), [W.dispVol, W.divVol].sort()].sort());
  for (const check of wasteChecks) {
    assert.equal(check.limit, 1);
    assert.ok(check.filters.includes('value_jsonb->>omitted_sensitive=true'));
    assert.ok(check.filters.includes(`report_id=${REPORT}`));
    assert.ok(check.filters.includes('repeatable_instance_id not null'));
  }
  const concealed = await snapshotMod.resolveB7WasteTotalsToConceal(
    makeClient({ disclosure_answer: [{ ...raw(W.divVol, 'x', { value_jsonb: { omitted_sensitive: true } }), report_id: 'other-report' }], disclosure_question: wasteRawQuestions }),
    REPORT,
    wasteQuestions,
  );
  assert.deepEqual([...concealed], [], 'another report never conceals');
});

test('W1 export: metadata lookup failure conceals the affected Waste totals (fail closed)', async () => {
  for (const fail of [{ answersRaw: true }, { rawQuestions: true }]) {
    const { html, snapshot } = await renderWaste([...wasteTotals, flat(Q.turnover, { value_numeric: 4321987, value_jsonb: {} })], fail);
    for (const value of [...MASS, ...VOLUME]) assert.equal(shows(html, value), false, JSON.stringify(fail));
    assert.match(html, /4321987/, 'other sections unaffected');
    assert.equal(snapshot.answers[W.totalMass].value_jsonb, undefined, 'no persisted Omitted state invented');
  }
  // One branch's check fails: only that branch is concealed.
  const failedVolume = await renderWaste(wasteTotals, { rawBranch: W.divVol });
  for (const value of MASS) assert.ok(shows(failedVolume.html, value));
  for (const value of VOLUME) assert.equal(shows(failedVolume.html, value), false);
  // An unresolved raw question of a branch: that branch cannot be verified.
  const missingDisposalMass = await renderWaste(wasteTotals, {}, wasteRawQuestions.filter((q) => q.id !== W.dispMass));
  for (const value of MASS) assert.equal(shows(missingDisposalMass.html, value), false);
  for (const value of VOLUME) assert.ok(shows(missingDisposalMass.html, value));
});

test('W1 export: Materials behaviour is unchanged alongside Waste', async () => {
  const { html } = await renderWaste([
    ...wasteTotals,
    flat(Q.totalMass, { value_numeric: 150, unit: 't', value_jsonb: { derived: true } }),
    flat(Q.totalVolume, { value_numeric: 777, unit: 'm3', value_jsonb: { derived: true } }),
    raw(Q.weight, 'm1', { value_jsonb: { omitted_sensitive: true } }),
    raw(W.divMass, 'w1', { value_jsonb: { omitted_sensitive: true } }),
  ]);
  assert.equal(html.includes('>150<'), false, 'Materials Mass concealed by its own raw input');
  assert.ok(html.includes('>777<'), 'Materials Volume visible');
  for (const value of MASS) assert.equal(shows(html, value), false);
  for (const value of VOLUME) assert.ok(shows(html, value));
  // Waste raw inputs never affect Materials totals and vice versa.
  const materialsOnly = await snapshotMod.resolveB7MaterialTotalsToConceal(
    makeClient({ disclosure_answer: [raw(W.divMass, 'w1', { value_jsonb: { omitted_sensitive: true } })], disclosure_question: wasteRawQuestions }),
    REPORT,
    wasteQuestions,
  );
  assert.deepEqual([...materialsOnly], []);
});
