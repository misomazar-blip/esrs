/**
 * Tests for lib/vsme/b7WasteConfidentiality.ts (W1, B7 Waste Generated
 * confidentiality and recovery) and its VsmeSectionClient wiring.
 *
 *   node --test lib/vsme/b7WasteConfidentiality.test.ts
 *
 * The persisted model mirrors the deployed contracts: recalculate_b7_waste_totals
 * strips na / omitted_sensitive from the six derived answers and sums only
 * non-Omitted raw inputs; the client derived-state writer restores the derived
 * Omitted flags; persistB7RowOmitted performs separate writes; the table N/A
 * RPC replaces raw Omitted states with N/A. Ordering uses the real
 * NumericCommitCoordinator, wired like the Waste chain (one report-keyed chain).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';
import type { B7WasteOmittedBranches, B7WasteProtectionRow, B7WasteRetryIo } from './b7WasteConfidentiality';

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
const m: typeof import('./b7WasteConfidentiality') = await import('./b7WasteConfidentiality.ts');
// @ts-expect-error -- see above.
const waste: typeof import('./b7WasteNumeric') = await import('./b7WasteNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const cta: typeof import('./ctaCompletionProjection') = await import('./ctaCompletionProjection.ts');

const present = (input: Partial<Parameters<typeof m.b7WasteTotalPresentation>[0]> & { branch: 'mass' | 'volume' }) => m.b7WasteTotalPresentation({
  rows: [],
  derivedOmitted: false,
  ready: true,
  pending: false,
  unsynchronized: false,
  ...input,
});
const row = (extra: B7WasteProtectionRow): B7WasteProtectionRow => ({ isOmitted: false, unit: 't', ...extra });

// ---------------------------------------------------------------- presentation

test('a saved derived Omitted flag protects its branch without any local Omitted row', () => {
  assert.equal(present({ branch: 'mass', derivedOmitted: true, rows: [row({})] }), 'omitted');
  assert.equal(present({ branch: 'mass', derivedOmitted: true, rows: [] }), 'omitted');
});

test('a persisted raw Omitted input protects its branch while the derived flag is stale', () => {
  const rows = [row({ omittedBranches: { mass: true, volume: false } })];
  assert.equal(present({ branch: 'mass', rows, derivedOmitted: false }), 'omitted');
  // A row shown as Omitted (local, e.g. just confirmed) protects its unit's branch too.
  assert.equal(present({ branch: 'volume', rows: [row({ isOmitted: true, unit: 'm3' })] }), 'omitted');
});

test('Mass and Volume are independent', () => {
  const rows = [row({ unit: 't', isOmitted: true, omittedBranches: { mass: true, volume: false } }), row({ unit: 'm3' })];
  assert.equal(present({ branch: 'mass', rows }), 'omitted');
  assert.equal(present({ branch: 'volume', rows }), 'value');
  assert.equal(present({ branch: 'volume', rows, derivedOmitted: false }), 'value');
  assert.equal(present({ branch: 'mass', rows: [row({ unit: 'm3', omittedBranches: { mass: false, volume: true } })] }), 'value');
});

test('mixed or ambiguous historical raw metadata never bypasses confidentiality', () => {
  // A stored Omitted Volume answer on a row displayed in tonnes.
  assert.equal(present({ branch: 'volume', rows: [row({ unit: 't', isOmitted: false, omittedBranches: { mass: false, volume: true } })] }), 'omitted');
  // An Omitted row whose branch cannot be determined protects both branches.
  for (const ambiguous of [row({ isOmitted: true, unit: '' }), row({ isOmitted: true, unit: 't', unitIssue: 'mixed' }), row({ isOmitted: true, unit: null })]) {
    assert.equal(present({ branch: 'mass', rows: [ambiguous] }), 'omitted');
    assert.equal(present({ branch: 'volume', rows: [ambiguous] }), 'omitted');
  }
  // An Omitted row without a unit whose stored answers identify the branch protects only that branch.
  const identified = row({ isOmitted: true, unit: '', omittedBranches: { mass: true, volume: false } });
  assert.equal(present({ branch: 'mass', rows: [identified] }), 'omitted');
  assert.equal(present({ branch: 'volume', rows: [identified] }), 'value');
  // Hydration derives the branches from every stored answer (datapoint branch).
  assert.deepEqual(m.b7WasteOmittedBranches([
    { branch: 'mass', isOmitted: false },
    { branch: 'volume', isOmitted: true },
  ]), { mass: false, volume: true });
});

test('pending Omit / unomit: placeholder while queued or running; an unconfirmed unomit keeps the protection', () => {
  assert.equal(present({ branch: 'mass', pending: true, rows: [row({})] }), 'concealed');
  // Optimistic unomit: the row no longer shows Omitted, but the persisted raw state still does.
  const unomitting = [row({ isOmitted: false, omittedBranches: { mass: true, volume: false } })];
  assert.equal(present({ branch: 'mass', pending: true, rows: unomitting }), 'omitted');
  assert.equal(present({ branch: 'mass', pending: false, rows: unomitting }), 'omitted');
  // Only a confirmed unomit releases the branch -- and then a pending refresh still conceals.
  const confirmed = m.b7WasteOmittedBranchesAfterToggle(unomitting[0], false);
  assert.deepEqual(confirmed, { mass: false, volume: false });
  assert.equal(present({ branch: 'mass', pending: true, rows: [row({ omittedBranches: confirmed })] }), 'concealed');
  assert.equal(present({ branch: 'mass', rows: [row({ omittedBranches: confirmed })] }), 'value');
});

test('unresolved synchronization or an unloaded table shows the placeholder, never a stale value', () => {
  assert.equal(present({ branch: 'mass', unsynchronized: true, rows: [row({})] }), 'concealed');
  assert.equal(present({ branch: 'volume', ready: false }), 'concealed');
  // Before readiness, derived flags of a previous report are not trusted.
  assert.equal(present({ branch: 'mass', ready: false, derivedOmitted: true }), 'concealed');
});

test('toggle and table N/A bookkeeping of the persisted Omitted branches', () => {
  assert.deepEqual(m.b7WasteOmittedBranchesAfterToggle({ unit: 'kg' }, true), { mass: true, volume: false });
  assert.deepEqual(m.b7WasteOmittedBranchesAfterToggle({ unit: 'm3', omittedBranches: { mass: true, volume: false } }, true), { mass: true, volume: true });
  // No unit: nothing was written (persistB7RowOmitted has no branch).
  assert.deepEqual(m.b7WasteOmittedBranchesAfterToggle({ unit: '', omittedBranches: { mass: true, volume: false } }, false), { mass: true, volume: false });
  const omitted = { isOmitted: true, unit: 't', omittedBranches: { mass: true, volume: true } };
  assert.deepEqual(m.b7WasteOmittedBranchesAfterTableNa(omitted, true).omittedBranches, { mass: false, volume: false });
  assert.equal(m.b7WasteOmittedBranchesAfterTableNa(omitted, false), omitted, 'N/A removal restores nothing');
  assert.deepEqual(m.b7WasteRowOmittedPatch({ unit: 'm3' }, { mass: true, volume: false }), { isOmitted: false, omittedBranches: { mass: true, volume: false }, omitUnconfirmed: false });
  assert.deepEqual(m.b7WasteRowOmittedPatch({ unit: '' }, { mass: true, volume: false }).isOmitted, true);
});

// ---------------------------------------------------------------- raw state read

test('raw state read: failures, the row cap and unknown questions are unconfirmed (never "no Omitted input")', () => {
  const branches = new Map<string, 'mass' | 'volume'>([['qm1', 'mass'], ['qm2', 'mass'], ['qv1', 'volume'], ['qv2', 'volume']]);
  assert.equal(m.interpretB7WasteRawOmittedRead({ data: null, error: { message: 'x' } }, branches), null);
  assert.equal(m.interpretB7WasteRawOmittedRead({ data: [], error: { message: 'x' } }, branches), null);
  assert.equal(m.interpretB7WasteRawOmittedRead({ data: 'oops', error: null }, branches), null);
  const capped = Array.from({ length: m.B7_WASTE_RAW_STATE_READ_LIMIT }, (_, i) => ({ repeatable_instance_id: `i${i}`, question_id: 'qm1' }));
  assert.equal(m.interpretB7WasteRawOmittedRead({ data: capped, error: null }, branches), null);
  assert.equal(m.interpretB7WasteRawOmittedRead({ data: [{ repeatable_instance_id: 'i1', question_id: 'q-unknown' }], error: null }, branches), null);
  const state = m.interpretB7WasteRawOmittedRead({ data: [
    { repeatable_instance_id: 'i1', question_id: 'qm2' },
    { repeatable_instance_id: 'i1', question_id: 'qv1' },
    { repeatable_instance_id: 'i2', question_id: 'qv2' },
  ], error: null }, branches);
  assert.deepEqual(Object.fromEntries(state!), { i1: { mass: true, volume: true }, i2: { mass: false, volume: true } });
  assert.deepEqual(Object.fromEntries(m.interpretB7WasteRawOmittedRead({ data: [], error: null }, branches)!), {});
});

// ---------------------------------------------------------------- persisted model

type RawAnswer = { instance: string; branch: 'mass' | 'volume'; value: number; omitted: boolean; na: boolean };
type DerivedAnswer = { value: number | null; omitted: boolean; na: boolean };
/** In-memory persisted state, emulating the deployed RPC contracts. */
class Store {
  raw: RawAnswer[] = [];
  derived: Record<'mass' | 'volume', DerivedAnswer> = { mass: { value: null, omitted: false, na: false }, volume: { value: null, omitted: false, na: false } };
  fail = new Set<string>();
  calls: string[] = [];
  gate(name: string) {
    this.calls.push(name);
    if (this.fail.has(name)) throw new Error(`${name} failed`);
  }
  /** recalculate_b7_waste_totals: non-Omitted sums; strips na / omitted from the derived answers. */
  recompute() {
    this.gate('recompute');
    for (const branch of ['mass', 'volume'] as const) {
      const rows = this.raw.filter((r) => r.branch === branch && !r.omitted && !r.na);
      this.derived[branch] = { value: rows.length ? rows.reduce((s, r) => s + r.value, 0) : null, omitted: false, na: false };
    }
  }
  /** syncB7DerivedTotalsOmittedState (raw reads + derived writes). */
  writeDerivedOmitted() {
    this.gate('readRaw');
    const next = { ...this.derived };
    for (const branch of ['mass', 'volume'] as const) {
      const omitted = this.raw.some((r) => r.branch === branch && r.omitted);
      next[branch] = { ...this.derived[branch], omitted, na: omitted ? false : this.derived[branch].na };
    }
    this.gate('writeDerived');
    this.derived = next;
  }
  /** persistB7RowOmitted: one write per raw answer of the branch (a failure can be partial). */
  persistOmit(instance: string, branch: 'mass' | 'volume', next: boolean): { kind: 'persisted' } {
    for (const answer of this.raw.filter((r) => r.instance === instance && r.branch === branch)) {
      this.gate('omitWrite');
      answer.omitted = next;
    }
    return { kind: 'persisted' };
  }
  /** Retry raw state read. */
  readOmittedState(): Map<string, B7WasteOmittedBranches> {
    this.gate('readRawState');
    const state = new Map<string, B7WasteOmittedBranches>();
    for (const r of this.raw.filter((a) => a.omitted)) {
      state.set(r.instance, { ...(state.get(r.instance) ?? { mass: false, volume: false }), [r.branch]: true });
    }
    return state;
  }
}

