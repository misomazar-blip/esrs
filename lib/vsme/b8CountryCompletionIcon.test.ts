/**
 * Tests for B8 Phase 3B.2 -- the authoritative Country status icon.
 *
 *   node --test lib/vsme/b8CountryCompletionIcon.test.ts
 *
 * - Synthetic completion states: normalizer, duplicate-section rejection and
 *   resolver, published atomically with the question-level maps through the
 *   REAL projection reducer (same lifecycle, same safety rules); backward
 *   compatibility with an RPC response without the property.
 * - The Country icon rule: the published state only, N/A / Omitted checked
 *   against the displayed table state, Answered / Missing used as published.
 * - Country operations tracked from admission until settlement on the REAL
 *   NumericCommitCoordinator (real Country runners), incl. navigation and
 *   closed chains.
 * - Static guards on the client wiring (readiness, tracking, one heading icon).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';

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
// @ts-expect-error -- see above.
const presentation: typeof import('./b8CompletionPresentation') = await import('./b8CompletionPresentation.ts');
// @ts-expect-error -- see above.
const countryMod: typeof import('./b8CountryNumeric') = await import('./b8CountryNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');

type Projection = import('./ctaCompletionProjection').CtaCompletionProjectionState;
type State = import('./ctaCompletionProjection').CtaCompletionAnswerState;

const {
  ctaCompletionSectionsFrom,
  ctaSyntheticCompletionSectionsFrom,
  initialCtaCompletionProjection,
  normalizeCtaCompletionAnswerStates,
  normalizeCtaSyntheticCompletionAnswerStates,
  operationCountKey,
  operationCountsAfter,
  reduceCtaCompletionProjection,
  resolveCtaCompletionAnswerState,
  resolveCtaSyntheticCompletionAnswerState,
} = projectionMod;
const { b8CountryStatusIcon, b8StatusIconChainId } = presentation;
const { B8_COUNTRY_CHAIN_ID, runB8CountryCountryChange, runB8CountryRowDelete, runB8CountryTableState } = countryMod;
const { NumericCommitChainClosedError, NumericCommitCoordinator } = commitMod;

const Q = '11111111-1111-4111-8111-111111111111';

/** The client's refreshCta mapping of raw RPC sections to both published maps. */
const publishFromRaw = (projection: Projection, reportId: string, seq: number, rawSections: unknown[]): Projection => {
  const normalized = rawSections.map((section) => {
    const s = section as Record<string, unknown>;
    const states = normalizeCtaCompletionAnswerStates(s?.completion_answer_states);
    return { section_code: String(s?.section_code ?? ''), ...(states ? { completion_answer_states: states } : {}) };
  });
  const synthetic = ctaSyntheticCompletionSectionsFrom(rawSections.map((section) => {
    const s = section as Record<string, unknown>;
    const states = normalizeCtaSyntheticCompletionAnswerStates(s?.section_code, s?.synthetic_completion_answer_states);
    return { section_code: String(s?.section_code ?? ''), ...(states ? { synthetic_completion_answer_states: states } : {}) };
  }));
  return reduceCtaCompletionProjection(projection, {
    type: 'publish', reportId, seq, sections: ctaCompletionSectionsFrom(normalized), syntheticSections: synthetic,
  });
};
const admitted = (reportId: string, seq = 1): Projection => reduceCtaCompletionProjection(
  reduceCtaCompletionProjection(initialCtaCompletionProjection(), { type: 'reset', reportId }),
  { type: 'admit', reportId, seq },
);
const country = (projection: Projection, reportId = 'report-a') => resolveCtaSyntheticCompletionAnswerState(projection, reportId, 'B8', 'b8_country');
const b8Section = (synthetic: unknown, extra: Record<string, unknown> = {}) => ({
  section_code: 'B8', completion_answer_states: { [Q]: 'answered' }, synthetic_completion_answer_states: synthetic, ...extra,
});

// --- Synthetic projection -------------------------------------------------------

