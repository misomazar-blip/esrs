/**
 * Tests for lib/vsme/b3EnergyBreakdown.ts (P4A.1, B3 Energy breakdown).
 *
 *   node --test lib/vsme/b3EnergyBreakdown.test.ts
 *
 * Persistence is an in-memory store with the existing storage contract
 * (members value_text, row totals / aggregate value_numeric, delete-row clear
 * for members and row totals, row-preserving numeric clear for the
 * aggregate). Commits go through the real NumericCommitCoordinator, exactly
 * as the component wires them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import type {
  EnergyOperationIo,
  EnergyState,
  EnergyTargetKey,
  EnergyWrite,
  StoredEnergyAnswer,
} from './b3EnergyBreakdown';
import type { NumericSaveOutcome } from '../numericAnswerCommit';

// The helper imports its siblings without an extension (as the Next.js
// bundler expects); Node's ESM resolver needs one.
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
const energy: typeof import('./b3EnergyBreakdown') = await import('./b3EnergyBreakdown.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
const {
  ENERGY_CONFLICT_MESSAGE,
  ENERGY_MANUAL_MODE_MESSAGE,
  ENERGY_NOT_SAVED_MESSAGE,
  ENERGY_TOTAL_PRECISION_MESSAGE,
  ENERGY_UNCONFIRMED_MESSAGE,
  ENERGY_UNRESOLVED_BLOCK_MESSAGE,
  addExactDecimals,
  executeEnergyWrites,
  buildEnergyState,
  computeColumnTotal,
  computeGrandTotal,
  computeRowTotal,
  deriveEnergyUiModes,
  energyCellInputText,
  energyCommitOutcome,
  energyIssueMessage,
  energyWriteMethod,
  formatEnergyValue,
  isManualModeAccepted,
  planEnergyCommit,
  planEnergyCommitFeedback,
  planEnergyRecalculation,
  planEnergyRecoveryFeedback,
  resolveStoredEnergyValue,
  runEnergyCommitOperation,
  runEnergyRecoveryOperation,
} = energy;
const { NumericCommitCoordinator, NUMERIC_INPUT_INVALID_MESSAGE, planNumericCommitSettlement } = commitMod;

const R1 = 'report-1';
const AGG = 'q-total-energy';

/** In-memory disclosure_answer rows for one report, keyed by Energy target. */
const makeStore = (initial: Partial<Record<EnergyTargetKey, StoredEnergyAnswer & { omitted?: boolean }>> = {}) => {
  const rows = new Map<EnergyTargetKey, StoredEnergyAnswer & { omitted?: boolean }>(
    Object.entries(initial) as [EnergyTargetKey, StoredEnergyAnswer & { omitted?: boolean }][],
  );
  const calls: EnergyWrite[] = [];
  const failures = new Set<number>();
  let readBackFails = false;
  let readBacks = 0;
  const apply = (step: EnergyWrite) => {
    const method = energyWriteMethod(step);
    if (method === 'clear_row') {
      rows.delete(step.target);
    } else if (method === 'save_text') {
      rows.set(step.target, { ...(rows.get(step.target) ?? {}), value_text: step.value });
    } else {
      // saveAnswer numeric: the row and its metadata stay; '' stores NULL.
      rows.set(step.target, { ...(rows.get(step.target) ?? {}), value_numeric: step.value, na: false });
    }
  };
  const write = async (step: EnergyWrite): Promise<NumericSaveOutcome> => {
    const index = calls.length;
    calls.push(step);
    if (failures.has(index)) return { status: 'not_saved' };
    apply(step);
    return { status: 'saved' };
  };
  const state = (): EnergyState => buildEnergyState((target) => rows.get(target));
  const readBack = async () => {
    readBacks += 1;
    return readBackFails ? null : state();
  };
  return {
    rows,
    calls,
    failAt: (index: number) => failures.add(index),
    failReadBack: (fail: boolean) => { readBackFails = fail; },
    readBacks: () => readBacks,
    state,
    io: (overrides: Partial<EnergyOperationIo> = {}): EnergyOperationIo => ({ write, readBack, isReportActive: () => true, ...overrides }),
  };
};

const canonical = (text: string) => {
  const resolution = commitMod.resolveNumericAnswerCommit(text);
  assert.equal(resolution.kind, 'value', `${text} should be valid`);
  return (resolution as { canonical: string }).canonical;
};

const valueOf = (computed: { kind: string; canonical?: string }) => (computed.kind === 'value' ? computed.canonical : computed.kind);

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const settled = async () => {
  for (let i = 0; i < 10; i += 1) await flush();
};