const synchronize = (store: Store, views: { derived?: Record<'mass' | 'volume', DerivedAnswer> }) => async () => {
  try {
    store.recompute();
    store.writeDerivedOmitted();
  } catch {
    return false;
  }
  try {
    store.gate('refreshDerived');
    views.derived = structuredClone(store.derived);
    store.gate('cta');
    return true;
  } catch {
    return false;
  }
};

test('partial Omit persistence is unconfirmed: nothing is synchronized and the stored totals stay protected', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 40, omitted: false, na: false },
    { instance: 'r1', branch: 'mass', value: 60, omitted: false, na: false },
    { instance: 'r2', branch: 'mass', value: 5, omitted: false, na: false },
  ];
  // The second write fails: one raw answer of r1 is Omitted, the other not.
  let writes = 0;
  const views: { derived?: Record<'mass' | 'volume', DerivedAnswer> } = {};
  const outcome = await m.runB7WasteOmitPersistence({
    persist: async () => {
      for (const answer of store.raw.filter((r) => r.instance === 'r1')) {
        writes += 1;
        if (writes === 2) throw new Error('write failed');
        answer.omitted = true;
      }
      return { kind: 'persisted' as const };
    },
    synchronize: synchronize(store, views),
    summarize: async () => { store.calls.push('summary'); return true; },
  });
  assert.deepEqual(outcome, { kind: 'unconfirmed' });
  assert.deepEqual(store.calls, [], 'no recompute / refresh / summary after an unknown outcome');
  // The client keeps recovery (totals concealed) until Retry reads the raw state.
  const markers = { recovery: true };
  assert.equal(present({ branch: 'mass', unsynchronized: markers.recovery, rows: [row({ unit: 't' })] }), 'concealed');
});

test('recompute, read-back, refresh and CTA failures after a saved Omit are reported as synchronization failures', async () => {
  for (const failing of ['recompute', 'readRaw', 'writeDerived', 'refreshDerived', 'cta']) {
    const store = new Store();
    store.raw = [{ instance: 'r1', branch: 'mass', value: 10, omitted: false, na: false }];
    store.fail.add(failing);
    const outcome = await m.runB7WasteOmitPersistence({
      persist: async () => store.persistOmit('r1', 'mass', true),
      synchronize: synchronize(store, {}),
      summarize: async () => true,
    });
    assert.deepEqual(outcome, { kind: 'saved', syncFailed: true, summaryFailed: false }, failing);
    // Persisted raw Omit stands; the presentation stays protected by the raw state.
    assert.equal(store.raw[0].omitted, true);
    const rows = [row({ omittedBranches: m.b7WasteOmittedBranchesAfterToggle({ unit: 't' }, true) })];
    assert.equal(present({ branch: 'mass', rows, unsynchronized: true }), 'omitted', failing);
  }
  // Writer failure right after the recompute: the stored derived total is an unprotected partial sum.
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 10, omitted: false, na: false },
    { instance: 'r2', branch: 'mass', value: 7, omitted: false, na: false },
  ];
  store.fail.add('writeDerived');
  await m.runB7WasteOmitPersistence({ persist: async () => store.persistOmit('r1', 'mass', true), synchronize: synchronize(store, {}), summarize: async () => true });
  assert.deepEqual(store.derived.mass, { value: 7, omitted: false, na: false }, 'stored total is an unprotected partial sum');
  // The client still protects the branch from the persisted raw Omitted state.
  assert.equal(present({ branch: 'mass', rows: [row({ omittedBranches: { mass: true, volume: false } })], derivedOmitted: false }), 'omitted');
  const summaryFail = await m.runB7WasteOmitPersistence({ persist: async () => ({ kind: 'persisted' as const }), synchronize: async () => true, summarize: async () => { throw new Error('x'); } });
  assert.deepEqual(summaryFail, { kind: 'saved', syncFailed: false, summaryFailed: true });
});

const retryIo = (store: Store, overrides: Partial<B7WasteRetryIo> = {}): B7WasteRetryIo & { applied: Array<Map<string, B7WasteOmittedBranches>> } => {
  const applied: Array<Map<string, B7WasteOmittedBranches>> = [];
  return {
    applied,
    readRawState: async () => store.readOmittedState(),
    applyRawState: (state) => { applied.push(state); },
    tableNa: () => false,
    recomputeAndSynchronize: synchronize(store, {}),
    refreshOnly: async () => { store.calls.push('refreshOnly'); return true; },
    summarize: async () => { store.gate('summary'); return true; },
    ...overrides,
  };
};

test('failed Retry followed by a successful Retry; Retry never replays the original mutation', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 40, omitted: true, na: false }, // partially persisted Omit
    { instance: 'r1', branch: 'mass', value: 60, omitted: false, na: false },
    { instance: 'r2', branch: 'volume', value: 3, omitted: false, na: false },
  ];
  store.fail.add('readRawState');
  const failed = await m.runB7WasteRetry(retryIo(store));
  assert.deepEqual(failed, { rawConfirmed: false, synced: false, summarized: false });
  assert.deepEqual(m.b7WasteMarkersAfterRetry(failed), { syncError: true, recovery: true });
  assert.deepEqual(store.calls, ['readRawState'], 'nothing else runs without a confirmed raw state');

  store.fail.clear();
  store.calls = [];
  const io = retryIo(store);
  const ok = await m.runB7WasteRetry(io);
  assert.deepEqual(ok, { rawConfirmed: true, synced: true, summarized: true });
  assert.deepEqual(m.b7WasteMarkersAfterRetry(ok), { syncError: false, recovery: false });
  assert.deepEqual(Object.fromEntries(io.applied[0]), { r1: { mass: true, volume: false } }, 'local rows reconciled from the authoritative raw state');
  assert.ok(!store.calls.includes('omitWrite'), 'the original Omit is never replayed');
  // The stored total is the non-Omitted partial sum -- protected again by its derived flag.
  assert.deepEqual(store.derived.mass, { value: 60, omitted: true, na: false }, 'derived Mass protected again');
  assert.deepEqual(store.derived.volume, { value: 3, omitted: false, na: false }, 'Volume independent');
  // Summary failure keeps recovery even when totals synchronized.
  const summaryFails = await m.runB7WasteRetry(retryIo(store, { summarize: async () => false }));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(summaryFails), { syncError: false, recovery: true });
  // Synchronization failure with a confirmed raw state: ordinary sync error only.
  const syncFails = await m.runB7WasteRetry(retryIo(store, { recomputeAndSynchronize: async () => false }));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(syncFails), { syncError: true, recovery: false });
});

test('N/A preservation: Retry never recomputes through confirmed (or unknown) table N/A', async () => {
  const store = new Store();
  store.raw = [{ instance: 'r1', branch: 'mass', value: 9, omitted: false, na: true }];
  store.derived = { mass: { value: null, omitted: false, na: true }, volume: { value: null, omitted: false, na: true } };
  const result = await m.runB7WasteRetry(retryIo(store, { tableNa: () => true }));
  assert.equal(result.synced, true);
  assert.ok(store.calls.includes('refreshOnly'));
  assert.ok(!store.calls.includes('recompute') && !store.calls.includes('writeDerived'));
  assert.equal(store.derived.mass.na, true, 'table N/A preserved (the recompute would have stripped it)');
});

test('confirmed deletion followed by a synchronization failure stays deleted and is recoverable', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 4, omitted: true, na: false },
    { instance: 'r2', branch: 'mass', value: 6, omitted: false, na: false },
  ];
  store.fail.add('cta');
  const result = await waste.runB7RowDelete('r1', {
    deleteInstance: async (instance) => { store.raw = store.raw.filter((r) => r.instance !== instance); return true; },
    recompute: synchronize(store, {}),
  });
  assert.deepEqual(result, { kind: 'deleted', syncFailed: true });
  assert.equal(store.raw.some((r) => r.instance === 'r1'), false, 'the deletion stays confirmed');
  store.fail.clear();
  const retried = await m.runB7WasteRetry(retryIo(store));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(retried), { syncError: false, recovery: false });
  assert.deepEqual(store.derived.mass, { value: 6, omitted: false, na: false }, 'no Omitted input left: Mass disclosed again');
});

// ---------------------------------------------------------------- queued operations / report isolation

