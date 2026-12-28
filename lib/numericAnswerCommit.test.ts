/**
 * Tests for lib/numericAnswerCommit.ts (P3A.1, shared flat numeric commits).
 *
 *   node --test lib/numericAnswerCommit.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import type { NumericCommitRequest, NumericSaveOutcome } from './numericAnswerCommit';

// numericAnswerCommit.ts imports its siblings without an extension (as the
// Next.js bundler expects); Node's ESM resolver needs one, so register a
// local resolve hook. module.registerHooks exists at runtime in
// Node >= 22.15; the installed @types/node predates it.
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

// @ts-expect-error -- Node's native TypeScript runner needs the explicit .ts
// extension, which this tsconfig does not enable; type checking of the
// imported module is unaffected.
const mod: typeof import('./numericAnswerCommit') = await import('./numericAnswerCommit.ts');
const {
  NUMERIC_INPUT_INVALID_MESSAGE,
  NUMERIC_INPUT_PRECISION_MESSAGE,
  NumericCommitChainClosedError,
  NumericCommitCoordinator,
  isRefusedNonFiniteNumericValue,
  planNumericCommitSettlement,
  reportScopedUpdate,
  resolveNumericAnswerCommit,
} = mod;

const R1 = 'report-1';
const R2 = 'report-2';
const Q = 'question-1';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** A controllable stand-in for saveAnswer(): every write is held until released. */
const makeWriter = () => {
  const calls: string[] = [];
  const held: { canonical: string; settle: ReturnType<typeof deferred<NumericSaveOutcome>> }[] = [];
  const write = (canonical: string) => {
    calls.push(canonical);
    const settle = deferred<NumericSaveOutcome>();
    held.push({ canonical, settle });
    return settle.promise;
  };
  return { calls, held, write };
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const request = (
  overrides: Partial<NumericCommitRequest> & Pick<NumericCommitRequest, 'rawText' | 'write'>,
): NumericCommitRequest => ({
  reportId: R1,
  questionId: Q,
  acceptedText: '',
  directAdmission: false,
  isReportActive: () => true,
  ...overrides,
});

// --- Resolution -----------------------------------------------------------

test('resolve: decimal comma and dot, supported grouping spaces', () => {
  const cases: [string, string, number][] = [
    ['12,5', '12.5', 12.5],
    ['12.5', '12.5', 12.5],
    ['1 234 567,89', '1234567.89', 1234567.89],
    ['1 234,5', '1234.5', 1234.5],
    ['1 234.5', '1234.5', 1234.5],
    ['1 234', '1234', 1234],
    ['-3,25', '-3.25', -3.25],
    ['−3,25', '-3.25', -3.25],
    [',5', '0.5', 0.5],
    ['0.30000000000000004', '0.30000000000000004', 0.30000000000000004],
  ];
  for (const [raw, canonical, value] of cases) {
    assert.deepEqual(resolveNumericAnswerCommit(raw), { kind: 'value', canonical, value }, raw);
  }
});

test('resolve: empty, zero, malformed and incomplete inputs', () => {
  assert.deepEqual(resolveNumericAnswerCommit(''), { kind: 'empty' });
  assert.deepEqual(resolveNumericAnswerCommit('   '), { kind: 'empty' });
  assert.deepEqual(resolveNumericAnswerCommit(undefined), { kind: 'empty' });
  for (const zero of ['0', '0,0', '-0', '0.000']) {
    const r = resolveNumericAnswerCommit(zero);
    assert.equal(r.kind, 'value', zero);
    assert.equal(r.kind === 'value' && r.value, 0, zero);
  }
  for (const bad of ['abc', '12a', '1,2.3', '1.234,5', '1.2.3', '12 34', '1  234', '1 23', '1e3', '0x10', 'Infinity', '-', ',', '1,', '--1', '1-']) {
    assert.deepEqual(resolveNumericAnswerCommit(bad), { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE }, bad);
  }
});

test('resolve: exact transport rejects precision loss', () => {
  for (const tooPrecise of ['12345678901234567890', '1.00000000000000001', '0,1000000000000000055511151231257827']) {
    assert.deepEqual(resolveNumericAnswerCommit(tooPrecise), { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE }, tooPrecise);
  }
  assert.deepEqual(resolveNumericAnswerCommit('9007199254740993'), { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE });
  assert.deepEqual(resolveNumericAnswerCommit('9007199254740992'), { kind: 'value', canonical: '9007199254740992', value: 9007199254740992 });
});

test('resolve: trusted hydrated numbers only when equal to the accepted value', () => {
  assert.deepEqual(resolveNumericAnswerCommit('1e-7', '1e-7'), { kind: 'value', canonical: '1e-7', value: 1e-7 });
  assert.deepEqual(resolveNumericAnswerCommit('1.5e+21', '1.5e+21'), { kind: 'value', canonical: '1.5e+21', value: 1.5e21 });
  // A draft is never trusted: no accepted value, a different accepted value,
  // or accepted text that is not a genuine number serialization.
  assert.equal(resolveNumericAnswerCommit('1e-7').kind, 'invalid');
  assert.equal(resolveNumericAnswerCommit('1e-7', '2e-7').kind, 'invalid');
  assert.equal(resolveNumericAnswerCommit('1e21', '1e+21').kind, 'invalid');
  assert.equal(resolveNumericAnswerCommit('0x10', '0x10').kind, 'invalid');
  assert.equal(resolveNumericAnswerCommit('1e3', '1e3').kind, 'invalid');
  // Ordinary accepted values still go through the parser.
  assert.deepEqual(resolveNumericAnswerCommit('25', '25'), { kind: 'value', canonical: '25', value: 25 });
});

// --- Legacy saveAnswer() guard -------------------------------------------

test('guard: non-finite numeric values from legacy callers are refused', () => {
  for (const [type, value] of [
    ['number', 'abc'],
    ['numeric', '12,5'],
    ['integer', '1 234'],
    ['number', 'Infinity'],
    ['number', '-Infinity'],
    ['number', '1e400'],
    ['NUMBER', '12,5'],
  ] as const) {
    assert.equal(isRefusedNonFiniteNumericValue(type, value), true, `${type} ${value}`);
  }
});

test('guard: existing legacy behaviour is otherwise unchanged', () => {
  for (const [type, value] of [
    ['number', ''],
    ['number', '   '],
    ['number', undefined],
    ['number', null],
    ['number', '12'],
    ['number', ' 12 '],
    ['number', '-3.5'],
    ['number', '1e3'],
    ['integer', '2.5'],
    ['number', true],
    ['text', 'abc'],
    ['boolean', 'maybe'],
    ['date', 'x'],
  ] as const) {
    assert.equal(isRefusedNonFiniteNumericValue(type, value), false, `${type} ${String(value)}`);
  }
});

// --- Coordinator ----------------------------------------------------------

/** Settles once every queued microtask / immediate has run. */
const settled = async () => {
  for (let i = 0; i < 5; i += 1) await flush();
};

test('invalid input causes no persistence, recompute or refresh', () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const start = coordinator.commit(request({ rawText: '12,5abc', write: writer.write }));
  assert.equal(start.done, null);
  assert.deepEqual(start.resolution, { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE });
  assert.deepEqual(writer.calls, []);
  assert.equal(coordinator.isBusy(R1, Q), false);
});

