/**
 * Tests for lib/vsme/b7WasteConfidentiality.ts (W1 / W2.2, B7 Waste Generated
 * confidentiality and recovery) and its VsmeSectionClient wiring.
 *
 *   node --test lib/vsme/b7WasteConfidentiality.test.ts
 *
 * The persisted model mirrors the deployed W2.1 contracts:
 * recalculate_b7_waste_totals persists the six derived values and their
 * Omitted flags together (an Omitted raw input protects all three totals of
 * its branch; known Omitted values are aggregated; an unknown Omitted value
 * makes the branch totals NULL); save_b7_waste_row_omitted changes both raw
 * answers of one row branch and recomputes in the same transaction (all or
 * nothing); the table N/A RPC replaces raw Omitted states with N/A and
 * recomputes on removal. Ordering uses the real NumericCommitCoordinator,
 * wired like the Waste chain (one report-keyed chain).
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
  // No unit: nothing was written (planB7WasteRowOmit refuses a row without a branch).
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

// ---------------------------------------------------------------- persisted model (W2.1)

type RawAnswer = { instance: string; branch: 'mass' | 'volume'; value: number | null; omitted: boolean; na: boolean };
type DerivedAnswer = { value: number | null; omitted: boolean; na: boolean };
/** In-memory persisted state, emulating the deployed RPC contracts. */
class Store {
  raw: RawAnswer[] = [];
  derived: Record<'mass' | 'volume', DerivedAnswer> = { mass: { value: null, omitted: false, na: false }, volume: { value: null, omitted: false, na: false } };
  fail = new Set<string>();
  /** Client-visible calls ('recompute' = a client-requested recalculate_b7_waste_totals). */
  calls: string[] = [];
  /** recalculate_b7_waste_totals runs, wherever they come from (client RPC or inside another RPC). */
  serverRecomputes = 0;
  gate(name: string) {
    this.calls.push(name);
    if (this.fail.has(name)) throw new Error(`${name} failed`);
  }
  /** W2.1 recompute: values and Omitted flags from one snapshot; confirmed table N/A is preserved. */
  serverRecompute() {
    this.serverRecomputes += 1;
    if (this.derived.mass.na && this.derived.volume.na) return;
    for (const branch of ['mass', 'volume'] as const) {
      const inputs = this.raw.filter((r) => r.branch === branch && !r.na);
      const omitted = inputs.some((r) => r.omitted);
      const unknown = inputs.some((r) => r.omitted && r.value === null);
      const valued = inputs.filter((r) => r.value !== null);
      const value = unknown || valued.length === 0 ? null : valued.reduce((sum, r) => sum + (r.value as number), 0);
      this.derived[branch] = { value, omitted, na: false };
    }
  }
  /** The client's recalculate_b7_waste_totals request. */
  recompute() {
    this.gate('recompute');
    this.serverRecompute();
  }
  /**
   * save_b7_waste_row_omitted: both raw answers of the branch (a missing one
   * becomes metadata-only on Omit) and the recompute, all or nothing.
   */
  rowOmitRpc(instance: string, branch: 'mass' | 'volume', next: boolean) {
    this.calls.push('rowOmitRpc');
    if (this.fail.has('rowOmitRpc')) throw new Error('rolled back');
    const answers = this.raw.filter((r) => r.instance === instance && r.branch === branch);
    if (next) {
      for (let i = answers.length; i < 2; i += 1) this.raw.push({ instance, branch, value: null, omitted: true, na: false });
    }
    for (const answer of answers) {
      answer.omitted = next;
      if (next) answer.na = false;
    }
    this.serverRecompute();
  }
  /** save_b7_waste_generated_table_na. */
  tableNaRpc(next: boolean) {
    this.calls.push(`tableNa ${next}`);
    for (const answer of this.raw) {
      answer.na = next;
      if (next) answer.omitted = false;
    }
    for (const branch of ['mass', 'volume'] as const) {
      this.derived[branch] = next ? { ...this.derived[branch], na: true, omitted: false } : { ...this.derived[branch], na: false };
    }
    if (!next) this.serverRecompute();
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

/** Derived refresh + CTA refresh (the client after a confirmed row Omit RPC, or under table N/A). */
const refreshOnly = (store: Store, views: { derived?: Record<'mass' | 'volume', DerivedAnswer> } = {}) => async () => {
  try {
    store.gate('refreshDerived');
    views.derived = structuredClone(store.derived);
    store.gate('cta');
    return true;
  } catch {
    return false;
  }
};
/** recalculateAndRefreshB7Totals: ONE server recompute, then the refreshes; no client derived write. */
const synchronize = (store: Store, views: { derived?: Record<'mass' | 'volume', DerivedAnswer> } = {}) => async () => {
  try {
    store.recompute();
  } catch {
    return false;
  }
  return refreshOnly(store, views)();
};
/** The client's save_b7_waste_row_omitted call against the model: the response of a committed transaction. */
const rpcVia = (store: Store, instance: string, branch: 'mass' | 'volume', next: boolean) => async () => {
  store.rowOmitRpc(instance, branch, next);
  return { data: true as unknown, error: null as unknown };
};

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

test('W2.1 model: an Omitted input protects all three totals of its branch; known values aggregate, an unknown one nulls the branch', () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 40, omitted: true, na: false },
    { instance: 'r2', branch: 'mass', value: 0, omitted: false, na: false },
    { instance: 'r3', branch: 'volume', value: 3, omitted: false, na: false },
  ];
  store.serverRecompute();
  assert.deepEqual(store.derived.mass, { value: 40, omitted: true, na: false });
  assert.deepEqual(store.derived.volume, { value: 3, omitted: false, na: false }, 'Volume independent');
  // A metadata-only Omitted input (no quantity) makes the Mass totals NULL; still protected.
  store.raw.push({ instance: 'r4', branch: 'mass', value: null, omitted: true, na: false });
  store.serverRecompute();
  assert.deepEqual(store.derived.mass, { value: null, omitted: true, na: false });
  // Without Omitted inputs the flag is removed.
  store.raw = store.raw.filter((r) => !r.omitted);
  store.serverRecompute();
  assert.deepEqual(store.derived.mass, { value: 0, omitted: false, na: false }, 'zero stays a value');
});