/** The component's breakdown commit wiring (commitEnergyCell), with a fake store. */
const energyCommit = (
  coordinator: InstanceType<typeof NumericCommitCoordinator>,
  store: ReturnType<typeof makeStore>,
  questionId: string,
  rowKey: 'electricity_purchased' | 'self_generated_electricity' | 'fuels',
  field: 'renewable' | 'nonRenewable' | 'total',
  rawText: string,
  options: { io?: Partial<EnergyOperationIo>; isBlocked?: () => boolean } = {},
) => {
  let result: Awaited<ReturnType<typeof runEnergyCommitOperation>> | null = null;
  const start = coordinator.commit({
    reportId: R1,
    questionId,
    chainQuestionId: AGG,
    rawText,
    acceptedText: '',
    directAdmission: false,
    isReportActive: () => true,
    write: async (candidate) => {
      result = await runEnergyCommitOperation(
        { getState: store.state, rowKey, field, candidate, isBlocked: options.isBlocked ?? (() => false) },
        store.io(options.io),
      );
      return energyCommitOutcome(result);
    },
  });
  return { ...start, result: () => result };
};

// --- 1, 6, 7: parsing and exact arithmetic ----------------------------------

test('1. decimal comma, dot and valid grouping produce equal persisted values', () => {
  const inputs = ['123456,78', '123 456,78', '123 456.78', '123 456,78', '123 456.78', '123 456,78'];
  const plans = inputs.map((text) => planEnergyCommit(makeStore().state(), 'fuels', 'renewable', canonical(text)));
  for (const plan of plans) {
    assert.equal(plan.kind, 'plan');
    assert.deepEqual((plan as { writes: EnergyWrite[] }).writes, [
      { target: 'fuels.renewable', value: '123456.78' },
      { target: 'fuels.total', value: '123456.78' },
      { target: 'aggregate', value: '123456.78' },
    ]);
  }
  for (const accepted of ['123456', '123 456', '0', '0,001']) canonical(accepted);
});

test('the shared parser rejects malformed, exponent, hexadecimal and incomplete input', () => {
  for (const text of ['abc', '12 34', '1,2,3', '1.234,56', '1e3', '0x10', '3,', '-', ',']) {
    assert.equal(commitMod.resolveNumericAnswerCommit(text).kind, 'invalid', text);
  }
});

test('6. 0.1 + 0.2 is exactly 0.3 (row total, column total and aggregate)', () => {
  assert.equal(addExactDecimals(['0.1', '0.2']), '0.3');
  const store = makeStore({ 'fuels.renewable': { value_text: '0.1' }, 'fuels.total': { value_numeric: '0.1' }, aggregate: { value_numeric: '0.1' } });
  const plan = planEnergyCommit(store.state(), 'fuels', 'nonRenewable', canonical('0,2'));
  assert.deepEqual((plan as { writes: EnergyWrite[] }).writes, [
    { target: 'fuels.nonRenewable', value: '0.2' },
    { target: 'fuels.total', value: '0.3' },
    { target: 'aggregate', value: '0.3' },
  ]);
  const next = (plan as { next: EnergyState }).next;
  assert.equal(valueOf(computeRowTotal(next.rows.fuels)), '0.3');
  assert.equal(valueOf(computeGrandTotal(next)), '0.3');
});

test('7. small decimals stay exact; lossless display keeps every significant digit', () => {
  assert.equal(addExactDecimals(['0.001', '0.002']), '0.003');
  assert.equal(addExactDecimals(['0.0000001', '1e-7']), '0.0000002', 'stored exponent forms are added exactly');
  assert.equal(addExactDecimals(['-1.5', '1.5']), '0');
  assert.equal(addExactDecimals(['12345.75', '12345.75', '12345.75']), '37037.25');
  assert.equal(formatEnergyValue({ kind: 'value', canonical: '123456.78' }), '123 456.78');
  assert.equal(formatEnergyValue({ kind: 'value', canonical: '3.5000' }), '3.5');
  assert.equal(formatEnergyValue({ kind: 'value', canonical: '0.001' }), '0.001');
  assert.equal(formatEnergyValue({ kind: 'value', canonical: '0.000' }), '0');
  assert.equal(formatEnergyValue({ kind: 'value', canonical: '1e-7' }), '0.0000001');
  assert.equal(formatEnergyValue({ kind: 'none' }), '—');
  assert.equal(energyCellInputText({ kind: 'value', canonical: '12345.7500' }), '12345.75', 'normalized editable value');
});

test('8. an affected total that cannot be transported exactly is rejected before any write', async () => {
  const store = makeStore({ 'fuels.renewable': { value_text: '0.1' }, 'fuels.total': { value_numeric: '0.1' }, aggregate: { value_numeric: '0.1' } });
  const result = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'nonRenewable', candidate: canonical('100000000000000000000'), isBlocked: () => false },
    store.io(),
  );
  assert.deepEqual(result, { kind: 'rejected', reason: 'precision' });
  assert.deepEqual(store.calls, [], 'zero persistence calls');
  assert.deepEqual(planEnergyCommitFeedback(result).field, { kind: 'invalid', message: ENERGY_TOTAL_PRECISION_MESSAGE });
});