test('all four published Country states resolve; question-level states are unchanged', () => {
  for (const state of ['answered', 'missing', 'na', 'omitted'] as const) {
    const projection = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: state }), { section_code: 'B1', completion_answer_states: {}, synthetic_completion_answer_states: {} }]);
    assert.equal(country(projection), state);
    assert.equal(resolveCtaCompletionAnswerState(projection, 'report-a', 'B8', Q), 'answered');
  }
});

test('missing, malformed and unsupported synthetic entries suppress the state (never a default Missing)', () => {
  const cases: unknown[] = [
    undefined, null, 'answered', 42, [], ['b8_country'], {},
    { b8_country: 'complete' }, { b8_country: null }, { b8_country: 1 },
    { B8_COUNTRY: 'answered' }, { ' b8_country': 'answered' }, { b4_table: 'missing' }, { b8_country_x: 'answered' },
  ];
  for (const synthetic of cases) {
    const projection = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section(synthetic)]);
    assert.equal(country(projection), null, JSON.stringify(synthetic));
    // Malformed synthetic data never invalidates the valid question-level map.
    assert.equal(resolveCtaCompletionAnswerState(projection, 'report-a', 'B8', Q), 'answered', JSON.stringify(synthetic));
  }
  // The key is supported in B8 only.
  assert.deepEqual({ ...normalizeCtaSyntheticCompletionAnswerStates('B4', { b8_country: 'answered' })! }, {});
  assert.deepEqual({ ...normalizeCtaSyntheticCompletionAnswerStates('b8', { b8_country: 'na', other: 'missing' })! }, { b8_country: 'na' });
  class NotPlain { b8_country = 'answered'; }
  assert.equal(normalizeCtaSyntheticCompletionAnswerStates('B8', new NotPlain()), undefined);
});

test('a duplicated section code is ambiguous: no synthetic (or question) map for it', () => {
  const projection = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: 'answered' }), b8Section({ b8_country: 'missing' })]);
  assert.equal(country(projection), null);
  assert.equal(resolveCtaCompletionAnswerState(projection, 'report-a', 'B8', Q), null);
  const mixedCase = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: 'answered' }), { section_code: ' b8 ', synthetic_completion_answer_states: {} }]);
  assert.equal(country(mixedCase), null);
});

test('wrong report, pending or failed refresh and stale responses suppress the state', () => {
  const published = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: 'answered' })]);
  assert.equal(country(published), 'answered');
  assert.equal(country(published, 'report-b'), null);
  const pending = reduceCtaCompletionProjection(published, { type: 'admit', reportId: 'report-a', seq: 2 });
  assert.equal(country(pending), null);
  const failed = reduceCtaCompletionProjection(pending, { type: 'fail', reportId: 'report-a', seq: 2 });
  assert.equal(country(failed), null);
  // A newer publish restores it atomically with the question maps.
  const renewed = publishFromRaw(reduceCtaCompletionProjection(failed, { type: 'admit', reportId: 'report-a', seq: 3 }), 'report-a', 3, [b8Section({ b8_country: 'missing' })]);
  assert.equal(country(renewed), 'missing');
  // Stale: a response admitted before navigating away is never applied after returning.
  const away = reduceCtaCompletionProjection(pending, { type: 'reset', reportId: 'report-b' });
  const back = reduceCtaCompletionProjection(away, { type: 'reset', reportId: 'report-a' });
  const stale = publishFromRaw(back, 'report-a', 2, [b8Section({ b8_country: 'omitted' })]);
  assert.equal(country(stale), null);
  assert.equal(country(initialCtaCompletionProjection('report-a')), null);
});

test('backward compatibility: an RPC response / publish without the property works, with no Country state', () => {
  const older = publishFromRaw(admitted('report-a'), 'report-a', 1, [{ section_code: 'B8', completion_answer_states: { [Q]: 'missing' } }]);
  assert.equal(country(older), null);
  assert.equal(resolveCtaCompletionAnswerState(older, 'report-a', 'B8', Q), 'missing');
  // An existing caller that publishes without syntheticSections.
  const legacy = reduceCtaCompletionProjection(admitted('report-a'), {
    type: 'publish', reportId: 'report-a', seq: 1,
    sections: ctaCompletionSectionsFrom([{ section_code: 'B8', completion_answer_states: normalizeCtaCompletionAnswerStates({ [Q]: 'na' }) }]),
  });
  assert.equal(country(legacy), null);
  assert.equal(resolveCtaCompletionAnswerState(legacy, 'report-a', 'B8', Q), 'na');
});

