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
const {
  b8CountryRecoveryKey,
  b8CountryRecoveryMarkersAfterDelete,
  b8CountryRecoveryMarkersAfterWrite,
  hasB8CountryRecoveryMarker,
  runB8CountryEmployeesCommit,
  runB8CountryRowWrite,
} = countryMod;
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

// --- Phase 3B.4: unresolved row recovery ---------------------------------------------

type RowIo = import('./b8CountryNumeric').B8CountryRowIo;
type AcceptedRow = import('./b8CountryNumeric').B8CountryAcceptedRow;
type WriteResult = import('./b8CountryNumeric').B8CountryWriteResult;
type Markers = import('./b8CountryNumeric').B8CountryRecoveryMarkers;

/** Row-write I/O: the upsert fails; cleanup / read-back as configured. */
const failingIo = (cleanup: string | Error, readBack: { countryCode: string; employees: string } | 'gone' | Error, options: { createFails?: boolean } = {}): RowIo => ({
  create: async () => { if (options.createFails) throw new Error('create failed'); return 'inst-new'; },
  upsert: async () => { throw new Error('upsert failed'); },
  deleteIfOrphaned: async () => { if (cleanup instanceof Error) throw cleanup; return cleanup; },
  readBack: async () => { if (readBack instanceof Error) throw readBack; return readBack; },
  refresh: async () => true,
});
const okIo = (refreshOk = true): RowIo => ({
  create: async () => 'inst-ok', upsert: async (instanceId) => instanceId, deleteIfOrphaned: async () => 'deleted',
  readBack: async () => 'gone', refresh: async () => refreshOk,
});
const blank = (id: string): AcceptedRow => ({ id, instanceId: null, countryCode: '', employees: '' });

test('3B.4: the real runner marks only unresolved / unsynchronized recoveries', async () => {
  const write = (io: RowIo, row: AcceptedRow = blank('ui-1')) => runB8CountryRowWrite({ row, next: { countryCode: 'SK', employees: '3' }, tableLocked: false, rows: [row], io });
  const recoveryOf = (result: WriteResult) => (result.kind === 'not_saved' ? result.recovery ?? null : `kind:${result.kind}`);
  // Failed upsert, failed cleanup, failed read-back: unknown persisted state.
  assert.equal(recoveryOf(await write(failingIo(new Error('x'), new Error('y')))), 'unresolved');
  // Recovered data (read back) or a retained instance, without a CTA refresh.
  assert.equal(recoveryOf(await write(failingIo(new Error('x'), { countryCode: 'SK', employees: '3' }))), 'unsynchronized');
  assert.equal(recoveryOf(await write(failingIo('retained', 'gone'))), 'unsynchronized');
  // Known outcomes: nothing persisted / known cleanup -- no marker.
  assert.equal(recoveryOf(await write(failingIo(new Error('x'), 'gone'))), null);
  assert.equal(recoveryOf(await write(failingIo('deleted', 'gone'))), null);
  assert.equal(recoveryOf(await write(failingIo('not_found', 'gone'))), null);
  assert.equal(recoveryOf(await write(failingIo('deleted', 'gone', { createFails: true }))), null);
  assert.equal(recoveryOf(await write(failingIo('deleted', 'gone'), { id: 'ui-1', instanceId: 'inst-a', countryCode: 'SK', employees: '1' })), null);
  // Ordinary refused / unchanged / local inputs never carry recovery information.
  const other: AcceptedRow = { id: 'ui-2', instanceId: 'inst-b', countryCode: 'SK', employees: '1' };
  assert.equal(recoveryOf(await runB8CountryRowWrite({ row: blank('ui-1'), next: { countryCode: 'SK', employees: '' }, tableLocked: false, rows: [blank('ui-1'), other], io: okIo() })), 'kind:refused');
  assert.equal(recoveryOf(await runB8CountryRowWrite({ row: other, next: { countryCode: 'SK', employees: '1' }, tableLocked: false, rows: [other], io: okIo() })), 'kind:unchanged');
  assert.equal(recoveryOf(await runB8CountryRowWrite({ row: blank('ui-1'), next: { countryCode: '', employees: '' }, tableLocked: false, rows: [blank('ui-1')], io: okIo() })), 'kind:unchanged');
  assert.equal(recoveryOf(await runB8CountryEmployeesCommit({ row: blank('ui-1'), canonical: '4', tableLocked: false, rows: [blank('ui-1')], io: okIo() })), 'kind:refused');
  assert.equal(recoveryOf(await write(okIo(), blank('ui-1'))), 'kind:saved');
});