test('valid input is written as its canonical decimal; empty clears with ""', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const a = coordinator.commit(request({ rawText: '1 234 567,89', write: writer.write }));
  assert.deepEqual(writer.calls, ['1234567.89']);
  writer.held[0].settle.resolve({ status: 'saved' });
  assert.deepEqual(await a.done, { status: 'saved', latest: true, reportActive: true });
  const b = coordinator.commit(request({ rawText: '  ', write: writer.write }));
  await settled();
  assert.deepEqual(writer.calls, ['1234567.89', '']);
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.deepEqual(await b.done, { status: 'saved', latest: true, reportActive: true });
});

test('a saved value survives invalid input and failed saves (draft kept, no accepted change)', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  let accepted = '25';
  const apply = async (start: ReturnType<typeof coordinator.commit>, written: string) => {
    if (!start.done) return null;
    const result = await start.done;
    if (result.status === 'saved' || result.status === 'saved_sync_failed') accepted = written;
    return planNumericCommitSettlement(result);
  };

  coordinator.noteEdit(R1, Q);
  const invalid = coordinator.commit(request({ rawText: 'abc', acceptedText: accepted, write: writer.write }));
  assert.equal(await apply(invalid, 'abc'), null, 'invalid input never reaches a write');
  assert.equal(accepted, '25');

  coordinator.noteEdit(R1, Q);
  const failing = coordinator.commit(request({ rawText: '30', acceptedText: accepted, write: writer.write }));
  writer.held[0].settle.resolve({ status: 'not_saved' });
  assert.deepEqual(await apply(failing, '30'), { clearDraft: false, feedback: 'keep' });
  assert.equal(accepted, '25');

  const throwing = coordinator.commit(request({ rawText: '31', acceptedText: accepted, write: () => Promise.reject(new Error('network')) }));
  assert.deepEqual(await throwing.done, { status: 'not_saved', latest: true, reportActive: true });
  assert.equal(accepted, '25');
  assert.deepEqual(writer.calls, ['30']);
});