// --- 2, 3, 4, 5, 14: invalid, zero, empty, aggregate clear -----------------

test('2 + 3. invalid input: zero persistence calls; saved values and totals are unchanged', async () => {
  const store = makeStore({ 'fuels.renewable': { value_text: '5' }, 'fuels.total': { value_numeric: '5' }, aggregate: { value_numeric: '5' } });
  const before = store.state();
  const coordinator = new NumericCommitCoordinator();
  for (const text of ['abc', '12 34', '1,2,3', '1.234,56', '1e3', '0x10']) {
    const commit = energyCommit(coordinator, store, 'q-fuels-renewable', 'fuels', 'renewable', text);
    assert.equal(commit.done, null, `${text}: nothing is queued`);
    assert.deepEqual(commit.resolution, { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE });
  }
  await settled();
  assert.deepEqual(store.calls, []);
  assert.deepEqual(store.state(), before);
  assert.equal(valueOf(computeGrandTotal(store.state())), '5');
});

test('4. zero is a value: persisted as 0 and distinct from empty', () => {
  const plan = planEnergyCommit(makeStore().state(), 'electricity_purchased', 'renewable', canonical('0'));
  assert.deepEqual((plan as { writes: EnergyWrite[] }).writes, [
    { target: 'electricity_purchased.renewable', value: '0' },
    { target: 'electricity_purchased.total', value: '0' },
    { target: 'aggregate', value: '0' },
  ]);
  const next = (plan as { next: EnergyState }).next;
  assert.equal(deriveEnergyUiModes(next, {}).detailDriven, true, 'a zero member is a breakdown value');
  assert.equal(resolveStoredEnergyValue('0').kind, 'value');
  assert.equal(resolveStoredEnergyValue('').kind, 'empty');
  assert.equal(resolveStoredEnergyValue(null).kind, 'empty');
});

test('5 + 14. clearing: members / row totals use the delete-row clear; the aggregate keeps its row and metadata', async () => {
  const store = makeStore({
    'fuels.renewable': { value_text: '5' },
    'fuels.total': { value_numeric: '5' },
    aggregate: { value_numeric: '5', omitted: true },
  });
  const result = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '', isBlocked: () => false },
    store.io(),
  );
  assert.deepEqual(result, { kind: 'saved', syncFailed: false });
  assert.deepEqual(store.calls, [
    { target: 'fuels.renewable', value: '' },
    { target: 'fuels.total', value: '' },
    { target: 'aggregate', value: '' },
  ]);
  assert.deepEqual(store.calls.map(energyWriteMethod), ['clear_row', 'clear_row', 'save_numeric']);
  assert.equal(store.rows.has('fuels.renewable'), false);
  assert.deepEqual(store.rows.get('aggregate'), { value_numeric: '', omitted: true, na: false }, 'Omitted metadata survives');
  assert.equal(store.state().aggregate.kind, 'empty');
});

test('clearing one member of a detail row keeps the other member as the row total', () => {
  const store = makeStore({
    'fuels.renewable': { value_text: '2' },
    'fuels.nonRenewable': { value_text: '3' },
    'fuels.total': { value_numeric: '5' },
    aggregate: { value_numeric: '5' },
  });
  const plan = planEnergyCommit(store.state(), 'fuels', 'renewable', '');
  assert.deepEqual((plan as { writes: EnergyWrite[] }).writes, [
    { target: 'fuels.renewable', value: '' },
    { target: 'fuels.total', value: '3' },
    { target: 'aggregate', value: '3' },
  ]);
});

test('row-level mutual exclusion: a row total replaces that row\'s members only through a validated commit', () => {
  const store = makeStore({
    'fuels.renewable': { value_text: '2' },
    'fuels.nonRenewable': { value_text: '3' },
    'fuels.total': { value_numeric: '5' },
    'electricity_purchased.total': { value_numeric: '10' },
    aggregate: { value_numeric: '15' },
  });
  const rowTotal = planEnergyCommit(store.state(), 'fuels', 'total', canonical('7'));
  assert.deepEqual((rowTotal as { writes: EnergyWrite[] }).writes, [
    { target: 'fuels.total', value: '7' },
    { target: 'fuels.renewable', value: '' },
    { target: 'fuels.nonRenewable', value: '' },
    { target: 'aggregate', value: '17' },
  ]);
  // A member value cannot be committed into a row in row-total mode.
  assert.deepEqual(planEnergyCommit(store.state(), 'electricity_purchased', 'renewable', '1'), { kind: 'rejected', reason: 'row_total_mode' });
  // Typing never clears anything: locks follow drafts, the accepted state is untouched.
  const modes = deriveEnergyUiModes(store.state(), { 'electricity_purchased.total': '' });
  assert.equal(modes.rows.electricity_purchased.totalMode, false, 'clearing the row-total draft unlocks the members');
  assert.equal(store.state().rows.electricity_purchased.total.kind, 'value', 'still accepted until committed');
  // Column totals are presentation-only sums of the member columns.
  assert.equal(valueOf(computeColumnTotal(store.state(), 'renewable')), '2');
  assert.equal(computeColumnTotal(makeStore().state(), 'renewable').kind, 'none');
});