test('queued operations: Retry waits for the running Omit on the same report chain; other reports are independent', async () => {
  const coordinator = new commitMod.NumericCommitCoordinator();
  const order: string[] = [];
  let release!: () => void;
  const omit = coordinator.enqueue('report-a', 'b7:waste-generated', async () => {
    order.push('omit:start');
    await new Promise<void>((resolve) => { release = resolve; });
    order.push('omit:end');
  });
  const retry = coordinator.enqueue('report-a', 'b7:waste-generated', async () => { order.push('retry'); });
  const otherReport = coordinator.enqueue('report-b', 'b7:waste-generated', async () => { order.push('report-b'); });
  await otherReport;
  assert.deepEqual(order, ['omit:start', 'report-b']);
  release();
  await Promise.all([omit, retry]);
  assert.deepEqual(order, ['omit:start', 'report-b', 'omit:end', 'retry']);
  // A queued operation of a report that is no longer active applies nothing (execution-time check).
  let active = 'report-b';
  const applied: string[] = [];
  await coordinator.enqueue('report-a', 'b7:waste-generated', async () => {
    if (active !== 'report-a') return;
    applied.push('applied');
  });
  assert.deepEqual(applied, []);
  active = 'report-a';
});

// ---------------------------------------------------------------- CTA.3 icons stay consistent

test('CTA.3 icons: a shown value keeps the existing CTA.3 gate (omitted / concealed branches never reach it)', () => {
  assert.equal(cta.derivedTotalStatusIcon('answered', cta.derivedTotalPresentationFromDisplay({ displayedText: '12.000', na: false, omitted: false })), 'answered');
  assert.equal(cta.derivedTotalStatusIcon('missing', cta.derivedTotalPresentationFromDisplay({ displayedText: '—', na: false, omitted: false })), 'missing');
});

// ---------------------------------------------------------------- client wiring (static)

const CLIENT = fs.readFileSync(new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (start: string, end: string) => {
  const i = CLIENT.indexOf(start);
  const j = CLIENT.indexOf(end, i);
  assert.ok(i >= 0 && j > i, `${start} .. ${end}`);
  return CLIENT.slice(i, j);
};

test('client: the derived-state writer fails closed on raw read errors and only runs on the Waste chain', () => {
  const writer = between('const syncB7DerivedTotalsOmittedState = useCallback(', 'const saveB7WasteGeneratedTableNa = useCallback(');
  assert.ok(writer.includes('return runB7WasteDerivedOmittedSync({'));
  assert.ok(writer.includes("if (error || !Array.isArray(data)) {"), 'failed reads return null / failure');
  // Call sites: the chained recompute helper and the chained reconciliation operation only.
  const calls = CLIENT.split('await syncB7DerivedTotalsOmittedState()').length - 1;
  assert.equal(calls, 2);
  const effect = between('// W1: derived-Omitted reconciliation of the loaded Waste table.', '// P5A.2b: Materials rows from the persisted answers');
  assert.ok(effect.includes('trackB7IconOperation(targetReportId, B7_WASTE_GENERATED_CHAIN_ID, numericCommitCoordinator.enqueue(targetReportId, B7_WASTE_GENERATED_CHAIN_ID, async () => {'));
  assert.ok(effect.indexOf('await syncB7DerivedTotalsOmittedState()') > effect.indexOf('numericCommitCoordinator.enqueue('));
  assert.doesNotMatch(effect, /\bwhile\s*\(|\bdo\s*\{/, 'no autonomous loop');
  assert.ok(effect.includes('if (b7WasteReconcileSignatureRef.current === signature) return;'));
  assert.ok(effect.includes('b7WasteTableNaRef.current.na'));
  assert.ok(CLIENT.includes("const B7_WASTE_CHAIN_ID = B7_WASTE_GENERATED_CHAIN_ID;"));
  assert.ok(CLIENT.includes("const B7_WASTE_GENERATED_CHAIN_ID = 'b7:waste-generated';"));
});

test('client: Retry runs on the Waste chain with authoritative data and never recomputes through table N/A', () => {
  const retry = between('const retryB7WasteSync = () => {', '// Authoritative read-back of one row');
  assert.ok(retry.includes('void enqueueB7Waste(async (targetReportId) => {'));
  assert.ok(retry.includes('readRawState: () => readB7WasteRawOmittedStateFor(targetReportId),'));
  assert.ok(retry.includes('tableNa: () => confirmedB7TableNaFor(targetReportId),'));
  assert.ok(retry.includes('summarize: () => syncB7WasteOmittedSummaryFor(targetReportId),'));
  const read = between('const readB7WasteRawOmittedStateFor = async', 'const applyB7WasteRawOmittedStateFor');
  assert.ok(read.includes(".eq('value_jsonb->>omitted_sensitive', 'true')"));
  assert.ok(read.includes('.limit(B7_WASTE_RAW_STATE_READ_LIMIT)'));
  assert.ok(read.includes(".select('repeatable_instance_id, question_id')"), 'metadata only');
  assert.ok(CLIENT.includes('onClick={retryB7WasteSync}'));
});

test('client: presentation is fail closed; toggle and delete report persistence and synchronization separately', () => {
  const display = between('const getB7DerivedDisplayValue = (datapointId: string) => {', 'const b7DerivedTotalQuestionIdsForNa');
  assert.ok(display.includes("if (b7WasteBranchPresentation(b7WasteBranchOfTotal(datapointId)) !== 'value') return '—';"));
  assert.doesNotMatch(display, /branchHasCurrentOmitted/);
  assert.ok(CLIENT.includes("const b7MassDerivedOmitted = b7WasteBranchPresentation('mass') === 'omitted';"));
  assert.ok(CLIENT.includes("if (b7WasteBranchPresentation(isVolumeTotal ? 'volume' : 'mass') !== 'value') return null;"));
  const toggle = between('const toggleB7RowOmitted = (requestedRow: B7WasteDraftRow, nextOmitted: boolean) => enqueueB7Waste(', '// --- P5A.2b Relevant Materials');
  assert.ok(toggle.includes("if (outcome.kind === 'unconfirmed') {"));
  assert.ok(toggle.includes('noteB7WasteRecoveryFor(targetReportId);'));
  assert.ok(toggle.includes('noteB7WasteSyncFor(targetReportId, outcome.syncFailed);'));
  const remove = between('const removeB7WasteDraftRow = (rowId: string) => {', '// Presentation-only row total');
  assert.ok(remove.includes('noteB7WasteSyncFor(targetReportId, result.syncFailed);'));
  assert.ok(remove.includes('if (!(await syncB7WasteOmittedSummaryFor(targetReportId))) noteB7WasteRecoveryFor(targetReportId);'));
  // Hydration keeps the Omitted state of every stored raw answer.
  assert.ok(CLIENT.includes('omittedBranches: b7WasteOmittedBranches(allCandidates.flatMap('));
});

// ---------------------------------------------------------------- W1 follow-up

test('flag consistency: boolean true and the string "true" are Omitted flags; nothing else is', () => {
  for (const flag of [true, 'true']) assert.equal(m.isB7OmittedFlag(flag), true, String(flag));
  for (const flag of [false, 'false', 'TRUE', 'True', 1, 'yes', null, undefined, {}]) assert.equal(m.isB7OmittedFlag(flag), false, String(flag));
});

test('client: Waste hydration, the derived refresh and the writer recognize both flag spellings (as the export)', () => {
  const writer = between('const syncB7DerivedTotalsOmittedState = useCallback(', 'const saveB7WasteGeneratedTableNa = useCallback(');
  assert.equal(writer.split(".eq('value_jsonb->>omitted_sensitive', 'true')").length - 1, 1, 'one shared raw branch read');
  assert.doesNotMatch(writer, /\.contains\('value_jsonb', \{ omitted_sensitive: true \}\)/);
  const hydration = between('const hydrateB7Rows = async', 'void hydrateB7Rows();');
  assert.ok(hydration.includes('isOmitted: isB7OmittedFlag(answer?.value_jsonb?.omitted_sensitive),'));
  assert.doesNotMatch(hydration, /omitted_sensitive === true/);
  const refresh = between('const refreshB7DerivedTotalsAnswers = useCallback(', 'const recalculateAndRefreshB7Totals = useCallback(');
  assert.ok(refresh.includes('omitted_sensitive: isB7OmittedFlag(row?.value_jsonb?.omitted_sensitive),'));
  // The Retry read and the export use the same server-side filter.
  assert.ok(between('const readB7WasteRawOmittedStateFor = async', 'const applyB7WasteRawOmittedStateFor').includes(".eq('value_jsonb->>omitted_sensitive', 'true')"));
  // A string-flagged stored answer protects its branch once hydrated.
  const hydrated = m.b7WasteOmittedBranches([{ branch: 'volume', isOmitted: m.isB7OmittedFlag('true') }]);
  assert.equal(present({ branch: 'volume', rows: [row({ unit: 't', omittedBranches: hydrated })] }), 'omitted');
});

test('deletion: every confirmed deletion of a persisted row synchronizes the summary; a failure keeps the deletion and recovery', async () => {
  const remove = between('const removeB7WasteDraftRow = (rowId: string) => {', '// Presentation-only row total');
  assert.doesNotMatch(remove, /rowProtected/, 'no dependency on local Omitted flags');
  const deleted = remove.indexOf("if (result.kind === 'deleted') {");
  const summary = remove.indexOf('if (!(await syncB7WasteOmittedSummaryFor(targetReportId))) noteB7WasteRecoveryFor(targetReportId);');
  assert.ok(deleted >= 0 && summary > deleted, 'summary inside the confirmed-deletion branch');
  // A row whose local flag says "not Omitted" but whose stored answers were Omitted:
  // the deletion is confirmed (and the client then synchronizes the summary).
  const store = new Store();
  store.raw = [{ instance: 'r1', branch: 'mass', value: 4, omitted: true, na: false }];
  const result = await waste.runB7RowDelete('r1', {
    deleteInstance: async (instance) => { store.raw = store.raw.filter((r) => r.instance !== instance); return true; },
    recompute: async () => true,
  });
  assert.deepEqual(result, { kind: 'deleted', syncFailed: false });
  assert.equal(store.raw.length, 0, 'deletion confirmed');
  // An unpersisted row is removed locally: no RPC, no summary.
  assert.deepEqual(await waste.runB7RowDelete(null, { deleteInstance: async () => true, recompute: async () => true }), { kind: 'local' });
});

test('unconfirmed Omit / unomit: the reverted row shows no value until an authoritative read confirms its state', () => {
  const toggle = between('const toggleB7RowOmitted = (requestedRow: B7WasteDraftRow, nextOmitted: boolean) => enqueueB7Waste(', '// --- P5A.2b Relevant Materials');
  assert.ok(toggle.includes('patchB7WasteRowFor(targetReportId, row.rowId, { isOmitted: previousOmitted, omitUnconfirmed: b7WasteUnconfirmedBranch(row.unit) });'));
  assert.ok(toggle.includes('omitUnconfirmed: b7WasteUnconfirmedAfterConfirmedToggle(row.omitUnconfirmed, row.unit),'), 'only a confirmed write of the same branch clears it');
  // The row body: Omitted message, else the unconfirmed concealment, else the inputs.
  const rowBody = between('{b7WasteDraftRows.map((row, rowIndex) => (', 'const resolveRowWasteCode = (candidate: B7WasteDraftRow) => {');
  const omittedCell = rowBody.indexOf('{row.isOmitted ? (');
  const unconfirmedCell = rowBody.indexOf(') : row.omitUnconfirmed ? (');
  assert.ok(omittedCell >= 0 && unconfirmedCell > omittedCell);
  assert.ok(rowBody.includes('{B7_WASTE_ROW_UNCONFIRMED_MESSAGE}'));
  assert.doesNotMatch(rowBody.slice(unconfirmedCell), /getB7DraftTotal|WasteTypeSearchSelect|NumericInput/, 'no value or input in the concealed variant');
  assert.doesNotMatch(m.B7_WASTE_ROW_UNCONFIRMED_MESSAGE, /^Omitted/, 'no Omitted state is asserted');
  // Retry's authoritative read replaces the marker.
  assert.equal(m.b7WasteRowOmittedPatch({ unit: 't' }, { mass: true, volume: false }).omitUnconfirmed, false);
  // Totals stay concealed through recovery meanwhile.
  assert.equal(present({ branch: 'mass', unsynchronized: true, rows: [row({ isOmitted: false })] }), 'concealed');
});

test('CTA.3: a genuinely Missing, eligible total keeps its Missing icon when synchronization is healthy', () => {
  // Healthy: loaded, no pending operation, no sync error / recovery, nothing Omitted.
  const presentation = present({ branch: 'mass', rows: [row({ unit: 't' })] });
  assert.equal(presentation, 'value');
  // The value path shows the em dash for an empty total; the CTA state decides the icon.
  const displayed = cta.derivedTotalPresentationFromDisplay({ displayedText: '—', na: false, omitted: false });
  assert.equal(cta.derivedTotalStatusIcon('missing', displayed), 'missing');
  // The client consults the CTA state exactly when the branch presentation is a shown value.
  const icon = between('const b7WasteTotalStatusIcon = (datapointId: string): CtaCompletionAnswerState | null => {', 'const applyConfirmedB7TableNa');
  assert.ok(icon.indexOf("!== 'value') return null;") < icon.indexOf('resolveCtaCompletionAnswerState('));
  // Unhealthy states suppress it.
  for (const input of [{ pending: true }, { unsynchronized: true }, { ready: false }]) {
    assert.equal(present({ branch: 'mass', rows: [row({ unit: 't' })], ...input }), 'concealed');
  }
});

// ---------------------------------------------------------------- W1b

test('W1b: the unconfirmed marker is released only by a confirmed write of the same branch (or an authoritative read)', () => {
  assert.equal(m.b7WasteUnconfirmedBranch('t'), 'mass');
  assert.equal(m.b7WasteUnconfirmedBranch('kg'), 'mass');
  assert.equal(m.b7WasteUnconfirmedBranch('m3'), 'volume');
  assert.equal(m.b7WasteUnconfirmedBranch(''), 'unknown');
  // Same branch: confirmed.
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('mass', 'kg'), false);
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('volume', 'm3'), false);
  // A different branch, or a write without a branch (nothing was written): still unconfirmed.
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('mass', 'm3'), 'mass');
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('volume', 't'), 'volume');
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('mass', ''), 'mass');
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('unknown', 't'), 'unknown');
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle('unknown', 'm3'), 'unknown');
  // No marker stays no marker.
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle(false, 't'), false);
  assert.equal(m.b7WasteUnconfirmedAfterConfirmedToggle(undefined, 'm3'), false);
  // Only the authoritative read releases every branch.
  assert.equal(m.b7WasteRowOmittedPatch({ unit: 'm3' }, { mass: false, volume: false }).omitUnconfirmed, false);
  // No other client write touches the marker.
  assert.equal(CLIENT.split('omitUnconfirmed:').length - 1, 2, 'set on the unconfirmed outcome, re-evaluated on a confirmed toggle');
  assert.equal(CLIENT.split('omitUnconfirmed: false').length - 1, 0);
});