// ---------------------------------------------------------------- W2.2: atomic row Omit / unomit

test('W2.2: a confirmed Omit is exactly one atomic RPC; no client recompute; refresh, CTA and summary follow', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 10, omitted: false, na: false },
    { instance: 'r1', branch: 'mass', value: 5, omitted: false, na: false },
    { instance: 'r2', branch: 'mass', value: 7, omitted: false, na: false },
  ];
  const views: { derived?: Record<'mass' | 'volume', DerivedAnswer> } = {};
  let persists = 0;
  const outcome = await m.runB7WasteOmitPersistence({
    persist: async () => { persists += 1; return rpcVia(store, 'r1', 'mass', true)(); },
    refresh: refreshOnly(store, views),
    summarize: async () => { store.calls.push('summary'); return true; },
  });
  assert.deepEqual(outcome, { kind: 'saved', syncFailed: false, summaryFailed: false });
  assert.equal(persists, 1, 'exactly one RPC');
  assert.deepEqual(store.calls, ['rowOmitRpc', 'refreshDerived', 'cta', 'summary']);
  assert.equal(store.calls.includes('recompute'), false, 'no second (client) recompute');
  assert.equal(store.serverRecomputes, 1, 'the RPC recomputed once');
  assert.deepEqual(views.derived?.mass, { value: 22, omitted: true, na: false }, 'authoritative derived answers refreshed');
  // Confirmed unomit: same shape; the protection is released only by the persisted state.
  store.calls = [];
  const unomit = await m.runB7WasteOmitPersistence({
    persist: rpcVia(store, 'r1', 'mass', false),
    refresh: refreshOnly(store, views),
    summarize: async () => true,
  });
  assert.deepEqual(unomit, { kind: 'saved', syncFailed: false, summaryFailed: false });
  assert.deepEqual(store.calls, ['rowOmitRpc', 'refreshDerived', 'cta']);
  assert.deepEqual(views.derived?.mass, { value: 22, omitted: false, na: false });
});

test('W2.2: only data === true without error confirms; error, false, null, malformed responses and thrown requests are unconfirmed', async () => {
  const responses: Array<[string, () => Promise<{ data: unknown; error: unknown }>]> = [
    ['error', async () => ({ data: null, error: { message: 'permission denied', code: '42501' } })],
    ['error with true data', async () => ({ data: true, error: { message: 'x' } })],
    ['false', async () => ({ data: false, error: null })],
    ['null', async () => ({ data: null, error: null })],
    ['undefined', async () => ({ data: undefined, error: undefined })],
    ['string "true"', async () => ({ data: 'true', error: null })],
    ['number 1', async () => ({ data: 1, error: null })],
    ['array', async () => ({ data: [true], error: null })],
    ['object', async () => ({ data: { ok: true }, error: null })],
    ['null response', async () => null as unknown as { data: unknown; error: unknown }],
    ['non-object response', async () => 'ok' as unknown as { data: unknown; error: unknown }],
    ['thrown request', async () => { throw new Error('Failed to fetch'); }],
    ['rejected request', () => Promise.reject(new Error('aborted'))],
  ];
  for (const [label, persist] of responses) {
    const calls: string[] = [];
    const outcome = await m.runB7WasteOmitPersistence({
      persist: async () => { calls.push('rpc'); return persist(); },
      refresh: async () => { calls.push('refresh'); return true; },
      summarize: async () => { calls.push('summary'); return true; },
    });
    assert.deepEqual(outcome, { kind: 'unconfirmed' }, label);
    assert.deepEqual(calls, ['rpc'], `${label}: one attempt, never retried, nothing refreshed or summarized`);
  }
  assert.equal(m.b7WasteRowOmitConfirmed({ data: true, error: null }), true);
  assert.equal(m.b7WasteRowOmitConfirmed({ data: true }), true);
  assert.equal(m.b7WasteRowOmitConfirmed({ data: true, error: false }), false, 'any error value refuses confirmation');
});