// --- 9, 10, 21: ordering through the shared chain --------------------------

test('9 + 10. rapid commits to different rows run in order; each plans from the previous accepted state', async () => {
  const store = makeStore();
  const held: Array<{ step: EnergyWrite; resolve: (outcome: NumericSaveOutcome) => void }> = [];
  const slowWrite = (step: EnergyWrite) => new Promise<NumericSaveOutcome>((resolve) => {
    held.push({ step, resolve: (outcome) => { void store.io().write(step).then(() => resolve(outcome)); } });
  });
  const coordinator = new NumericCommitCoordinator();
  const a = energyCommit(coordinator, store, 'q-elec-ren', 'electricity_purchased', 'renewable', '1,5', { io: { write: slowWrite } });
  const b = energyCommit(coordinator, store, 'q-self-tot', 'self_generated_electricity', 'total', '2,25', { io: { write: slowWrite } });
  const c = energyCommit(coordinator, store, 'q-fuels-non', 'fuels', 'nonRenewable', '0,25', { io: { write: slowWrite } });
  const drain = async () => {
    for (;;) {
      await settled();
      const next = held.shift();
      if (!next) return;
      next.resolve({ status: 'saved' });
    }
  };
  await drain();
  assert.equal((await a.done!).status, 'saved');
  assert.equal((await b.done!).status, 'saved');
  assert.equal((await c.done!).status, 'saved');
  assert.deepEqual(store.calls.filter((step) => step.target === 'aggregate'), [
    { target: 'aggregate', value: '1.5' },
    { target: 'aggregate', value: '3.75' },
    { target: 'aggregate', value: '4' },
  ], 'the aggregate is written in request order, each including every earlier commit');
  assert.equal(valueOf(computeGrandTotal(store.state())), '4');
});

test('21. an older completion never clears a newer draft of the same input', async () => {
  const store = makeStore();
  const coordinator = new NumericCommitCoordinator();
  const first = energyCommit(coordinator, store, 'q-fuels-ren', 'fuels', 'renewable', '1');
  coordinator.noteEdit(R1, 'q-fuels-ren');
  const result = await first.done!;
  assert.equal(result.status, 'saved');
  assert.equal(planNumericCommitSettlement(result).clearDraft, false);
});

// --- 11, 12: manual versus breakdown mode ------------------------------------

test('11. manual -> breakdown requires clearing the manual total; breakdown -> manual clears the computed total', async () => {
  const store = makeStore({ aggregate: { value_numeric: '40' } });
  assert.equal(isManualModeAccepted(store.state()), true);
  const refused = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    store.io(),
  );
  assert.deepEqual(refused, { kind: 'rejected', reason: 'manual_mode' });
  assert.equal(planEnergyCommitFeedback(refused).field?.message, ENERGY_MANUAL_MODE_MESSAGE);
  assert.deepEqual(store.calls, []);
  // An empty commit on an empty breakdown never touches the manual total.
  const noop = planEnergyCommit(store.state(), 'fuels', 'renewable', '');
  assert.deepEqual((noop as { writes: EnergyWrite[] }).writes, []);

  store.rows.set('aggregate', { value_numeric: '' }); // manual total cleared (saveAnswer '')
  const toBreakdown = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    store.io(),
  );
  assert.equal(toBreakdown.kind, 'saved');
  assert.equal(deriveEnergyUiModes(store.state(), {}).detailDriven, true);
  assert.equal(valueOf(store.state().aggregate as never), '5');

  const toManual = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '', isBlocked: () => false },
    store.io(),
  );
  assert.equal(toManual.kind, 'saved');
  const modes = deriveEnergyUiModes(store.state(), {});
  assert.equal(modes.detailDriven, false);
  assert.equal(modes.totalOnly, false, 'the breakdown is available again; the manual total is empty');
});