test('the draft is not replaced before persistence succeeds', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  coordinator.noteEdit(R1, Q);
  const start = coordinator.commit(request({ rawText: '40', write: writer.write }));
  let resolved = false;
  void start.done!.then(() => { resolved = true; });
  await settled();
  assert.equal(resolved, false, 'nothing settles (and no draft is cleared) while the write is pending');
  writer.held[0].settle.resolve({ status: 'saved' });
  assert.deepEqual(planNumericCommitSettlement(await start.done!), { clearDraft: true, feedback: 'none' });
});

test('an older completion cannot overwrite a newer draft', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  coordinator.noteEdit(R1, Q);
  const older = coordinator.commit(request({ rawText: '10', write: writer.write }));
  coordinator.noteEdit(R1, Q); // the user keeps typing while the save runs
  writer.held[0].settle.resolve({ status: 'saved' });
  const result = await older.done!;
  assert.deepEqual(result, { status: 'saved', latest: false, reportActive: true });
  assert.deepEqual(planNumericCommitSettlement(result), { clearDraft: false, feedback: 'keep' });
  // An edit of another question or report does not make it stale.
  const other = coordinator.commit(request({ rawText: '11', write: writer.write }));
  coordinator.noteEdit(R1, 'question-2');
  coordinator.noteEdit(R2, Q);
  await settled();
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await other.done!).latest, true);
});

test('overlapping non-B3 commits of one report/question write in order', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const first = coordinator.commit(request({ rawText: '1', write: writer.write }));
  const second = coordinator.commit(request({ rawText: '2', write: writer.write }));
  const third = coordinator.commit(request({ rawText: '3', write: writer.write }));
  await settled();
  assert.deepEqual(writer.calls, ['1'], 'later writes wait for the earlier one');
  writer.held[0].settle.resolve({ status: 'not_saved' });
  await settled();
  assert.deepEqual(writer.calls, ['1', '2'], 'a failed write does not block the next');
  writer.held[1].settle.resolve({ status: 'saved' });
  await settled();
  assert.deepEqual(writer.calls, ['1', '2', '3']);
  writer.held[2].settle.resolve({ status: 'saved' });
  assert.equal((await first.done!).status, 'not_saved');
  assert.equal((await second.done!).status, 'saved');
  assert.equal((await third.done!).status, 'saved');
  await settled();
  assert.equal(coordinator.isBusy(R1, Q), false);
});

test('different questions and reports are not serialized against each other', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  coordinator.commit(request({ rawText: '1', write: writer.write }));
  coordinator.commit(request({ rawText: '2', questionId: 'question-2', write: writer.write }));
  coordinator.commit(request({ rawText: '3', reportId: R2, write: writer.write }));
  assert.deepEqual(writer.calls, ['1', '2', '3']);
});

/**
 * One shared chain: numeric commits plus answer-state operations admitted
 * through enqueue(), as toggleNA / toggleSensitive do for migrated non-B3
 * questions. The barrier stands in for the component's forced render.
 */
const makeChain = () => {
  const events: string[] = [];
  const coordinator = new NumericCommitCoordinator({
    beforeQueuedOperation: async () => {
      events.push('barrier');
    },
  });
  const writer = makeWriter();
  const commit = (raw: string) => coordinator.commit(request({
    rawText: raw,
    write: (canonical) => {
      events.push(`write ${canonical}`);
      return writer.write(canonical).then((outcome) => {
        events.push(`write ${canonical} ${outcome.status}`);
        return outcome;
      });
    },
  }));
  const answerState = (label: string, outcome: () => Promise<void> = async () => {}) => coordinator.enqueue(R1, Q, async () => {
    events.push(`${label} start`);
    await outcome();
    events.push(`${label} done`);
  });
  return { coordinator, events, writer, commit, answerState };
};