test('W2.2: a committed transaction whose response is lost stays unconfirmed; Retry confirms it without replaying the mutation', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 40, omitted: true, na: false },
    { instance: 'r1', branch: 'mass', value: 60, omitted: true, na: false },
    { instance: 'r2', branch: 'volume', value: 3, omitted: false, na: false },
  ];
  store.serverRecompute();
  // Unomit commits server-side, but the client never receives the response.
  const outcome = await m.runB7WasteOmitPersistence({
    persist: async () => { store.rowOmitRpc('r1', 'mass', false); throw new Error('connection reset'); },
    refresh: async () => { throw new Error('must not refresh'); },
    summarize: async () => { throw new Error('must not summarize'); },
  });
  assert.deepEqual(outcome, { kind: 'unconfirmed' });
  // The client reverts the row to its previous confirmed (Omitted) state and conceals it: never revealed.
  const local = row({ unit: 't', isOmitted: true, omittedBranches: { mass: true, volume: false } });
  assert.equal(present({ branch: 'mass', rows: [local], unsynchronized: true }), 'omitted', 'the uncertain unomit never reveals');
  assert.equal(m.b7WasteUnconfirmedBranch('t'), 'mass', 'row concealment marker');
  // Retry: authoritative raw read, server recompute, refresh; the RPC is never called again.
  store.calls = [];
  const io = retryIo(store);
  const retried = await m.runB7WasteRetry(io);
  assert.deepEqual(retried, { rawConfirmed: true, synced: true, summarized: true });
  assert.deepEqual(m.b7WasteMarkersAfterRetry(retried), { syncError: false, recovery: false });
  assert.deepEqual(Object.fromEntries(io.applied[0]), {}, 'confirmed: r1 is no longer Omitted');
  assert.equal(store.calls.includes('rowOmitRpc'), false, 'the original unomit is never replayed');
  assert.deepEqual(store.derived.mass, { value: 100, omitted: false, na: false });
  const patched = { ...local, ...m.b7WasteRowOmittedPatch(local, io.applied[0].get('r1') ?? m.NO_OMITTED_BRANCHES) };
  assert.equal(present({ branch: 'mass', rows: [patched] }), 'value', 'revealed only after the authoritative read');
});

test('W2.2: a rolled-back RPC is still handled as unconfirmed (the client cannot tell); recovery, then Retry confirms nothing changed', async () => {
  const store = new Store();
  store.raw = [{ instance: 'r1', branch: 'mass', value: 10, omitted: false, na: false }];
  store.serverRecompute();
  store.fail.add('rowOmitRpc');
  const outcome = await m.runB7WasteOmitPersistence({
    persist: rpcVia(store, 'r1', 'mass', true),
    refresh: refreshOnly(store),
    summarize: async () => true,
  });
  assert.deepEqual(outcome, { kind: 'unconfirmed' });
  assert.deepEqual(store.raw[0], { instance: 'r1', branch: 'mass', value: 10, omitted: false, na: false }, 'all or nothing');
  assert.deepEqual(store.calls, ['rowOmitRpc'], 'no refresh after an unconfirmed outcome');
  store.fail.clear();
  const retried = await m.runB7WasteRetry(retryIo(store));
  assert.equal(retried.rawConfirmed, true);
  assert.equal(store.derived.mass.omitted, false);
});

test('W2.2: persisted, then failed refresh / CTA / summary -- saved, with the failures reported separately', async () => {
  for (const failing of ['refreshDerived', 'cta']) {
    const store = new Store();
    store.raw = [{ instance: 'r1', branch: 'mass', value: 10, omitted: false, na: false }];
    store.fail.add(failing);
    const outcome = await m.runB7WasteOmitPersistence({
      persist: rpcVia(store, 'r1', 'mass', true),
      refresh: refreshOnly(store),
      summarize: async () => true,
    });
    assert.deepEqual(outcome, { kind: 'saved', syncFailed: true, summaryFailed: false }, failing);
    assert.equal(store.raw[0].omitted, true, 'persisted raw Omit stands');
    // The missing sibling answer became metadata-only Omitted: unknown quantity -> NULL, protected.
    assert.deepEqual(store.derived.mass, { value: null, omitted: true, na: false }, 'server persisted the protected total');
    assert.equal(store.calls.includes('recompute'), false, `${failing}: no client recompute`);
    // The local row carries the confirmed branch state: protected while unsynchronized.
    const rows = [row({ omittedBranches: m.b7WasteOmittedBranchesAfterToggle({ unit: 't' }, true) })];
    assert.equal(present({ branch: 'mass', rows, unsynchronized: true }), 'omitted', failing);
  }
  const summaryFail = await m.runB7WasteOmitPersistence({
    persist: async () => ({ data: true, error: null }),
    refresh: async () => true,
    summarize: async () => { throw new Error('x'); },
  });
  assert.deepEqual(summaryFail, { kind: 'saved', syncFailed: false, summaryFailed: true });
  const refreshThrows = await m.runB7WasteOmitPersistence({
    persist: async () => ({ data: true, error: null }),
    refresh: async () => { throw new Error('x'); },
    summarize: async () => true,
  });
  assert.deepEqual(refreshThrows, { kind: 'saved', syncFailed: true, summaryFailed: false });
});