test('12. a persisted manual total, zero included, restores manual mode after hydration', () => {
  for (const stored of ['40', '0', '0.000']) {
    const state = buildEnergyState((target) => (target === 'aggregate' ? { value_numeric: stored } : undefined));
    const modes = deriveEnergyUiModes(state, {});
    assert.equal(modes.totalOnly, true, `${stored}: breakdown inputs disabled`);
    assert.equal(modes.detailDriven, false);
  }
  const zero = buildEnergyState((target) => (target === 'aggregate' ? { value_numeric: '0' } : undefined));
  assert.equal(deriveEnergyUiModes(zero, { aggregate: '' }).totalOnly, false, 'clearing the manual total unlocks the breakdown');
  const invalidDraft = deriveEnergyUiModes(zero, { aggregate: 'abc' });
  assert.equal(invalidDraft.totalOnly, true, 'an invalid manual draft keeps manual mode');
  assert.equal(isManualModeAccepted(zero), true, 'the accepted mode is unchanged by any draft');
  const na = buildEnergyState((target) => (target === 'aggregate' ? { value_numeric: '0', na: true } : undefined));
  assert.equal(deriveEnergyUiModes(na, {}).totalOnly, false, 'N/A keeps the existing behaviour (no manual lock)');
  const computed = buildEnergyState((target) => (
    target === 'aggregate' ? { value_numeric: '5' } : target === 'fuels.total' ? { value_numeric: '5' } : undefined
  ));
  assert.equal(deriveEnergyUiModes(computed, {}).detailDriven, true, 'a persisted breakdown restores computed mode');
  assert.equal(deriveEnergyUiModes(computed, { 'fuels.total': '' }).totalOnly, false, 'clearing breakdown drafts never locks the breakdown');
});

// --- 15 - 18: failures, read-back, recovery ----------------------------------

test('15. a failed first write stops all dependent writes; the draft is kept with a field error', async () => {
  const store = makeStore();
  store.failAt(0);
  const result = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    store.io(),
  );
  assert.deepEqual(result, { kind: 'not_saved' });
  assert.equal(store.calls.length, 1);
  assert.equal(store.readBacks(), 0, 'nothing was persisted: no read-back needed');
  assert.deepEqual(energyCommitOutcome(result), { status: 'not_saved' });
  assert.deepEqual(planNumericCommitSettlement({ status: 'not_saved', latest: true, reportActive: true }).clearDraft, false);
  assert.deepEqual(planEnergyCommitFeedback(result), { field: { kind: 'invalid', message: ENERGY_NOT_SAVED_MESSAGE }, issue: 'keep' });
});

test('16 + 17. a partial failure reads back, reports an incomplete save, and Retry finishes it without another edit', async () => {
  const store = makeStore({
    'fuels.renewable': { value_text: '2' },
    'fuels.nonRenewable': { value_text: '3' },
    'fuels.total': { value_numeric: '5' },
    aggregate: { value_numeric: '5' },
  });
  store.failAt(1); // row total 7 written, clearing the first member fails
  const result = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'total', candidate: '7', isBlocked: () => false },
    store.io(),
  );
  assert.equal(result.kind, 'partial');
  assert.equal(store.calls.length, 2, 'the remaining writes were not attempted');
  assert.equal(store.readBacks(), 1, 'authoritative read-back after the partial failure');
  const partial = result as Extract<typeof result, { kind: 'partial' }>;
  assert.deepEqual(partial.confirmed, store.state(), 'local accepted state is reconciled to what is persisted');
  assert.equal(partial.confirmed!.rows.fuels.total.kind, 'value', 'the persisted row total is not rolled back');
  assert.deepEqual(energyCommitOutcome(result), { status: 'saved_sync_failed' }, 'the committed input itself is persisted');
  const feedback = planEnergyCommitFeedback(result);
  assert.equal(feedback.field, null, 'no field-level "saved" claim');
  assert.equal(feedback.issue !== 'keep' && feedback.issue?.kind, 'incomplete');
  const issue = feedback.issue as Exclude<typeof feedback.issue, 'keep' | null>;
  assert.match(energyIssueMessage(issue), /could not be saved/);

  // Recovery: an explicit Retry, starting from a fresh read-back.
  const recovery = (issue as { recovery: Parameters<typeof runEnergyRecoveryOperation>[0] }).recovery;
  const callsBefore = store.calls.length;
  const recovered = await runEnergyRecoveryOperation(recovery, store.io());
  assert.deepEqual(recovered, { kind: 'saved', syncFailed: false });
  assert.deepEqual(store.calls.slice(callsBefore), [
    { target: 'fuels.renewable', value: '' },
    { target: 'fuels.nonRenewable', value: '' },
    { target: 'aggregate', value: '7' },
  ], 'only what is still missing is written; the row-total transition is completed, not reinterpreted');
  assert.equal(planEnergyRecoveryFeedback(recovered, recovery), null, 'the card issue is cleared');
  assert.equal(planEnergyRecalculation(store.state()).kind, 'consistent');
});