// --- Icon rule -------------------------------------------------------------------

test('Country icon: published state only; N/A / Omitted must match the message shown; disagreement suppresses', () => {
  const icon = (authoritative: State | null, shown: 'table' | 'na' | 'omitted', suppressed = false) => b8CountryStatusIcon({ authoritative, presentation: shown, suppressed });
  // Ordinary table: Answered / Missing used as published (no local complete-row rule).
  assert.equal(icon('answered', 'table'), 'answered');
  assert.equal(icon('missing', 'table'), 'missing');
  assert.equal(icon('na', 'na'), 'na');
  assert.equal(icon('omitted', 'omitted'), 'omitted');
  // Disagreements.
  for (const [state, shown] of [['na', 'table'], ['na', 'omitted'], ['omitted', 'table'], ['omitted', 'na'], ['answered', 'na'], ['answered', 'omitted'], ['missing', 'na'], ['missing', 'omitted']] as const) {
    assert.equal(icon(state, shown), null, `${state}/${shown}`);
  }
  // Unknown or suppressed (pending operation, hydration, synchronization).
  assert.equal(icon(null, 'table'), null);
  for (const state of ['answered', 'missing', 'na', 'omitted'] as const) assert.equal(icon(state, state === 'na' || state === 'omitted' ? state : 'table', true), null);
});

// --- Country operations on the real coordinator --------------------------------------

type Deferred = { promise: Promise<void>; release: () => void };
const deferred = (): Deferred => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};

/**
 * The client's Country admission in miniature: enqueueB8CountryOperation
 * (tracked 'country' at admission, skipped for an inactive report, closed
 * chains swallowed) and the employee commit (coordinator.commit on the
 * Country chain, tracked once).
 */
const makeCountryClient = () => {
  const coordinator = new NumericCommitCoordinator();
  const state = { activeReportId: 'report-a', counts: {} as Readonly<Record<string, number>>, calls: [] as string[] };
  const track = <T,>(reportId: string, settled: Promise<T>): Promise<T> => {
    const key = operationCountKey(reportId, b8StatusIconChainId('country'));
    state.counts = operationCountsAfter(state.counts, key, 1);
    const release = () => { state.counts = operationCountsAfter(state.counts, key, -1); };
    settled.then(release, release);
    return settled;
  };
  const enqueue = (reportId: string, operation: () => Promise<void>) => track(reportId, coordinator.enqueue(reportId, B8_COUNTRY_CHAIN_ID, async () => {
    if (state.activeReportId !== reportId) return;
    await operation();
  }).catch((error: unknown) => {
    if (!(error instanceof NumericCommitChainClosedError)) throw error;
  }));
  const commitEmployees = (reportId: string, gate: Deferred) => {
    const { done } = coordinator.commit({
      reportId, questionId: 'b8country:row:employees', chainQuestionId: B8_COUNTRY_CHAIN_ID, rawText: '5', acceptedText: '',
      directAdmission: false, isReportActive: (candidate) => state.activeReportId === candidate,
      write: async () => { state.calls.push('employees'); await gate.promise; return { status: 'saved' }; },
    });
    assert.ok(done);
    return track(reportId, done);
  };
  const pending = (reportId = state.activeReportId) => (state.counts[operationCountKey(reportId, b8StatusIconChainId('country'))] ?? 0) > 0;
  return { coordinator, state, enqueue, commitEmployees, pending };
};