test('W1b: initial section hydration recognizes boolean and string flags on the six Waste derived totals only', () => {
  const load = between('const sameReportAnswersPrev = b3AnswersByIdReportIdRef.current === reportId;', 'b3AnswersByIdReportIdRef.current = reportId;');
  assert.ok(load.includes('omitted_sensitive: (B7_DERIVED_TOTAL_DATAPOINT_IDS as readonly string[]).includes(normalizeDatapointId(q?.vsme_datapoint_id ?? q?.code))'));
  assert.ok(load.includes('? isB7OmittedFlag(q.value_jsonb?.omitted_sensitive)'));
  assert.ok(load.includes(': q.value_jsonb?.omitted_sensitive === true,'), 'every other datapoint unchanged');
  assert.ok(load.includes('na: q.value_jsonb?.na === true,'), 'N/A interpretation unchanged');
  // A string-flagged derived total protects its branch once loaded.
  assert.equal(present({ branch: 'volume', derivedOmitted: m.isB7OmittedFlag('true'), rows: [row({ unit: 'm3' })] }), 'omitted');
  assert.equal(present({ branch: 'volume', derivedOmitted: m.isB7OmittedFlag('false'), rows: [row({ unit: 'm3' })] }), 'value');
});

// ---------------------------------------------------------------- W1c: catalogue

const SPEC = {
  massRaw: ['DIV_MASS', 'DISP_MASS'],
  volumeRaw: ['DIV_VOL', 'DISP_VOL'],
  massDerived: ['HAZ_MASS', 'NONHAZ_MASS', 'TOTAL_MASS'],
  volumeDerived: ['HAZ_VOL', 'NONHAZ_VOL', 'TOTAL_VOL'],
};
const FULL = [...SPEC.massRaw, ...SPEC.volumeRaw, ...SPEC.massDerived, ...SPEC.volumeDerived]
  .map((datapointId) => ({ questionId: `q-${datapointId}`, datapointId }));
const without = (datapointId: string) => FULL.filter((e) => e.datapointId !== datapointId);

test('W1c catalogue: complete and unambiguous mappings only', () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  assert.deepEqual(catalogue, {
    massRawIds: ['q-DIV_MASS', 'q-DISP_MASS'],
    volumeRawIds: ['q-DIV_VOL', 'q-DISP_VOL'],
    massDerivedIds: ['q-HAZ_MASS', 'q-NONHAZ_MASS', 'q-TOTAL_MASS'],
    volumeDerivedIds: ['q-HAZ_VOL', 'q-NONHAZ_VOL', 'q-TOTAL_VOL'],
  });
  // The same question listed twice is not ambiguous.
  assert.ok(m.resolveB7WasteCatalogue([...FULL, FULL[0]], SPEC));
  // One raw question missing while its sibling of the branch resolves.
  assert.equal(m.resolveB7WasteCatalogue(without('DIV_MASS'), SPEC), null);
  assert.equal(m.resolveB7WasteCatalogue(without('DISP_VOL'), SPEC), null);
  // Any of the six derived datapoints missing.
  for (const datapoint of [...SPEC.massDerived, ...SPEC.volumeDerived]) {
    assert.equal(m.resolveB7WasteCatalogue(without(datapoint), SPEC), null, datapoint);
  }
  // Ambiguous: two questions for one datapoint; one question for two datapoints; empty ids.
  assert.equal(m.resolveB7WasteCatalogue([...FULL, { questionId: 'q-other', datapointId: 'DIV_MASS' }], SPEC), null);
  assert.equal(m.resolveB7WasteCatalogue([...without('TOTAL_VOL'), { questionId: 'q-TOTAL_MASS', datapointId: 'TOTAL_VOL' }], SPEC), null);
  assert.equal(m.resolveB7WasteCatalogue([...without('DIV_VOL'), { questionId: '', datapointId: 'DIV_VOL' }], SPEC), null);
  assert.equal(m.resolveB7WasteCatalogue([], SPEC), null);
});