test('17. Retry never overwrites a newer change of the committed input', async () => {
  const store = makeStore({ 'fuels.renewable': { value_text: '2' }, 'fuels.total': { value_numeric: '2' }, aggregate: { value_numeric: '2' } });
  const v = (canonical: string) => ({ kind: 'value' as const, canonical });
  const empty = { kind: 'empty' as const };
  const recovery = {
    kind: 'retry' as const, rowKey: 'fuels' as const, field: 'renewable' as const, candidate: '4',
    rowBefore: { renewable: v('1'), nonRenewable: empty, total: v('1') },
    rowPlanned: { renewable: v('4'), nonRenewable: empty, total: v('4') },
  };
  const result = await runEnergyRecoveryOperation(recovery, store.io());
  assert.deepEqual(result, { kind: 'conflict' });
  assert.deepEqual(store.calls, []);
  const issue = planEnergyRecoveryFeedback(result, recovery);
  assert.deepEqual(issue, { kind: 'conflict' });
  assert.equal(energyIssueMessage(issue as { kind: 'conflict' }), ENERGY_CONFLICT_MESSAGE);
});

test('18. a failed read-back leaves the state unconfirmed and blocks every dependent Energy write', async () => {
  const store = makeStore();
  store.failAt(1);
  store.failReadBack(true);
  const result = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    store.io(),
  );
  assert.equal(result.kind, 'partial');
  assert.equal((result as { confirmed: unknown }).confirmed, null);
  const feedback = planEnergyCommitFeedback(result);
  assert.equal((feedback.issue as { kind: string }).kind, 'unconfirmed');
  assert.equal(energyIssueMessage(feedback.issue as never), ENERGY_UNCONFIRMED_MESSAGE);

  const callsBefore = store.calls.length;
  const blocked = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'electricity_purchased', field: 'renewable', candidate: '1', isBlocked: () => true },
    store.io(),
  );
  assert.deepEqual(blocked, { kind: 'rejected', reason: 'unconfirmed' });
  assert.equal(store.calls.length, callsBefore, 'no write from a stale snapshot');

  const recovery = (feedback.issue as { recovery: Parameters<typeof runEnergyRecoveryOperation>[0] }).recovery;
  const stillUnconfirmed = await runEnergyRecoveryOperation(recovery, store.io());
  assert.deepEqual(stillUnconfirmed, { kind: 'unconfirmed' });
  assert.equal(store.calls.length, callsBefore, 'recovery writes nothing until the read-back succeeds');
  assert.equal((planEnergyRecoveryFeedback(stillUnconfirmed, recovery) as { kind: string }).kind, 'unconfirmed');

  store.failReadBack(false);
  let applied: EnergyState | null = null;
  const recovered = await runEnergyRecoveryOperation(recovery, { ...store.io(), afterReadBack: async (confirmed) => { applied = confirmed; } });
  assert.equal(recovered.kind, 'saved');
  assert.ok(applied, 'the read-back is applied before any write');
});

// --- 19: historical values -----------------------------------------------------

test('19. historical member text: valid legacy forms resolve; unresolvable values never corrupt totals', async () => {
  assert.deepEqual(resolveStoredEnergyValue('12,5'), { kind: 'value', canonical: '12.5' });
  assert.deepEqual(resolveStoredEnergyValue('1 234'), { kind: 'value', canonical: '1234' });
  assert.deepEqual(resolveStoredEnergyValue('1e-7'), { kind: 'value', canonical: '1e-7' }, 'trusted stored exponent form');
  assert.deepEqual(resolveStoredEnergyValue(1e-7), { kind: 'value', canonical: '1e-7' });
  assert.deepEqual(resolveStoredEnergyValue('abc'), { kind: 'unresolved', raw: 'abc' });
  assert.deepEqual(resolveStoredEnergyValue('1e3'), { kind: 'unresolved', raw: '1e3' }, 'not a JS serialization of itself');

  const store = makeStore({
    'fuels.renewable': { value_text: 'abc' },
    'fuels.nonRenewable': { value_text: '3' },
    'fuels.total': { value_numeric: '3' },
    'electricity_purchased.total': { value_numeric: '10' },
    aggregate: { value_numeric: '13' },
  });
  const state = store.state();
  assert.equal(computeRowTotal(state.rows.fuels).kind, 'unresolved', 'never treated as zero');
  assert.equal(computeGrandTotal(state).kind, 'unresolved');
  assert.equal(formatEnergyValue(computeGrandTotal(state)), '—');
  assert.equal(energyCellInputText(state.rows.fuels.renewable), 'abc', 'stays visible as stored');
  assert.deepEqual(planEnergyRecalculation(state), { kind: 'blocked' }, 'no recalculation from an incomplete sum');

  const elsewhere = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'electricity_purchased', field: 'total', candidate: '11', isBlocked: () => false },
    store.io(),
  );
  assert.deepEqual(elsewhere, { kind: 'rejected', reason: 'unresolved' });
  assert.equal(planEnergyCommitFeedback(elsewhere).field?.message, ENERGY_UNRESOLVED_BLOCK_MESSAGE);
  assert.deepEqual(store.calls, [], 'the authoritative aggregate is not overwritten');

  const corrected = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '2', isBlocked: () => false },
    store.io(),
  );
  assert.equal(corrected.kind, 'saved', 'correcting the unresolved value is allowed');
  assert.equal(valueOf(computeGrandTotal(store.state())), '15');
});