test('queued and running Country operations (real runners) suppress the icon until settlement', async () => {
  const client = makeCountryClient();
  const rowGate = deferred();
  const row = { id: 'ui-1', instanceId: 'inst-a', countryCode: 'SK', employees: '3' };
  const countryChange = client.enqueue('report-a', async () => {
    await runB8CountryCountryChange({
      row, countryCode: 'CZ', tableLocked: false, rows: [row],
      io: {
        create: async () => 'x', readBack: async () => 'gone', deleteIfOrphaned: async () => 'deleted', refresh: async () => true,
        upsert: async (instanceId) => { client.state.calls.push('upsert'); await rowGate.promise; return instanceId; },
      },
    });
  });
  const employeeGate = deferred();
  const employees = client.commitEmployees('report-a', employeeGate);
  const tableState = client.enqueue('report-a', async () => {
    await runB8CountryTableState({ write: async () => { client.state.calls.push('table-state'); }, refresh: async () => true, syncSummary: async () => true });
  });
  assert.equal(client.state.counts[operationCountKey('report-a', b8StatusIconChainId('country'))], 3);
  rowGate.release();
  await countryChange;
  assert.equal(client.pending(), true);
  employeeGate.release();
  await employees;
  assert.equal(client.pending(), true);
  await tableState;
  await Promise.resolve();
  assert.equal(client.pending(), false);
  assert.deepEqual(client.state.calls, ['upsert', 'employees', 'table-state']);
});

test('navigation and cancellation release only the originating report counts; skipped work never runs', async () => {
  const client = makeCountryClient();
  const gate = deferred();
  const running = client.commitEmployees('report-a', gate);
  const queuedNa = client.enqueue('report-a', async () => { client.state.calls.push('na'); });
  client.state.activeReportId = 'report-b';
  assert.equal(client.pending('report-b'), false);
  assert.equal(client.pending('report-a'), true);
  gate.release();
  await Promise.all([running, queuedNa]);
  await Promise.resolve();
  assert.equal(client.pending('report-a'), false);
  assert.deepEqual(client.state.calls, ['employees']);
  // Closed chain (unmount): a queued Omit is cancelled and released.
  client.state.activeReportId = 'report-a';
  const blocker = deferred();
  const blocking = client.commitEmployees('report-a', blocker);
  const cancelled = client.enqueue('report-a', async () => { client.state.calls.push('omit'); });
  client.coordinator.close();
  await cancelled;
  blocker.release();
  await blocking;
  await Promise.resolve();
  assert.equal(client.pending('report-a'), false);
  assert.ok(!client.state.calls.includes('omit'));
});

test('3B.3: deleting the last row refreshes the CTA and keeps the Country icon suppressed until it settles', async () => {
  const client = makeCountryClient();
  const gate = deferred();
  const lastRow = { id: 'ui-1', instanceId: 'inst-a', countryCode: 'SK', employees: '0' };
  const projectionBefore = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: 'answered' })]);
  const deletion = client.enqueue('report-a', async () => {
    const result = await runB8CountryRowDelete({
      row: lastRow,
      tableLocked: false,
      io: {
        deleteInstance: async () => { client.state.calls.push('delete'); await gate.promise; },
        refresh: async () => { client.state.calls.push('refresh'); return true; },
      },
    });
    assert.deepEqual(result, { kind: 'deleted', persisted: true, syncFailed: false });
  });
  // Suppressed while the deletion is running, whatever the last published state.
  assert.equal(client.pending(), true);
  assert.equal(b8CountryStatusIcon({ authoritative: country(projectionBefore), presentation: 'table', suppressed: client.pending() }), null);
  gate.release();
  await deletion;
  await Promise.resolve();
  assert.equal(client.pending(), false);
  assert.deepEqual(client.state.calls, ['delete', 'refresh']);
  // After the refresh publishes, the authoritative state (now Missing) is shown.
  const projectionAfter = publishFromRaw(admitted('report-a', 2), 'report-a', 2, [b8Section({ b8_country: 'missing' })]);
  assert.equal(b8CountryStatusIcon({ authoritative: country(projectionAfter), presentation: 'table', suppressed: client.pending() }), 'missing');
});

// --- Static guards --------------------------------------------------------------------