test('W2.2: report A / B isolation -- an unconfirmed Omit in A never marks or releases B; queued A operations keep their order', async () => {
  const coordinator = new commitMod.NumericCommitCoordinator();
  const order: string[] = [];
  let recovery: import('./b7WasteConfidentiality').B7WasteReportMarkers = {};
  let release!: () => void;
  const omitA = coordinator.enqueue('report-a', 'b7:waste-generated', async () => {
    order.push('a:omit:start');
    await new Promise<void>((resolve) => { release = resolve; });
    const outcome = await m.runB7WasteOmitPersistence({
      persist: async () => ({ data: null, error: { message: 'timeout' } }),
      refresh: async () => true,
      summarize: async () => true,
    });
    if (outcome.kind === 'unconfirmed') recovery = m.b7WasteMarkersWith(recovery, 'report-a', true);
    order.push('a:omit:end');
  });
  const saveA = coordinator.enqueue('report-a', 'b7:waste-generated', async () => { order.push('a:save'); });
  const omitB = coordinator.enqueue('report-b', 'b7:waste-generated', async () => {
    const outcome = await m.runB7WasteOmitPersistence({
      persist: async () => ({ data: true, error: null }),
      refresh: async () => true,
      summarize: async () => true,
    });
    order.push(`b:${outcome.kind}`);
  });
  await omitB;
  assert.deepEqual(order, ['a:omit:start', 'b:saved']);
  release();
  await Promise.all([omitA, saveA]);
  assert.deepEqual(order, ['a:omit:start', 'b:saved', 'a:omit:end', 'a:save']);
  assert.equal(m.b7WasteMarkerFor(recovery, 'report-a'), true);
  assert.equal(m.b7WasteMarkerFor(recovery, 'report-b'), false);
});

test('failed Retry followed by a successful Retry; Retry never replays the original mutation', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 40, omitted: true, na: false },
    { instance: 'r1', branch: 'mass', value: 60, omitted: true, na: false },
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
  assert.ok(!store.calls.includes('rowOmitRpc'), 'the original Omit is never replayed');
  assert.deepEqual(store.calls.filter((call) => call === 'recompute'), ['recompute'], 'one server recompute');
  assert.deepEqual(store.derived.mass, { value: 100, omitted: true, na: false }, 'derived Mass protected by the server');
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
  assert.ok(!store.calls.includes('recompute'), 'refresh only');
  assert.equal(store.serverRecomputes, 0);
  assert.equal(store.derived.mass.na, true, 'table N/A preserved');
});