test('recalculation repairs stale persisted totals from confirmed contributors only', () => {
  const stale = makeStore({
    'fuels.renewable': { value_text: '0.1' },
    'fuels.nonRenewable': { value_text: '0.2' },
    'fuels.total': { value_numeric: '0.30000000000000004' },
    'electricity_purchased.total': { value_numeric: '1' },
    aggregate: { value_numeric: '1.30000000000000004' },
  });
  const plan = planEnergyRecalculation(stale.state());
  assert.equal(plan.kind, 'plan');
  assert.deepEqual((plan as { writes: EnergyWrite[] }).writes, [
    { target: 'fuels.total', value: '0.3' },
    { target: 'aggregate', value: '1.3' },
  ]);
  const manual = makeStore({ aggregate: { value_numeric: '40' } });
  assert.deepEqual(planEnergyRecalculation(manual.state()), { kind: 'consistent' }, 'a manual total is never recalculated');
});

// --- 20: report switch -----------------------------------------------------------

test('20. report switch during a multi-write operation: writes stay bound to the original report; no new-report UI', async () => {
  let active = true;
  const store = makeStore();
  const writtenFor: string[] = [];
  const write = async (step: EnergyWrite) => {
    writtenFor.push(R1); // the component binds every write to the captured report
    const outcome = await store.io().write(step);
    active = false; // the user opens another report after the first write
    return outcome;
  };
  const result = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    store.io({ write, isReportActive: () => active }),
  );
  assert.deepEqual(result, { kind: 'saved', syncFailed: false }, 'the original report is completed, not left half-written');
  assert.deepEqual(writtenFor, [R1, R1, R1]);

  active = true;
  const failing = makeStore();
  failing.failAt(1);
  const partial = await runEnergyCommitOperation(
    { getState: failing.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    failing.io({
      write: async (step) => {
        const outcome = await failing.io().write(step);
        active = false;
        return outcome;
      },
      isReportActive: () => active,
    }),
  );
  assert.equal(partial.kind, 'partial');
  assert.equal((partial as { reportActive: boolean }).reportActive, false);
  assert.equal(failing.readBacks(), 0, 'no read-back into a report that is no longer shown');
  assert.equal(planEnergyCommitFeedback(partial).issue, 'keep', 'the new report gets no card issue');

  const skipped = await runEnergyCommitOperation(
    { getState: failing.state, rowKey: 'fuels', field: 'renewable', candidate: '5', isBlocked: () => false },
    failing.io({ isReportActive: () => false }),
  );
  assert.deepEqual(skipped, { kind: 'skipped' });
  assert.deepEqual(energyCommitOutcome(skipped), { status: 'skipped' });
});

// --- P4A.2: Retry conflict protection, render synchronization, skipped writes ---

/** Row total 7 entered on a row with members 2 + 3; clearing the first member fails. */
const partialRowTotalTransition = async () => {
  const store = makeStore({
    'fuels.renewable': { value_text: '2' },
    'fuels.nonRenewable': { value_text: '3' },
    'fuels.total': { value_numeric: '5' },
    aggregate: { value_numeric: '5' },
  });
  store.failAt(1);
  const partial = await runEnergyCommitOperation(
    { getState: store.state, rowKey: 'fuels', field: 'total', candidate: '7', isBlocked: () => false },
    store.io(),
  );
  assert.equal(partial.kind, 'partial');
  const recovery = (partial as Extract<typeof partial, { kind: 'partial' }>).recovery;
  const commitNewer = async (field: 'renewable' | 'nonRenewable' | 'total', candidate: string, rowKey: 'fuels' | 'electricity_purchased' = 'fuels') => {
    const result = await runEnergyCommitOperation({ getState: store.state, rowKey, field, candidate, isBlocked: () => false }, store.io());
    assert.equal(result.kind, 'saved');
  };
  return { store, recovery, commitNewer };
};

