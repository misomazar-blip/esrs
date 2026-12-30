/**
 * Tests for lib/vsme/b7WasteNumeric.ts (P5A.1, B7 Waste Generated).
 *
 *   node --test lib/vsme/b7WasteNumeric.test.ts
 *
 * Persistence is an in-memory store emulating the repository RPCs
 * (save_b7_waste_diverted_answer / _disposal_answer: one field's value + unit
 * in the unit's branch, the field's other branch deleted; p_clear deletes both
 * branches of that field only). Ordering goes through the real
 * NumericCommitCoordinator, wired as VsmeSectionClient wires the Waste chain.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';
import type { B7Branch, B7RawAnswer, B7Unit, B7WasteField, B7WasteRowState } from './b7WasteNumeric';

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
const b7: typeof import('./b7WasteNumeric') = await import('./b7WasteNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const enterMod: typeof import('../numericEnterKey') = await import('../numericEnterKey.ts');
const {
  B7_ANSWER_STATE_BLOCKED_MESSAGE,
  B7_NEGATIVE_MESSAGE,
  B7_ROW_AMBIGUOUS_MESSAGE,
  B7_UNIT_CLEAR_MESSAGE,
  B7_UNIT_PENDING_MESSAGE,
  applyB7TableNaResult,
  b7AcceptedRowTotal,
  b7AddRowBlocked,
  b7RowAfterTableNa,
  b7RowsAfterDelete,
  b7WasteRowDeletable,
  b7WasteTableNaActive,
  runB7RowDelete,
  runB7TableNaToggle,
  interpretB7WasteAnswers,
  nextB7WastePlaceholderRowId,
  planB7UnitChange,
  resolveB7AmountCommit,
  runB7FieldCommit,
  runB7UnitChange,
  runB7UnitRepair,
} = b7;
const { NUMERIC_INPUT_INVALID_MESSAGE, NUMERIC_INPUT_PRECISION_MESSAGE, NumericCommitCoordinator } = commitMod;
const { numericEnterDecision } = enterMod;

const R1 = 'report-1';
const R2 = 'report-2';
const CHAIN = 'b7:waste-generated';
const branchOf = (unit: B7Unit): B7Branch => (unit === 'm3' ? 'volume' : 'mass');

/** One report's Waste raw answers per instance, with the RPC semantics. */
const makeStore = () => {
  const rows = new Map<string, Map<string, { value: number; unit: B7Unit }>>();
  const calls: string[] = [];
  const failures = new Set<number>();
  let readBackFails = false;
  let created = 0;
  const answers = (instanceId: string) => {
    if (!rows.has(instanceId)) rows.set(instanceId, new Map());
    return rows.get(instanceId)!;
  };
  const failNext = (offset = 0) => failures.add(calls.length + offset);
  const record = (label: string) => {
    const index = calls.length;
    calls.push(label);
    return !failures.has(index);
  };
  const save = async (instanceId: string, field: B7WasteField, value: number, unit: B7Unit) => {
    if (!record(`save ${field} ${value} ${unit}`)) return false;
    const target = answers(instanceId);
    target.set(`${field}:${branchOf(unit)}`, { value, unit });
    target.delete(`${field}:${branchOf(unit) === 'mass' ? 'volume' : 'mass'}`);
    return true;
  };
  const clear = async (instanceId: string, field: B7WasteField) => {
    if (!record(`clear ${field}`)) return false;
    answers(instanceId).delete(`${field}:mass`);
    answers(instanceId).delete(`${field}:volume`);
    return true;
  };
  const raw = (instanceId: string): B7RawAnswer[] => [...answers(instanceId).entries()].map(([key, answer]) => {
    const [field, branch] = key.split(':') as [B7WasteField, B7Branch];
    return { field, branch, valueNumeric: answer.value, unit: answer.unit };
  });
  const readBack = async (instanceId: string) => (readBackFails ? null : interpretB7WasteAnswers(raw(instanceId)));
  return {
    rows,
    calls,
    failNext,
    failReadBack: (fail: boolean) => { readBackFails = fail; },
    created: () => created,
    save,
    clear,
    raw,
    readBack,
    ensureInstance: async () => {
      created += 1;
      calls.push('create');
      return `instance-${created}`;
    },
  };
};

const row = (patch: Partial<B7WasteRowState> = {}): B7WasteRowState => ({
  instanceId: 'instance-1',
  unit: 'kg',
  diverted: null,
  disposal: null,
  issue: null,
  ...patch,
});

const fieldIo = (store: ReturnType<typeof makeStore>, recompute: () => Promise<boolean> = async () => true) => ({
  ensureInstance: store.ensureInstance,
  save: store.save,
  clear: store.clear,
  recompute: async () => {
    store.calls.push('recompute');
    return recompute();
  },
});