test('numeric A -> N/A -> numeric B: executed strictly in request order', async () => {
  const { events, writer, commit, answerState } = makeChain();
  const a = commit('1');
  const naGate = deferred<void>();
  const na = answerState('N/A', () => naGate.promise);
  const b = commit('2');
  await settled();
  assert.deepEqual(events, ['write 1'], 'N/A and B are reserved behind A');
  writer.held[0].settle.resolve({ status: 'saved' });
  await settled();
  assert.deepEqual(events.slice(1), ['write 1 saved', 'barrier', 'N/A start'], 'N/A runs next, after the barrier');
  assert.equal(writer.calls.length, 1, 'B cannot overtake the waiting N/A');
  naGate.resolve();
  await na;
  await settled();
  assert.deepEqual(events.slice(4), ['N/A done', 'barrier', 'write 2']);
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await a.done!).status, 'saved');
  assert.equal((await b.done!).status, 'saved');
});

test('numeric A -> Omit -> remove Omit (subsequent permitted action) -> numeric C', async () => {
  const { events, writer, commit, answerState } = makeChain();
  commit('5');
  const omitOn = answerState('Omit on');
  const omitOff = answerState('Omit off');
  const c = commit('6');
  writer.held[0].settle.resolve({ status: 'saved' });
  await omitOn;
  await omitOff;
  await settled();
  writer.held[1].settle.resolve({ status: 'saved' });
  await c.done;
  assert.deepEqual(events, [
    'write 5', 'write 5 saved',
    'barrier', 'Omit on start', 'Omit on done',
    'barrier', 'Omit off start', 'Omit off done',
    'barrier', 'write 6', 'write 6 saved',
  ]);
});

test('a failed preceding operation does not block or reorder the chain', async () => {
  const { events, writer, commit, answerState } = makeChain();
  commit('7');
  const na = answerState('N/A', async () => { throw new Error('toggle failed'); });
  const b = commit('8');
  writer.held[0].settle.reject(new Error('network'));
  await assert.rejects(na, /toggle failed/);
  await settled();
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.deepEqual(await b.done, { status: 'saved', latest: true, reportActive: true });
  assert.deepEqual(events, [
    'write 7',
    'barrier', 'N/A start',
    'barrier', 'write 8', 'write 8 saved',
  ]);
});

test('an idle chain starts an operation synchronously, without the barrier', () => {
  const { events, commit, answerState } = makeChain();
  void answerState('N/A');
  assert.deepEqual(events, ['N/A start']);
  const { events: events2, commit: commit2 } = makeChain();
  commit2('9');
  assert.deepEqual(events2, ['write 9']);
  void commit;
});

test('independent questions and reports remain independent', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  coordinator.commit(request({ rawText: '1', write: writer.write }));
  coordinator.commit(request({ rawText: '2', questionId: 'question-2', write: writer.write }));
  coordinator.commit(request({ rawText: '3', reportId: R2, write: writer.write }));
  let otherToggleRan = false;
  await coordinator.enqueue(R1, 'question-3', async () => { otherToggleRan = true; });
  assert.deepEqual(writer.calls, ['1', '2', '3']);
  assert.equal(otherToggleRan, true, 'another question\'s N/A is not held behind question-1');
});

test('a report change does not redirect pending writes', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  let activeReport = R1;
  const isReportActive = (reportId: string) => reportId === activeReport;
  const first = coordinator.commit(request({ rawText: '5', isReportActive, write: writer.write }));
  const queued = coordinator.commit(request({ rawText: '6', isReportActive, write: writer.write }));
  activeReport = R2; // the user opens another report while the first write runs
  writer.held[0].settle.resolve({ status: 'saved' });
  const firstResult = await first.done!;
  assert.equal(firstResult.status, 'saved', 'the admitted write completes for its own report');
  assert.deepEqual(planNumericCommitSettlement(firstResult), { clearDraft: false, feedback: 'keep' }, 'report B untouched');
  assert.deepEqual(await queued.done!, { status: 'skipped', latest: true, reportActive: false });
  assert.deepEqual(writer.calls, ['5'], 'the queued write never runs against the new report');

  const late = coordinator.commit(request({ rawText: '7', isReportActive, write: writer.write }));
  assert.deepEqual(await late.done!, { status: 'skipped', latest: true, reportActive: false });
  assert.deepEqual(writer.calls, ['5']);
});