/** Client settlement in miniature: the real runner on the real chain, then applyB8CountryWriteResult's marker update. */
const makeRecoveryClient = () => {
  const client = makeCountryClient();
  const view = { rows: [blank('ui-1'), { id: 'ui-2', instanceId: 'inst-b', countryCode: 'CZ', employees: '2' }] as AcceptedRow[], markers: {} as Markers };
  const write = (rowId: string, next: { countryCode: string; employees: string }, io: RowIo) => {
    const reportId = client.state.activeReportId;
    return client.enqueue(reportId, async () => {
      const row = view.rows.find((candidate) => candidate.id === rowId) ?? null;
      const result = await runB8CountryRowWrite({ row, next, tableLocked: false, rows: view.rows, io });
      if (client.state.activeReportId !== reportId) return; // applyB8CountryWriteResult: inactive report -> nothing
      const rowPresent = view.rows.some((candidate) => candidate.id === rowId);
      view.markers = b8CountryRecoveryMarkersAfterWrite({ markers: view.markers, reportId, rowId, rowPresent, result });
    });
  };
  const icon = (projection: Projection) => b8CountryStatusIcon({
    authoritative: country(projection, client.state.activeReportId),
    presentation: 'table',
    suppressed: client.pending() || hasB8CountryRecoveryMarker(view.markers, client.state.activeReportId, view.rows),
  });
  return { client, view, write, icon };
};

test('3B.4: after an unresolved recovery settles, the previous Answered / Missing icon stays suppressed', async () => {
  for (const previous of ['answered', 'missing'] as const) {
    const { client, view, write, icon } = makeRecoveryClient();
    const projection = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: previous })]);
    assert.equal(icon(projection), previous);
    await write('ui-1', { countryCode: 'SK', employees: '3' }, failingIo(new Error('x'), new Error('y')));
    await Promise.resolve();
    assert.equal(client.pending(), false);
    assert.deepEqual(view.markers, { [b8CountryRecoveryKey('report-a', 'ui-1')]: true });
    assert.equal(icon(projection), null, previous);
  }
});

test('3B.4: known successful cleanup and ordinary failures leave no suppression', async () => {
  const { view, write, icon } = makeRecoveryClient();
  const projection = publishFromRaw(admitted('report-a'), 'report-a', 1, [b8Section({ b8_country: 'answered' })]);
  await write('ui-1', { countryCode: 'SK', employees: '3' }, failingIo('deleted', 'gone'));
  await write('ui-2', { countryCode: 'CZ', employees: '9' }, failingIo('deleted', 'gone'));
  await Promise.resolve();
  assert.deepEqual(view.markers, {});
  assert.equal(icon(projection), 'answered');
});

test('3B.4: an unrelated row, or a save without synchronization, never clears the marker; the row\'s own synchronized save does', async () => {
  const { view, write, icon } = makeRecoveryClient();
  await write('ui-1', { countryCode: 'SK', employees: '3' }, failingIo('retained', 'gone'));
  assert.equal(Object.keys(view.markers).length, 1);
  // Unrelated successful row operation.
  await write('ui-2', { countryCode: 'CZ', employees: '5' }, okIo());
  assert.equal(Object.keys(view.markers).length, 1);
  // The same row saved, but the CTA refresh failed.
  view.rows = view.rows.map((row) => (row.id === 'ui-1' ? { ...row, instanceId: 'inst-new' } : row));
  await write('ui-1', { countryCode: 'SK', employees: '4' }, okIo(false));
  assert.equal(Object.keys(view.markers).length, 1);
  // The same row's confirmed, synchronized write.
  await write('ui-1', { countryCode: 'SK', employees: '6' }, okIo());
  await Promise.resolve();
  assert.deepEqual(view.markers, {});
  const republished = publishFromRaw(admitted('report-a', 2), 'report-a', 2, [b8Section({ b8_country: 'answered' })]);
  assert.equal(icon(republished), 'answered');
});