test('P4A.2: Retry refuses when newer members sum to the PREVIOUS row total (no data loss, zero writes)', async () => {
  const { store, recovery, commitNewer } = await partialRowTotalTransition();
  await commitNewer('renewable', '1');
  await commitNewer('nonRenewable', '4'); // 1 + 4 = 5, the row total before the operation
  const callsBefore = store.calls.length;
  const result = await runEnergyRecoveryOperation(recovery, store.io());
  assert.deepEqual(result, { kind: 'conflict' });
  assert.equal(store.calls.length, callsBefore, 'refused before any persistence call');
  assert.deepEqual(store.rows.get('fuels.renewable'), { value_text: '1' }, 'the newer member values are kept');
  assert.deepEqual(store.rows.get('fuels.nonRenewable'), { value_text: '4' });
  assert.deepEqual(planEnergyRecoveryFeedback(result, recovery), { kind: 'conflict' });
});

test('P4A.2: Retry refuses when a newer member makes the row sum equal to the INTENDED row total', async () => {
  const { store, recovery, commitNewer } = await partialRowTotalTransition();
  await commitNewer('renewable', '4'); // 4 + 3 = 7, the intended row total
  const callsBefore = store.calls.length;
  const result = await runEnergyRecoveryOperation(recovery, store.io());
  assert.deepEqual(result, { kind: 'conflict' });
  assert.equal(store.calls.length, callsBefore, 'refused before any persistence call');
  assert.deepEqual(store.rows.get('fuels.renewable'), { value_text: '4' }, 'the newer member value is kept');
  assert.deepEqual(store.rows.get('fuels.nonRenewable'), { value_text: '3' });
});

test('P4A.2: Retry still completes the transition when only another row changed; that row is kept', async () => {
  const { store, recovery, commitNewer } = await partialRowTotalTransition();
  await commitNewer('renewable', '10', 'electricity_purchased');
  const result = await runEnergyRecoveryOperation(recovery, store.io());
  assert.deepEqual(result, { kind: 'saved', syncFailed: false });
  assert.equal(store.rows.has('fuels.renewable'), false);
  assert.equal(store.rows.has('fuels.nonRenewable'), false);
  assert.equal(store.rows.get('fuels.total')?.value_numeric, '7');
  assert.deepEqual(store.rows.get('electricity_purchased.renewable'), { value_text: '10' }, 'unrelated row kept');
  assert.equal(store.rows.get('aggregate')?.value_numeric, '17', 'aggregate recalculated from confirmed rows');
});

test('P4A.2: Retry keeps the aggregate row metadata (Omitted) while completing the transition', async () => {
  const { store, recovery } = await partialRowTotalTransition();
  store.rows.set('aggregate', { ...store.rows.get('aggregate'), omitted: true }); // a newer Omit, same session
  const result = await runEnergyRecoveryOperation(recovery, store.io());
  assert.equal(result.kind, 'saved');
  assert.equal(store.rows.get('aggregate')?.omitted, true);
  assert.equal(store.rows.get('aggregate')?.value_numeric, '7');
});

test('P4A.2: when the read-back cannot be synchronized before writing, Retry writes nothing and stays unconfirmed', async () => {
  const { store, recovery } = await partialRowTotalTransition();
  const callsBefore = store.calls.length;
  const result = await runEnergyRecoveryOperation(recovery, { ...store.io(), afterReadBack: async () => false });
  assert.deepEqual(result, { kind: 'unconfirmed' });
  assert.equal(store.calls.length, callsBefore, 'no write from stale metadata');
  assert.deepEqual(planEnergyRecoveryFeedback(result, recovery), { kind: 'unconfirmed', recovery }, 'the recovery error stays visible');
});

test('P4A.2: a skipped write is never success -- first write skipped = not saved, later write skipped = partial', async () => {
  const step = (target: EnergyTargetKey): EnergyWrite => ({ target, value: '1' });
  const outcomes = (...statuses: NumericSaveOutcome['status'][]) => {
    const queue = [...statuses];
    const calls: EnergyWrite[] = [];
    return { calls, write: async (s: EnergyWrite): Promise<NumericSaveOutcome> => { calls.push(s); return { status: queue.shift()! } as NumericSaveOutcome; } };
  };
  const writes = [step('fuels.renewable'), step('fuels.total'), step('aggregate')];
  const midSkip = outcomes('saved', 'skipped', 'saved');
  assert.deepEqual(await executeEnergyWrites(writes, midSkip.write), { kind: 'partial', completed: 1 });
  assert.equal(midSkip.calls.length, 2, 'the remaining write is not attempted');
  const firstSkip = outcomes('skipped');
  assert.deepEqual(await executeEnergyWrites(writes, firstSkip.write), { kind: 'not_saved' });
  assert.equal(firstSkip.calls.length, 1);
  assert.deepEqual(await executeEnergyWrites(writes, outcomes('saved', 'saved_sync_failed', 'saved').write), { kind: 'saved', syncFailed: true });
});