test('report switch during a failed save: report B\'s drafts, errors and saving state are untouched', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  let activeReport: string | null = R1;
  const isReportActive = (reportId: string) => reportId === activeReport;
  // UI state of the view (keyed by question only, like savingById / errorById).
  const ui = { saving: {} as Record<string, boolean>, error: {} as Record<string, string | null> };
  const start = coordinator.commit(request({
    rawText: '12',
    isReportActive,
    write: async (canonical) => {
      // saveAnswer() for a migrated commit: every UI update is report-scoped.
      const scoped = reportScopedUpdate(R1, () => activeReport);
      scoped(() => { ui.saving[Q] = true; });
      const outcome = await writer.write(canonical);
      scoped(() => {
        ui.saving[Q] = false;
        if (outcome.status === 'not_saved') ui.error[Q] = 'Save failed';
      });
      return outcome;
    },
  }));
  assert.equal(ui.saving[Q], true);
  activeReport = R2;
  ui.saving = {}; // report B's own view state
  writer.held[0].settle.resolve({ status: 'not_saved' });
  const result = await start.done!;
  assert.deepEqual(result, { status: 'not_saved', latest: true, reportActive: false });
  assert.deepEqual(ui, { saving: {}, error: {} }, 'no saving indicator or error leaks into report B');
  assert.deepEqual(planNumericCommitSettlement(result), { clearDraft: false, feedback: 'keep' });
});

test('report switch during synchronization: the write stands, report B gets no feedback', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  let activeReport: string | null = R1;
  coordinator.noteEdit(R1, Q);
  const start = coordinator.commit(request({ rawText: '1 000', isReportActive: (id) => id === activeReport, write: writer.write }));
  activeReport = R2;
  writer.held[0].settle.resolve({ status: 'saved_sync_failed' });
  const result = await start.done!;
  assert.equal(result.status, 'saved_sync_failed', 'persisted for report A');
  assert.equal(result.reportActive, false);
  assert.deepEqual(planNumericCommitSettlement(result), { clearDraft: false, feedback: 'keep' });
  assert.deepEqual(writer.calls, ['1000'], 'never re-sent, never redirected');
});

test('reportScopedUpdate: runs only for the active report; legacy callers always run', () => {
  let active: string | null = R1;
  const ran: string[] = [];
  const scoped = reportScopedUpdate(R1, () => active);
  scoped(() => ran.push('a'));
  active = R2;
  scoped(() => ran.push('b'));
  active = null;
  scoped(() => ran.push('c'));
  const legacy = reportScopedUpdate(undefined, () => active);
  legacy(() => ran.push('legacy'));
  assert.deepEqual(ran, ['a', 'legacy']);
});

test('B3 sources: written synchronously in admission order, never chained', async () => {
  const { coordinator, events, writer, answerState } = makeChain();
  coordinator.commit(request({ rawText: '12,5', directAdmission: true, write: writer.write }));
  assert.deepEqual(writer.calls, ['12.5'], 'admitted to the B3 queue during commit() itself');
  coordinator.commit(request({ rawText: '13', directAdmission: true, write: writer.write }));
  assert.deepEqual(writer.calls, ['12.5', '13'], 'not held behind the first write; the B3 queue orders them');
  assert.equal(coordinator.isBusy(R1, Q), false, 'B3 writes never occupy the shared chain');
  void answerState('unrelated');
  assert.deepEqual(events, ['unrelated start'], 'nothing in the shared chain waits for B3 writes');
});

test('successful persistence followed by a failed synchronization remains a successful persistence', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  coordinator.noteEdit(R1, Q);
  const start = coordinator.commit(request({ rawText: '1 000', write: writer.write }));
  writer.held[0].settle.resolve({ status: 'saved_sync_failed' });
  const result = await start.done!;
  assert.deepEqual(result, { status: 'saved_sync_failed', latest: true, reportActive: true });
  const plan = planNumericCommitSettlement(result);
  assert.equal(plan.clearDraft, true, 'the accepted value stands; the draft is not restored or kept');
  assert.equal(plan.feedback, 'sync', 'separate synchronization feedback, not "not saved"');
  assert.deepEqual(writer.calls, ['1000'], 'no automatic retry of the write');
});

// --- Scope and lifecycle (P3A.1 scope correction) --------------------------

test('only fields registered by a migrated rendering path are migrated', () => {
  const coordinator = new NumericCommitCoordinator();
  assert.equal(coordinator.isMigratedField(R1, Q), false, 'legacy / specialised fields are not migrated');
  coordinator.registerMigratedField(R1, Q);
  coordinator.registerMigratedField(R1, Q); // re-render: idempotent
  assert.equal(coordinator.isMigratedField(R1, Q), true);
  assert.equal(coordinator.isMigratedField(R1, 'question-2'), false, 'per question');
  assert.equal(coordinator.isMigratedField(R2, Q), false, 'per report');
});