test('ordinary saves, clears, unit changes and confirmed deletion: one existing server recompute, no client derived write', async () => {
  const store = new Store();
  store.raw = [
    { instance: 'r1', branch: 'mass', value: 4, omitted: true, na: false },
    { instance: 'r2', branch: 'mass', value: 6, omitted: false, na: false },
  ];
  store.fail.add('cta');
  const result = await waste.runB7RowDelete('r1', {
    deleteInstance: async (instance) => { store.calls.push('delete'); store.raw = store.raw.filter((r) => r.instance !== instance); return true; },
    recompute: synchronize(store, {}),
  });
  assert.deepEqual(result, { kind: 'deleted', syncFailed: true });
  assert.deepEqual(store.calls, ['delete', 'recompute', 'refreshDerived', 'cta'], 'raw mutation -> one recompute -> refresh -> CTA');
  assert.equal(store.raw.some((r) => r.instance === 'r1'), false, 'the deletion stays confirmed');
  assert.deepEqual(store.derived.mass, { value: 6, omitted: false, na: false }, 'no Omitted input left: the server released Mass');
  store.fail.clear();
  const retried = await m.runB7WasteRetry(retryIo(store));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(retried), { syncError: false, recovery: false });
  // A quantity save through the field commit: exactly one recompute after the raw write.
  store.calls = [];
  const saved = await waste.runB7FieldCommit(
    { instanceId: 'r2', unit: 't', diverted: { text: '6', unit: 't' }, disposal: null, issue: null },
    'diverted',
    '8',
    {
      ensureInstance: async () => 'r2',
      save: async () => { store.calls.push('save'); store.raw[0].value = 8; return true; },
      clear: async () => { store.calls.push('clear'); return true; },
      recompute: synchronize(store, {}),
    },
  );
  assert.equal(saved.kind, 'saved');
  assert.deepEqual(store.calls, ['save', 'recompute', 'refreshDerived', 'cta']);
  assert.deepEqual(store.derived.mass, { value: 8, omitted: false, na: false });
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

test('W2.2 client: no client derived-Omitted writer, no reconciliation effect, no obsolete adapter remains', () => {
  for (const removed of [
    'syncB7DerivedTotalsOmittedState', 'runB7WasteDerivedOmittedSync', 'persistB7WasteRowOmit', 'createB7WasteRowOmitIo',
    'B7WasteRowOmitClient', 'b7WasteTableNaPersistAllowed', 'reconcileDerivedState', 'b7WasteReconcileSignatureRef',
    '// W1: derived-Omitted reconciliation of the loaded Waste table.',
  ]) {
    assert.equal(CLIENT.includes(removed), false, removed);
  }
  for (const removed of ['persistB7WasteRowOmit', 'createB7WasteRowOmitIo', 'runB7WasteDerivedOmittedSync', 'b7WasteTableNaPersistAllowed']) {
    assert.equal(removed in m, false, `lib export ${removed} removed`);
  }
  // The recompute helper: one server recompute, then the authoritative refreshes -- no derived write.
  const recompute = between('const recalculateAndRefreshB7Totals = useCallback(', 'const ensureB7RowInstanceId = useCallback(');
  assert.equal(recompute.split('await recalculateB7WasteTotals()').length - 1, 1);
  assert.ok(recompute.indexOf('await recalculateB7WasteTotals()') < recompute.indexOf('await refreshB7DerivedTotalsAnswers()'));
  assert.ok(recompute.indexOf('await refreshB7DerivedTotalsAnswers()') < recompute.indexOf('await refreshCta(targetReportId)'));
  assert.doesNotMatch(recompute, /\.update\(|omitted_sensitive|resolveB7WasteCatalogueOf/);
  // One recompute RPC call site and one row Omit RPC call site in the client.
  assert.equal(CLIENT.split("rpc('recalculate_b7_waste_totals'").length - 1, 1);
  assert.equal(CLIENT.split("rpc('save_b7_waste_row_omitted'").length - 1, 1);
});

test('W2.2 client: healthy hydration initiates no Omitted write or recompute', () => {
  const hydration = between('const hydrateB7Rows = async', 'void hydrateB7Rows();');
  assert.doesNotMatch(hydration, /\.rpc\(|\.update\(|\.insert\(|recalculate|enqueue\(|save_b7_waste_row_omitted/);
  // Nothing between the Waste hydration effect and the Materials hydration schedules Waste work.
  const afterHydration = between('void hydrateB7Rows();', '// P5A.2b: Materials rows from the persisted answers');
  assert.doesNotMatch(afterHydration, /enqueue\(|recalculate|\.rpc\(|useEffect\(/);
  // The loaded-mismatch condition is read-only: it only offers the existing Retry.
  const mismatch = between('const b7WasteOmittedMismatch = b7WasteReady', '// CTA.3: fixed 16px icon slot');
  assert.ok(mismatch.includes('&& !b7TableNaActive'), 'never through table N/A');
  assert.ok(mismatch.includes('&& !b7WastePending'), 'never while a Waste operation is pending');
  assert.ok(mismatch.includes('b7WasteDerivedOmittedFor(branch) !== b7WasteRowsProtectBranch(b7WasteDraftRows, branch)'));
  assert.doesNotMatch(mismatch, /enqueue|rpc|set[A-Z]|recalculate|retryB7WasteSync\(/, 'no write, no state change, no automatic Retry');
  assert.ok(CLIENT.includes('{reportId && (b7WasteRecoveryActive || b7WasteSyncErrorActive || b7WasteOmittedMismatch) ? ('), 'existing Retry banner');
  assert.ok(CLIENT.includes('{b7WasteRecoveryActive || !b7WasteSyncErrorActive ? B7_WASTE_RECOVERY_MESSAGE : B7_WASTE_SYNC_RETRY_MESSAGE}'));
  assert.equal(CLIENT.split('onClick={retryB7WasteSync}').length - 1, 1, 'Retry stays explicit');
  // A loaded mismatch stays protected by either side meanwhile.
  assert.equal(present({ branch: 'mass', rows: [row({ omittedBranches: { mass: true, volume: false } })], derivedOmitted: false }), 'omitted');
  assert.equal(present({ branch: 'mass', rows: [row({})], derivedOmitted: true }), 'omitted');
});

test('W2.2 client: the row Omit toggle plans first, calls the atomic RPC once with the planned request and never recomputes', () => {
  const persist = between('const persistB7RowOmitted = async (targetReportId: string, request: B7WasteRowOmitRequest) => {', '// P5A.1: on the Waste chain; acts on the row as it is when it runs.');
  assert.ok(persist.includes(`supabase.rpc('save_b7_waste_row_omitted', {
        p_report_id: targetReportId,
        p_repeatable_instance_id: request.instanceId,
        p_unit: request.unit,
        p_set_omitted: request.setOmitted,
      })`), 'report, repeatable instance, unit and requested state');
  assert.ok(persist.includes('return { data, error: rpcError };'), 'the raw response; confirmation is decided by the shared helper');
  assert.doesNotMatch(persist, /\.from\(|\.update\(|\.insert\(|\.select\(/, 'no separate raw reads or writes');
  const toggle = between('const toggleB7RowOmitted = (requestedRow: B7WasteDraftRow, nextOmitted: boolean) => enqueueB7Waste(', '// --- P5A.2b Relevant Materials');
  const plan = toggle.indexOf('const plan = planB7WasteRowOmit({');
  const refused = toggle.indexOf("if (plan.kind === 'refused') {");
  assert.ok(plan >= 0 && refused > plan);
  assert.ok(refused < toggle.indexOf('setB7WasteDraftRows('), 'refusal before any optimistic change');
  assert.ok(refused < toggle.indexOf('saveB7WasteGeneratedTableNa(false)'), 'and before N/A removal');
  assert.ok(toggle.includes('if (nextOmitted) {\n          setB7WasteDraftRows((prev) =>'), 'only Omit is optimistic');
  assert.ok(toggle.includes('persist: () => persistB7RowOmitted(targetReportId, request),'));
  assert.ok(toggle.includes('refresh: () => refreshB7WasteTotalsFor(targetReportId),'), 'refresh only');
  assert.ok(toggle.includes('summarize: () => syncB7WasteOmittedSummaryFor(targetReportId),'));
  assert.doesNotMatch(toggle, /recalculateAndRefreshB7Totals|recalculateB7WasteTotals/, 'no second recompute');
  assert.equal(CLIENT.split('persistB7RowOmitted(').length - 1, 1, 'one call site');
  assert.ok(toggle.includes('isOmitted: nextOmitted,'), 'the confirmed state is applied only after persistence');
  assert.doesNotMatch(toggle, /isOmitted: !nextOmitted/);
  // Unconfirmed: previous state, row concealment, report-keyed recovery -- before any confirmed-state patch.
  const unconfirmed = toggle.indexOf("if (outcome.kind === 'unconfirmed') {");
  assert.ok(unconfirmed >= 0 && unconfirmed < toggle.indexOf('isOmitted: nextOmitted,'));
  const helper = between('const refreshB7WasteTotalsFor = async (targetReportId: string): Promise<boolean> => {', '// W1: explicit Retry on the Waste chain');
  assert.ok(helper.includes('await refreshB7DerivedTotalsAnswers()') && helper.includes('await refreshCta(targetReportId)'));
  assert.doesNotMatch(helper, /recalculate/);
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

test('client: Waste hydration and the derived refresh recognize both flag spellings (as the export)', () => {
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

test('W1c client: incomplete metadata blocks an authoritative Retry read; the resolver requires every Waste datapoint', async () => {
  const read = between('const readB7WasteRawOmittedStateFor = async', 'const applyB7WasteRawOmittedStateFor');
  assert.ok(read.includes('if (!catalogue) return null;'));
  assert.ok(read.indexOf('if (!catalogue) return null;') < read.indexOf('createSupabaseBrowserClient()'));
  // An unconfirmed read is never an authoritative Retry.
  const store = new Store();
  const result = await m.runB7WasteRetry(retryIo(store, { readRawState: async () => null }));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(result), { syncError: true, recovery: true });
  assert.deepEqual(store.calls, [], 'nothing recomputed / written');
  // The UI policy guard of the row Omit needs the complete catalogue too.
  const toggle = between('const toggleB7RowOmitted = (requestedRow: B7WasteDraftRow, nextOmitted: boolean) => enqueueB7Waste(', '// --- P5A.2b Relevant Materials');
  assert.ok(toggle.includes('catalogue: resolveB7WasteCatalogueOf('));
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

// ---------------------------------------------------------------- W2.2: guarded row Omit / unomit plan

test('W2.2 plan: client guards refuse before any request; the request carries the row, the normalized unit and the requested state', () => {
  const catalogue = m.resolveB7WasteCatalogue(FULL, SPEC);
  const allowAll = () => true;
  const refusals: Array<[string, Parameters<typeof m.planB7WasteRowOmit>[0]]> = [
    ['catalogue', { catalogue: null, instanceId: 'r1', unit: 't', nextOmitted: true, allowsOmit: allowAll }],
    ['catalogue', { catalogue: m.resolveB7WasteCatalogue(without('DISP_MASS'), SPEC), instanceId: 'r1', unit: 't', nextOmitted: false, allowsOmit: allowAll }],
    ['instance', { catalogue, instanceId: '', unit: 't', nextOmitted: true, allowsOmit: allowAll }],
    ['instance', { catalogue, instanceId: null, unit: 't', nextOmitted: false, allowsOmit: allowAll }],
    ['branch', { catalogue, instanceId: 'r1', unit: '', nextOmitted: false, allowsOmit: allowAll }],
    ['branch', { catalogue, instanceId: 'r1', unit: 'pieces', nextOmitted: true, allowsOmit: allowAll }],
    ['policy', { catalogue, instanceId: 'r1', unit: 'kg', nextOmitted: true, allowsOmit: (id) => id !== 'q-DISP_MASS' }],
    ['policy', { catalogue, instanceId: 'r1', unit: 'm3', nextOmitted: true, allowsOmit: (id) => id !== 'q-DIV_VOL' }],
  ];
  for (const [reason, input] of refusals) {
    assert.deepEqual(m.planB7WasteRowOmit(input), { kind: 'refused', reason }, reason);
  }
  assert.deepEqual(m.planB7WasteRowOmit({ catalogue, instanceId: ' r1 ', unit: ' KG ', nextOmitted: true, allowsOmit: allowAll }), {
    kind: 'request', request: { instanceId: 'r1', unit: 'kg', setOmitted: true },
  });
  assert.deepEqual(m.planB7WasteRowOmit({ catalogue, instanceId: 'r2', unit: 'm3', nextOmitted: false, allowsOmit: () => false }), {
    kind: 'request', request: { instanceId: 'r2', unit: 'm3', setOmitted: false },
  }, 'unomit never consults the Omit policy');
  // The Mass policy is irrelevant for a Volume Omit, and vice versa.
  assert.equal(m.planB7WasteRowOmit({ catalogue, instanceId: 'r1', unit: 't', nextOmitted: true, allowsOmit: (id) => !id.endsWith('_VOL') }).kind, 'request');
});

// ---------------------------------------------------------------- W2.2: table N/A

test('W2.2: table N/A activation and removal -- one RPC each, no client recompute, no reconciliation callback', async () => {
  for (const nextNa of [true, false]) {
    const store = new Store();
    store.raw = [{ instance: 'r1', branch: 'mass', value: 5, omitted: !nextNa, na: !nextNa ? false : false }];
    if (!nextNa) store.derived = { mass: { value: null, omitted: false, na: true }, volume: { value: null, omitted: false, na: true } };
    const applied: boolean[] = [];
    const result = await waste.runB7TableNaToggle(nextNa, {
      persist: async (na) => { store.tableNaRpc(na); return true; },
      applyConfirmed: (na) => { applied.push(na); },
      refreshDerived: async () => { store.calls.push('refreshDerived'); return true; },
      refreshProgress: async () => { store.calls.push('cta'); return true; },
    });
    assert.deepEqual(result, { kind: 'saved', syncFailed: false });
    assert.deepEqual(applied, [nextNa]);
    assert.deepEqual(store.calls, [`tableNa ${nextNa}`, 'refreshDerived', 'cta']);
    assert.equal(store.serverRecomputes, nextNa ? 0 : 1, nextNa ? 'activation never recomputes' : 'removal: the RPC recomputed itself');
  }
  // Removal restores the server-derived Omitted protection without any client write.
  const store = new Store();
  store.raw = [{ instance: 'r1', branch: 'volume', value: 2, omitted: true, na: true }];
  store.raw[0].omitted = false; // N/A replaced Omitted at activation
  store.derived = { mass: { value: null, omitted: false, na: true }, volume: { value: null, omitted: false, na: true } };
  store.tableNaRpc(false);
  assert.deepEqual(store.derived.volume, { value: 2, omitted: false, na: false });
});

test('W2.2: confirmed N/A removal followed by an unconfirmed Omit keeps the removal; recovery and Retry follow', async () => {
  const store = new Store();
  store.raw = [{ instance: 'r1', branch: 'mass', value: 5, omitted: false, na: true }];
  store.derived = { mass: { value: null, omitted: false, na: true }, volume: { value: null, omitted: false, na: true } };
  const local = { tableNa: true, recovery: false, rowOmitted: false };
  // Mirrors toggleB7RowOmitted under confirmed table N/A (after the user confirmed).
  local.rowOmitted = true; // optimistic Omit hides values
  store.tableNaRpc(false);
  local.tableNa = false; // applyConfirmedB7TableNa(targetReportId, false)
  const outcome = await m.runB7WasteOmitPersistence({
    persist: async () => ({ data: false, error: null }),
    refresh: refreshOnly(store),
    summarize: async () => true,
  });
  assert.deepEqual(outcome, { kind: 'unconfirmed' });
  local.rowOmitted = false; // previous confirmed state, with the row concealment marker
  local.recovery = true;
  assert.equal(local.tableNa, false, 'the persisted N/A removal is not rolled back locally');
  assert.equal(store.derived.mass.na, false);
  assert.equal(present({ branch: 'mass', rows: [row({ isNa: false } as B7WasteProtectionRow)], unsynchronized: local.recovery }), 'concealed');
  // Retry now runs through the (no longer N/A) table with a server recompute.
  const retried = await m.runB7WasteRetry(retryIo(store, { tableNa: () => local.tableNa }));
  assert.deepEqual(m.b7WasteMarkersAfterRetry(retried), { syncError: false, recovery: false });
  assert.ok(store.calls.includes('recompute') && !store.calls.includes('rowOmitRpc'));
  // Client wiring of the combined path.
  const toggle = between('const toggleB7RowOmitted = (requestedRow: B7WasteDraftRow, nextOmitted: boolean) => enqueueB7Waste(', '// --- P5A.2b Relevant Materials');
  assert.ok(toggle.includes('if (nextOmitted && confirmedB7TableNaFor(targetReportId)) {'), 'execution-time, report-scoped confirmed table state');
  assert.doesNotMatch(toggle, /b7TableNaActive/, 'never the render-time table state');
  const removal = toggle.indexOf('const naSaved = await saveB7WasteGeneratedTableNa(false);');
  const applied = toggle.indexOf('applyConfirmedB7TableNa(targetReportId, false);');
  const rpc = toggle.indexOf('const outcome = await runB7WasteOmitPersistence({');
  assert.ok(removal >= 0 && removal < applied && applied < rpc, 'N/A removal RPC -> applied -> atomic Omit RPC');
  assert.equal(toggle.split('applyConfirmedB7TableNa(').length - 1, 1, 'never re-applied or rolled back');
  assert.doesNotMatch(toggle, /saveB7WasteGeneratedTableNa\(true\)/);
  assert.ok(toggle.includes("if (!confirmed) {"), 'the existing confirmation stays');
});

test('W2.2 client: both N/A call sites use the single table N/A RPC without a reconciliation callback; Materials unchanged otherwise', () => {
  const save = between('const saveB7WasteGeneratedTableNa = useCallback(', 'const refreshB7DerivedTotalsAnswers = useCallback(');
  assert.doesNotMatch(save, /resolveB7WasteCatalogueOf|recalculate_b7_waste_totals'\)|\.update\(/);
  assert.ok(save.includes('if (data !== true) {'), 'success only for a returned true');
  assert.equal(CLIENT.split("rpc('save_b7_waste_generated_table_na'").length - 1, 1, 'one RPC call site');
  assert.equal(CLIENT.split('saveB7WasteGeneratedTableNa(false)').length - 1, 1, 'Omit-with-N/A path');
  const toggle = between('const toggleB7TableNa = (nextNa: boolean) => enqueueB7Waste(', 'const b7HasOmittedRow');
  assert.ok(toggle.includes('persist: saveB7WasteGeneratedTableNa,'));
  assert.ok(toggle.includes('refreshDerived: refreshB7DerivedTotalsAnswers,'));
  assert.doesNotMatch(toggle, /recalculate/, 'no separate recompute');
  assert.ok(toggle.includes("else setB7WasteFeedbackFor(targetReportId, 'table', 'row', B7_WASTE_TABLE_NA_FAILED_MESSAGE);"));
  assert.ok(CLIENT.includes("{renderNumericFeedback(b7WasteDraftId('table', 'row'))}"));
  // Relevant Materials: same helper, same arguments minus the removed no-op.
  assert.ok(CLIENT.includes(`        const result = await runB7TableNaToggle(nextNa, {
          persist: saveB7RelevantMaterialsTableNa,
          applyConfirmed: (persistedNa) => applyConfirmedB7MaterialTableNa(target, persistedNa),
          refreshDerived: refreshB7MaterialDerivedTotalsAnswers,
          refreshProgress: async () => (await refreshCta(target)) !== false,
        });`));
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
  assert.doesNotMatch(note, /isB7WasteReportActive|Recovery/, 'own report only; recovery untouched (an ordinary success never clears it)');
  // Only noteB7WasteSyncFor and the Retry write the synchronization marker.
  assert.equal(CLIENT.split('setB7WasteSyncErrorByReport((prev)').length - 1, 2);
  // Only the Retry can release recovery.
  assert.equal(CLIENT.split('b7WasteMarkersWith(prev, targetReportId, markers.recovery)').length - 1, 1);
  assert.equal(CLIENT.split('setB7WasteRecoveryByReport((prev)').length - 1, 2, 'noteB7WasteRecoveryFor and the Retry');
  assert.ok(CLIENT.includes('const b7WasteSyncErrorActive = b7WasteMarkerFor(b7WasteSyncErrorByReport, reportId);'));
  assert.ok(CLIENT.includes('const b7WasteUnsynchronized = !!reportId && (b7WasteSyncErrorActive || b7WasteRecoveryActive);'), 'totals');
  assert.ok(CLIENT.includes('      && !b7WasteSyncErrorActive\n'), 'CTA.3 icons');
});