const clientSource = fs.readFileSync(
  new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

test('client: both maps are published atomically in the existing refreshCta publish event', () => {
  assert.match(clientSource, /normalizeCtaSyntheticCompletionAnswerStates\(section\?\.section_code, section\?\.synthetic_completion_answer_states\)/);
  assert.match(clientSource, /type: 'publish',\n\s*reportId: targetReportId,\n\s*seq,\n\s*sections: ctaCompletionSectionsFrom\(normalizedSections\),\n\s*syntheticSections,\n\s*\}\);/);
  assert.equal(clientSource.split("type: 'publish'").length - 1, 1);
});

test('client: Country operations tracked at both admission points, never twice', () => {
  assert.match(clientSource, /trackB8IconOperation\(targetReportId, 'country', numericCommitCoordinator\.enqueue\(targetReportId, B8_COUNTRY_CHAIN_ID,/);
  assert.match(clientSource, /void trackB8IconOperation\(targetReportId, 'country', done\);\n\s*setNumericFeedback\(key, null\);\n\s*void done\.then\(\(result\) => \{\n\s*if \(!isB8CountryReportActive\(targetReportId\)\) return;/);
  assert.equal(clientSource.split("trackB8IconOperation(targetReportId, 'country',").length - 1, 2);
  // The table-saving counters controlling the switches are unchanged.
  assert.match(clientSource, /const countryTableSaving = isB8CountryTableSaving\(b8CountryTableSavingCounts, reportId\);/);
});

test('client: readiness only on successful hydration / table-state load, report-scoped and reset', () => {
  assert.equal(clientSource.split('setB8CountryRowsHydratedFor(reportId);').length - 1, 2);
  assert.equal(clientSource.split('setB8CountryTableStateLoadedFor(reportId);').length - 1, 1);
  assert.match(clientSource, /setB8CountryRowsHydratedFor\(null\);\n\s*setB8CountryTableStateLoadedFor\(null\);/);
  const failureMessage = clientSource.indexOf("b8country_table: error?.message ?? 'Failed to load country allocation table.'");
  const failure = clientSource.slice(clientSource.lastIndexOf('} catch (error: any) {', failureMessage), failureMessage + 200);
  assert.doesNotMatch(failure, /setB8CountryRowsHydratedFor/);
  assert.match(clientSource, /setB8CountryTableStateLoadedFor\(reportId\);\n\s*\} catch \(error: any\) \{\n\s*if \(cancelled\) return;/);
});

test('client: one Country heading icon from the synthetic state, with every suppression input', () => {
  const start = clientSource.indexOf('// --- B8 Phase 3B.2: authoritative Country status icon');
  const block = clientSource.slice(start, clientSource.indexOf('const formatReadOnlyValue = (', start))
    .split('\n').map((line) => line.replace(/\/\/.*$/, '')).join('\n');
  assert.match(block, /resolveCtaSyntheticCompletionAnswerState\(ctaCompletionProjection, reportId, 'B8', 'b8_country'\)/);
  assert.match(block, /b8CountryRowsHydratedFor === reportId/);
  assert.match(block, /b8CountryTableStateLoadedFor === reportId/);
  assert.match(block, /!b8CountryLoading/);
  assert.match(block, /b8IconOperationCounts\[operationCountKey\(String\(reportId\), b8StatusIconChainId\('country'\)\)\]/);
  assert.match(block, /b8CountrySyncErrorFor === reportId/);
  assert.match(block, /getNumericFeedback\(b8CountryEmployeesDraftId\(row\.id\)\)\?\.kind === 'sync'/);
  assert.match(block, /presentation: countryTableCarrierState === 'na' \? 'na' : countryTableCarrierState === 'omitted' \? 'omitted' : 'table'/);
  assert.doesNotMatch(block, /allocation|\.employees|\.countryCode|answered_count|missing_count/);
  assert.equal(clientSource.split('{renderB8StatusIconSlot(countryStatusIcon)}').length - 1, 1);
  assert.match(clientSource, /<span className="xl:flex xl:min-w-0 xl:items-center xl:gap-1\.5">\n\s*\{renderB8StatusIconSlot\(countryStatusIcon\)\}\n\s*<span className="xl:min-w-0">Workforce by country of employment<\/span>/);
  assert.equal(clientSource.split('countryStatusIcon').length - 1, 2);
});