test('close(): an operation waiting on a barrier that never completes is abandoned, not left pending', async () => {
  const neverRenders = new Promise<void>(() => {});
  const coordinator = new NumericCommitCoordinator({ beforeQueuedOperation: () => neverRenders });
  const writer = makeWriter();
  const ran: string[] = [];
  coordinator.commit(request({ rawText: '1', write: writer.write }));
  const toggle = coordinator.enqueue(R1, Q, async () => { ran.push('toggle'); });
  const queuedCommit = coordinator.commit(request({ rawText: '2', write: writer.write }));
  writer.held[0].settle.resolve({ status: 'saved' });
  await settled(); // the toggle now waits on the barrier, forever
  assert.deepEqual(ran, []);
  coordinator.close(); // the view unmounts
  await assert.rejects(toggle, NumericCommitChainClosedError);
  assert.deepEqual(await queuedCommit.done, { status: 'skipped', latest: true, reportActive: true });
  assert.deepEqual(ran, [], 'the abandoned answer-state action never runs');
  assert.deepEqual(writer.calls, ['1'], 'no write after the view is gone');
  await settled();
  assert.equal(coordinator.isBusy(R1, Q), false, 'nothing stays pending');
});

test('close(): a running operation finishes; nothing new is admitted until reopen()', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const running = coordinator.commit(request({ rawText: '3', write: writer.write }));
  coordinator.close();
  writer.held[0].settle.resolve({ status: 'saved' });
  assert.equal((await running.done!).status, 'saved', 'an admitted, running write is not cut off');
  let ran = false;
  await assert.rejects(coordinator.enqueue(R1, Q, async () => { ran = true; }), NumericCommitChainClosedError);
  const late = coordinator.commit(request({ rawText: '4', write: writer.write }));
  assert.deepEqual(await late.done, { status: 'skipped', latest: true, reportActive: true });
  assert.equal(ran, false);
  assert.deepEqual(writer.calls, ['3']);
  coordinator.reopen(); // React re-runs the mount effect
  await coordinator.enqueue(R1, Q, async () => { ran = true; });
  assert.equal(ran, true);
});

test('no deadlock: queued operations never wait on their own chain; other chains run freely', async () => {
  const { coordinator, events, writer, commit } = makeChain();
  commit('1');
  const toggle = coordinator.enqueue(R1, Q, async () => {
    events.push('toggle');
    // An admitted action touching another question's chain completes.
    await coordinator.enqueue(R1, 'question-2', async () => { events.push('other'); });
  });
  writer.held[0].settle.resolve({ status: 'saved' });
  await toggle;
  assert.deepEqual(events, ['write 1', 'write 1 saved', 'barrier', 'toggle', 'other']);
  await settled();
  assert.equal(coordinator.isBusy(R1, Q), false);
  assert.equal(coordinator.isBusy(R1, 'question-2'), false);
});

// --- Lifecycle cancellation (Copilot review scenarios) ---------------------

/** Observes a promise from the moment it exists (as the component's callers do). */
const observe = (promise: Promise<unknown>) => {
  const seen = { state: 'pending' as 'pending' | 'fulfilled' | 'rejected', error: undefined as unknown };
  promise.then(() => { seen.state = 'fulfilled'; }, (error: unknown) => { seen.state = 'rejected'; seen.error = error; });
  return seen;
};

test('close() settles queued operations immediately while the preceding write is still running', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const ran: string[] = [];
  const a = coordinator.commit(request({ rawText: '1', write: writer.write }));
  const toggle = coordinator.enqueue(R1, Q, async () => { ran.push('toggle'); });
  const b = coordinator.commit(request({ rawText: '2', write: writer.write }));
  const aSeen = observe(a.done!);
  const toggleSeen = observe(toggle);
  const bSeen = observe(b.done!);
  coordinator.close();
  await flush();
  // Write A is still in flight -- the queued operations are settled anyway.
  assert.equal(aSeen.state, 'pending', 'the running write is not cut off');
  assert.equal(toggleSeen.state, 'rejected');
  assert.ok(toggleSeen.error instanceof NumericCommitChainClosedError);
  assert.equal(bSeen.state, 'fulfilled');
  assert.deepEqual(await b.done, { status: 'skipped', latest: true, reportActive: true });
  writer.held[0].settle.resolve({ status: 'saved' });
  assert.equal((await a.done!).status, 'saved');
  await settled();
  assert.deepEqual(ran, [], 'the cancelled toggle never runs');
  assert.deepEqual(writer.calls, ['1'], 'the cancelled write is never sent');
  assert.equal(coordinator.isBusy(R1, Q), false);
});