type DerivedRow = { id: string; question_id: string; value_jsonb: Record<string, unknown> };
const writerIo = (catalogue: ReturnType<typeof m.resolveB7WasteCatalogue>, opts: { omittedRaw?: string[]; derived?: DerivedRow[]; failRaw?: boolean; failDerived?: boolean } = {}) => {
  const log = { rawReads: [] as string[][], derivedReads: 0, writes: [] as Array<{ id: string; json: Record<string, unknown> }> };
  const derived = opts.derived ?? [];
  return {
    log,
    derived,
    io: {
      catalogue,
      branchHasOmittedInput: async (ids: string[]) => {
        log.rawReads.push(ids);
        if (opts.failRaw) return null;
        return ids.some((id) => (opts.omittedRaw ?? []).includes(id));
      },
      readDerived: async () => {
        log.derivedReads += 1;
        return opts.failDerived ? null : derived.map((row) => ({ ...row, value_jsonb: { ...row.value_jsonb } }));
      },
      updateDerived: async (id: string, json: Record<string, unknown>) => {
        log.writes.push({ id, json });
        const row = derived.find((r) => r.id === id);
        if (row) row.value_jsonb = json;
        return true;
      },
    },
  };
};
const storedDerived = (): DerivedRow[] => [
  { id: 'a-haz-mass', question_id: 'q-HAZ_MASS', value_jsonb: { derived: true, omitted_sensitive: true } },
  { id: 'a-total-mass', question_id: 'q-TOTAL_MASS', value_jsonb: { derived: true, omitted_sensitive: true } },
  { id: 'a-total-vol', question_id: 'q-TOTAL_VOL', value_jsonb: { derived: true } },
];

test('W1c Copilot reproduction: a missing WasteDivertedToRecycleOrReuseMass mapping fails without clearing stored derived Omitted flags', async () => {
  // The Omitted raw input is the (unmapped) diverted Mass answer; only its sibling resolves.
  const partial = without('DIV_MASS');
  // Previous behaviour (lenient filter of the loaded questions): the branch check
  // ran on the sibling only, found nothing and CLEARED the stored flags.
  const lenient = {
    massRawIds: partial.filter((e) => SPEC.massRaw.includes(e.datapointId)).map((e) => e.questionId),
    volumeRawIds: partial.filter((e) => SPEC.volumeRaw.includes(e.datapointId)).map((e) => e.questionId),
    massDerivedIds: partial.filter((e) => SPEC.massDerived.includes(e.datapointId)).map((e) => e.questionId),
    volumeDerivedIds: partial.filter((e) => SPEC.volumeDerived.includes(e.datapointId)).map((e) => e.questionId),
  };
  const legacy = writerIo(lenient, { omittedRaw: ['q-DIV_MASS'], derived: storedDerived() });
  assert.equal(await m.runB7WasteDerivedOmittedSync(legacy.io), true, 'legacy: reported success');
  assert.equal(legacy.derived[0].value_jsonb.omitted_sensitive, undefined, 'legacy: stored Omitted flag cleared');
  // W1c: the incomplete catalogue is rejected -- failure, no read, no write.
  const fixed = writerIo(m.resolveB7WasteCatalogue(partial, SPEC), { omittedRaw: ['q-DIV_MASS'], derived: storedDerived() });
  assert.equal(await m.runB7WasteDerivedOmittedSync(fixed.io), false);
  assert.deepEqual(fixed.log, { rawReads: [], derivedReads: 0, writes: [] });
  assert.equal(fixed.derived[0].value_jsonb.omitted_sensitive, true, 'stored flag preserved');
  // Ambiguous metadata: same outcome.
  const ambiguous = writerIo(m.resolveB7WasteCatalogue([...FULL, { questionId: 'q-x', datapointId: 'TOTAL_MASS' }], SPEC), { derived: storedDerived() });
  assert.equal(await m.runB7WasteDerivedOmittedSync(ambiguous.io), false);
  assert.deepEqual(ambiguous.log.writes, []);
});

test('W1c writer: failed reads write nothing; ordinary reconciliation is unchanged', async () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  for (const fail of [{ failRaw: true }, { failDerived: true }]) {
    const run = writerIo(catalogue, { ...fail, derived: storedDerived() });
    assert.equal(await m.runB7WasteDerivedOmittedSync(run.io), false, JSON.stringify(fail));
    assert.deepEqual(run.log.writes, []);
  }
  // Mass raw Omitted (via the disposal question), Volume none: Mass protected, Volume released.
  const ok = writerIo(catalogue, {
    omittedRaw: ['q-DISP_MASS'],
    derived: [
      { id: 'a-haz-mass', question_id: 'q-HAZ_MASS', value_jsonb: { derived: true, na: true } },
      { id: 'a-total-mass', question_id: 'q-TOTAL_MASS', value_jsonb: { derived: true, omitted_sensitive: true } },
      { id: 'a-total-vol', question_id: 'q-TOTAL_VOL', value_jsonb: { derived: true, omitted_sensitive: true } },
    ],
  });
  assert.equal(await m.runB7WasteDerivedOmittedSync(ok.io), true);
  assert.deepEqual(ok.log.rawReads, [['q-DIV_MASS', 'q-DISP_MASS'], ['q-DIV_VOL', 'q-DISP_VOL']], 'both raw questions of each branch');
  assert.deepEqual(ok.log.writes, [
    { id: 'a-haz-mass', json: { derived: true, omitted_sensitive: true } },
    { id: 'a-total-vol', json: { derived: true } },
  ], 'only changed rows are written; na removed when protected');
  // Idempotent: a second run writes nothing.
  const again = writerIo(catalogue, { omittedRaw: ['q-DISP_MASS'], derived: ok.derived });
  assert.equal(await m.runB7WasteDerivedOmittedSync(again.io), true);
  assert.deepEqual(again.log.writes, []);
});

test('W1c client: incomplete metadata blocks the writer, the stripping recompute and an authoritative Retry read', async () => {
  const writer = between('const syncB7DerivedTotalsOmittedState = useCallback(', 'const saveB7WasteGeneratedTableNa = useCallback(');
  assert.ok(writer.includes('catalogue: resolveB7WasteCatalogueOf('));
  const recompute = between('const recalculateAndRefreshB7Totals = useCallback(', 'const ensureB7RowInstanceId = useCallback(');
  const gate = recompute.indexOf('if (!resolveB7WasteCatalogueOf(');
  assert.ok(gate >= 0 && gate < recompute.indexOf('await recalculateB7WasteTotals()'), 'no recompute without a complete catalogue');
  const read = between('const readB7WasteRawOmittedStateFor = async', 'const applyB7WasteRawOmittedStateFor');
  assert.ok(read.includes('if (!catalogue) return null;'));
  assert.ok(read.indexOf('if (!catalogue) return null;') < read.indexOf('createSupabaseBrowserClient()'));
  // An unconfirmed read is never an authoritative Retry.
  const store = new Store();
  const result = await m.runB7WasteRetry(retryIo(store, { readRawState: async () => null }));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(result), { syncError: true, recovery: true });
  assert.deepEqual(store.calls, [], 'nothing recomputed / written');
  // The resolver requires all four raw and six derived datapoints of the client.
  const resolver = between('const resolveB7WasteCatalogueOf = (', 'const B3_DERIVED_RECOMPUTE_TRIGGER_DATAPOINT_IDS');
  for (const name of ['B7_DIVERTED_MASS_DATAPOINT_ID', 'B7_DISPOSAL_MASS_DATAPOINT_ID', 'B7_DIVERTED_VOLUME_DATAPOINT_ID', 'B7_DISPOSAL_VOLUME_DATAPOINT_ID',
    'B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID', 'B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID', 'B7_TOTAL_MASS_DATAPOINT_ID',
    'B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID', 'B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID', 'B7_TOTAL_VOLUME_DATAPOINT_ID']) {
    assert.ok(resolver.includes(name), name);
  }
});

// ---------------------------------------------------------------- W1c: report-keyed recovery

test('W1c recovery: a successful Retry for report B leaves report A in recovery; failures stay independent', () => {
  type Markers = import('./b7WasteConfidentiality').B7WasteReportMarkers;
  let markers: Markers = {};
  // A and B both enter recovery (failures in both reports).
  markers = m.b7WasteMarkersWith(markers, 'report-a', true);
  markers = m.b7WasteMarkersWith(markers, 'report-b', true);
  assert.equal(m.b7WasteMarkerFor(markers, 'report-a'), true);
  assert.equal(m.b7WasteMarkerFor(markers, 'report-b'), true);
  // Retry B succeeds: only B is released.
  const ok = m.b7WasteMarkersAfterRetry({ rawConfirmed: true, synced: true, summarized: true });
  markers = m.b7WasteMarkersWith(markers, 'report-b', ok.recovery);
  assert.equal(m.b7WasteMarkerFor(markers, 'report-a'), true, 'A remains in recovery');
  assert.equal(m.b7WasteMarkerFor(markers, 'report-b'), false);
  // A failed Retry for B never touches A; a failed Retry for A keeps A.
  const failed = m.b7WasteMarkersAfterRetry({ rawConfirmed: false, synced: false, summarized: false });
  markers = m.b7WasteMarkersWith(markers, 'report-b', failed.recovery);
  markers = m.b7WasteMarkersWith(markers, 'report-a', failed.recovery);
  assert.deepEqual(Object.keys(markers).sort(), ['report-a', 'report-b']);
  // Unchanged markers keep their identity; unknown reports have none.
  assert.equal(m.b7WasteMarkersWith(markers, 'report-a', true), markers);
  assert.equal(m.b7WasteMarkerFor(markers, null), false);
  assert.equal(m.b7WasteMarkerFor(markers, 'hasOwnProperty'), false);
  // Previous behaviour (one report id slot): Retry B's success released A.
  let slot: string | null = 'report-a';
  slot = ok.recovery ? 'report-b' : null;
  assert.equal(slot === 'report-a', false, 'legacy: A lost its recovery marker');
});