test('3B.4: confirmed deletion of the marked row clears it; another row\'s deletion does not', () => {
  const markers: Markers = { [b8CountryRecoveryKey('report-a', 'ui-1')]: true };
  const deleted = { kind: 'deleted' as const, persisted: true, syncFailed: false };
  assert.deepEqual(b8CountryRecoveryMarkersAfterDelete({ markers, reportId: 'report-a', rowId: 'ui-2', result: deleted }), markers);
  assert.deepEqual(b8CountryRecoveryMarkersAfterDelete({ markers, reportId: 'report-a', rowId: 'ui-1', result: { kind: 'not_saved', message: 'x' } }), markers);
  assert.deepEqual(b8CountryRecoveryMarkersAfterDelete({ markers, reportId: 'report-a', rowId: 'ui-1', result: deleted }), {});
});

test('3B.4: navigation -- stale settlements never mark; markers never leak across reports; rehydration restores the icon', async () => {
  const { client, view, write, icon } = makeRecoveryClient();
  const gate = deferred();
  const stale = write('ui-1', { countryCode: 'SK', employees: '3' }, {
    ...failingIo(new Error('x'), new Error('y')),
    upsert: async () => { await gate.promise; throw new Error('upsert failed'); },
  });
  // Navigate away while the write runs: its settlement applies to no view.
  client.state.activeReportId = 'report-b';
  gate.release();
  await stale;
  assert.deepEqual(view.markers, {});
  // A row removed from the view (rehydrated with new ids) is never marked.
  assert.deepEqual(b8CountryRecoveryMarkersAfterWrite({
    markers: {}, reportId: 'report-a', rowId: 'ui-old', rowPresent: false,
    result: { kind: 'not_saved', message: 'x', patch: null, recovery: 'unresolved' },
  }), {});
  // A marker of report A never suppresses report B.
  const markersA: Markers = { [b8CountryRecoveryKey('report-a', 'ui-1')]: true };
  assert.equal(hasB8CountryRecoveryMarker(markersA, 'report-b', view.rows), false);
  assert.equal(hasB8CountryRecoveryMarker(markersA, 'report-a', view.rows), true);
  // Rehydration (navigation resets the markers; rows get fresh ids) with a current projection.
  client.state.activeReportId = 'report-a';
  view.markers = {};
  view.rows = [{ id: 'ui-fresh', instanceId: 'inst-new', countryCode: 'SK', employees: '3' }];
  const current = publishFromRaw(admitted('report-a', 5), 'report-a', 5, [b8Section({ b8_country: 'answered' })]);
  assert.equal(icon(current), 'answered');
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

test('3B.4 client: recovery markers from actual outcomes, reset on navigation, in the icon suppression', () => {
  assert.match(clientSource, /const \[b8CountryRecoveryMarkers, setB8CountryRecoveryMarkers\] = useState<B8CountryRecoveryMarkers>\(\{\}\);/);
  assert.match(clientSource, /setB8CountryTableStateLoadedFor\(null\);\n\s*setB8CountryRecoveryMarkers\(\{\}\);/);
  assert.match(clientSource, /const rowPresent = b8CountryRowsRef\.current\.some\(\(candidate\) => candidate\.id === rowId\);\n\s*setB8CountryRecoveryMarkers\(\(prev\) => b8CountryRecoveryMarkersAfterWrite\(\{\n\s*markers: prev, reportId: targetReportId, rowId, rowPresent, result,/);
  assert.match(clientSource, /setB8CountryRecoveryMarkers\(\(prev\) => b8CountryRecoveryMarkersAfterDelete\(\{\n\s*markers: prev, reportId: targetReportId, rowId, result,/);
  assert.match(clientSource, /\|\| hasB8CountryRecoveryMarker\(b8CountryRecoveryMarkers, reportId, b8CountryRows\);/);
  // The marker update sits after the inactive-report guard of applyB8CountryWriteResult.
  const apply = clientSource.slice(clientSource.indexOf('const applyB8CountryWriteResult = ('), clientSource.indexOf('const dropB8CountryDraft = ('));
  assert.ok(apply.indexOf('if (!isB8CountryReportActive(targetReportId)) return;') < apply.indexOf('b8CountryRecoveryMarkersAfterWrite'));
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