test('immediate close/reopen never reactivates cancelled operations; a new one waits for the running write', async () => {
  const { coordinator, events, writer, commit } = makeChain();
  const a = commit('1');
  const cancelledToggle = coordinator.enqueue(R1, Q, async () => { events.push('cancelled toggle'); });
  const cancelledCommit = commit('2');
  coordinator.close();
  coordinator.reopen(); // React re-runs the mount effect right away
  await assert.rejects(cancelledToggle, NumericCommitChainClosedError);
  assert.equal((await cancelledCommit.done!).status, 'skipped');

  // A new operation admitted while write A is still running.
  const fresh = commit('3');
  await settled();
  assert.deepEqual(writer.calls, ['1'], 'the new write does not overtake write A');
  writer.held[0].settle.resolve({ status: 'saved' });
  assert.equal((await a.done!).status, 'saved');
  await settled();
  assert.deepEqual(writer.calls, ['1', '3'], 'only the new write runs after A; cancelled ones stay cancelled');
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await fresh.done!).status, 'saved');
  assert.deepEqual(events, ['write 1', 'write 1 saved', 'barrier', 'write 3', 'write 3 saved']);
});

test('an operation cancelled while waiting for the render barrier stays cancelled after reopen()', async () => {
  const barrier = deferred<void>();
  const coordinator = new NumericCommitCoordinator({ beforeQueuedOperation: () => barrier.promise });
  const writer = makeWriter();
  const ran: string[] = [];
  coordinator.commit(request({ rawText: '1', write: writer.write }));
  const toggle = coordinator.enqueue(R1, Q, async () => { ran.push('toggle'); });
  writer.held[0].settle.resolve({ status: 'saved' });
  await settled(); // the toggle is now waiting for the barrier
  coordinator.close();
  await assert.rejects(toggle, NumericCommitChainClosedError);
  coordinator.reopen();
  barrier.resolve(); // the barrier completes after the reopen
  await settled();
  assert.deepEqual(ran, [], 'never executed later');
  assert.equal(coordinator.isBusy(R1, Q), false);
  let fresh = false;
  await coordinator.enqueue(R1, Q, async () => { fresh = true; });
  assert.equal(fresh, true, 'new admissions work after reopen');
});

test('several cancelled operations: a new operation still waits only for the running write', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  coordinator.commit(request({ rawText: '1', write: writer.write }));
  const queued = [
    coordinator.commit(request({ rawText: '2', write: writer.write })),
    coordinator.commit(request({ rawText: '3', write: writer.write })),
  ];
  coordinator.close();
  for (const q of queued) assert.equal((await q.done!).status, 'skipped');
  coordinator.reopen();
  const fresh = coordinator.commit(request({ rawText: '4', write: writer.write }));
  await settled();
  assert.deepEqual(writer.calls, ['1']);
  writer.held[0].settle.resolve({ status: 'not_saved' });
  await settled();
  assert.deepEqual(writer.calls, ['1', '4']);
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await fresh.done!).status, 'saved');
});

test('close() does not affect other fields\' running operations or B3 direct writes', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const other = coordinator.commit(request({ rawText: '5', questionId: 'question-2', write: writer.write }));
  const b3 = coordinator.commit(request({ rawText: '6', directAdmission: true, write: writer.write }));
  coordinator.close();
  writer.held[0].settle.resolve({ status: 'saved' });
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await other.done!).status, 'saved');
  assert.equal((await b3.done!).status, 'saved');
});

// --- Shared ordering key (P4A.1, B3 Energy breakdown) -------------------------

const AGG = 'question-total-energy';
const CELL_A = 'question-energy-electricity-renewable';
const CELL_B = 'question-energy-fuels-total';