test('W1c client: recovery is keyed by report and a Retry settles only its own report', () => {
  assert.ok(CLIENT.includes('const [b7WasteRecoveryByReport, setB7WasteRecoveryByReport] = useState<B7WasteReportMarkers>({});'));
  assert.doesNotMatch(CLIENT, /b7WasteRecoveryFor\b/, 'no single-slot recovery state remains');
  const note = between('const noteB7WasteRecoveryFor = (targetReportId: string) => {', 'const syncB7WasteOmittedSummaryFor');
  assert.ok(note.includes('b7WasteMarkersWith(prev, targetReportId, true)'));
  assert.doesNotMatch(note, /isB7WasteReportActive/, 'recorded for its own report even after navigation');
  const retry = between('const retryB7WasteSync = () => {', '// Authoritative read-back of one row');
  assert.ok(retry.includes('setB7WasteRecoveryByReport((prev) => b7WasteMarkersWith(prev, targetReportId, markers.recovery));'));
  // W1d: the ordinary synchronization failure is report-keyed too.
  assert.ok(retry.includes('setB7WasteSyncErrorByReport((prev) => b7WasteMarkersWith(prev, targetReportId, markers.syncError));'));
  assert.ok(CLIENT.includes('const b7WasteRecoveryActive = b7WasteMarkerFor(b7WasteRecoveryByReport, reportId);'));
});

// ---------------------------------------------------------------- W1d: guarded Omit / unomit persistence

type RawRow = { id: string; question_id: string; value_jsonb: Record<string, unknown> };
const rowOmitIo = (rows: RawRow[], opts: { failRead?: boolean; failWriteAt?: number } = {}) => {
  const log = { reads: 0, updates: [] as string[], inserts: [] as string[] };
  let writes = 0;
  const write = () => {
    writes += 1;
    if (opts.failWriteAt === writes) throw new Error('write failed');
  };
  return {
    log,
    rows,
    io: {
      readExisting: async (questionIds: string[]) => {
        log.reads += 1;
        if (opts.failRead) throw new Error('read failed');
        return rows.filter((r) => questionIds.includes(r.question_id)).map((r) => ({ ...r, value_jsonb: { ...r.value_jsonb } }));
      },
      update: async (answerId: string, valueJsonb: Record<string, unknown>) => {
        write();
        log.updates.push(answerId);
        const row = rows.find((r) => r.id === answerId);
        if (row) row.value_jsonb = valueJsonb;
      },
      insert: async (questionId: string, valueJsonb: Record<string, unknown>) => {
        write();
        log.inserts.push(questionId);
        rows.push({ id: `new-${questionId}`, question_id: questionId, value_jsonb: valueJsonb });
      },
    },
  };
};
const omittedMassRow = (): RawRow[] => [
  { id: 'a-div-mass', question_id: 'q-DIV_MASS', value_jsonb: { omitted_sensitive: true, source: 'user' } },
  { id: 'a-disp-mass', question_id: 'q-DISP_MASS', value_jsonb: { omitted_sensitive: 'true', source: 'user' } },
];
const allowAll = () => true;

test('W1d Copilot reproduction: unomit with one of two Mass raw questions in the catalogue is refused and never reveals the row', async () => {
  const partial = without('DISP_MASS');
  // Previous behaviour (lenient branch question list): only the mapped answer was
  // cleared, success was reported and the row was revealed with the other answer Omitted.
  const lenient = { massRawIds: ['q-DIV_MASS'], volumeRawIds: ['q-DIV_VOL', 'q-DISP_VOL'], massDerivedIds: [], volumeDerivedIds: [] };
  const legacy = rowOmitIo(omittedMassRow());
  const legacyResult = await m.persistB7WasteRowOmit({ catalogue: lenient, instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: allowAll }, legacy.io);
  assert.deepEqual(legacyResult, { kind: 'persisted' }, 'legacy: reported success');
  assert.equal(m.isB7OmittedFlag(legacy.rows[1].value_jsonb.omitted_sensitive), true, 'legacy: an Omitted answer remained');

  // W1d: the resolver rejects the partial catalogue; nothing is read or written.
  const fixed = rowOmitIo(omittedMassRow());
  const outcome = await m.runB7WasteOmitPersistence({
    persist: () => m.persistB7WasteRowOmit({ catalogue: m.resolveB7WasteCatalogue(partial, SPEC), instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: allowAll }, fixed.io),
    synchronize: async () => { throw new Error('must not synchronize'); },
    summarize: async () => { throw new Error('must not summarize'); },
  });
  assert.deepEqual(outcome, { kind: 'refused', reason: 'catalogue' });
  assert.deepEqual(fixed.log, { reads: 0, updates: [], inserts: [] });
  assert.deepEqual(fixed.rows, omittedMassRow(), 'persisted Omitted state untouched');
  // The client keeps the previous confirmed state: the row stays Omitted, its branch protected.
  const kept = row({ unit: 't', isOmitted: true, omittedBranches: { mass: true, volume: false } });
  assert.equal(present({ branch: 'mass', rows: [kept] }), 'omitted');
});

test('W1d: every refused / no-op persistence path writes nothing and is never a confirmed success', async () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  const cases: Array<[string, Parameters<typeof m.persistB7WasteRowOmit>[0], { failRead?: boolean }]> = [
    ['catalogue', { catalogue: null, instanceId: 'r1', unit: 't', nextOmitted: true, allowsOmit: allowAll }, {}],
    ['instance', { catalogue, instanceId: '', unit: 't', nextOmitted: true, allowsOmit: allowAll }, {}],
    ['instance', { catalogue, instanceId: null, unit: 't', nextOmitted: false, allowsOmit: allowAll }, {}],
    ['branch', { catalogue, instanceId: 'r1', unit: '', nextOmitted: false, allowsOmit: allowAll }, {}],
    ['branch', { catalogue, instanceId: 'r1', unit: 'pieces', nextOmitted: true, allowsOmit: allowAll }, {}],
    ['policy', { catalogue, instanceId: 'r1', unit: 'kg', nextOmitted: true, allowsOmit: (id) => id !== 'q-DISP_MASS' }, {}],
    ['read', { catalogue, instanceId: 'r1', unit: 't', nextOmitted: true, allowsOmit: allowAll }, { failRead: true }],
  ];
  for (const [reason, input, opts] of cases) {
    const run = rowOmitIo(omittedMassRow(), opts);
    const outcome = await m.runB7WasteOmitPersistence({
      persist: () => m.persistB7WasteRowOmit(input, run.io),
      synchronize: async () => { throw new Error('must not synchronize'); },
      summarize: async () => { throw new Error('must not summarize'); },
    });
    assert.deepEqual(outcome, { kind: 'refused', reason }, reason);
    assert.deepEqual([run.log.updates, run.log.inserts], [[], []], `${reason}: no write`);
  }
  // Unomit never consults the Omit policy.
  const unomit = rowOmitIo(omittedMassRow());
  assert.deepEqual(await m.persistB7WasteRowOmit({ catalogue, instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: () => false }, unomit.io), { kind: 'persisted' });
});

test('W1d: complete metadata -- Omit / unomit write the whole branch; a failing write is unconfirmed', async () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  // Unomit clears both answers (boolean and string flags); other keys are kept.
  const unomit = rowOmitIo(omittedMassRow());
  assert.deepEqual(await m.persistB7WasteRowOmit({ catalogue, instanceId: 'r1', unit: 'kg', nextOmitted: false, allowsOmit: allowAll }, unomit.io), { kind: 'persisted' });
  assert.deepEqual(unomit.rows.map((r) => r.value_jsonb), [{ source: 'user' }, { source: 'user' }]);
  // Omit updates the existing answer (removing na) and inserts the missing one of the branch.
  const omit = rowOmitIo([{ id: 'a-div-vol', question_id: 'q-DIV_VOL', value_jsonb: { na: true } }]);
  assert.deepEqual(await m.persistB7WasteRowOmit({ catalogue, instanceId: 'r2', unit: 'm3', nextOmitted: true, allowsOmit: allowAll }, omit.io), { kind: 'persisted' });
  assert.deepEqual(omit.log, { reads: 1, updates: ['a-div-vol'], inserts: ['q-DISP_VOL'] });
  assert.deepEqual(omit.rows.map((r) => r.value_jsonb), [{ omitted_sensitive: true }, { omitted_sensitive: true }]);
  // A failing second write: unconfirmed (possibly partial), never success or refusal.
  const partial = rowOmitIo(omittedMassRow(), { failWriteAt: 2 });
  const outcome = await m.runB7WasteOmitPersistence({
    persist: () => m.persistB7WasteRowOmit({ catalogue, instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: allowAll }, partial.io),
    synchronize: async () => true,
    summarize: async () => true,
  });
  assert.deepEqual(outcome, { kind: 'unconfirmed' });
  assert.deepEqual(partial.log.updates, ['a-div-mass']);
});

test('W1d client: the toggle refuses before any optimistic change; unomit reveals only after confirmation', () => {
  const toggle = between('const toggleB7RowOmitted = (requestedRow: B7WasteDraftRow, nextOmitted: boolean) => enqueueB7Waste(', '// --- P5A.2b Relevant Materials');
  const guard = toggle.indexOf('if (!catalogue) {');
  assert.ok(guard >= 0 && guard < toggle.indexOf('setB7WasteDraftRows('), 'refusal before any local change');
  assert.ok(guard < toggle.indexOf('saveB7WasteGeneratedTableNa(false)'), 'and before N/A removal');
  assert.ok(toggle.includes('if (nextOmitted) {\n          setB7WasteDraftRows((prev) =>'), 'only Omit is optimistic');
  assert.ok(toggle.includes("if (outcome.kind === 'refused') {"));
  assert.ok(toggle.includes('patchB7WasteRowFor(targetReportId, row.rowId, { isOmitted: previousOmitted });'));
  assert.ok(toggle.includes('isOmitted: nextOmitted,'), 'the confirmed state is applied only after persistence');
  assert.doesNotMatch(toggle, /isOmitted: !nextOmitted/);
  // The only raw Omit writer goes through the guarded production helper.
  assert.equal(CLIENT.split('persistB7WasteRowOmit(').length - 1, 1);
  assert.equal(CLIENT.split('persistB7RowOmitted(').length - 1, 1);
});

// ---------------------------------------------------------------- W1d: guarded N/A removal