const unitIo = (store: ReturnType<typeof makeStore>, instanceId = 'instance-1', recompute: () => Promise<boolean> = async () => true) => ({
  save: (field: B7WasteField, value: number, unit: B7Unit) => store.save(instanceId, field, value, unit),
  readBack: () => store.readBack(instanceId),
  recompute: async () => {
    store.calls.push('recompute');
    return recompute();
  },
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const settled = async () => {
  for (let i = 0; i < 12; i += 1) await flush();
};

// --- Resolver -----------------------------------------------------------------

test('resolver: comma, dot and valid grouping give the same exact value', () => {
  for (const text of ['12345,75', '12345.75', '12 345,75', '12 345.75', '12 345,75', '12 345.75']) {
    assert.deepEqual(resolveB7AmountCommit(text), { kind: 'value', canonical: '12345.75', value: 12345.75 }, text);
  }
});

test('resolver: malformed, exponent, hexadecimal, negative and imprecise input are rejected', () => {
  for (const text of ['abc', '12 34', '1,2,3', '1.234,56', '1e3', '0x10', '3,']) {
    assert.deepEqual(resolveB7AmountCommit(text), { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE }, text);
  }
  for (const text of ['-5', '−1,5', '-0,01']) {
    assert.deepEqual(resolveB7AmountCommit(text), { kind: 'invalid', message: B7_NEGATIVE_MESSAGE }, text);
  }
  assert.deepEqual(resolveB7AmountCommit('9007199254740993'), { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE });
});

test('resolver: zero is a value, empty is empty, -0 is zero, trusted hydrated exponent stays valid', () => {
  assert.deepEqual(resolveB7AmountCommit('0'), { kind: 'value', canonical: '0', value: 0 });
  assert.deepEqual(resolveB7AmountCommit('-0'), { kind: 'value', canonical: '0', value: 0 });
  assert.deepEqual(resolveB7AmountCommit('   '), { kind: 'empty' });
  assert.deepEqual(resolveB7AmountCommit('1e-7', '1e-7'), { kind: 'value', canonical: '1e-7', value: 1e-7 });
  assert.equal(resolveB7AmountCommit('1e-7', '').kind, 'invalid', 'the same text typed by the user is not trusted');
});

test('Enter: valid / empty leave the field; invalid shows the field error without leaving', () => {
  const shown: string[] = [];
  assert.equal(numericEnterDecision(resolveB7AmountCommit('12 345,75'), () => shown.push('x')), 'commit');
  assert.equal(numericEnterDecision(resolveB7AmountCommit(''), () => shown.push('x')), 'commit');
  const invalid = resolveB7AmountCommit('-3');
  assert.equal(numericEnterDecision(invalid, () => shown.push((invalid as { message: string }).message)), 'invalid');
  assert.deepEqual(shown, [B7_NEGATIVE_MESSAGE]);
});

// --- Field commits --------------------------------------------------------------

test('invalid input never reaches persistence (the component gates on the resolver)', async () => {
  const store = makeStore();
  const coordinator = new NumericCommitCoordinator();
  for (const text of ['abc', '-1', '12 34']) {
    const resolution = resolveB7AmountCommit(text, '5');
    assert.equal(resolution.kind, 'invalid');
    // commitB7WasteField returns here: no commit, instance, clear or write.
  }
  await settled();
  assert.deepEqual(store.calls, []);
  assert.equal(coordinator.isBusy(R1, CHAIN), false);
});

test('a failed save keeps the accepted value (no accepted change is reported)', async () => {
  const store = makeStore();
  store.failNext();
  const accepted = { text: '5', unit: 'kg' as const };
  const result = await runB7FieldCommit(row({ diverted: accepted }), 'diverted', '7', fieldIo(store));
  assert.deepEqual(result, { kind: 'not_saved', instanceId: 'instance-1' });
  assert.deepEqual(store.calls, ['save diverted 7 kg'], 'no recompute after a failed write');
});

test('zero is persisted; an empty untouched field creates no instance and writes nothing', async () => {
  const store = makeStore();
  const zero = await runB7FieldCommit(row({ instanceId: null }), 'disposal', '0', fieldIo(store));
  assert.deepEqual(zero, { kind: 'saved', instanceId: 'instance-1', accepted: { text: '0', unit: 'kg' }, syncFailed: false });
  const empty = makeStore();
  assert.deepEqual(await runB7FieldCommit(row({ instanceId: null }), 'diverted', '', fieldIo(empty)), { kind: 'unchanged' });
  assert.deepEqual(empty.calls, [], 'no instance creation for an empty draft');
});

test('clearing one quantity keeps the other quantity, the instance and the row', async () => {
  const store = makeStore();
  await store.save('instance-1', 'diverted', 5, 'kg');
  await store.save('instance-1', 'disposal', 3, 'kg');
  store.calls.length = 0;
  const result = await runB7FieldCommit(
    row({ diverted: { text: '5', unit: 'kg' }, disposal: { text: '3', unit: 'kg' } }),
    'diverted',
    '',
    fieldIo(store),
  );
  assert.deepEqual(result, { kind: 'saved', instanceId: 'instance-1', accepted: null, syncFailed: false });
  assert.deepEqual(store.calls, ['clear diverted', 'recompute']);
  assert.deepEqual(store.raw('instance-1'), [{ field: 'disposal', branch: 'mass', valueNumeric: 3, unit: 'kg' }]);
});

test('a successful raw save followed by a failed recompute / refresh is still saved (sync failure reported)', async () => {
  const store = makeStore();
  const result = await runB7FieldCommit(row(), 'diverted', '4', fieldIo(store, async () => false));
  assert.equal(result.kind, 'saved');
  assert.equal((result as { syncFailed: boolean }).syncFailed, true);
});

test('row total: exact sum of ACCEPTED quantities only', () => {
  assert.equal(b7AcceptedRowTotal(row({ diverted: { text: '0.1', unit: 't' }, disposal: { text: '0.2', unit: 't' } })), '0.3');
  assert.equal(b7AcceptedRowTotal(row({ diverted: { text: '0', unit: 'kg' }, disposal: { text: '5', unit: 'kg' } })), '5');
  assert.equal(b7AcceptedRowTotal(row({ diverted: { text: '1e-7', unit: 'kg' }, disposal: { text: '0.001', unit: 'kg' } })), '0.0010001');
  assert.equal(b7AcceptedRowTotal(row()), null, 'no accepted quantity');
  assert.equal(b7AcceptedRowTotal(row({ diverted: { text: '1', unit: 'kg' }, disposal: { text: '2', unit: 't' }, issue: { kind: 'mixed', targetUnit: null } })), null);
});

// --- Unit changes ----------------------------------------------------------------

test('unit change relabels both accepted quantities (no conversion), in order, with ONE recompute', async () => {
  const store = makeStore();
  await store.save('instance-1', 'diverted', 10, 'kg');
  await store.save('instance-1', 'disposal', 0, 'kg');
  store.calls.length = 0;
  const state = row({ diverted: { text: '10', unit: 'kg' }, disposal: { text: '0', unit: 'kg' } });
  const toTonnes = planB7UnitChange(state, 't', []);
  assert.deepEqual(toTonnes, {
    kind: 'writes',
    unit: 't',
    writes: [{ field: 'diverted', text: '10', value: 10 }, { field: 'disposal', text: '0', value: 0 }],
  });
  assert.deepEqual(await runB7UnitChange(toTonnes as never, unitIo(store)), { kind: 'saved', unit: 't', syncFailed: false });
  assert.deepEqual(store.calls, ['save diverted 10 t', 'save disposal 0 t', 'recompute']);
  assert.deepEqual(interpretB7WasteAnswers(store.raw('instance-1')), {
    unit: 't', diverted: { text: '10', unit: 't' }, disposal: { text: '0', unit: 't' }, issue: null,
  });
});

test('Mass <-> Volume: kg -> m3 -> kg moves both quantities between branches', async () => {
  const store = makeStore();
  await store.save('instance-1', 'diverted', 10, 'kg');
  await store.save('instance-1', 'disposal', 2, 'kg');
  let state = row({ diverted: { text: '10', unit: 'kg' }, disposal: { text: '2', unit: 'kg' } });
  for (const unit of ['m3', 'kg'] as const) {
    const plan = planB7UnitChange(state, unit, []);
    assert.equal((await runB7UnitChange(plan as never, unitIo(store))).kind, 'saved');
    const persisted = store.raw('instance-1');
    assert.ok(persisted.every((answer) => answer.branch === branchOf(unit)), `${unit}: only the ${branchOf(unit)} branch`);
    assert.equal(persisted.length, 2);
    const confirmed = interpretB7WasteAnswers(persisted);
    state = row({ unit: confirmed.unit, diverted: confirmed.diverted, disposal: confirmed.disposal });
  }
  assert.deepEqual(state.diverted, { text: '10', unit: 'kg' });
});

test('unit change is refused for an unresolved (invalid, failed or pending) draft: zero writes', () => {
  const state = row({ diverted: { text: '10', unit: 'kg' }, disposal: { text: '3', unit: 'kg' } });
  for (const pending of [['diverted'], ['disposal'], ['diverted', 'disposal']] as B7WasteField[][]) {
    assert.deepEqual(planB7UnitChange(state, 't', pending), { kind: 'refused', message: B7_UNIT_PENDING_MESSAGE });
  }
});

test('removing the unit: refused while any quantity (zero included) exists; allowed for an empty row', () => {
  assert.deepEqual(planB7UnitChange(row({ disposal: { text: '0', unit: 'kg' } }), '', []), { kind: 'refused', message: B7_UNIT_CLEAR_MESSAGE });
  assert.deepEqual(planB7UnitChange(row({ diverted: { text: '4', unit: 'kg' } }), '', []), { kind: 'refused', message: B7_UNIT_CLEAR_MESSAGE });
  assert.deepEqual(planB7UnitChange(row(), '', []), { kind: 'local', unit: '' });
  assert.deepEqual(planB7UnitChange(row({ unit: '' }), 'm3', []), { kind: 'local', unit: 'm3' }, 'select-unit-first on a new row');
});

// --- Partial unit change, recovery, hydration ---------------------------------------

test('partial unit change: stops, reads back, surfaces mixed units; repair finishes from confirmed values', async () => {
  const store = makeStore();
  await store.save('instance-1', 'diverted', 10, 'kg');
  await store.save('instance-1', 'disposal', 5, 'kg');
  store.calls.length = 0;
  const state = row({ diverted: { text: '10', unit: 'kg' }, disposal: { text: '5', unit: 'kg' } });
  const plan = planB7UnitChange(state, 't', []);
  store.failNext(1); // the disposal write fails
  const result = await runB7UnitChange(plan as never, unitIo(store));
  assert.equal(result.kind, 'partial');
  assert.deepEqual(store.calls, ['save diverted 10 t', 'save disposal 5 t', 'recompute'], 'stopped; one recompute');
  const confirmed = (result as { confirmed: ReturnType<typeof interpretB7WasteAnswers> }).confirmed;
  assert.deepEqual(confirmed, {
    unit: '', diverted: { text: '10', unit: 't' }, disposal: { text: '5', unit: 'kg' }, issue: 'mixed',
  }, 'no shared unit is presented; each quantity keeps its persisted unit');
  assert.equal(b7AcceptedRowTotal({ ...confirmed, issue: { kind: 'mixed', targetUnit: 't' } }), null, 'no mixed-unit row total');

  const mixedRow = row({ unit: '', diverted: confirmed.diverted, disposal: confirmed.disposal, issue: { kind: 'mixed', targetUnit: 't' } });
  store.calls.length = 0;
  assert.equal((await runB7FieldCommit(mixedRow, 'diverted', '11', fieldIo(store))).kind, 'refused', 'no quantity edit on a mixed row');
  assert.deepEqual(store.calls, []);
  const repair = await runB7UnitRepair(mixedRow, 't', unitIo(store));
  assert.equal(repair.kind, 'changed');
  assert.deepEqual(store.calls, ['save disposal 5 t', 'recompute'], 'only the remaining quantity is relabelled');
  assert.equal(interpretB7WasteAnswers(store.raw('instance-1')).issue, null);
});

test('repair refuses when the confirmed quantities differ from the accepted ones (newer change wins)', async () => {
  const store = makeStore();
  await store.save('instance-1', 'diverted', 12, 't'); // changed elsewhere since the partial failure
  await store.save('instance-1', 'disposal', 5, 'kg');
  store.calls.length = 0;
  const mixedRow = row({ unit: '', diverted: { text: '10', unit: 't' }, disposal: { text: '5', unit: 'kg' }, issue: { kind: 'mixed', targetUnit: 't' } });
  const repair = await runB7UnitRepair(mixedRow, 't', unitIo(store));
  assert.equal(repair.kind, 'conflict');
  assert.deepEqual(store.calls, [], 'zero writes');
});

test('failed read-back: the row stays unconfirmed and nothing is written from a stale snapshot', async () => {
  const store = makeStore();
  await store.save('instance-1', 'diverted', 10, 'kg');
  await store.save('instance-1', 'disposal', 5, 'kg');
  const state = row({ diverted: { text: '10', unit: 'kg' }, disposal: { text: '5', unit: 'kg' } });
  store.calls.length = 0;
  store.failNext(1);
  store.failReadBack(true);
  const result = await runB7UnitChange(planB7UnitChange(state, 'm3', []) as never, unitIo(store));
  assert.deepEqual(result, { kind: 'partial', confirmed: null, syncFailed: false });
  const unconfirmed = row({ ...state, issue: { kind: 'unconfirmed', targetUnit: 'm3' } });
  assert.equal((await runB7FieldCommit(unconfirmed, 'diverted', '1', fieldIo(store))).kind, 'refused');
  assert.equal(planB7UnitChange(unconfirmed, 'kg', []).kind, 'refused');
  store.calls.length = 0;
  assert.deepEqual(await runB7UnitRepair(unconfirmed, 'm3', unitIo(store)), { kind: 'unconfirmed' });
  assert.deepEqual(store.calls, []);
});

test('hydration: inconsistent saved units are surfaced, ambiguous branches are not guessed', () => {
  const mixed = interpretB7WasteAnswers([
    { field: 'diverted', branch: 'mass', valueNumeric: 10, unit: 'kg' },
    { field: 'disposal', branch: 'mass', valueNumeric: 5, unit: 't' },
  ]);
  assert.equal(mixed.issue, 'mixed');
  assert.equal(mixed.unit, '');
  const bothBranches = interpretB7WasteAnswers([
    { field: 'diverted', branch: 'mass', valueNumeric: 10, unit: 'kg' },
    { field: 'diverted', branch: 'volume', valueNumeric: 2, unit: 'm3' },
  ]);
  assert.deepEqual(bothBranches, { unit: '', diverted: null, disposal: null, issue: 'ambiguous' });
  const contradiction = interpretB7WasteAnswers([{ field: 'disposal', branch: 'mass', valueNumeric: 1, unit: 'm3' }]);
  assert.equal(contradiction.issue, 'ambiguous');
  assert.deepEqual(planB7UnitChange(row({ issue: { kind: 'ambiguous' } }), 'kg', []), { kind: 'refused', message: B7_ROW_AMBIGUOUS_MESSAGE });
  // Value-less answers (Omit placeholders) and missing units keep the existing fallbacks.
  assert.deepEqual(interpretB7WasteAnswers([{ field: 'diverted', branch: 'volume', valueNumeric: null, unit: null }]), {
    unit: 'm3', diverted: null, disposal: null, issue: null,
  });
  assert.deepEqual(interpretB7WasteAnswers([{ field: 'diverted', branch: 'mass', valueNumeric: 3, unit: null }]).diverted, { text: '3', unit: 'kg' });
});

// --- Ordering on the Waste chain ------------------------------------------------------

/** The component's Waste wiring: one chain per report; ops read the latest rows when they run. */
const makeTable = () => {
  const store = makeStore();
  const coordinator = new NumericCommitCoordinator();
  const rows = new Map<string, B7WasteRowState>();
  const events: string[] = [];
  const enqueue = (label: string, op: () => Promise<void>) => coordinator.enqueue(R1, CHAIN, async () => {
    events.push(`start ${label}`);
    await op();
  });
  const commit = (rowId: string, field: B7WasteField, candidate: string) => enqueue(`${field} ${candidate}`, async () => {
    const result = await runB7FieldCommit(rows.get(rowId) ?? null, field, candidate, {
      ...fieldIo(store),
      ensureInstance: async () => {
        const id = await store.ensureInstance();
        const current = rows.get(rowId);
        if (current) rows.set(rowId, { ...current, instanceId: id });
        return id;
      },
      save: store.save,
    });
    events.push(`${field} ${result.kind}`);
    if (result.kind === 'saved') {
      const current = rows.get(rowId)!;
      rows.set(rowId, { ...current, instanceId: result.instanceId, [field]: result.accepted });
    }
  });
  const changeUnit = (rowId: string, unit: B7Unit, pending: () => B7WasteField[] = () => []) => enqueue(`unit ${unit}`, async () => {
    const state = rows.get(rowId);
    if (!state) return;
    const plan = planB7UnitChange(state, unit, pending());
    events.push(`unit plan ${plan.kind}`);
    if (plan.kind === 'local') rows.set(rowId, { ...state, unit: plan.unit });
    if (plan.kind !== 'writes') return;
    const result = await runB7UnitChange(plan, unitIo(store, state.instanceId as string));
    if (result.kind === 'saved') {
      rows.set(rowId, {
        ...state,
        unit,
        diverted: state.diverted && { ...state.diverted, unit },
        disposal: state.disposal && { ...state.disposal, unit },
      });
    }
  });
  const remove = (rowId: string) => enqueue(`delete ${rowId}`, async () => {
    store.calls.push(`delete ${rowId}`);
    rows.delete(rowId);
  });
  return { store, coordinator, rows, events, enqueue, commit, changeUnit, remove };
};

test('rapid commits across rows run in order; each plans from the accepted state left by the previous one', async () => {
  const table = makeTable();
  table.rows.set('a', row({ instanceId: 'instance-a' }));
  table.rows.set('b', row({ instanceId: 'instance-b', unit: 't' }));
  await Promise.all([
    table.commit('a', 'diverted', '1'),
    table.commit('b', 'disposal', '2'),
    table.commit('a', 'disposal', '3'),
    table.commit('a', 'diverted', '1'),
  ]);
  assert.deepEqual(table.store.calls.filter((call) => call.startsWith('save')), ['save diverted 1 kg', 'save disposal 2 t', 'save disposal 3 kg']);
  assert.equal(table.events.at(-1), 'diverted unchanged', 'the repeated value saw the accepted 1 and wrote nothing');
});

test('a unit change after a pending blur / Enter commit waits for it and relabels the newly accepted value', async () => {
  const table = makeTable();
  table.rows.set('a', row({ diverted: { text: '5', unit: 'kg' } }));
  const commit = table.commit('a', 'diverted', '7');
  const unit = table.changeUnit('a', 't');
  await Promise.all([commit, unit]);
  assert.deepEqual(table.store.calls.filter((call) => call.startsWith('save')), ['save diverted 7 kg', 'save diverted 7 t']);
  assert.deepEqual(table.rows.get('a')?.diverted, { text: '7', unit: 't' });
});

test('a failed preceding commit leaves its draft unresolved, so the following unit change is refused', async () => {
  const table = makeTable();
  table.rows.set('a', row({ diverted: { text: '5', unit: 'kg' } }));
  table.store.failNext();
  let draftStillPending = true;
  const commit = table.commit('a', 'diverted', '7').then(() => {
    draftStillPending = table.rows.get('a')?.diverted?.text !== '7'; // the component keeps the draft on failure
  });
  const unit = table.changeUnit('a', 't', () => (draftStillPending ? ['diverted'] : []));
  await Promise.all([commit, unit]);
  assert.ok(table.events.includes('unit plan refused'));
  assert.deepEqual(table.store.calls, ['save diverted 7 kg'], 'zero unit-change writes');
  assert.deepEqual(table.rows.get('a')?.diverted, { text: '5', unit: 'kg' }, 'accepted value unchanged');
});

test('delete while a commit is pending: ordered; a later commit for the deleted row never creates or resurrects it', async () => {
  const table = makeTable();
  table.rows.set('a', row({ instanceId: null }));
  const first = table.commit('a', 'diverted', '4');
  const remove = table.remove('a');
  const late = table.commit('a', 'disposal', '9');
  await Promise.all([first, remove, late]);
  assert.deepEqual(table.store.calls.filter((call) => !call.startsWith('recompute')), ['create', 'save diverted 4 kg', 'delete a']);
  assert.equal(table.store.created(), 1, 'no orphaned second instance');
  assert.equal(table.events.at(-1), 'disposal skipped');
  assert.equal(table.rows.has('a'), false);
});

test('N/A and Omit run in request order with quantity commits (no late write after them)', async () => {
  const table = makeTable();
  table.rows.set('a', row());
  const ops = [
    table.commit('a', 'diverted', '1'),
    table.enqueue('table N/A', async () => { table.store.calls.push('table N/A'); }),
    table.enqueue('row Omit', async () => { table.store.calls.push('row Omit'); }),
  ];
  await Promise.all(ops);
  assert.deepEqual(table.store.calls.filter((call) => call !== 'recompute'), ['save diverted 1 kg', 'table N/A', 'row Omit']);
});

test('report isolation: each report has its own Waste chain; a held report-1 write never blocks or reaches report 2', async () => {
  const coordinator = new NumericCommitCoordinator();
  const order: string[] = [];
  let release!: () => void;
  const held = coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = () => { order.push('r1 write'); resolve(); }; }));
  await coordinator.enqueue(R2, CHAIN, async () => { order.push('r2 write'); });
  assert.deepEqual(order, ['r2 write'], 'report 2 is not queued behind report 1');
  release();
  await held;
  assert.deepEqual(order, ['r2 write', 'r1 write']);
});