test('shared chain: commits of different Energy inputs run strictly in request order', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const a = coordinator.commit(request({ questionId: CELL_A, chainQuestionId: AGG, rawText: '1', write: writer.write }));
  const b = coordinator.commit(request({ questionId: CELL_B, chainQuestionId: AGG, rawText: '2', write: writer.write }));
  const manual = coordinator.commit(request({ questionId: AGG, rawText: '3', write: writer.write }));
  await settled();
  assert.deepEqual(writer.calls, ['1'], 'B and the manual total wait for A (one chain per report)');
  assert.equal(coordinator.isBusy(R1, AGG), true);
  assert.equal(coordinator.isBusy(R1, CELL_A), false, 'no separate per-cell chain');
  writer.held[0].settle.resolve({ status: 'saved' });
  await settled();
  assert.deepEqual(writer.calls, ['1', '2']);
  writer.held[1].settle.resolve({ status: 'saved' });
  await settled();
  assert.deepEqual(writer.calls, ['1', '2', '3']);
  writer.held[2].settle.resolve({ status: 'saved' });
  assert.equal((await a.done!).status, 'saved');
  assert.equal((await b.done!).status, 'saved');
  assert.equal((await manual.done!).status, 'saved');
  await settled();
  assert.equal(coordinator.isBusy(R1, AGG), false);
});

test('shared chain: N/A / Omit of the aggregate cannot overtake an Energy commit (and vice versa)', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const events: string[] = [];
  const cell = coordinator.commit(request({ questionId: CELL_A, chainQuestionId: AGG, rawText: '5', write: writer.write }));
  const omit = coordinator.enqueue(R1, AGG, async () => { events.push('omit'); });
  const later = coordinator.commit(request({ questionId: CELL_B, chainQuestionId: AGG, rawText: '6', write: writer.write }));
  await settled();
  assert.deepEqual(events, [], 'the Omit action waits for the running Energy commit');
  writer.held[0].settle.resolve({ status: 'saved' });
  await omit;
  assert.deepEqual(events, ['omit']);
  await settled();
  assert.deepEqual(writer.calls, ['5', '6'], 'the later commit runs only after the Omit action');
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await cell.done!).status, 'saved');
  assert.equal((await later.done!).status, 'saved');
});

test('shared chain: draft generations stay per input (an older completion never clears a newer draft)', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const a = coordinator.commit(request({ questionId: CELL_A, chainQuestionId: AGG, rawText: '1', write: writer.write }));
  const b = coordinator.commit(request({ questionId: CELL_B, chainQuestionId: AGG, rawText: '2', write: writer.write }));
  coordinator.noteEdit(R1, CELL_A); // the user edits input A again while its commit is in flight
  writer.held[0].settle.resolve({ status: 'saved' });
  await settled();
  writer.held[1].settle.resolve({ status: 'saved' });
  const resultA = await a.done!;
  const resultB = await b.done!;
  assert.equal(resultA.latest, false, "A's completion is stale for A's newer draft");
  assert.deepEqual(planNumericCommitSettlement(resultA), { clearDraft: false, feedback: 'keep' });
  assert.equal(resultB.latest, true, "an edit of A does not make B's commit stale");
  assert.deepEqual(planNumericCommitSettlement(resultB), { clearDraft: true, feedback: 'none' });
});

test('shared chain: close() cancels queued Energy commits; after reopen() a new one waits for the running write', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const running = coordinator.commit(request({ questionId: CELL_A, chainQuestionId: AGG, rawText: '1', write: writer.write }));
  const queued = coordinator.commit(request({ questionId: CELL_B, chainQuestionId: AGG, rawText: '2', write: writer.write }));
  coordinator.close();
  assert.deepEqual(await queued.done, { status: 'skipped', latest: true, reportActive: true }, 'cancelled, never sent');
  coordinator.reopen();
  const fresh = coordinator.commit(request({ questionId: CELL_B, chainQuestionId: AGG, rawText: '3', write: writer.write }));
  await settled();
  assert.deepEqual(writer.calls, ['1'], 'the new commit waits for the write still in flight');
  writer.held[0].settle.resolve({ status: 'saved' });
  await settled();
  assert.deepEqual(writer.calls, ['1', '3'], 'the cancelled commit is never reactivated');
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await running.done!).status, 'saved');
  assert.equal((await fresh.done!).status, 'saved');
});

test('shared chain: directAdmission (B3 GHG sources) ignores chainQuestionId and stays unchained', async () => {
  const coordinator = new NumericCommitCoordinator();
  const writer = makeWriter();
  const held = coordinator.commit(request({ questionId: CELL_A, chainQuestionId: AGG, rawText: '1', write: writer.write }));
  coordinator.commit(request({ questionId: 'scope-1', chainQuestionId: AGG, rawText: '7', directAdmission: true, write: writer.write }));
  assert.deepEqual(writer.calls, ['1', '7'], 'the B3 source is written at once, not behind the Energy chain');
  writer.held[0].settle.resolve({ status: 'saved' });
  writer.held[1].settle.resolve({ status: 'saved' });
  assert.equal((await held.done!).status, 'saved');
});