test('W1d: blocked N/A removal calls no RPC (no indirect recompute) and applies nothing; normal toggles unchanged', async () => {
  const run = async (catalogue: ReturnType<typeof m.resolveB7WasteCatalogue>, nextNa: boolean) => {
    const log = { rpc: 0, serverRecompute: 0, applied: [] as boolean[], reconcile: 0, refresh: 0, progress: 0 };
    // Mirrors saveB7WasteGeneratedTableNa: the guard precedes the RPC, which recomputes on removal.
    const persist = async (na: boolean) => {
      if (!m.b7WasteTableNaPersistAllowed(na, catalogue)) return false;
      log.rpc += 1;
      if (!na) log.serverRecompute += 1;
      return true;
    };
    const result = await waste.runB7TableNaToggle(nextNa, {
      persist,
      applyConfirmed: (na) => { log.applied.push(na); },
      reconcileDerivedState: async () => { log.reconcile += 1; return true; },
      refreshDerived: async () => { log.refresh += 1; return true; },
      refreshProgress: async () => { log.progress += 1; return true; },
    });
    return { result, log };
  };
  const incomplete = m.resolveB7WasteCatalogue(without('DIV_MASS'), SPEC);
  const blocked = await run(incomplete, false);
  assert.deepEqual(blocked.result, { kind: 'failed' });
  assert.deepEqual(blocked.log, { rpc: 0, serverRecompute: 0, applied: [], reconcile: 0, refresh: 0, progress: 0 }, 'confirmed N/A stands; nothing applied');
  // Activation never recomputes: still permitted.
  const activation = await run(incomplete, true);
  assert.deepEqual(activation.result, { kind: 'saved', syncFailed: false });
  assert.equal(activation.log.rpc, 1);
  // Complete metadata: removal persists with exactly one (server) recompute and re-applies the derived state.
  const removal = await run(m.resolveB7WasteCatalogue(FULL, SPEC), false);
  assert.deepEqual(removal.result, { kind: 'saved', syncFailed: false });
  assert.deepEqual(removal.log, { rpc: 1, serverRecompute: 1, applied: [false], reconcile: 1, refresh: 1, progress: 1 });
});

test('W1d client: both N/A removal call sites pass the guarded saveB7WasteGeneratedTableNa', () => {
  const save = between('const saveB7WasteGeneratedTableNa = useCallback(', 'const refreshB7DerivedTotalsAnswers = useCallback(');
  const guard = save.indexOf('if (!b7WasteTableNaPersistAllowed(nextNa, resolveB7WasteCatalogueOf(');
  assert.ok(guard >= 0 && guard < save.indexOf("supabase.rpc('save_b7_waste_generated_table_na'"), 'guard before the RPC');
  assert.equal(CLIENT.split("rpc('save_b7_waste_generated_table_na'").length - 1, 1, 'one RPC call site');
  assert.equal(CLIENT.split('saveB7WasteGeneratedTableNa(false)').length - 1, 1, 'Omit-with-N/A path');
  assert.ok(CLIENT.includes('persist: saveB7WasteGeneratedTableNa,'), 'table N/A toggle');
  const toggle = between('const toggleB7TableNa = (nextNa: boolean) => enqueueB7Waste(', 'const b7HasOmittedRow');
  assert.ok(toggle.includes("else setB7WasteFeedbackFor(targetReportId, 'table', 'row', B7_WASTE_TABLE_NA_FAILED_MESSAGE);"));
  assert.ok(CLIENT.includes("{renderNumericFeedback(b7WasteDraftId('table', 'row'))}"));
});

// ---------------------------------------------------------------- W1d: report-keyed synchronization failures

test('W1d: A and B fail and recover independently; ordinary success never clears uncertain-Omit recovery', () => {
  type Markers = import('./b7WasteConfidentiality').B7WasteReportMarkers;
  let syncErrors: Markers = {};
  let recovery: Markers = {};
  // A fails, then B fails: both kept (previously one slot -> A lost).
  syncErrors = m.b7WasteMarkersWith(syncErrors, 'report-a', true);
  syncErrors = m.b7WasteMarkersWith(syncErrors, 'report-b', true);
  assert.deepEqual(Object.keys(syncErrors).sort(), ['report-a', 'report-b']);
  let slot: string | null = 'report-a';
  slot = 'report-b';
  assert.notEqual(slot, 'report-a', 'legacy: A lost its synchronization failure');
  // B synchronizes successfully: only B is cleared.
  syncErrors = m.b7WasteMarkersWith(syncErrors, 'report-b', false);
  assert.equal(m.b7WasteMarkerFor(syncErrors, 'report-a'), true);
  assert.equal(m.b7WasteMarkerFor(syncErrors, 'report-b'), false);
  // A has an unconfirmed Omit (recovery) and a later ordinary success: recovery stays.
  recovery = m.b7WasteMarkersWith(recovery, 'report-a', true);
  syncErrors = m.b7WasteMarkersWith(syncErrors, 'report-a', false);
  assert.equal(m.b7WasteMarkerFor(syncErrors, 'report-a'), false);
  assert.equal(m.b7WasteMarkerFor(recovery, 'report-a'), true, 'uncertain Omit still needs Retry');
  assert.equal(present({ branch: 'mass', rows: [row({})], unsynchronized: m.b7WasteMarkerFor(syncErrors, 'report-a') || m.b7WasteMarkerFor(recovery, 'report-a') }), 'concealed');
  // Retry A: raw confirmed and summary synchronized -> both cleared, for A only.
  const ok = m.b7WasteMarkersAfterRetry({ rawConfirmed: true, synced: true, summarized: true });
  recovery = m.b7WasteMarkersWith(recovery, 'report-a', ok.recovery);
  syncErrors = m.b7WasteMarkersWith(syncErrors, 'report-a', ok.syncError);
  assert.deepEqual([recovery, syncErrors], [{}, {}]);
});

test('W1d client: every reader and writer of the Waste synchronization failure uses the report key', () => {
  assert.doesNotMatch(CLIENT, /b7WasteSyncErrorFor\b|setB7WasteSyncErrorFor\b/, 'no single-slot state remains');
  assert.ok(CLIENT.includes('const [b7WasteSyncErrorByReport, setB7WasteSyncErrorByReport] = useState<B7WasteReportMarkers>({});'));
  const note = between('const noteB7WasteSyncFor = (targetReportId: string, syncFailed: boolean) => {', 'const noteB7WasteRecoveryFor');
  assert.ok(note.includes('setB7WasteSyncErrorByReport((prev) => b7WasteMarkersWith(prev, targetReportId, syncFailed));'));
  assert.doesNotMatch(note, /isB7WasteReportActive|Recovery/, 'own report only; recovery untouched');
  const effect = between('// W1: derived-Omitted reconciliation of the loaded Waste table.', '// P5A.2b: Materials rows from the persisted answers');
  assert.ok(effect.includes('b7WasteMarkerFor(b7WasteSyncErrorByReport, reportId)'));
  assert.ok(effect.includes('setB7WasteSyncErrorByReport((prev) => b7WasteMarkersWith(prev, targetReportId, true));'));
  assert.ok(CLIENT.includes('const b7WasteSyncErrorActive = b7WasteMarkerFor(b7WasteSyncErrorByReport, reportId);'));
  assert.ok(CLIENT.includes('const b7WasteUnsynchronized = !!reportId && (b7WasteSyncErrorActive || b7WasteRecoveryActive);'), 'totals');
  assert.ok(CLIENT.includes('      && !b7WasteSyncErrorActive\n'), 'CTA.3 icons');
  assert.ok(CLIENT.includes('{reportId && (b7WasteRecoveryActive || b7WasteSyncErrorActive) ? ('), 'banner');
});

// ---------------------------------------------------------------- W1e: production read boundary

const ANSWER_ID_1 = '7d4f3b1a-0000-4000-8000-000000000001';
const ANSWER_ID_2 = '7d4f3b1a-0000-4000-8000-000000000002';

/** A Supabase-like client: the select resolves to \`selectResult\`; writes are recorded. */
const fakeAnswerClient = (selectResult: { data: unknown; error: unknown }) => {
  const log = { selects: [] as Array<{ filters: string[]; questionIds: string[] }>, updates: [] as string[], inserts: [] as string[] };
  const client: import('./b7WasteConfidentiality').B7WasteRowOmitClient = {
    from: () => ({
      select: () => ({
        eq: (c1: string, v1: string) => ({
          eq: (c2: string, v2: string) => ({
            in: async (_c3: string, questionIds: string[]) => {
              log.selects.push({ filters: [`${c1}=${v1}`, `${c2}=${v2}`], questionIds });
              return selectResult;
            },
          }),
        }),
      }),
      update: () => ({ eq: async (_c: string, id: string) => { log.updates.push(id); return { data: null, error: null }; } }),
      insert: async (values: Record<string, unknown>) => { log.inserts.push(String(values.question_id)); return { data: null, error: null }; },
    }),
  };
  return { client, log };
};