// --- Execution-time answer-state guard (P5A.1 correction) ------------------------

/** Table N/A / row Omit as the component runs them: flags change only after success. */
const answerStateOp = (
  table: ReturnType<typeof makeTable>,
  rowId: string,
  flag: 'isNa' | 'isOmitted',
  next: boolean,
  succeeds = true,
) => table.enqueue(`${flag} ${next}`, async () => {
  table.store.calls.push(`${flag} ${next}`);
  if (!succeeds) return;
  const current = table.rows.get(rowId);
  if (current) table.rows.set(rowId, { ...current, [flag]: next });
});

for (const flag of ['isNa', 'isOmitted'] as const) {
  test(`${flag}: pending activation, then a queued quantity edit -> the edit is refused (zero writes, no recompute)`, async () => {
    const table = makeTable();
    table.rows.set('a', row({ instanceId: null, diverted: null, disposal: { text: '3', unit: 'kg' } }));
    await Promise.all([answerStateOp(table, 'a', flag, true), table.commit('a', 'diverted', '5'), table.commit('a', 'disposal', '')]);
    assert.deepEqual(table.store.calls, [`${flag} true`], 'no instance creation, clear, write or recompute');
    assert.deepEqual(table.events.filter((event) => !event.startsWith('start')), ['diverted refused', 'disposal refused']);
    assert.equal(table.rows.get('a')?.[flag], true, 'the answer state is preserved');
    assert.deepEqual(table.rows.get('a')?.disposal, { text: '3', unit: 'kg' }, 'the accepted quantity is preserved');
    const refused = await runB7FieldCommit(table.rows.get('a')!, 'diverted', '5', fieldIo(table.store));
    assert.deepEqual(refused, { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE }, 'not reported as saved');
  });

  test(`${flag}: a quantity commit requested BEFORE the answer state saves first, then the answer state applies`, async () => {
    const table = makeTable();
    table.rows.set('a', row());
    await Promise.all([table.commit('a', 'diverted', '5'), answerStateOp(table, 'a', flag, true)]);
    assert.deepEqual(table.store.calls, ['save diverted 5 kg', 'recompute', `${flag} true`]);
    assert.deepEqual(table.rows.get('a')?.diverted, { text: '5', unit: 'kg' });
    assert.equal(table.rows.get('a')?.[flag], true);
  });

  test(`${flag}: successful removal restores normal editing; the refused edit is not replayed`, async () => {
    const table = makeTable();
    table.rows.set('a', row());
    await Promise.all([answerStateOp(table, 'a', flag, true), table.commit('a', 'diverted', '5'), answerStateOp(table, 'a', flag, false)]);
    assert.ok(!table.store.calls.some((call) => call.startsWith('save')), 'the edit refused while blocked is never replayed');
    await table.commit('a', 'diverted', '6');
    assert.ok(table.store.calls.includes('save diverted 6 kg'), 'a new edit after restoration saves normally');
  });

  test(`${flag}: a FAILED answer-state operation does not block a following permitted commit`, async () => {
    const table = makeTable();
    table.rows.set('a', row());
    await Promise.all([answerStateOp(table, 'a', flag, true, false), table.commit('a', 'diverted', '5')]);
    assert.deepEqual(table.store.calls, [`${flag} true`, 'save diverted 5 kg', 'recompute']);
  });
}