test('W1e Copilot reproduction: a raw read of { data: null, error: null } can never confirm an unomit', async () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  const { client, log } = fakeAnswerClient({ data: null, error: null });
  const outcome = await m.runB7WasteOmitPersistence({
    persist: () => m.persistB7WasteRowOmit(
      { catalogue, instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: allowAll },
      m.createB7WasteRowOmitIo(client, { reportId: 'report-a', instanceId: 'r1' }),
    ),
    synchronize: async () => { throw new Error('must not synchronize'); },
    summarize: async () => { throw new Error('must not summarize'); },
  });
  assert.deepEqual(outcome, { kind: 'refused', reason: 'read' }, 'never saved');
  assert.deepEqual([log.updates, log.inserts], [[], []], 'no database write');
  assert.deepEqual(log.selects, [{ filters: ['report_id=report-a', 'repeatable_instance_id=r1'], questionIds: ['q-DIV_MASS', 'q-DISP_MASS'] }]);
  // The client restores the previous confirmed state: the row stays Omitted and protected.
  assert.equal(present({ branch: 'mass', rows: [row({ unit: 't', isOmitted: true, omittedBranches: { mass: true, volume: false } })] }), 'omitted');
  // Other invalid shapes and errors are refusals too (Omit as well as unomit).
  for (const selectResult of [{ data: undefined, error: null }, { data: {}, error: null }, { data: 'rows', error: null }, { data: [], error: { message: 'x' } }]) {
    for (const nextOmitted of [false, true]) {
      const run = fakeAnswerClient(selectResult);
      const result = await m.persistB7WasteRowOmit(
        { catalogue, instanceId: 'r1', unit: 'kg', nextOmitted, allowsOmit: allowAll },
        m.createB7WasteRowOmitIo(run.client, { reportId: 'report-a', instanceId: 'r1' }),
      );
      assert.deepEqual(result, { kind: 'refused', reason: 'read' }, JSON.stringify(selectResult));
      assert.deepEqual([run.log.updates, run.log.inserts], [[], []]);
    }
  }
});

test('W1e: a valid empty array keeps its semantics; normal Omit / unomit through the adapter is unchanged', async () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  const persistVia = async (selectResult: { data: unknown; error: unknown }, nextOmitted: boolean, unit = 't') => {
    const run = fakeAnswerClient(selectResult);
    const result = await m.persistB7WasteRowOmit(
      { catalogue, instanceId: 'r1', unit, nextOmitted, allowsOmit: allowAll },
      m.createB7WasteRowOmitIo(run.client, { reportId: 'report-a', instanceId: 'r1' }),
    );
    return { result, log: run.log };
  };
  // Empty array: unomit has nothing to clear (no Omitted answer exists); Omit inserts the branch answers.
  const emptyUnomit = await persistVia({ data: [], error: null }, false);
  assert.deepEqual(emptyUnomit.result, { kind: 'persisted' });
  assert.deepEqual([emptyUnomit.log.updates, emptyUnomit.log.inserts], [[], []]);
  const emptyOmit = await persistVia({ data: [], error: null }, true, 'm3');
  assert.deepEqual(emptyOmit.result, { kind: 'persisted' });
  assert.deepEqual(emptyOmit.log.inserts, ['q-DIV_VOL', 'q-DISP_VOL']);
  // Existing answers: both are updated (unomit and Omit).
  const stored = { data: [
    { id: ANSWER_ID_1, question_id: 'q-DIV_MASS', value_jsonb: { omitted_sensitive: true, source: 'user', legacy_note: 'kept' } },
    { id: ANSWER_ID_2, question_id: 'q-DISP_MASS', value_jsonb: { omitted_sensitive: 'true' } },
  ], error: null };
  const unomit = await persistVia(stored, false);
  assert.deepEqual(unomit.result, { kind: 'persisted' });
  assert.deepEqual(unomit.log.updates, [ANSWER_ID_1, ANSWER_ID_2]);
  const omit = await persistVia(stored, true);
  assert.deepEqual(omit.result, { kind: 'persisted' });
  assert.deepEqual([omit.log.updates, omit.log.inserts], [[ANSWER_ID_1, ANSWER_ID_2], []]);
});

test('W1e client: the row Omit uses the shared validating adapter (no local read normalization)', () => {
  const persist = between('const persistB7RowOmitted = (targetReportId', '// P5A.1: on the Waste chain; acts on the row as it is when it runs.');
  assert.ok(persist.includes('createB7WasteRowOmitIo(supabase as unknown as B7WasteRowOmitClient, { reportId: targetReportId, instanceId })'));
  assert.doesNotMatch(persist, /data \?\? \[\]/);
  assert.doesNotMatch(persist, /\.select\(/, 'no second read adapter');
});

// ---------------------------------------------------------------- W1f: whole-result validation at the read boundary

const refusedVia = async (data: unknown, nextOmitted: boolean, unit = 't') => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  const run = fakeAnswerClient({ data, error: null });
  const outcome = await m.runB7WasteOmitPersistence({
    persist: () => m.persistB7WasteRowOmit(
      { catalogue, instanceId: 'r1', unit, nextOmitted, allowsOmit: allowAll },
      m.createB7WasteRowOmitIo(run.client, { reportId: 'report-a', instanceId: 'r1' }),
    ),
    synchronize: async () => { throw new Error('must not synchronize'); },
    summarize: async () => { throw new Error('must not summarize'); },
  });
  return { outcome, writes: [...run.log.updates, ...run.log.inserts] };
};
const valid1 = { id: ANSWER_ID_1, question_id: 'q-DIV_MASS', value_jsonb: { omitted_sensitive: true } };

test('W1f Copilot reproductions: an Omitted answer without an id (unomit) and [null] (Omit) are refused with zero writes', async () => {
  const missingId = await refusedVia([{ question_id: 'q-DIV_MASS', value_jsonb: { omitted_sensitive: true } }], false);
  assert.deepEqual(missingId, { outcome: { kind: 'refused', reason: 'read' }, writes: [] }, 'unomit never saved without writing');
  const nullRecord = await refusedVia([null], true);
  assert.deepEqual(nullRecord, { outcome: { kind: 'refused', reason: 'read' }, writes: [] }, 'Omit never inserts on [null]');
});

test('W1f: any invalid record rejects the whole read before any write (Omit and unomit)', async () => {
  const invalidRecords: Array<[string, unknown]> = [
    ['null record', null],
    ['array record', []],
    ['string record', 'row'],
    ['missing id', { question_id: 'q-DISP_MASS', value_jsonb: {} }],
    ['empty id', { id: '  ', question_id: 'q-DISP_MASS', value_jsonb: {} }],
    ['non-uuid id', { id: 'a-disp-mass', question_id: 'q-DISP_MASS', value_jsonb: {} }],
    ['numeric id', { id: 42, question_id: 'q-DISP_MASS', value_jsonb: {} }],
    ['missing question id', { id: ANSWER_ID_2, value_jsonb: {} }],
    ['foreign question id', { id: ANSWER_ID_2, question_id: 'q-DIV_VOL', value_jsonb: {} }],
    ['unknown question id', { id: ANSWER_ID_2, question_id: 'q-unknown', value_jsonb: {} }],
    ['null metadata', { id: ANSWER_ID_2, question_id: 'q-DISP_MASS', value_jsonb: null }],
    ['missing metadata', { id: ANSWER_ID_2, question_id: 'q-DISP_MASS' }],
    ['array metadata', { id: ANSWER_ID_2, question_id: 'q-DISP_MASS', value_jsonb: [] }],
    ['malformed omitted flag', { id: ANSWER_ID_2, question_id: 'q-DISP_MASS', value_jsonb: { omitted_sensitive: 1 } }],
    ['malformed na flag', { id: ANSWER_ID_2, question_id: 'q-DISP_MASS', value_jsonb: { na: 'yes' } }],
  ];
  for (const [label, invalid] of invalidRecords) {
    for (const nextOmitted of [false, true]) {
      // A valid record followed by an invalid one: nothing of the read is used.
      const result = await refusedVia([valid1, invalid], nextOmitted);
      assert.deepEqual(result, { outcome: { kind: 'refused', reason: 'read' }, writes: [] }, `${label} (${nextOmitted ? 'Omit' : 'unomit'})`);
    }
  }
});

test('W1f: ambiguous answer or question identities reject the whole read', async () => {
  const duplicates: Array<[string, unknown[]]> = [
    ['duplicate answer id', [valid1, { ...valid1, question_id: 'q-DISP_MASS' }]],
    ['duplicate question id', [valid1, { id: ANSWER_ID_2, question_id: 'q-DIV_MASS', value_jsonb: {} }]],
    ['identical records', [valid1, valid1]],
  ];
  for (const [label, data] of duplicates) {
    for (const nextOmitted of [false, true]) {
      assert.deepEqual(await refusedVia(data, nextOmitted), { outcome: { kind: 'refused', reason: 'read' }, writes: [] }, label);
    }
  }
});

test('W1f: valid legacy and unknown metadata are accepted unchanged; the empty array keeps its semantics', async () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  const legacy = [
    { id: ANSWER_ID_1, question_id: 'q-DIV_MASS', value_jsonb: { omitted_sensitive: 'true', na: 'false', source: 'company_profile', custom: { nested: [1] } } },
    { id: ANSWER_ID_2.toUpperCase(), question_id: 'q-DISP_MASS', value_jsonb: {} },
  ];
  const io = m.createB7WasteRowOmitIo(fakeAnswerClient({ data: legacy, error: null }).client, { reportId: 'report-a', instanceId: 'r1' });
  assert.deepEqual(await io.readExisting(['q-DIV_MASS', 'q-DISP_MASS']), legacy, 'records returned as stored (no normalization)');
  // Unomit of a string-flagged answer clears it and keeps every other key.
  const run = fakeAnswerClient({ data: legacy, error: null });
  const updates: Array<Record<string, unknown>> = [];
  const result = await m.persistB7WasteRowOmit(
    { catalogue, instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: allowAll },
    { ...m.createB7WasteRowOmitIo(run.client, { reportId: 'report-a', instanceId: 'r1' }), update: async (_id, json) => { updates.push(json); } },
  );
  assert.deepEqual(result, { kind: 'persisted' });
  assert.deepEqual(updates, [{ na: 'false', source: 'company_profile', custom: { nested: [1] } }, {}]);
  // Empty array: unchanged semantics (unomit confirmed without writes; Omit inserts the branch).
  assert.deepEqual(await refusedVia([], false), { outcome: { kind: 'saved', syncFailed: true, summaryFailed: true }, writes: [] });
  const omitEmpty = await refusedVia([], true, 'm3');
  assert.equal(omitEmpty.outcome.kind, 'saved');
  assert.deepEqual(omitEmpty.writes, ['q-DIV_VOL', 'q-DISP_VOL']);
});