test('unit change and repair cannot bypass the execution-time answer-state guard', async () => {
  const quantities = { diverted: { text: '10', unit: 'kg' as const }, disposal: { text: '5', unit: 'kg' as const } };
  for (const flags of [{ isNa: true }, { isOmitted: true }]) {
    const store = makeStore();
    const blocked = row({ ...quantities, ...flags });
    assert.deepEqual(planB7UnitChange(blocked, 't', []), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
    assert.deepEqual(planB7UnitChange(blocked, '', []), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
    const mixedBlocked = row({ unit: '', diverted: quantities.diverted, disposal: { text: '5', unit: 't' }, issue: { kind: 'mixed', targetUnit: 't' }, ...flags });
    assert.deepEqual(await runB7UnitRepair(mixedBlocked, 't', unitIo(store)), { kind: 'blocked', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
    assert.deepEqual(store.calls, [], 'no read-back, write or recompute');
  }
  // Through the chain: N/A succeeds first, the queued unit change is refused.
  const table = makeTable();
  table.rows.set('a', row(quantities));
  await Promise.all([answerStateOp(table, 'a', 'isNa', true), table.changeUnit('a', 't')]);
  assert.deepEqual(table.store.calls, ['isNa true']);
  assert.ok(table.events.includes('unit plan refused'));
  assert.deepEqual(table.rows.get('a')?.diverted, quantities.diverted);
});

// --- Table-level N/A guard (P5A.1 final correction) ---------------------------------

/**
 * Two reports, each with its own Waste chain, rows and CONFIRMED table N/A
 * state. Like confirmedB7TableNaFor(), the table state is read when an
 * operation RUNS and injected into the row state; a successful table N/A
 * operation updates it before the next queued operation executes.
 */
const makeReports = () => {
  const coordinator = new NumericCommitCoordinator();
  const reports = new Map<string, { store: ReturnType<typeof makeStore>; rows: Map<string, B7WasteRowState>; tableNa: boolean }>();
  for (const id of [R1, R2]) reports.set(id, { store: makeStore(), rows: new Map(), tableNa: false });
  const at = (reportId: string) => reports.get(reportId)!;
  const stateOf = (reportId: string, rowId: string) => {
    const current = at(reportId).rows.get(rowId);
    return current ? { ...current, tableNa: at(reportId).tableNa } : null;
  };
  const commit = (reportId: string, rowId: string, field: B7WasteField, candidate: string) => coordinator.enqueue(reportId, CHAIN, async () => (
    runB7FieldCommit(stateOf(reportId, rowId), field, candidate, fieldIo(at(reportId).store))
  ));
  const changeUnit = (reportId: string, rowId: string, unit: B7Unit | '') => coordinator.enqueue(reportId, CHAIN, async () => {
    const state = stateOf(reportId, rowId);
    return state ? planB7UnitChange(state, unit, []) : null;
  });
  const repair = (reportId: string, rowId: string, unit: B7Unit) => coordinator.enqueue(reportId, CHAIN, async () => (
    runB7UnitRepair(stateOf(reportId, rowId)!, unit, unitIo(at(reportId).store, 'instance-1'))
  ));
  const setTableNa = (reportId: string, next: boolean, succeeds = true) => coordinator.enqueue(reportId, CHAIN, async () => {
    at(reportId).store.calls.push(`table N/A ${next}`);
    if (succeeds) at(reportId).tableNa = next;
  });
  return { at, commit, changeUnit, repair, setTableNa };
};

/** A hydrated placeholder-like row: no answers of its own, so isNa is false. */
const placeholder = (patch: Partial<B7WasteRowState> = {}) => row({ instanceId: null, isNa: false, isOmitted: false, ...patch });

test('table N/A with a hydrated row whose own isNa is false: a queued quantity commit is refused (zero calls)', async () => {
  const reports = makeReports();
  reports.at(R1).tableNa = true; // confirmed at hydration (derived totals carry na)
  reports.at(R1).rows.set('1', placeholder());
  const result = await reports.commit(R1, '1', 'diverted', '5');
  assert.deepEqual(result, { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(reports.at(R1).store.calls, [], 'no instance creation, write or recompute');
  assert.equal(reports.at(R1).store.created(), 0);
});

test('table N/A: an individual quantity clear is refused too (zero calls)', async () => {
  const reports = makeReports();
  reports.at(R1).tableNa = true;
  reports.at(R1).rows.set('a', row({ isNa: false, diverted: { text: '5', unit: 'kg' }, disposal: { text: '2', unit: 'kg' } }));
  assert.deepEqual(await reports.commit(R1, 'a', 'diverted', ''), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(reports.at(R1).store.calls, []);
  assert.deepEqual(reports.at(R1).rows.get('a')?.diverted, { text: '5', unit: 'kg' }, 'accepted quantity preserved');
});

test('table N/A: unit change, unit clearing and repair are refused (zero calls)', async () => {
  const reports = makeReports();
  reports.at(R1).tableNa = true;
  reports.at(R1).rows.set('a', row({ isNa: false, diverted: { text: '10', unit: 'kg' } }));
  reports.at(R1).rows.set('m', row({ isNa: false, unit: '', diverted: { text: '10', unit: 't' }, disposal: { text: '5', unit: 'kg' }, issue: { kind: 'mixed', targetUnit: 't' } }));
  assert.deepEqual(await reports.changeUnit(R1, 'a', 't'), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(await reports.changeUnit(R1, 'a', ''), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(await reports.repair(R1, 'm', 't'), { kind: 'blocked', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(reports.at(R1).store.calls, [], 'no read-back, write or recompute');
});

test('a successful table N/A updates the state seen by the NEXT queued operation; a failed one does not', async () => {
  const reports = makeReports();
  reports.at(R1).rows.set('1', placeholder());
  const [, blocked] = await Promise.all([reports.setTableNa(R1, true), reports.commit(R1, '1', 'diverted', '5')]);
  assert.equal((blocked as { kind: string }).kind, 'refused');
  assert.deepEqual(reports.at(R1).store.calls, ['table N/A true']);

  const failing = makeReports();
  failing.at(R1).rows.set('1', placeholder());
  const [, allowed] = await Promise.all([failing.setTableNa(R1, true, false), failing.commit(R1, '1', 'diverted', '5')]);
  assert.equal((allowed as { kind: string }).kind, 'saved', 'a failed N/A operation does not block the commit');
});

test('successful table N/A removal restores editing (the earlier refused edit is not replayed)', async () => {
  const reports = makeReports();
  reports.at(R1).tableNa = true;
  reports.at(R1).rows.set('1', placeholder());
  const results = await Promise.all([
    reports.commit(R1, '1', 'diverted', '5'),
    reports.setTableNa(R1, false),
    reports.commit(R1, '1', 'diverted', '6'),
  ]);
  assert.equal((results[0] as { kind: string }).kind, 'refused');
  assert.equal((results[2] as { kind: string }).kind, 'saved');
  assert.deepEqual(reports.at(R1).store.calls.filter((call) => call !== 'recompute'), ['table N/A false', 'create', 'save diverted 6 kg']);
});

test('row-level N/A and Omit guards remain effective without table N/A', async () => {
  const reports = makeReports();
  reports.at(R1).rows.set('n', row({ isNa: true }));
  reports.at(R1).rows.set('o', row({ isOmitted: true }));
  for (const rowId of ['n', 'o']) {
    assert.deepEqual(await reports.commit(R1, rowId, 'diverted', '5'), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
    assert.deepEqual(await reports.changeUnit(R1, rowId, 't'), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  }
  assert.deepEqual(reports.at(R1).store.calls, []);
});

test('report isolation: table N/A of one report never blocks or unblocks another report', async () => {
  const reports = makeReports();
  reports.at(R1).tableNa = true;
  reports.at(R1).rows.set('1', placeholder());
  reports.at(R2).rows.set('1', placeholder());
  const [r1, r2] = await Promise.all([reports.commit(R1, '1', 'diverted', '5'), reports.commit(R2, '1', 'diverted', '5')]);
  assert.equal((r1 as { kind: string }).kind, 'refused', 'report 1 is N/A');
  assert.equal((r2 as { kind: string }).kind, 'saved', 'report 2 is unaffected');
  assert.deepEqual(reports.at(R1).store.calls, []);
  await reports.setTableNa(R2, true);
  assert.equal(reports.at(R1).tableNa, true);
  assert.equal((await reports.commit(R2, '1', 'disposal', '1') as { kind: string }).kind, 'refused');
  assert.equal(reports.at(R1).tableNa, true, 'report 2 changes never touch report 1');
});

// --- Confirmed table N/A after refresh failure (P5A.1) ---------------------------------

const DERIVED = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'];

/**
 * The component's table-N/A flow on the accepted model: the RPC result is
 * applied (applyB7TableNaResult) only after it succeeds; the refresh may fail
 * and then changes nothing; queued operations derive the table state when
 * they RUN (b7WasteTableNaActive), never from a captured boolean.
 */
const makeAcceptedReports = () => {
  const coordinator = new NumericCommitCoordinator();
  type Report = { answers: Record<string, { na?: boolean }>; db: Record<string, { na?: boolean }>; store: ReturnType<typeof makeStore>; rows: Map<string, B7WasteRowState>; added: number };
  const reports = new Map<string, Report>();
  for (const id of [R1, R2]) reports.set(id, { answers: {}, db: {}, store: makeStore(), rows: new Map(), added: 0 });
  const at = (reportId: string) => reports.get(reportId)!;
  const tableNa = (reportId: string) => b7WasteTableNaActive(at(reportId).answers, DERIVED, DERIVED.length);
  const toggleNa = (reportId: string, next: boolean, options: { rpcOk?: boolean; refreshOk?: boolean } = {}) => coordinator.enqueue(reportId, CHAIN, async () => {
    const report = at(reportId);
    if (options.rpcOk === false) return 'failed';
    report.db = applyB7TableNaResult(report.db, DERIVED, next); // persisted
    report.answers = applyB7TableNaResult(report.answers, DERIVED, next); // confirmed at once
    if (options.refreshOk !== false) report.answers = { ...report.db }; // authoritative refresh
    return options.refreshOk === false ? 'saved_sync_failed' : 'saved';
  });
  const commit = (reportId: string, rowId: string, field: B7WasteField, candidate: string) => coordinator.enqueue(reportId, CHAIN, async () => {
    const current = at(reportId).rows.get(rowId);
    return runB7FieldCommit(current ? { ...current, tableNa: tableNa(reportId) } : null, field, candidate, fieldIo(at(reportId).store));
  });
  const addRow = (reportId: string) => coordinator.enqueue(reportId, CHAIN, async () => {
    if (b7AddRowBlocked(tableNa(reportId))) return 'refused';
    at(reportId).added += 1;
    await at(reportId).store.ensureInstance();
    return 'created';
  });
  return { at, tableNa, toggleNa, commit, addRow };
};

test('N/A persisted, refresh fails, then a pending quantity edit: zero quantity writes', async () => {
  const reports = makeAcceptedReports();
  reports.at(R1).rows.set('1', placeholder());
  const [naResult, edit] = await Promise.all([
    reports.toggleNa(R1, true, { refreshOk: false }),
    reports.commit(R1, '1', 'diverted', '5'),
  ]);
  assert.equal(naResult, 'saved_sync_failed', 'persisted, refresh failed (sync error shown)');
  assert.equal(reports.tableNa(R1), true, 'the confirmed state reflects the successful N/A without the refresh');
  assert.deepEqual(edit, { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(reports.at(R1).store.calls, [], 'no instance creation, write or recompute');
});

test('N/A persisted, refresh fails, then a pending Add row: zero instance creation', async () => {
  const reports = makeAcceptedReports();
  const [, added] = await Promise.all([reports.toggleNa(R1, true, { refreshOk: false }), reports.addRow(R1)]);
  assert.equal(added, 'refused');
  assert.equal(reports.at(R1).store.created(), 0);
  assert.equal(b7AddRowBlocked(false), false, 'Add row stays available when the table is not N/A');
});

test('a stale render cannot unblock the confirmed N/A: recomputing from the accepted answers stays N/A', async () => {
  const reports = makeAcceptedReports();
  await reports.toggleNa(R1, true, { refreshOk: false });
  const accepted = reports.at(R1).answers;
  for (let render = 0; render < 3; render += 1) {
    assert.equal(b7WasteTableNaActive(accepted, DERIVED, DERIVED.length), true);
  }
  assert.equal(b7WasteTableNaActive(accepted, DERIVED.slice(0, 5), DERIVED.length), false, 'an incomplete derived set is not N/A');
  assert.deepEqual(applyB7TableNaResult({ d1: { na: true, other: 1 } as { na?: boolean } }, ['d1'], true), { d1: { na: true, other: 1 } }, 'other metadata kept');
});

test('successful N/A removal restores eligibility, also when the following synchronization fails', async () => {
  for (const refreshOk of [true, false]) {
    const reports = makeAcceptedReports();
    await reports.toggleNa(R1, true);
    reports.at(R1).rows.set('1', placeholder());
    const [blocked, removal, saved, added] = await Promise.all([
      reports.commit(R1, '1', 'diverted', '5'),
      reports.toggleNa(R1, false, { refreshOk }),
      reports.commit(R1, '1', 'diverted', '6'),
      reports.addRow(R1),
    ]);
    assert.equal((blocked as { kind: string }).kind, 'refused');
    assert.equal(removal, refreshOk ? 'saved' : 'saved_sync_failed');
    assert.equal(reports.tableNa(R1), false, `refresh ${refreshOk ? 'ok' : 'failed'}: confirmed removal`);
    assert.equal((saved as { kind: string }).kind, 'saved', 'editing restored; the earlier refused edit is not replayed');
    assert.equal(added, 'created');
  }
});

test('failed N/A persistence preserves the previous confirmed state (both directions)', async () => {
  const reports = makeAcceptedReports();
  reports.at(R1).rows.set('1', placeholder());
  const [failedOn, allowed] = await Promise.all([reports.toggleNa(R1, true, { rpcOk: false }), reports.commit(R1, '1', 'diverted', '5')]);
  assert.equal(failedOn, 'failed');
  assert.equal(reports.tableNa(R1), false);
  assert.equal((allowed as { kind: string }).kind, 'saved');

  await reports.toggleNa(R1, true);
  const [failedOff, stillBlocked] = await Promise.all([reports.toggleNa(R1, false, { rpcOk: false }), reports.commit(R1, '1', 'disposal', '2')]);
  assert.equal(failedOff, 'failed');
  assert.equal(reports.tableNa(R1), true, 'a failed removal keeps the table N/A');
  assert.equal((stillBlocked as { kind: string }).kind, 'refused');
});

test('report isolation: confirmed table N/A of one report never affects another', async () => {
  const reports = makeAcceptedReports();
  reports.at(R1).rows.set('1', placeholder());
  reports.at(R2).rows.set('1', placeholder());
  await reports.toggleNa(R1, true, { refreshOk: false });
  const [r1Edit, r2Edit, r1Add, r2Add] = await Promise.all([
    reports.commit(R1, '1', 'diverted', '5'),
    reports.commit(R2, '1', 'diverted', '5'),
    reports.addRow(R1),
    reports.addRow(R2),
  ]);
  assert.equal((r1Edit as { kind: string }).kind, 'refused');
  assert.equal((r2Edit as { kind: string }).kind, 'saved');
  assert.equal(r1Add, 'refused');
  assert.equal(r2Add, 'created');
  assert.equal(reports.tableNa(R2), false);
});

// --- Table N/A through the atomic RPC (save_b7_waste_generated_table_na) -------------

/** I/O stubs for runB7TableNaToggle; every call is recorded (there is no recompute or derived-write step). */
const makeToggleIo = (options: { persist?: boolean | 'throw'; refresh?: boolean; progress?: boolean } = {}) => {
  const calls: string[] = [];
  return {
    calls,
    io: {
      persist: async (next: boolean) => {
        calls.push(`rpc ${next}`);
        if (options.persist === 'throw') throw new Error('network');
        return options.persist ?? true;
      },
      applyConfirmed: (next: boolean) => { calls.push(`apply ${next}`); },
      refreshDerived: async () => { calls.push('refresh'); return options.refresh ?? true; },
      refreshProgress: async () => { calls.push('cta'); return options.progress ?? true; },
    },
  };
};

test('RPC activation: one RPC, confirmed state applied, refresh + progress, NO recompute', async () => {
  const { calls, io } = makeToggleIo();
  assert.deepEqual(await runB7TableNaToggle(true, io), { kind: 'saved', syncFailed: false });
  assert.deepEqual(calls, ['rpc true', 'apply true', 'refresh', 'cta']);
});

test('RPC removal: the server recomputes; the client only refreshes -- no recompute, no reconciliation, no derived write', async () => {
  const { calls, io } = makeToggleIo();
  assert.deepEqual(await runB7TableNaToggle(false, io), { kind: 'saved', syncFailed: false });
  assert.deepEqual(calls, ['rpc false', 'apply false', 'refresh', 'cta']);
  assert.equal(calls.filter((call) => /recompute|reconcile|derived/.test(call)).length, 0, 'zero client recompute / derived-write calls');
  // W2.2: the toggle contract has no reconciliation callback any more.
  assert.equal('reconcileDerivedState' in io, false);
});

test('RPC failure, non-true result or exception: accepted state unchanged, nothing else runs', async () => {
  for (const persist of [false, 'throw'] as const) {
    for (const next of [true, false]) {
      const { calls, io } = makeToggleIo({ persist });
      assert.deepEqual(await runB7TableNaToggle(next, io), { kind: 'failed' });
      assert.deepEqual(calls, [`rpc ${next}`], `${String(persist)} / ${next}: no apply, refresh or progress`);
    }
  }
});

test('persisted, then refresh / progress failure: still saved and applied, sync failure reported', async () => {
  for (const failing of [{ refresh: false }, { progress: false }]) {
    for (const next of [true, false]) {
      const { calls, io } = makeToggleIo(failing);
      const result = await runB7TableNaToggle(next, io);
      assert.deepEqual(result, { kind: 'saved', syncFailed: true });
      assert.ok(calls.includes(`apply ${next}`), 'the confirmed result is applied regardless');
      assert.deepEqual(calls, [`rpc ${next}`, `apply ${next}`, 'refresh', 'cta'], 'both refreshes still attempted');
    }
  }
});

test('local flags mirror the RPC contract: N/A replaces Omitted; removal restores neither Omit nor values', () => {
  const answers = {
    d1: { na: false, omitted_sensitive: true, value_numeric: '1.5', source: 'system' },
    d2: { na: false, omitted_sensitive: false, value_numeric: '' },
  };
  const activated = applyB7TableNaResult(answers, ['d1', 'd2'], true);
  assert.deepEqual(activated.d1, { na: true, omitted_sensitive: false, value_numeric: '1.5', source: 'system' });
  assert.deepEqual(activated.d2, { na: true, omitted_sensitive: false, value_numeric: '' });
  const removed = applyB7TableNaResult(activated, ['d1', 'd2'], false);
  assert.deepEqual(removed.d1, { na: false, omitted_sensitive: false, value_numeric: '1.5', source: 'system' }, 'values kept, Omit not restored');
  assert.deepEqual(b7RowAfterTableNa({ rowId: 'a', isNa: false, isOmitted: true }, true), { rowId: 'a', isNa: true, isOmitted: false });
  assert.deepEqual(b7RowAfterTableNa({ rowId: 'a', isNa: true, isOmitted: false }, false), { rowId: 'a', isNa: false, isOmitted: false });
});

/**
 * The component's queued table N/A flow on the accepted model: the RPC
 * (persist) result is applied through runB7TableNaToggle; queued operations
 * derive the table state when they RUN.
 */
const makeRpcReports = () => {
  const coordinator = new NumericCommitCoordinator();
  type Report = {
    answers: Record<string, { na?: boolean; omitted_sensitive?: boolean }>;
    rows: Map<string, B7WasteRowState>;
    store: ReturnType<typeof makeStore>;
    serverRecomputes: number;
  };
  const reports = new Map<string, Report>();
  for (const id of [R1, R2]) reports.set(id, { answers: {}, rows: new Map(), store: makeStore(), serverRecomputes: 0 });
  const at = (reportId: string) => reports.get(reportId)!;
  const tableNa = (reportId: string) => b7WasteTableNaActive(at(reportId).answers, DERIVED, DERIVED.length);
  const toggle = (reportId: string, next: boolean, options: { persist?: boolean; refresh?: boolean } = {}) => coordinator.enqueue(reportId, CHAIN, async () => {
    const report = at(reportId);
    const io = makeToggleIo({ refresh: options.refresh });
    return runB7TableNaToggle(next, {
      ...io.io,
      persist: async (value) => {
        if (options.persist === false) return false;
        if (!value) report.serverRecomputes += 1; // inside the RPC, not the client
        return true;
      },
      applyConfirmed: (value) => {
        report.answers = applyB7TableNaResult(report.answers, DERIVED, value);
        for (const [rowId, current] of report.rows) report.rows.set(rowId, b7RowAfterTableNa(current, value));
      },
    });
  });
  const stateOf = (reportId: string, rowId: string) => {
    const current = at(reportId).rows.get(rowId);
    return current ? { ...current, tableNa: tableNa(reportId) } : null;
  };
  const commit = (reportId: string, rowId: string, field: B7WasteField, candidate: string) => coordinator.enqueue(reportId, CHAIN, async () => (
    runB7FieldCommit(stateOf(reportId, rowId), field, candidate, fieldIo(at(reportId).store))
  ));
  const changeUnit = (reportId: string, rowId: string, unit: B7Unit | '') => coordinator.enqueue(reportId, CHAIN, async () => {
    const state = stateOf(reportId, rowId);
    return state ? planB7UnitChange(state, unit, []) : null;
  });
  const repair = (reportId: string, rowId: string, unit: B7Unit) => coordinator.enqueue(reportId, CHAIN, async () => (
    runB7UnitRepair(stateOf(reportId, rowId)!, unit, unitIo(at(reportId).store, 'instance-1'))
  ));
  const addRow = (reportId: string) => coordinator.enqueue(reportId, CHAIN, async () => {
    if (b7AddRowBlocked(tableNa(reportId))) return 'refused';
    await at(reportId).store.ensureInstance();
    return 'created';
  });
  return { at, tableNa, toggle, commit, changeUnit, repair, addRow };
};

test('RPC activation succeeds, refresh fails: queued quantity, clear, unit change, repair and Add row are blocked', async () => {
  const reports = makeRpcReports();
  reports.at(R1).rows.set('1', placeholder());
  reports.at(R1).rows.set('a', row({ isNa: false, diverted: { text: '5', unit: 'kg' } }));
  reports.at(R1).rows.set('m', row({ isNa: false, unit: '', diverted: { text: '5', unit: 't' }, disposal: { text: '1', unit: 'kg' }, issue: { kind: 'mixed', targetUnit: 't' } }));
  const results = await Promise.all([
    reports.toggle(R1, true, { refresh: false }),
    reports.commit(R1, '1', 'diverted', '5'),
    reports.commit(R1, 'a', 'diverted', ''),
    reports.changeUnit(R1, 'a', 't'),
    reports.repair(R1, 'm', 't'),
    reports.addRow(R1),
  ]);
  assert.deepEqual(results[0], { kind: 'saved', syncFailed: true });
  assert.equal(reports.tableNa(R1), true, 'confirmed by the RPC result, not by the failed refresh');
  assert.deepEqual(results[1], { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(results[2], { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(results[3], { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(results[4], { kind: 'blocked', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.equal(results[5], 'refused');
  assert.deepEqual(reports.at(R1).store.calls, [], 'zero instance, write, clear, read-back or recompute calls');
});

test('a failed RPC keeps the previous accepted state (no N/A, editing allowed)', async () => {
  const reports = makeRpcReports();
  reports.at(R1).rows.set('1', placeholder());
  const [toggled, committed] = await Promise.all([reports.toggle(R1, true, { persist: false }), reports.commit(R1, '1', 'diverted', '5')]);
  assert.deepEqual(toggled, { kind: 'failed' });
  assert.equal(reports.tableNa(R1), false);
  assert.equal(reports.at(R1).rows.get('1')?.isNa, false);
  assert.equal((committed as { kind: string }).kind, 'saved');
});

test('confirmed RPC removal restores editing and Add row; exactly one recompute (server-side), none in the client', async () => {
  const reports = makeRpcReports();
  await reports.toggle(R1, true);
  reports.at(R1).rows.set('1', placeholder({ isNa: true }));
  const [blocked, removal, saved, added] = await Promise.all([
    reports.commit(R1, '1', 'diverted', '5'),
    reports.toggle(R1, false, { refresh: false }),
    reports.commit(R1, '1', 'diverted', '6'),
    reports.addRow(R1),
  ]);
  assert.equal((blocked as { kind: string }).kind, 'refused');
  assert.deepEqual(removal, { kind: 'saved', syncFailed: true });
  assert.equal(reports.tableNa(R1), false);
  assert.equal(reports.at(R1).rows.get('1')?.isNa, false);
  assert.equal((saved as { kind: string }).kind, 'saved', 'editing restored; the refused edit is not replayed');
  assert.equal(added, 'created');
  assert.equal(reports.at(R1).serverRecomputes, 1, 'the removal recompute ran once, inside the RPC');
  assert.equal(reports.at(R1).store.calls.filter((call) => call === 'recompute').length, 1, 'only the new quantity commit recomputes');
});

test('RPC table N/A: report isolation of the confirmed state and of queued operations', async () => {
  const reports = makeRpcReports();
  reports.at(R1).rows.set('1', placeholder());
  reports.at(R2).rows.set('1', placeholder());
  await reports.toggle(R1, true, { refresh: false });
  const [r1, r2, r1Add, r2Add] = await Promise.all([
    reports.commit(R1, '1', 'diverted', '5'),
    reports.commit(R2, '1', 'diverted', '5'),
    reports.addRow(R1),
    reports.addRow(R2),
  ]);
  assert.equal((r1 as { kind: string }).kind, 'refused');
  assert.equal((r2 as { kind: string }).kind, 'saved');
  assert.equal(r1Add, 'refused');
  assert.equal(r2Add, 'created');
  assert.equal(reports.tableNa(R2), false);
  assert.equal(reports.at(R2).rows.get('1')?.isNa, false, 'report 2 rows untouched');
});

// --- Deleting the last persisted row -------------------------------------------------

test('Delete row visibility: empty placeholder never; a single persisted row yes; several rows as before', () => {
  assert.equal(b7WasteRowDeletable(1, false), false, 'empty table: one placeholder, no Delete action');
  assert.equal(b7WasteRowDeletable(1, true), true, 'a single persisted row (waste type only, or quantities) can be deleted');
  assert.equal(b7WasteRowDeletable(2, false), true, 'several rows: unchanged (every row offers Delete)');
  assert.equal(b7WasteRowDeletable(3, true), true);
});

test('runB7RowDelete: unpersisted -> local only; persisted -> RPC + one recompute; failure keeps the row', async () => {
  const calls: string[] = [];
  const io = (deleteOk: boolean | 'throw', recomputeOk = true) => ({
    deleteInstance: async (id: string) => {
      calls.push(`delete ${id}`);
      if (deleteOk === 'throw') throw new Error('network');
      return deleteOk;
    },
    recompute: async () => { calls.push('recompute'); return recomputeOk; },
  });
  assert.deepEqual(await runB7RowDelete(null, io(true)), { kind: 'local' });
  assert.deepEqual(calls, [], 'the placeholder creates and deletes nothing in the database');
  assert.deepEqual(await runB7RowDelete('instance-1', io(true)), { kind: 'deleted', syncFailed: false });
  assert.deepEqual(calls, ['delete instance-1', 'recompute'], 'derived totals / progress refresh through the existing flow');
  calls.length = 0;
  assert.deepEqual(await runB7RowDelete('instance-1', io(false)), { kind: 'failed' });
  assert.deepEqual(await runB7RowDelete('instance-1', io('throw')), { kind: 'failed' });
  assert.deepEqual(calls, ['delete instance-1', 'delete instance-1'], 'no recompute after a failed delete');
  calls.length = 0;
  assert.deepEqual(await runB7RowDelete('instance-1', io(true, false)), { kind: 'deleted', syncFailed: true }, 'deleted even if the refresh fails');
});

test('b7RowsAfterDelete: never zero rows -- the last deleted row becomes one empty placeholder', () => {
  let made = 0;
  const placeholder = () => { made += 1; return { rowId: '1', instanceId: null as string | null }; };
  assert.deepEqual(b7RowsAfterDelete([{ rowId: 'x', instanceId: 'instance-x' as string | null }], 'x', placeholder), [{ rowId: '1', instanceId: null }]);
  assert.equal(made, 1);
  assert.deepEqual(
    b7RowsAfterDelete([{ rowId: 'x', instanceId: 'i-x' as string | null }, { rowId: 'y', instanceId: 'i-y' as string | null }], 'x', placeholder),
    [{ rowId: 'y', instanceId: 'i-y' }],
    'several rows: only the deleted row goes',
  );
  assert.equal(made, 1, 'no placeholder while other rows remain');
});

/** Waste rows and instances on the chain, with the component's delete wiring. */
const makeDeleteTable = () => {
  const coordinator = new NumericCommitCoordinator();
  const store = makeStore();
  const instances = new Set<string>();
  let rows: Array<{ rowId: string; state: B7WasteRowState }> = [];
  let deleteFails = false;
  const feedback: string[] = [];
  const stateOf = (rowId: string) => rows.find((candidate) => candidate.rowId === rowId)?.state ?? null;
  const remove = (rowId: string) => coordinator.enqueue(R1, CHAIN, async () => {
    const current = stateOf(rowId);
    if (!current) return 'gone';
    const result = await runB7RowDelete(current.instanceId, {
      deleteInstance: async (id) => {
        store.calls.push(`delete ${id}`);
        if (deleteFails) return false;
        instances.delete(id);
        return true;
      },
      recompute: async () => { store.calls.push('recompute'); return true; },
    });
    if (result.kind === 'failed') {
      feedback.push('delete failed');
      return result.kind;
    }
    // Production identity source: the replacement never reuses the deleted row's id.
    rows = b7RowsAfterDelete(rows, rowId, () => ({ rowId: nextB7WastePlaceholderRowId(), state: row({ instanceId: null, unit: '' }) }));
    return result.kind;
  });
  const changeUnit = (rowId: string, unit: B7Unit) => coordinator.enqueue(R1, CHAIN, async () => {
    const current = stateOf(rowId);
    if (!current) return 'skipped';
    const plan = planB7UnitChange(current, unit, []);
    if (plan.kind === 'refused') return 'refused';
    if (plan.kind === 'local') {
      rows = rows.map((candidate) => (candidate.rowId === rowId ? { ...candidate, state: { ...candidate.state, unit: plan.unit } } : candidate));
      return 'local';
    }
    const result = await runB7UnitChange(plan, unitIo(store, current.instanceId as string));
    return result.kind;
  });
  const commit = (rowId: string, field: B7WasteField, candidate: string) => coordinator.enqueue(R1, CHAIN, async () => {
    const result = await runB7FieldCommit(stateOf(rowId), field, candidate, {
      ...fieldIo(store),
      ensureInstance: async () => {
        const id = await store.ensureInstance();
        instances.add(id);
        return id;
      },
    });
    if (result.kind === 'saved') {
      rows = rows.map((candidate) => (candidate.rowId === rowId
        ? { ...candidate, state: { ...candidate.state, instanceId: result.instanceId, [field]: result.accepted } }
        : candidate));
    }
    return result.kind;
  });
  return {
    store,
    instances,
    feedback,
    rows: () => rows,
    setRows: (next: typeof rows) => { rows = next; },
    failDelete: (fail: boolean) => { deleteFails = fail; },
    remove,
    commit,
    changeUnit,
    deletable: (rowId: string) => b7WasteRowDeletable(rows.length, stateOf(rowId)?.instanceId != null),
  };
};

test('the only persisted row (saved waste type, no quantities) is deletable and becomes one placeholder', async () => {
  const table = makeDeleteTable();
  table.instances.add('instance-a');
  table.setRows([{ rowId: 'a', state: row({ instanceId: 'instance-a', unit: '', diverted: null, disposal: null }) }]);
  assert.equal(table.deletable('a'), true);
  assert.equal(await table.remove('a'), 'deleted');
  assert.deepEqual(table.store.calls, ['delete instance-a', 'recompute']);
  assert.equal(table.instances.size, 0, 'repeatable instance removed (a reload finds none -> one placeholder)');
  assert.equal(table.rows().length, 1, 'never zero rows');
  assert.equal(table.rows()[0].state.instanceId, null, 'the placeholder has no database instance');
  assert.notEqual(table.rows()[0].rowId, 'a', 'fresh identity');
  assert.equal(table.deletable(table.rows()[0].rowId), false, 'the placeholder offers no Delete action');
});

test('a single row with saved quantities, including zero, can be deleted', async () => {
  for (const diverted of [{ text: '0', unit: 'kg' as const }, { text: '12345.75', unit: 't' as const }]) {
    const table = makeDeleteTable();
    table.instances.add('instance-q');
    table.setRows([{ rowId: 'q', state: row({ instanceId: 'instance-q', unit: diverted.unit, diverted, disposal: { text: '0', unit: diverted.unit } }) }]);
    assert.equal(table.deletable('q'), true);
    assert.equal(await table.remove('q'), 'deleted');
    assert.equal(table.instances.size, 0);
    assert.deepEqual(table.rows().map((candidate) => candidate.state.instanceId), [null]);
  }
});

test('a failed delete keeps the row and its stored values, with feedback', async () => {
  const table = makeDeleteTable();
  table.instances.add('instance-a');
  const saved = row({ instanceId: 'instance-a', diverted: { text: '5', unit: 'kg' } });
  table.setRows([{ rowId: 'a', state: saved }]);
  table.failDelete(true);
  assert.equal(await table.remove('a'), 'failed');
  assert.deepEqual(table.feedback, ['delete failed']);
  assert.deepEqual(table.rows(), [{ rowId: 'a', state: saved }]);
  assert.ok(table.instances.has('instance-a'));
  assert.deepEqual(table.store.calls, ['delete instance-a'], 'no recompute after a failed delete');
});

test('delete while a save is pending: ordered, no orphaned or resurrected row', async () => {
  const table = makeDeleteTable();
  table.setRows([{ rowId: 'a', state: row({ instanceId: null }) }]);
  const results = await Promise.all([table.commit('a', 'diverted', '4'), table.remove('a'), table.commit('a', 'disposal', '9')]);
  assert.deepEqual(results, ['saved', 'deleted', 'skipped']);
  assert.equal(table.instances.size, 0, 'the instance created by the earlier save is deleted; nothing is recreated');
  assert.equal(table.store.created(), 1);
  assert.equal(table.rows().length, 1, 'one placeholder');
  assert.notEqual(table.rows()[0].rowId, 'a', 'with a fresh identity');
});

test('several rows: deleting one keeps the others (existing behaviour)', async () => {
  const table = makeDeleteTable();
  table.instances.add('instance-a');
  table.instances.add('instance-b');
  table.setRows([
    { rowId: 'a', state: row({ instanceId: 'instance-a' }) },
    { rowId: 'b', state: row({ instanceId: 'instance-b' }) },
  ]);
  assert.equal(await table.remove('a'), 'deleted');
  assert.deepEqual(table.rows().map((candidate) => candidate.rowId), ['b']);
  assert.ok(table.instances.has('instance-b'));
});

// --- Last-row deletion identity collision (Copilot reproduction) -----------------------

test('placeholder identities are fresh and never reused (and never the legacy "1")', () => {
  const ids = new Set(Array.from({ length: 50 }, () => nextB7WastePlaceholderRowId()));
  assert.equal(ids.size, 50);
  assert.ok(![...ids].includes('1'));
});

test('Copilot sequence: delete pending, unit + quantity edits queued for the old row -> skipped, no new instance', async () => {
  const table = makeDeleteTable();
  // The last persisted row carries the identity of the placeholder it came from.
  const oldRowId = nextB7WastePlaceholderRowId();
  table.instances.add('instance-old');
  table.setRows([{ rowId: oldRowId, state: row({ instanceId: 'instance-old', unit: 'kg', diverted: { text: '5', unit: 'kg' } }) }]);

  const results = await Promise.all([
    table.remove(oldRowId),
    table.changeUnit(oldRowId, 't'),
    table.commit(oldRowId, 'diverted', '7'),
    table.commit(oldRowId, 'disposal', '0'),
  ]);

  assert.deepEqual(results, ['deleted', 'skipped', 'skipped', 'skipped'], 'queued operations for the deleted row are skipped');
  assert.deepEqual(table.store.calls.filter((call) => call.startsWith('delete')), ['delete instance-old'], 'old instance deleted exactly once');
  assert.equal(table.store.created(), 0, 'zero new instance creations');
  assert.deepEqual(table.store.calls.filter((call) => call.startsWith('save') || call.startsWith('clear')), [], 'zero quantity / unit writes');
  assert.equal(table.rows().length, 1, 'one replacement placeholder');
  const [replacement] = table.rows();
  assert.notEqual(replacement.rowId, oldRowId, 'with a different identity');
  assert.deepEqual(replacement.state, row({ instanceId: null, unit: '' }), 'empty and unpersisted');
});

test('a deliberate new edit on the replacement placeholder works normally', async () => {
  const table = makeDeleteTable();
  const oldRowId = nextB7WastePlaceholderRowId();
  table.instances.add('instance-old');
  table.setRows([{ rowId: oldRowId, state: row({ instanceId: 'instance-old' }) }]);
  await table.remove(oldRowId);
  const placeholderId = table.rows()[0].rowId;
  assert.equal(await table.changeUnit(placeholderId, 'kg'), 'local', 'select-unit-first on the new row');
  assert.equal(await table.commit(placeholderId, 'diverted', '3'), 'saved');
  assert.equal(table.store.created(), 1, 'exactly one new instance, created by the deliberate edit');
  assert.equal(table.rows()[0].rowId, placeholderId, 'the identity is kept when the draft becomes persisted');
  assert.equal(table.rows()[0].state.instanceId, 'instance-1');
});

test('a failed deletion keeps the identity; queued permitted edits still complete on the same row', async () => {
  const table = makeDeleteTable();
  const rowId = nextB7WastePlaceholderRowId();
  table.instances.add('instance-a');
  table.setRows([{ rowId, state: row({ instanceId: 'instance-a', diverted: { text: '5', unit: 'kg' } }) }]);
  table.failDelete(true);
  const results = await Promise.all([table.remove(rowId), table.commit(rowId, 'diverted', '6'), table.changeUnit(rowId, 't')]);
  assert.deepEqual(results, ['failed', 'saved', 'saved']);
  assert.equal(table.rows().length, 1);
  assert.equal(table.rows()[0].rowId, rowId, 'same identity');
  assert.equal(table.store.created(), 0, 'no new instance');
  assert.deepEqual(table.store.calls.filter((call) => call.startsWith('save')), ['save diverted 6 kg', 'save diverted 6 t']);
});

test('multiple rows: deleting one keeps the others and their identities (unchanged behaviour)', async () => {
  const table = makeDeleteTable();
  table.instances.add('instance-a');
  table.instances.add('instance-b');
  table.setRows([
    { rowId: 'a', state: row({ instanceId: 'instance-a' }) },
    { rowId: 'b', state: row({ instanceId: 'instance-b' }) },
  ]);
  const results = await Promise.all([table.remove('a'), table.commit('a', 'diverted', '1'), table.commit('b', 'diverted', '2')]);
  assert.deepEqual(results, ['deleted', 'skipped', 'saved']);
  assert.deepEqual(table.rows().map((candidate) => candidate.rowId), ['b'], 'no placeholder while another row remains');
  assert.equal(table.store.created(), 0);
});

// --- W3: Waste Type persistence (update_b7_waste_row_context) ------------------------

const {
  B7_WASTE_TYPE_CHANGED_MESSAGE,
  B7_WASTE_TYPE_DUPLICATE_MESSAGE,
  B7_WASTE_TYPE_SAVE_FAILED_MESSAGE,
  B7_WASTE_TYPE_UNCONFIRMED_MESSAGE,
  b7WasteContextUpdateOutcome,
  b7WasteTypeContextOf,
  interpretB7WasteRowContextRead,
  runB7WasteTypeCommit,
  sameB7WasteTypeCode,
} = b7;
type WasteTypeContext = { code: string; label: string };

const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HAZ = { code: '01 03 04*', label: '01 03 04* - Hazardous - Acid-generating tailings' };
const NONHAZ = { code: '02 01 01', label: '02 01 01 - Non-Hazardous - Sludges from washing and cleaning' };
const OTHER = { code: '15 01 01', label: '15 01 01 - Non-Hazardous - Paper and cardboard packaging' };

/** One report's B7 Waste instances with the deployed create / update context RPC semantics. */
const makeContextStore = () => {
  const instances = new Map<string, { axis: string; label: string | null }>();
  const calls: string[] = [];
  let seq = 0;
  const fail = { create: null as null | 'error' | 'throw' | 'blank', update: null as null | 'error' | 'throw' | 'null' | 'false' | 'malformed' | 'other-uuid' | 'lost', readBack: null as null | 'error' | 'throw' | 'empty' };
  const store = {
    instances,
    calls,
    fail,
    create: async (): Promise<string | null> => {
      calls.push('create');
      if (fail.create === 'throw') throw new Error('network');
      if (fail.create === 'error') return null; // createB7WasteRow returns null on an RPC error
      if (fail.create === 'blank') return 'not-a-uuid';
      seq += 1;
      const id = uuidOf(seq);
      instances.set(id, { axis: `waste_${id}`, label: null }); // blank: generated internal axis
      return id;
    },
    update: async (instanceId: string, context: WasteTypeContext): Promise<{ data: unknown; error: unknown }> => {
      calls.push(`update ${context.code}`);
      if (fail.update === 'throw') throw new Error('Failed to fetch');
      if (fail.update === 'error') return { data: null, error: { code: 'P0001', message: 'permission denied' } };
      const duplicate = [...instances].some(([id, ctx]) => id !== instanceId && ctx.axis.toLowerCase() === context.code.toLowerCase());
      if (duplicate) return { data: null, error: { code: 'P0001', message: `axis_identifier ${context.code} already exists in B7 waste rows for report r` } };
      const target = instances.get(instanceId);
      if (!target) return { data: null, error: { code: 'P0001', message: 'not a B7 waste row' } };
      const commit = () => { target.axis = context.code; target.label = context.label; };
      switch (fail.update) {
        case 'null': return { data: null, error: null };
        case 'false': return { data: false, error: null };
        case 'malformed': return { data: 'yes', error: null };
        case 'other-uuid': return { data: uuidOf(999), error: null };
        case 'lost': commit(); return { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } };
        default: commit(); return { data: instanceId, error: null };
      }
    },
    readBack: async (instanceId: string): Promise<WasteTypeContext | null> => {
      calls.push('readBack');
      if (fail.readBack === 'throw') throw new Error('network');
      const ctx = instances.get(instanceId);
      const data = fail.readBack === 'empty' || !ctx ? [] : [{ id: instanceId, axis_identifier: ctx.axis, label: ctx.label }];
      return interpretB7WasteRowContextRead({ data, error: fail.readBack === 'error' ? { message: 'x' } : null }, instanceId);
    },
  };
  return store;
};

const wasteTypeIo = (store: ReturnType<typeof makeContextStore>, recompute: () => Promise<boolean> = async () => { store.calls.push('recompute'); return true; }) => ({
  ensureInstance: store.create,
  update: store.update,
  readBack: store.readBack,
  recompute,
  isUuid: (value: string) => /^[0-9a-f-]{36}$/i.test(value),
});
const typeRow = (patch: Partial<{ instanceId: string | null; accepted: WasteTypeContext; isNa: boolean; isOmitted: boolean; tableNa: boolean }> = {}) => ({
  instanceId: null as string | null, accepted: { code: '', label: '' }, isNa: false, isOmitted: false, tableNa: false, ...patch,
});
const existingRow = async (store: ReturnType<typeof makeContextStore>, accepted: WasteTypeContext) => {
  const id = (await store.create()) as string;
  store.instances.set(id, { axis: accepted.code, label: accepted.label });
  store.calls.length = 0;
  return typeRow({ instanceId: id, accepted });
};

test('W3: a selection on an existing row is one context update and one recompute; code and label together', async () => {
  const store = makeContextStore();
  const current = await existingRow(store, NONHAZ);
  const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
  assert.deepEqual(result, { kind: 'saved', instanceId: current.instanceId, accepted: HAZ, syncFailed: false });
  assert.deepEqual(store.calls, [`update ${HAZ.code}`, 'recompute']);
  assert.deepEqual(store.instances.get(current.instanceId!), { axis: HAZ.code, label: HAZ.label });
});

test('W3: only the requested instance UUID without error confirms an update', () => {
  const id = uuidOf(7);
  assert.equal(b7WasteContextUpdateOutcome({ data: id, error: null }, id), 'confirmed');
  assert.equal(b7WasteContextUpdateOutcome({ data: id.toUpperCase(), error: undefined }, id), 'confirmed');
  for (const data of [null, false, true, undefined, '', 'yes', 42, {}, [id], uuidOf(8), `${id} `]) {
    assert.equal(b7WasteContextUpdateOutcome({ data, error: null }, id), 'ambiguous', String(data));
  }
  assert.equal(b7WasteContextUpdateOutcome(null, id), 'ambiguous');
  assert.equal(b7WasteContextUpdateOutcome({ data: id, error: { message: 'Failed to fetch', code: '' } }, id), 'ambiguous', 'no server answer');
  assert.equal(b7WasteContextUpdateOutcome({ data: null, error: { code: 'P0001', message: 'x already exists in B7 waste rows' } }, id), 'duplicate');
  assert.equal(b7WasteContextUpdateOutcome({ data: id, error: { code: '42501', message: 'permission denied' } }, id), 'rejected');
});

test('W3: null, false, malformed and another UUID are never a confirmed update (one read-back decides)', async () => {
  for (const response of ['null', 'false', 'malformed', 'other-uuid'] as const) {
    const store = makeContextStore();
    const current = await existingRow(store, NONHAZ);
    store.fail.update = response;
    const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
    // Nothing was committed: the read-back confirms the previous context.
    assert.deepEqual(result, { kind: 'rejected', instanceId: current.instanceId, message: B7_WASTE_TYPE_SAVE_FAILED_MESSAGE }, response);
    assert.deepEqual(store.calls, [`update ${HAZ.code}`, 'readBack'], `${response}: one read-back, no recompute, no replay`);
  }
});

test('W3: a rejected update keeps the previous confirmed code and label (no read-back, no recompute)', async () => {
  const store = makeContextStore();
  const current = await existingRow(store, NONHAZ);
  store.fail.update = 'error';
  const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
  assert.deepEqual(result, { kind: 'rejected', instanceId: current.instanceId, message: B7_WASTE_TYPE_SAVE_FAILED_MESSAGE });
  assert.deepEqual(store.calls, [`update ${HAZ.code}`]);
  assert.deepEqual(store.instances.get(current.instanceId!), { axis: NONHAZ.code, label: NONHAZ.label });
});

test('W3: an ambiguous response with a successful read-back of the requested context is persisted', async () => {
  for (const ambiguity of ['lost', 'throw'] as const) {
    const store = makeContextStore();
    const current = await existingRow(store, NONHAZ);
    store.fail.update = ambiguity;
    if (ambiguity === 'throw') {
      // The request committed but threw on the client.
      const update = store.update;
      store.update = async (id, ctx) => { store.fail.update = null; await update(id, ctx); throw new Error('reset'); };
    }
    const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
    assert.deepEqual(result, { kind: 'saved', instanceId: current.instanceId, accepted: HAZ, syncFailed: false }, ambiguity);
    assert.deepEqual(store.calls, [`update ${HAZ.code}`, 'readBack', 'recompute'], ambiguity);
  }
});

test('W3: a failed or empty read-back never asserts persistence; another current context is projected', async () => {
  for (const readBack of ['error', 'throw', 'empty'] as const) {
    const store = makeContextStore();
    const current = await existingRow(store, NONHAZ);
    store.fail.update = 'lost';
    store.fail.readBack = readBack;
    const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
    assert.deepEqual(result, { kind: 'unconfirmed', instanceId: current.instanceId }, readBack);
    assert.deepEqual(store.calls, [`update ${HAZ.code}`, 'readBack'], `${readBack}: no recompute, no replay`);
  }
  // Someone else changed the context meanwhile: the authoritative context is projected.
  const store = makeContextStore();
  const current = await existingRow(store, NONHAZ);
  store.update = async (id) => { store.calls.push('update'); store.instances.set(id, { axis: OTHER.code, label: OTHER.label }); return { data: null, error: null }; };
  const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
  assert.deepEqual(result, { kind: 'changed', instanceId: current.instanceId, confirmed: OTHER, syncFailed: false });
  assert.equal(B7_WASTE_TYPE_CHANGED_MESSAGE.length > 0, true);
});

test('W3: a confirmed context followed by a failed recompute stays saved (sync failure reported)', async () => {
  for (const recompute of [async () => false, async () => { throw new Error('x'); }]) {
    const store = makeContextStore();
    const current = await existingRow(store, NONHAZ);
    const result = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store, recompute));
    assert.deepEqual(result, { kind: 'saved', instanceId: current.instanceId, accepted: HAZ, syncFailed: true });
  }
});

test('W3: a new placeholder gets ONE blank instance and ONE context update -- no Waste Type at creation', async () => {
  const store = makeContextStore();
  const created: Array<string | null> = [];
  const result = await runB7WasteTypeCommit(typeRow(), HAZ, {
    ...wasteTypeIo(store),
    ensureInstance: async () => { const id = await store.create(); created.push(id); return id; },
  });
  assert.equal(result.kind, 'saved');
  assert.deepEqual(store.calls, ['create', `update ${HAZ.code}`, 'recompute']);
  assert.equal(created.length, 1);
  assert.deepEqual(store.instances.get(created[0]!), { axis: HAZ.code, label: HAZ.label });
});

test('W3: a failed or invalid creation never fabricates a saved row and is not replayed', async () => {
  for (const failure of ['error', 'throw', 'blank'] as const) {
    const store = makeContextStore();
    store.fail.create = failure;
    const result = await runB7WasteTypeCommit(typeRow(), HAZ, wasteTypeIo(store));
    assert.deepEqual(result, { kind: 'not_created' }, failure);
    assert.deepEqual(store.calls, ['create'], `${failure}: one creation attempt, no update`);
  }
});

test('W3: a duplicate Waste Type is refused by the RPC; the previous selection stands', async () => {
  const store = makeContextStore();
  await existingRow(store, HAZ);
  const second = await existingRow(store, NONHAZ);
  const result = await runB7WasteTypeCommit(second, { code: HAZ.code.toLowerCase(), label: HAZ.label }, wasteTypeIo(store));
  assert.deepEqual(result, { kind: 'rejected', instanceId: second.instanceId, message: B7_WASTE_TYPE_DUPLICATE_MESSAGE });
  assert.deepEqual(store.calls, [`update ${HAZ.code.toLowerCase()}`]);
  assert.deepEqual(store.instances.get(second.instanceId!), { axis: NONHAZ.code, label: NONHAZ.label });
});

test('W3: table N/A, row N/A and row Omitted refuse before any creation or write; identical selection is a no-op', async () => {
  for (const blocked of [{ tableNa: true }, { isNa: true }, { isOmitted: true }]) {
    const store = makeContextStore();
    const result = await runB7WasteTypeCommit(typeRow(blocked), HAZ, wasteTypeIo(store));
    assert.deepEqual(result, { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE }, JSON.stringify(blocked));
    assert.deepEqual(store.calls, []);
  }
  const store = makeContextStore();
  const current = await existingRow(store, HAZ);
  // Same canonical code (lookup formatting of the label may differ): nothing written or recomputed.
  assert.deepEqual(await runB7WasteTypeCommit(current, { code: ` ${HAZ.code.toLowerCase()} `, label: 'other formatting' }, wasteTypeIo(store)), { kind: 'unchanged' });
  assert.deepEqual(await runB7WasteTypeCommit(null, HAZ, wasteTypeIo(store)), { kind: 'skipped' });
  assert.deepEqual(store.calls, []);
});

test('W3: read-back and context mapping mirror the hydration (internal identifiers are no Waste Type)', () => {
  const id = uuidOf(3);
  assert.deepEqual(interpretB7WasteRowContextRead({ data: [{ id, axis_identifier: HAZ.code, label: HAZ.label }], error: null }, id), HAZ);
  assert.deepEqual(interpretB7WasteRowContextRead({ data: [{ id, axis_identifier: `waste_${id}`, label: null }], error: null }, id), { code: '', label: '' });
  for (const result of [
    { data: null, error: { message: 'x' } },
    { data: [{ id, axis_identifier: 'A', label: 'A' }], error: { message: 'x' } },
    { data: [], error: null },
    { data: [{ id, axis_identifier: 'A' }, { id, axis_identifier: 'B' }], error: null },
    { data: [{ id: uuidOf(4), axis_identifier: 'A', label: 'A' }], error: null },
    { data: [null], error: null },
    { data: 'rows', error: null },
  ]) {
    assert.equal(interpretB7WasteRowContextRead(result, id), null, JSON.stringify(result));
  }
  assert.deepEqual(b7WasteTypeContextOf('waste_x', 'Legacy label'), { code: '', label: 'Legacy label' });
  assert.deepEqual(b7WasteTypeContextOf('02 01 01', 'waste_x'), { code: '02 01 01', label: '02 01 01' });
  assert.equal(sameB7WasteTypeCode(' 02 01 01 ', '02 01 01'), true);
  assert.equal(sameB7WasteTypeCode('01 03 04*', '01 03 04'), false);
});

test('W3: the persisted label keeps the Hazardous / Non-hazardous classification of the server recompute', async () => {
  // recalculate_b7_waste_totals classifies by the persisted instance label.
  const classify = (label: string | null) => {
    const lc = String(label ?? '').toLowerCase();
    return /non[ -]?hazardous/.test(lc) ? 'nonhaz' : /hazardous/.test(lc) ? 'haz' : 'other';
  };
  const store = makeContextStore();
  const a = await runB7WasteTypeCommit(typeRow(), HAZ, wasteTypeIo(store));
  const b = await runB7WasteTypeCommit(typeRow(), NONHAZ, wasteTypeIo(store));
  assert.ok(a.kind === 'saved' && b.kind === 'saved');
  assert.equal(classify(store.instances.get(a.instanceId)!.label), 'haz');
  assert.equal(classify(store.instances.get(b.instanceId)!.label), 'nonhaz');
});

/**
 * The client wiring (requestB7WasteTypeSelection / runB7WasteTypeSelectionOp)
 * on the real coordinator: the accepted Waste Type changes only on
 * confirmation; a pending selection drives the selector, and a replayed
 * emission of the current intent (lookup blur) is no new selection.
 */
const makeWasteTypeClient = () => {
  const coordinator = new NumericCommitCoordinator();
  type ClientRow = { rowId: string; instanceId: string | null; wasteTypeCode: string; wasteType: string; isNa?: boolean; isOmitted?: boolean; wasteTypeUnconfirmed?: boolean };
  const reports = new Map<string, { store: ReturnType<typeof makeContextStore>; rows: ClientRow[]; tableNa: boolean; feedback: Record<string, string | null>; syncErrors: number }>();
  for (const id of [R1, R2]) reports.set(id, { store: makeContextStore(), rows: [{ rowId: 'p1', instanceId: null, wasteTypeCode: '', wasteType: '' }], tableNa: false, feedback: {}, syncErrors: 0 });
  const pending: Record<string, WasteTypeContext> = {};
  let active = R1;
  const at = (reportId: string) => reports.get(reportId)!;
  const latest = (reportId: string, rowId: string) => at(reportId).rows.find((r) => r.rowId === rowId) ?? null;
  const patch = (reportId: string, rowId: string, values: Partial<ClientRow>) => {
    if (active !== reportId) return;
    at(reportId).rows = at(reportId).rows.map((r) => (r.rowId === rowId ? { ...r, ...values } : r));
  };
  const op = async (reportId: string, rowId: string, selection: WasteTypeContext) => {
    const row = latest(reportId, rowId);
    if (!row) return;
    const report = at(reportId);
    const result = await runB7WasteTypeCommit({
      instanceId: row.instanceId, isNa: row.isNa, isOmitted: row.isOmitted, tableNa: report.tableNa,
      accepted: { code: row.wasteTypeCode, label: row.wasteType },
      contextUnconfirmed: row.wasteTypeUnconfirmed === true,
    }, selection, {
      ...wasteTypeIo(report.store),
      ensureInstance: async () => {
        const id = await report.store.create();
        if (id) patch(reportId, rowId, { instanceId: id }); // ensureB7RowInstanceId attaches a created instance
        return id;
      },
    });
    if (result.kind === 'saved') {
      patch(reportId, rowId, { instanceId: result.instanceId, wasteTypeCode: result.accepted.code, wasteType: result.accepted.label });
      report.feedback[rowId] = null;
      if (result.syncFailed) report.syncErrors += 1;
    } else if (result.kind === 'refused' || result.kind === 'rejected') {
      report.feedback[rowId] = result.message;
    } else if (result.kind === 'not_created') {
      report.feedback[rowId] = B7_WASTE_TYPE_SAVE_FAILED_MESSAGE;
    } else if (result.kind === 'unconfirmed') {
      patch(reportId, rowId, { wasteTypeUnconfirmed: true });
      report.feedback[rowId] = B7_WASTE_TYPE_UNCONFIRMED_MESSAGE;
      report.syncErrors += 1;
    }
  };
  const select = (reportId: string, rowId: string, selection: WasteTypeContext): Promise<void> => {
    const row = latest(reportId, rowId);
    if (!row || row.wasteTypeUnconfirmed === true) return Promise.resolve();
    const key = `${reportId}::${rowId}`;
    const intended = pending[key] ?? { code: row.wasteTypeCode, label: row.wasteType };
    if (sameB7WasteTypeCode(intended.code, selection.code)) return Promise.resolve();
    pending[key] = selection;
    return coordinator.enqueue(reportId, CHAIN, async () => {
      if (active !== reportId) return;
      await op(reportId, rowId, selection);
    }).catch(() => undefined).finally(() => { if (pending[key] === selection) delete pending[key]; });
  };
  const displayed = (reportId: string, rowId: string) => pending[`${reportId}::${rowId}`]?.code ?? latest(reportId, rowId)?.wasteTypeCode ?? '';
  const remove = (reportId: string, rowId: string) => coordinator.enqueue(reportId, CHAIN, async () => {
    at(reportId).rows = at(reportId).rows.filter((r) => r.rowId !== rowId);
  });
  /** Successful authoritative row hydration: rows rebuilt from the persisted contexts (no marker). */
  const hydrate = (reportId: string) => {
    const report = at(reportId);
    report.rows = report.rows.map((r) => {
      const ctx = r.instanceId ? report.store.instances.get(r.instanceId) : null;
      const accepted = ctx ? b7WasteTypeContextOf(ctx.axis, ctx.label) : { code: '', label: '' };
      return { rowId: r.rowId, instanceId: r.instanceId, wasteTypeCode: accepted.code, wasteType: accepted.label };
    });
  };
  /** The totals-only Retry: it patches only the row Omitted state (b7WasteRowOmittedPatch) and recomputes. */
  const retryTotals = async (reportId: string) => {
    const report = at(reportId);
    report.rows = report.rows.map((r) => ({ ...r, isOmitted: false, omittedBranches: { mass: false, volume: false }, omitUnconfirmed: false }));
    report.store.calls.push('recompute');
    report.syncErrors = 0;
  };
  return { at, select, displayed, remove, latest, hydrate, retryTotals, setActive: (id: string) => { active = id; }, coordinator };
};

test('W3 client: no optimistic accepted state; a lookup blur replay of the pending selection writes nothing', async () => {
  const client = makeWasteTypeClient();
  const done = client.select(R1, 'p1', HAZ);
  // Pending: the selector shows the request, the accepted state is unchanged.
  assert.equal(client.displayed(R1, 'p1'), HAZ.code);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, '');
  // The lookup's blur re-emits the displayed (pending) code: de-duplicated.
  await Promise.all([done, client.select(R1, 'p1', { ...HAZ, label: 'formatted differently' })]);
  assert.deepEqual(client.at(R1).store.calls, ['create', `update ${HAZ.code}`, 'recompute'], 'one creation, one update, one recompute');
  assert.deepEqual(client.latest(R1, 'p1')!.wasteTypeCode, HAZ.code);
  // A later blur / repeated selection of the accepted Waste Type: nothing.
  await client.select(R1, 'p1', HAZ);
  assert.equal(client.at(R1).store.calls.length, 3);
});

test('W3 client: rapid A -> B keeps queue order and ends on B; a blur of B never restores A', async () => {
  const client = makeWasteTypeClient();
  const a = client.select(R1, 'p1', HAZ);
  const b = client.select(R1, 'p1', NONHAZ);
  const blur = client.select(R1, 'p1', NONHAZ);
  assert.equal(client.displayed(R1, 'p1'), NONHAZ.code);
  await Promise.all([a, b, blur]);
  assert.deepEqual(client.at(R1).store.calls, ['create', `update ${HAZ.code}`, 'recompute', `update ${NONHAZ.code}`, 'recompute'], 'B reuses the instance created for A');
  assert.deepEqual(client.latest(R1, 'p1')!.wasteTypeCode, NONHAZ.code);
  assert.equal(client.displayed(R1, 'p1'), NONHAZ.code);
});

test('W3 client: creation confirmed, update failed -> the next selection reuses the instance', async () => {
  const client = makeWasteTypeClient();
  const store = client.at(R1).store;
  store.fail.update = 'error';
  await client.select(R1, 'p1', HAZ);
  const created = client.latest(R1, 'p1')!.instanceId;
  assert.ok(created, 'the created identity is kept');
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, '', 'nothing claimed as saved');
  assert.equal(client.at(R1).feedback.p1, B7_WASTE_TYPE_SAVE_FAILED_MESSAGE);
  assert.equal(client.displayed(R1, 'p1'), '', 'the selector returns to the accepted state');
  store.fail.update = null;
  await client.select(R1, 'p1', HAZ);
  assert.deepEqual(store.calls, ['create', `update ${HAZ.code}`, `update ${HAZ.code}`, 'recompute'], 'no second creation');
  assert.equal(client.latest(R1, 'p1')!.instanceId, created);
  assert.equal(client.at(R1).feedback.p1, null, 'feedback cleared on success');
});

test('W3 client: a selection queued behind a deletion never resurrects the row', async () => {
  const client = makeWasteTypeClient();
  await client.select(R1, 'p1', HAZ);
  const callsBefore = client.at(R1).store.calls.length;
  const removal = client.remove(R1, 'p1');
  const queued = client.select(R1, 'p1', NONHAZ);
  await Promise.all([removal, queued]);
  assert.equal(client.latest(R1, 'p1'), null);
  assert.equal(client.at(R1).store.calls.length, callsBefore, 'no create / update after the deletion');
});

test('W3 client: report A / B isolation -- a selection in A never writes or patches B', async () => {
  const client = makeWasteTypeClient();
  // A running Waste operation in A holds its chain; the selection is queued behind it.
  let release!: () => void;
  const running = client.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  const inA = client.select(R1, 'p1', HAZ);
  client.setActive(R2);
  release();
  await Promise.all([running, inA]);
  assert.deepEqual(client.at(R1).store.calls, [], 'a queued operation of an inactive report does nothing');
  await client.select(R2, 'p1', NONHAZ);
  assert.deepEqual(client.at(R2).store.calls, ['create', `update ${NONHAZ.code}`, 'recompute']);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, '');
  assert.equal(client.displayed(R1, 'p1'), '', 'no stale pending selection in A');
  assert.equal(client.latest(R2, 'p1')!.wasteTypeCode, NONHAZ.code);
});

test('W3 client: table N/A and Omitted rows refuse at execution time with row feedback', async () => {
  const client = makeWasteTypeClient();
  client.at(R1).tableNa = true;
  await client.select(R1, 'p1', HAZ);
  assert.equal(client.at(R1).feedback.p1, B7_ANSWER_STATE_BLOCKED_MESSAGE);
  assert.deepEqual(client.at(R1).store.calls, []);
  assert.equal(client.displayed(R1, 'p1'), '');
});

test('W3 client wiring (static): confirmed persistence only, one helper, no optimistic Waste Type write', () => {
  const CLIENT = fs.readFileSync(new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const between = (start: string, end: string) => {
    const i = CLIENT.indexOf(start);
    const j = CLIENT.indexOf(end, i);
    assert.ok(i >= 0 && j > i, `${start} .. ${end}`);
    return CLIENT.slice(i, j);
  };
  const selector = between('<WasteTypeSearchSelect', 'inputStyle={{');
  assert.ok(selector.includes('requestB7WasteTypeSelection(row.rowId, selection);'));
  assert.doesNotMatch(selector, /wasteTypeCode:|wasteType:|updateB7WasteDraftRow|persistB7WasteTypeSelection/, 'no optimistic accepted state');
  assert.ok(selector.includes('b7WasteTypePendingByKey[b7WasteTypePendingKey(reportId, row.rowId)]?.code'));
  const op = between('const runB7WasteTypeSelectionOp = async', 'const requestB7WasteTypeSelection = ');
  assert.ok(op.includes('const latest = latestB7WasteRow(rowId);\n      if (!latest) return;'), 'latest row by stable id; deleted rows skipped');
  assert.ok(op.includes('ensureInstance: () => ensureB7RowInstanceId(rowId, rowIndex + 1),'), 'blank instance (no Waste Type at creation)');
  assert.ok(op.includes('recompute: () => recalculateAndRefreshB7Totals(),'));
  assert.equal(op.split('patchB7WasteRowFor(').length - 1, 3, 'accepted state only on saved / authoritative changed; plus the unconfirmed marker');
  assert.ok(op.includes('contextUnconfirmed: latest.wasteTypeUnconfirmed === true,'), 'execution-time guard');
  assert.ok(op.includes("patchB7WasteRowFor(targetReportId, rowId, { wasteTypeUnconfirmed: true });"));
  assert.ok(selector.includes('disabled={!b7WasteReady || row.wasteTypeUnconfirmed === true}'));
  assert.ok(between('const requestB7WasteTypeSelection = ', 'const addB7WasteDraftRow = ').includes('if (!row || row.wasteTypeUnconfirmed === true) return;'));
  // Set in exactly one place, never cleared by a patch: only a hydration (which never carries it) clears it.
  assert.equal(CLIENT.split('wasteTypeUnconfirmed: true').length - 1, 1);
  assert.equal(CLIENT.split('wasteTypeUnconfirmed: false').length - 1, 0);
  assert.doesNotMatch(between('const hydrateB7Rows = async', 'void hydrateB7Rows();'), /wasteTypeUnconfirmed/);
  assert.doesNotMatch(between('const applyB7WasteRawOmittedStateFor', 'const retryB7WasteSync'), /wasteTypeUnconfirmed/, 'totals-only Retry');
  assert.equal(CLIENT.split("rpc('update_b7_waste_row_context'").length - 1, 1);
  assert.equal(CLIENT.split('updateB7WasteRowContext(').length - 1, 1, 'one caller');
  const update = between('const updateB7WasteRowContext = useCallback(', 'const deleteB7WasteRow = useCallback(');
  assert.doesNotMatch(update, /p_sort_order/, 'the persisted sort order is kept');
  assert.ok(update.includes('return { data, error: rpcError };'));
  const read = between('const readBackB7WasteRowContext = async', 'const runB7WasteTypeSelectionOp');
  for (const filter of [".eq('report_id', targetReportId)", ".eq('id', instanceId)", ".eq('section_code', 'B7')", ".eq('group_code', 'B7_WASTE_GENERATED_TABLE')", ".select('id, axis_identifier, label')"]) {
    assert.ok(read.includes(filter), filter);
  }
  // Hydration still derives the accepted Waste Type as b7WasteTypeContextOf does.
  assert.ok(CLIENT.includes("wasteTypeCode: !isInternalWasteIdentifier(axisIdentifier) ? axisIdentifier : '',"));
});

test('W3 fix: A -> B committed, response ambiguous, read-back failed -> selecting A again can never succeed silently', async () => {
  const store = makeContextStore();
  const current = await existingRow(store, NONHAZ); // accepted A
  store.fail.update = 'lost'; // B commits, the response is lost
  store.fail.readBack = 'error';
  const first = await runB7WasteTypeCommit(current, HAZ, wasteTypeIo(store));
  assert.deepEqual(first, { kind: 'unconfirmed', instanceId: current.instanceId });
  assert.deepEqual(store.instances.get(current.instanceId!), { axis: HAZ.code, label: HAZ.label }, 'the database holds B');
  // Previous behaviour: the stale accepted A made "select A" an unchanged no-op.
  store.calls.length = 0;
  assert.deepEqual(await runB7WasteTypeCommit(current, NONHAZ, wasteTypeIo(store)), { kind: 'unchanged' }, 'legacy: silent no-op');
  // Fixed: the row carries the unconfirmed marker; A (and any other type) is refused with the reload message.
  const marked = { ...current, contextUnconfirmed: true };
  for (const selection of [NONHAZ, HAZ, OTHER]) {
    assert.deepEqual(await runB7WasteTypeCommit(marked, selection, wasteTypeIo(store)), { kind: 'refused', message: B7_WASTE_TYPE_UNCONFIRMED_MESSAGE });
  }
  assert.deepEqual(store.calls, [], 'no write, no read-back, no recompute');
});

test('W3 fix client: the unconfirmed row disables selection; a previously queued selection cannot bypass the guard', async () => {
  const client = makeWasteTypeClient();
  await client.select(R1, 'p1', NONHAZ); // accepted A (new row: one instance)
  const store = client.at(R1).store;
  store.fail.update = 'lost';
  store.fail.readBack = 'error';
  // B is attempted; A is admitted right behind it, before the outcome is known.
  const b = client.select(R1, 'p1', HAZ);
  const a = client.select(R1, 'p1', NONHAZ);
  await Promise.all([b, a]);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeUnconfirmed, true);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, NONHAZ.code, 'never shown as B (unconfirmed)');
  assert.equal(client.at(R1).feedback.p1, B7_WASTE_TYPE_UNCONFIRMED_MESSAGE, 'reload-required feedback kept');
  assert.equal(store.calls.filter((call) => call.startsWith('update')).length, 2, 'A (initial) and B only: the queued A was refused at execution');
  // New selections (same code included) are not even admitted.
  store.fail.update = null;
  store.fail.readBack = null;
  const before = store.calls.length;
  await client.select(R1, 'p1', NONHAZ);
  await client.select(R1, 'p1', OTHER);
  assert.equal(store.calls.length, before);
});

test('W3 fix client: totals-only Retry and successful operations on other rows keep the uncertainty; hydration restores editing', async () => {
  const client = makeWasteTypeClient();
  const report = client.at(R1);
  report.rows.push({ rowId: 'p2', instanceId: null, wasteTypeCode: '', wasteType: '' });
  await client.select(R1, 'p1', NONHAZ);
  report.store.fail.update = 'lost';
  report.store.fail.readBack = 'error';
  await client.select(R1, 'p1', HAZ);
  report.store.fail.update = null;
  report.store.fail.readBack = null;
  await client.retryTotals(R1);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeUnconfirmed, true, 'totals-only Retry does not confirm the context');
  await client.select(R1, 'p2', OTHER);
  assert.equal(client.latest(R1, 'p2')!.wasteTypeCode, OTHER.code, 'other rows work normally');
  assert.equal(client.latest(R1, 'p1')!.wasteTypeUnconfirmed, true, 'an ordinary success on another row does not clear it');
  // Successful authoritative hydration: the persisted B is projected and editing is restored.
  client.hydrate(R1);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeUnconfirmed, undefined);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, HAZ.code, 'the database value, not the stale A');
  const before = report.store.calls.length;
  await client.select(R1, 'p1', NONHAZ);
  assert.deepEqual(report.store.calls.slice(before), [`update ${NONHAZ.code}`, 'recompute']);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, NONHAZ.code);
  // Report isolation: R2 never saw the marker.
  assert.equal(client.at(R2).rows.some((r) => r.wasteTypeUnconfirmed === true), false);
});

test('W3 fix client: normal A -> B -> A ordering is unchanged', async () => {
  const client = makeWasteTypeClient();
  await Promise.all([client.select(R1, 'p1', HAZ), client.select(R1, 'p1', NONHAZ), client.select(R1, 'p1', HAZ)]);
  assert.deepEqual(client.at(R1).store.calls, ['create', `update ${HAZ.code}`, 'recompute', `update ${NONHAZ.code}`, 'recompute', `update ${HAZ.code}`, 'recompute']);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeCode, HAZ.code);
  assert.equal(client.latest(R1, 'p1')!.wasteTypeUnconfirmed, undefined);
});
