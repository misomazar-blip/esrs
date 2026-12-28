/**
 * Tests for lib/vsme/b5RowPersistence.ts (P2B.0B / P2B.0C).
 *
 * Deterministic race and failure scenarios: every RPC is a controllable
 * promise. Run with Node's built-in test runner (native type stripping):
 *
 *   node --test lib/vsme/b5RowPersistence.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import type {
  B5PersistedRow,
  B5RowCallbacks,
  B5RowField,
  B5RowIo,
  B5RowLike,
  B5UpsertParams,
} from './b5RowPersistence';

// b5RowPersistence.ts imports '../parseNumericInput' and
// '../exactNumericTransport' without an extension, as the Next.js bundler
// expects; Node's ESM resolver needs the extension, so this test registers a
// local resolve hook (no project configuration involved). module.registerHooks
// exists at runtime in Node >= 22.15; the installed @types/node predates it.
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
const b5: typeof import('./b5RowPersistence') = await import('./b5RowPersistence.ts');

const {
  B5RowCoordinator,
  B5_AREA_INVALID_MESSAGE,
  B5_AREA_PRECISION_MESSAGE,
  B5_UNCONFIRMED_STATE_MESSAGE,
  b5ActionFromUpdates,
  b5ErrorTextFor,
  b5RowKey,
  interpretB5RowFlags,
  planB5RowSave,
  resolveB5AreaCommit,
  runB5RowActionCore,
  runB5RowDeleteCore,
} = b5;

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const SITE_1 = '33333333-3333-4333-8333-333333333333';
const SITE_2 = '44444444-4444-4444-8444-444444444444';
const OPTS = { omitAllowed: true };

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

/** Lets every queued promise continuation run. */
const flush = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
};

type Call =
  | { op: 'create'; linked: string | null }
  | { op: 'upsert'; instanceId: string; params: B5UpsertParams }
  | { op: 'site'; instanceId: string; linked: string | null }
  | { op: 'delete'; instanceId: string }
  | { op: 'omit'; instanceId: string; next: boolean; linked: string | null }
  | { op: 'na'; instanceId: string; next: boolean; linked: string | null }
  | { op: 'readback'; instanceId: string };

type Gate = 'create' | 'upsert' | 'site' | 'delete';

/** Recording I/O; each operation kind can be held open or made to fail. */
const makeIo = () => {
  const calls: Call[] = [];
  let createIds = [UUID_A, UUID_B];
  const held = new Set<Gate>();
  const failNext = new Set<Gate>();
  let failUpsertIf: ((params: B5UpsertParams) => boolean) | null = null;
  const failMetadata = new Set<'omit' | 'na'>();
  let readBackResult: { isNa: boolean; isOmitted: boolean } | Error = { isNa: false, isOmitted: false };
  const gates: Record<Gate, Deferred<void>[]> = { create: [], upsert: [], site: [], delete: [] };

  const step = async (gate: Gate) => {
    if (failNext.has(gate)) { failNext.delete(gate); throw new Error(`${gate} failed`); }
    if (held.has(gate)) {
      const d = deferred<void>();
      gates[gate].push(d);
      await d.promise;
    }
  };

  const io: B5RowIo = {
    createInstance: async (linked) => {
      calls.push({ op: 'create', linked });
      await step('create');
      const id = createIds[0];
      createIds = createIds.slice(1);
      return id;
    },
    upsert: async (instanceId, params) => {
      calls.push({ op: 'upsert', instanceId, params });
      if (failUpsertIf?.(params)) throw new Error('upsert failed');
      await step('upsert');
    },
    setSiteLink: async (instanceId, linked) => {
      calls.push({ op: 'site', instanceId, linked });
      await step('site');
    },
    deleteInstance: async (instanceId) => {
      calls.push({ op: 'delete', instanceId });
      await step('delete');
    },
    persistOmitted: async (instanceId, next, linked) => {
      calls.push({ op: 'omit', instanceId, next, linked });
      if (failMetadata.has('omit')) { failMetadata.delete('omit'); throw new Error('omit metadata failed'); }
    },
    persistNa: async (instanceId, next, linked) => {
      calls.push({ op: 'na', instanceId, next, linked });
      if (failMetadata.has('na')) { failMetadata.delete('na'); throw new Error('na metadata failed'); }
    },
    readBackFlags: async (instanceId) => {
      calls.push({ op: 'readback', instanceId });
      if (readBackResult instanceof Error) throw readBackResult;
      return readBackResult;
    },
  };
  return {
    io,
    calls,
    gates,
    hold: (gate: Gate) => { held.add(gate); },
    release: (gate: Gate) => { held.delete(gate); },
    failNext: (gate: Gate) => { failNext.add(gate); },
    failUpsertIf: (predicate: (params: B5UpsertParams) => boolean) => { failUpsertIf = predicate; },
    failMetadata: (kind: 'omit' | 'na') => { failMetadata.add(kind); },
    setReadBack: (result: { isNa: boolean; isOmitted: boolean } | Error) => { readBackResult = result; },
  };
};

const makeCallbacks = () => {
  const events: string[] = [];
  const callbacks: B5RowCallbacks = {
    onSaving: (key) => { events.push(`saving:${key}`); },
    onInstanceResolved: (key, id) => { events.push(`resolved:${key}:${id}`); },
    onSaved: (key) => { events.push(`saved:${key}`); },
    onError: (key, error) => { events.push(`error:${key}:${error instanceof Error ? error.message : String(error)}`); },
    onRemoved: (key) => { events.push(`removed:${key}`); },
  };
  return { events, callbacks };
};

const draftRow = (overrides: Partial<B5RowLike> = {}): B5RowLike => ({
  id: 'b5-row-draft-1',
  clientKey: 'b5-row-draft-1',
  linkedSiteInstanceId: null,
  relationChoice: null,
  area: '',
  ...overrides,
});

const persistedRow = (overrides: Partial<B5RowLike> = {}): B5RowLike => ({
  id: UUID_A,
  linkedSiteInstanceId: SITE_1,
  relationChoice: 'in',
  area: '25',
  ...overrides,
});

const stateOf = (overrides: Partial<B5PersistedRow> = {}): B5PersistedRow => ({
  instanceId: UUID_A,
  linkedSiteInstanceId: SITE_1,
  relationChoice: 'in',
  area: 25,
  ...overrides,
});

const ofOp = <K extends Call['op']>(calls: Call[], op: K) => calls.filter((c): c is Extract<Call, { op: K }> => c.op === op);
const nonSiteWrites = (calls: Call[]) => calls.filter((c) => c.op === 'upsert');
const paramsOf = (plan: ReturnType<typeof planB5RowSave>) => (plan as { params: B5UpsertParams }).params;

// ---------------------------------------------------------------------------
// Payload planning
// ---------------------------------------------------------------------------

test('plan: Site actions use the dedicated Site linkage operation only', () => {
  assert.deepEqual(planB5RowSave({ kind: 'site', linkedSiteInstanceId: SITE_2 }, stateOf(), OPTS), {
    kind: 'site', linkedSiteInstanceId: SITE_2, accepted: { linkedSiteInstanceId: SITE_2 },
  });
  // Explicit unlink, even when Area and Relation are empty: never a row clear.
  assert.deepEqual(planB5RowSave({ kind: 'site', linkedSiteInstanceId: null }, stateOf({ relationChoice: null, area: null }), OPTS), {
    kind: 'site', linkedSiteInstanceId: null, accepted: { linkedSiteInstanceId: null },
  });
  // Unlinking an untouched local draft needs no instance.
  assert.deepEqual(planB5RowSave({ kind: 'site', linkedSiteInstanceId: null }, stateOf({ instanceId: null }), OPTS), { kind: 'skip', reason: 'untouched_draft' });
  // Assigning a Site on a draft is a real write (instance + link).
  assert.equal(planB5RowSave({ kind: 'site', linkedSiteInstanceId: SITE_1 }, stateOf({ instanceId: null, linkedSiteInstanceId: null }), OPTS).kind, 'site');
});

test('plan: Relation and Area writes carry the ACCEPTED Site, never an unconfirmed one', () => {
  const relation = planB5RowSave({ kind: 'relation', relationChoice: 'near' }, stateOf(), OPTS);
  assert.deepEqual(paramsOf(relation), {
    p_linked_site_repeatable_instance_id: SITE_1, p_area_numeric: null, p_relation_choice: 'near', p_set_omitted: false, p_clear_row: false,
  });
  assert.equal(paramsOf(planB5RowSave({ kind: 'relation', relationChoice: null }, stateOf(), OPTS)).p_relation_choice, 'clear');
  const area = planB5RowSave({ kind: 'area', areaText: '12.75' }, stateOf(), OPTS);
  assert.deepEqual(paramsOf(area), {
    p_linked_site_repeatable_instance_id: SITE_1, p_area_numeric: 12.75, p_relation_choice: null, p_set_omitted: false, p_clear_row: false,
  });
});

test('plan: Area-only clear, zero, and unparseable text', () => {
  assert.deepEqual(planB5RowSave({ kind: 'area', areaText: '' }, stateOf(), OPTS), { kind: 'upsert', params: { p_clear_area: true }, accepted: { area: null } });
  assert.deepEqual(planB5RowSave({ kind: 'area', areaText: '' }, stateOf({ instanceId: null }), OPTS), { kind: 'skip', reason: 'untouched_draft' });
  assert.equal(paramsOf(planB5RowSave({ kind: 'area', areaText: '0' }, stateOf(), OPTS)).p_area_numeric, 0);
  assert.deepEqual(planB5RowSave({ kind: 'area', areaText: 'abc' }, stateOf(), OPTS), { kind: 'invalid', field: 'area', message: B5_AREA_INVALID_MESSAGE });
});

test('plan: genuine full-row clear only for a persisted row that becomes fully empty (not for Site)', () => {
  const empty = stateOf({ linkedSiteInstanceId: null, relationChoice: null, area: null });
  assert.equal(paramsOf(planB5RowSave({ kind: 'relation', relationChoice: null }, empty, OPTS)).p_clear_row, true);
  assert.equal(paramsOf(planB5RowSave({ kind: 'area', areaText: '' }, stateOf({ linkedSiteInstanceId: null, relationChoice: null }), OPTS)).p_clear_row, true);
  assert.deepEqual(planB5RowSave({ kind: 'relation', relationChoice: null }, { ...empty, instanceId: null }, OPTS), { kind: 'skip', reason: 'untouched_draft' });
});

test('plan: Omit and N/A preserve typed values, never clear, use the accepted Site', () => {
  const empty = stateOf({ linkedSiteInstanceId: null, relationChoice: null, area: null });
  for (const action of [{ kind: 'omit', isOmitted: true }, { kind: 'omit', isOmitted: false }, { kind: 'na', isNa: true }, { kind: 'na', isNa: false }] as const) {
    const params = paramsOf(planB5RowSave(action, empty, OPTS));
    assert.equal(params.p_clear_row, false);
    assert.equal(params.p_area_numeric, null);
    assert.equal(params.p_relation_choice, null);
    assert.equal(params.p_linked_site_repeatable_instance_id, null);
  }
  assert.equal(paramsOf(planB5RowSave({ kind: 'omit', isOmitted: true }, empty, { omitAllowed: false })).p_set_omitted, false);
});

test('updates are mapped to one action each; logical key', () => {
  assert.deepEqual(b5ActionFromUpdates({ linkedSiteInstanceId: null }), { kind: 'site', linkedSiteInstanceId: null });
  assert.deepEqual(b5ActionFromUpdates({ relationChoice: null }), { kind: 'relation', relationChoice: null });
  assert.deepEqual(b5ActionFromUpdates({ area: '5' }), { kind: 'area', areaText: '5' });
  assert.deepEqual(b5ActionFromUpdates({ isNa: true, isOmitted: false }), { kind: 'na', isNa: true });
  assert.equal(b5ActionFromUpdates({}), null);
  assert.equal(b5RowKey({ id: UUID_A, clientKey: 'b5-row-x' }), 'b5-row-x');
  assert.equal(b5RowKey({ id: UUID_A }), UUID_A);
});

// ---------------------------------------------------------------------------
// Site linkage
// ---------------------------------------------------------------------------

test('Site-only draft creates exactly one instance and calls set_b5_site_link', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  assert.equal(await runB5RowActionCore(coordinator, draftRow(), { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io), true);
  assert.deepEqual(calls, [
    { op: 'create', linked: SITE_1 },
    { op: 'site', instanceId: UUID_A, linked: SITE_1 },
  ]);
  assert.equal(coordinator.persistedRow('b5-row-draft-1')?.linkedSiteInstanceId, SITE_1);
});

test('Site change writes no Area and no Relation', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  await runB5RowActionCore(coordinator, persistedRow(), { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io);
  assert.deepEqual(calls, [{ op: 'site', instanceId: UUID_A, linked: SITE_2 }]);
});

test('explicit unlink sends NULL and never clears the row; draft unlink does nothing', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const row = persistedRow({ relationChoice: null, area: '' });
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: null }, OPTS, io), true);
  assert.deepEqual(calls, [{ op: 'site', instanceId: UUID_A, linked: null }]);

  const draftCoordinator = new B5RowCoordinator('report-1');
  const draftIo = makeIo();
  assert.equal(await runB5RowActionCore(draftCoordinator, draftRow(), { kind: 'site', linkedSiteInstanceId: null }, OPTS, draftIo.io), true);
  assert.equal(draftIo.calls.length, 0);
});

test('Area clear followed by Site unlink: area-only clear, then NULL link', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const row = persistedRow();
  await Promise.all([
    runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '' }, OPTS, io),
    runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: null }, OPTS, io),
  ]);
  assert.deepEqual(calls, [
    { op: 'upsert', instanceId: UUID_A, params: { p_clear_area: true } },
    { op: 'site', instanceId: UUID_A, linked: null },
  ]);
  assert.deepEqual(coordinator.persistedRow(UUID_A), { instanceId: UUID_A, linkedSiteInstanceId: null, relationChoice: 'in', area: null });
});

test('failed Site write is reported, keeps the accepted Site, and can be retried', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext } = makeIo();
  const { events, callbacks } = makeCallbacks();
  failNext('site');
  assert.equal(await runB5RowActionCore(coordinator, persistedRow(), { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, callbacks), false);
  assert.ok(events.includes(`error:${UUID_A}:site failed`));
  assert.equal(coordinator.persistedRow(UUID_A)?.linkedSiteInstanceId, SITE_1);
  assert.equal(await runB5RowActionCore(coordinator, persistedRow(), { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, callbacks), true);
  assert.equal(coordinator.persistedRow(UUID_A)?.linkedSiteInstanceId, SITE_2);
  assert.equal(ofOp(calls, 'site').length, 2);
});

test('Omit / N/A never restore an obsolete Site linkage', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const row = persistedRow();
  // Unlink succeeds, then Omit and N/A run with no Site.
  await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: null }, OPTS, io);
  await runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io);
  await runB5RowActionCore(coordinator, row, { kind: 'na', isNa: true }, OPTS, io);
  assert.deepEqual(ofOp(calls, 'omit').map((c) => c.linked), [null]);
  assert.deepEqual(ofOp(calls, 'na').map((c) => c.linked), [null]);
  for (const u of ofOp(calls, 'upsert')) assert.equal(u.params.p_linked_site_repeatable_instance_id, null);

  // A failed Site change is not used by a later Omit.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  io2.failNext('site');
  await runB5RowActionCore(c2, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io2.io);
  await runB5RowActionCore(c2, row, { kind: 'omit', isOmitted: true }, OPTS, io2.io);
  assert.deepEqual(ofOp(io2.calls, 'omit').map((c) => c.linked), [SITE_1]);
});

// ---------------------------------------------------------------------------
// Ordering, creation and failure isolation
// ---------------------------------------------------------------------------

test('rapid edits on a draft create exactly one instance and keep their order', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  const { events, callbacks } = makeCallbacks();
  hold('create');
  const row = draftRow();
  const p1 = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io, callbacks);
  const p2 = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'in' }, OPTS, io, callbacks);
  const p3 = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '12' }, OPTS, io, callbacks);
  await flush();
  assert.equal(ofOp(calls, 'create').length, 1);
  release('create');
  gates.create[0].resolve();
  assert.deepEqual(await Promise.all([p1, p2, p3]), [true, true, true]);
  assert.equal(ofOp(calls, 'create').length, 1);
  assert.deepEqual(calls.slice(1).map((c) => c.op), ['site', 'upsert', 'upsert']);
  const [relation, area] = nonSiteWrites(calls) as Extract<Call, { op: 'upsert' }>[];
  assert.equal(relation.params.p_relation_choice, 'in');
  assert.equal(relation.params.p_linked_site_repeatable_instance_id, SITE_1);
  assert.equal(relation.params.p_area_numeric, null);
  assert.equal(area.params.p_area_numeric, 12);
  assert.ok(events.includes(`resolved:b5-row-draft-1:${UUID_A}`));
  // A stale (draft-id) snapshot later reuses the same instance.
  await runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks);
  assert.equal(ofOp(calls, 'create').length, 1);
});

test('rapid Area edits: every queued Area commit runs in order, the last value wins', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  hold('upsert');
  const row = persistedRow();
  const first = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '3' }, OPTS, io);
  await flush();
  const second = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '35' }, OPTS, io);
  const third = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '350' }, OPTS, io);
  release('upsert');
  gates.upsert[0].resolve();
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true]);
  assert.deepEqual(ofOp(calls, 'upsert').map((u) => u.params.p_area_numeric), [3, 35, 350]);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 350);
});

test('queued Area commits are not coalesced: an earlier success is kept when a later Area write fails', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release, failUpsertIf } = makeIo();
  const { events, callbacks } = makeCallbacks();
  const row = persistedRow();
  // 1. An earlier Relation write is held in flight.
  hold('upsert');
  const relation = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks);
  await flush();
  // 2-3. Area 60, then Area 70, are queued behind it.
  const area60 = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '60' }, OPTS, io, callbacks);
  const area70 = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '70' }, OPTS, io, callbacks);
  failUpsertIf((params) => params.p_area_numeric === 70);
  // 4. Release the Relation write.
  release('upsert');
  gates.upsert[0].resolve();
  // 5-6. Area 60 succeeds, Area 70 fails.
  assert.deepEqual(await Promise.all([relation, area60, area70]), [true, true, false]);
  // 7. Both Area RPCs ran, in order.
  assert.deepEqual(ofOp(calls, 'upsert').map((u) => u.params.p_area_numeric), [null, 60, 70]);
  // 8. The accepted Area is the last successful one.
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 60);
  assert.equal(coordinator.persistedRow(UUID_A)?.relationChoice, 'near');
  // 9. The failed 70 write is reported as an error, not as saved.
  assert.equal(events.filter((e) => e === `saved:${UUID_A}`).length, 2);
  assert.deepEqual(events.filter((e) => e.startsWith('error:')), [`error:${UUID_A}:upsert failed`]);
  assert.equal(events.at(-1), `error:${UUID_A}:upsert failed`);
});

test('Area edits queued before a FAILED delete are not discarded by Area edits queued after it', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release, failNext } = makeIo();
  const row = persistedRow();
  hold('upsert');
  const relation = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io);
  await flush();
  const areaBefore = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '60' }, OPTS, io);
  failNext('delete');
  const del = runB5RowDeleteCore(coordinator, row, io);
  const areaAfter = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '70' }, OPTS, io);
  release('upsert');
  gates.upsert[0].resolve();
  assert.deepEqual(await Promise.all([relation, areaBefore, del, areaAfter]), [true, true, false, true]);
  assert.deepEqual(calls.map((c) => (c.op === 'upsert' ? `upsert:${c.params.p_area_numeric}` : c.op)), [
    'upsert:null', 'upsert:60', 'delete', 'upsert:70',
  ]);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 70);
});

test('Area edits queued before a SUCCESSFUL delete are persisted; edits queued after it are dropped', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  const row = persistedRow();
  hold('upsert');
  const relation = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io);
  await flush();
  const areaBefore = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '60' }, OPTS, io);
  const del = runB5RowDeleteCore(coordinator, row, io);
  const areaAfter = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '70' }, OPTS, io);
  release('upsert');
  gates.upsert[0].resolve();
  assert.deepEqual(await Promise.all([relation, areaBefore, del, areaAfter]), [true, true, true, false]);
  assert.deepEqual(calls.map((c) => (c.op === 'upsert' ? `upsert:${c.params.p_area_numeric}` : c.op)), [
    'upsert:null', 'upsert:60', 'delete',
  ]);
});

test('rapid Site, Area and Relation changes: each write carries only accepted state', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const row = persistedRow();
  await Promise.all([
    runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '40' }, OPTS, io),
    runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io),
    runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io),
  ]);
  assert.deepEqual(calls, [
    // The earlier Area write uses the Site accepted at that time (SITE_1).
    { op: 'upsert', instanceId: UUID_A, params: { p_linked_site_repeatable_instance_id: SITE_1, p_area_numeric: 40, p_relation_choice: null, p_set_omitted: false, p_clear_row: false } },
    { op: 'site', instanceId: UUID_A, linked: SITE_2 },
    // The Relation write follows the successful Site change.
    { op: 'upsert', instanceId: UUID_A, params: { p_linked_site_repeatable_instance_id: SITE_2, p_area_numeric: null, p_relation_choice: 'near', p_set_omitted: false, p_clear_row: false } },
  ]);
  assert.deepEqual(coordinator.persistedRow(UUID_A), { instanceId: UUID_A, linkedSiteInstanceId: SITE_2, relationChoice: 'near', area: 40 });
});

test('an earlier successful write does not persist a later edit whose own write fails', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext } = makeIo();
  const { events, callbacks } = makeCallbacks();
  const row = persistedRow();
  failNext('site');
  const results = await Promise.all([
    runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '40' }, OPTS, io, callbacks),
    runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, callbacks),
    runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks),
  ]);
  assert.deepEqual(results, [true, false, true]);
  assert.ok(events.includes(`error:${UUID_A}:site failed`));
  // Neither the earlier Area write nor the later Relation write carries SITE_2.
  for (const u of ofOp(calls, 'upsert')) assert.equal(u.params.p_linked_site_repeatable_instance_id, SITE_1);
  assert.deepEqual(coordinator.persistedRow(UUID_A), { instanceId: UUID_A, linkedSiteInstanceId: SITE_1, relationChoice: 'near', area: 40 });

  // Same for Relation: a failing later Relation change is not persisted early.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  io2.hold('upsert');
  const earlier = runB5RowActionCore(c2, row, { kind: 'area', areaText: '41' }, OPTS, io2.io);
  await flush();
  // The Area write is in flight; only the later Relation write fails.
  io2.failNext('upsert');
  const later = runB5RowActionCore(c2, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io2.io);
  io2.release('upsert');
  io2.gates.upsert[0].resolve();
  const [ok, failed] = await Promise.all([earlier, later]);
  assert.equal(ok, true);
  assert.equal(failed, false);
  assert.equal(ofOp(io2.calls, 'upsert')[0].params.p_relation_choice, null);
  assert.equal(c2.persistedRow(UUID_A)?.relationChoice, 'in');
});

test('creation failure is reported and retryable', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext } = makeIo();
  const { events, callbacks } = makeCallbacks();
  failNext('create');
  const row = draftRow();
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io, callbacks), false);
  assert.ok(events.includes('error:b5-row-draft-1:create failed'));
  assert.equal(ofOp(calls, 'site').length, 0);
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io, callbacks), true);
  assert.equal(ofOp(calls, 'create').length, 2);
  assert.deepEqual(ofOp(calls, 'site'), [{ op: 'site', instanceId: UUID_A, linked: SITE_1 }]);
});

test('a failed save does not block later retries', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext } = makeIo();
  const { events, callbacks } = makeCallbacks();
  failNext('upsert');
  const row = persistedRow();
  const results = await Promise.all([
    runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks),
    runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks),
  ]);
  assert.deepEqual(results, [false, true]);
  assert.equal(events.filter((e) => e.startsWith('error:')).length, 1);
  assert.equal(ofOp(calls, 'upsert').length, 2);
});

test('ensureInstance: concurrent callers share one creation; failures are not cached', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  coordinator.ensureRow('b5-row-x', draftRow({ id: 'b5-row-x', clientKey: 'b5-row-x' }));
  const gate = deferred<string>();
  let createCount = 0;
  const create = () => { createCount += 1; return gate.promise; };
  const first = coordinator.ensureInstance('b5-row-x', create);
  const second = coordinator.ensureInstance('b5-row-x', create);
  gate.resolve(UUID_A);
  assert.deepEqual(await Promise.all([first, second]), [UUID_A, UUID_A]);
  assert.equal(createCount, 1);
  assert.equal(await coordinator.ensureInstance('b5-row-x', create), UUID_A);
  assert.equal(coordinator.persistedRow('b5-row-x')?.instanceId, UUID_A);
  coordinator.ensureRow('b5-row-y', draftRow({ id: 'b5-row-y', clientKey: 'b5-row-y' }));
  await assert.rejects(coordinator.ensureInstance('b5-row-y', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await coordinator.ensureInstance('b5-row-y', async () => UUID_B), UUID_B);
});

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

test('deleting an untouched draft is client-side only', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const { events, callbacks } = makeCallbacks();
  assert.equal(await runB5RowDeleteCore(coordinator, draftRow(), io, callbacks), true);
  assert.deepEqual(events, ['removed:b5-row-draft-1']);
  assert.equal(calls.length, 0);
  // A stale handler cannot persist the removed draft afterwards.
  assert.equal(await runB5RowActionCore(coordinator, draftRow(), { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io), false);
  assert.equal(calls.length, 0);
});

test('deleting a persisted row calls delete once and rejects later writes', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const { events, callbacks } = makeCallbacks();
  assert.equal(await runB5RowDeleteCore(coordinator, persistedRow(), io, callbacks), true);
  assert.deepEqual(calls, [{ op: 'delete', instanceId: UUID_A }]);
  assert.ok(events.includes(`removed:${UUID_A}`));
  assert.equal(await runB5RowActionCore(coordinator, persistedRow(), { kind: 'area', areaText: '9' }, OPTS, io), false);
  assert.equal(await runB5RowDeleteCore(coordinator, persistedRow(), io, callbacks), false);
  assert.equal(calls.length, 1);
});

test('delete while creation is pending: no orphan instance, no resurrection', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  const { events, callbacks } = makeCallbacks();
  hold('create');
  const row = draftRow();
  const save = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io, callbacks);
  await flush();
  const del = runB5RowDeleteCore(coordinator, row, io, callbacks);
  release('create');
  gates.create[0].resolve();
  assert.deepEqual(await Promise.all([save, del]), [true, true]);
  assert.equal(ofOp(calls, 'create').length, 1);
  assert.deepEqual(ofOp(calls, 'delete'), [{ op: 'delete', instanceId: UUID_A }]);
  assert.ok(events.includes('removed:b5-row-draft-1'));
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'in' }, OPTS, io, callbacks), false);
  assert.equal(ofOp(calls, 'create').length, 1);
});

test('failed deletion with queued edits: accepted edits are persisted, not lost', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release, failNext } = makeIo();
  const { events, callbacks } = makeCallbacks();
  const row = persistedRow();
  hold('upsert');
  // Edits accepted before the delete request.
  const relationEdit = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks);
  const areaEdit = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '60' }, OPTS, io, callbacks);
  await flush();
  failNext('delete');
  const del = runB5RowDeleteCore(coordinator, row, io, callbacks);
  // An edit made while the delete is pending waits for its outcome.
  const duringDelete = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, callbacks);
  release('upsert');
  gates.upsert[0].resolve();
  assert.deepEqual(await Promise.all([relationEdit, areaEdit, del, duringDelete]), [true, true, false, true]);
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'upsert', 'delete', 'site']);
  assert.ok(events.includes(`error:${UUID_A}:delete failed`));
  assert.ok(!events.some((e) => e.startsWith('removed:')));
  assert.deepEqual(coordinator.persistedRow(UUID_A), { instanceId: UUID_A, linkedSiteInstanceId: SITE_2, relationChoice: 'near', area: 60 });
  // The delete can be retried.
  assert.equal(await runB5RowDeleteCore(coordinator, row, io, callbacks), true);
  assert.ok(events.includes(`removed:${UUID_A}`));
});

test('edits queued after a successful delete are dropped (row is gone)', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  hold('delete');
  const row = persistedRow();
  const del = runB5RowDeleteCore(coordinator, row, io);
  await flush();
  const late = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '5' }, OPTS, io);
  release('delete');
  gates.delete[0].resolve();
  assert.deepEqual(await Promise.all([del, late]), [true, false]);
  assert.deepEqual(calls.map((c) => c.op), ['delete']);
});

// ---------------------------------------------------------------------------
// Answer states and hydration
// ---------------------------------------------------------------------------

test('table-level N/A cannot be overtaken; independent rows are not blocked', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  const rowA = persistedRow();
  const rowB = persistedRow({ id: UUID_B });
  hold('upsert');
  const naA = runB5RowActionCore(coordinator, rowA, { kind: 'na', isNa: true }, OPTS, io);
  const laterA = runB5RowActionCore(coordinator, rowA, { kind: 'relation', relationChoice: 'near' }, OPTS, io);
  const editB = runB5RowActionCore(coordinator, rowB, { kind: 'relation', relationChoice: 'near' }, OPTS, io);
  await flush();
  assert.deepEqual(ofOp(calls, 'upsert').map((u) => u.instanceId), [UUID_A, UUID_B]);
  release('upsert');
  gates.upsert[0].resolve();
  gates.upsert[1].resolve();
  assert.deepEqual(await Promise.all([naA, laterA, editB]), [true, true, true]);
  const rowAOps = calls.filter((c) => ('instanceId' in c) && c.instanceId === UUID_A).map((c) => c.op);
  assert.deepEqual(rowAOps, ['upsert', 'na', 'upsert']);
});

test('Omit and N/A use the existing metadata persistence after the upsert', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  await runB5RowActionCore(coordinator, persistedRow(), { kind: 'omit', isOmitted: true }, OPTS, io);
  await runB5RowActionCore(coordinator, persistedRow(), { kind: 'omit', isOmitted: false }, OPTS, io);
  await runB5RowActionCore(coordinator, persistedRow(), { kind: 'na', isNa: true }, OPTS, io);
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'omit', 'upsert', 'omit', 'upsert', 'na']);
  assert.deepEqual(ofOp(calls, 'omit').map((c) => [c.next, c.linked]), [[true, SITE_1], [false, SITE_1]]);
  for (const u of ofOp(calls, 'upsert')) {
    assert.equal(u.params.p_area_numeric, null);
    assert.equal(u.params.p_clear_row, false);
  }
});

test('hydration forgets only idle rows', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, gates, hold, release } = makeIo();
  const idle = persistedRow({ id: UUID_B });
  await runB5RowActionCore(coordinator, idle, { kind: 'relation', relationChoice: 'near' }, OPTS, io);
  hold('upsert');
  const busy = persistedRow();
  const pending = runB5RowActionCore(coordinator, busy, { kind: 'relation', relationChoice: 'near' }, OPTS, io);
  await flush();
  coordinator.forgetIdleRows();
  assert.equal(coordinator.persistedRow(UUID_B), undefined);
  assert.notEqual(coordinator.persistedRow(UUID_A), undefined);
  release('upsert');
  gates.upsert[0].resolve();
  assert.equal(await pending, true);
});

// ---------------------------------------------------------------------------
// Failure feedback: field-scoped errors and guarded rollback
// ---------------------------------------------------------------------------

type UiRow = { site: string | null; relation: 'in' | 'near' | null; area: string; isNa: boolean; isOmitted: boolean };

/**
 * Mirrors how the component applies the production callbacks: optimistic
 * edits set the draft; onSaved / onError maintain per-field errors; onRevert
 * restores the accepted value.
 */
const makeUiModel = (initial: UiRow) => {
  const ui: UiRow = { ...initial };
  const errors: Partial<Record<B5RowField, string>> = {};
  const reverts: Array<[B5RowField, string | boolean | null]> = [];
  const callbacks: B5RowCallbacks = {
    onSaved: (_key, field) => { delete errors[field]; },
    onError: (_key, error, field) => { errors[field] = error instanceof Error ? error.message : String(error); },
    onFieldResolved: (_key, field) => { delete errors[field]; },
    onRevert: (_key, field, value) => {
      reverts.push([field, value]);
      if (field === 'site') ui.site = (value as string | null);
      if (field === 'relation') ui.relation = (value as 'in' | 'near' | null);
      if (field === 'omit') ui.isOmitted = value === true;
      if (field === 'na') ui.isNa = value === true;
    },
  };
  return { ui, errors, reverts, callbacks };
};

const uiOfPersisted = (): UiRow => ({ site: SITE_1, relation: 'in', area: '25', isNa: false, isOmitted: false });

test('failed Site write then successful Area write: UI reverts to S1 and the Site error stays', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow();
  failNext('site');
  model.ui.site = SITE_2;
  const site = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, model.callbacks);
  model.ui.area = '30';
  const area = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '30' }, OPTS, io, model.callbacks);
  assert.deepEqual(await Promise.all([site, area]), [false, true]);
  assert.equal(model.ui.site, SITE_1);
  assert.deepEqual(model.reverts, [['site', SITE_1]]);
  assert.deepEqual(model.errors, { site: 'site failed' });
  assert.equal(ofOp(calls, 'upsert')[0].params.p_linked_site_repeatable_instance_id, SITE_1);
  assert.equal(model.ui.area, '30');
});

test('failed Relation write then successful Area write: UI reverts the Relation and keeps its error', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failUpsertIf } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow();
  failUpsertIf((params) => params.p_relation_choice === 'near');
  model.ui.relation = 'near';
  const relation = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, model.callbacks);
  const area = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '31' }, OPTS, io, model.callbacks);
  assert.deepEqual(await Promise.all([relation, area]), [false, true]);
  assert.equal(model.ui.relation, 'in');
  assert.deepEqual(model.errors, { relation: 'upsert failed' });
  assert.equal(coordinator.persistedRow(UUID_A)?.relationChoice, 'in');
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 31);
});

test('a failed older write never overwrites a newer draft of the same field', async () => {
  // Older Site write fails while a newer Site edit is queued and succeeds.
  const coordinator = new B5RowCoordinator('report-1');
  const { io, gates, hold, release } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow();
  hold('site');
  model.ui.site = SITE_2;
  const older = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, model.callbacks);
  await flush();
  // The older Site write is in flight; the user edits the Site again.
  model.ui.site = null;
  const newer = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: null }, OPTS, io, model.callbacks);
  release('site');
  gates.site[0].reject(new Error('site failed'));
  assert.deepEqual(await Promise.all([older, newer]), [false, true]);
  assert.deepEqual(model.reverts, []);
  assert.equal(model.ui.site, null);
  // The newer successful Site write resolves the Site error.
  assert.deepEqual(model.errors, {});

  // Both the older and the newer write fail: only the newest reverts, once.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  const m2 = makeUiModel(uiOfPersisted());
  io2.failUpsertIf((params) => params.p_relation_choice !== null && params.p_relation_choice !== undefined);
  m2.ui.relation = 'near';
  const r1 = runB5RowActionCore(c2, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io2.io, m2.callbacks);
  m2.ui.relation = null;
  const r2 = runB5RowActionCore(c2, row, { kind: 'relation', relationChoice: null }, OPTS, io2.io, m2.callbacks);
  assert.deepEqual(await Promise.all([r1, r2]), [false, false]);
  assert.deepEqual(m2.reverts, [['relation', 'in']]);
  assert.equal(m2.ui.relation, 'in');
});

test('a failed Area write keeps the unsaved draft visible with its error (no rollback)', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failNext } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  failNext('upsert');
  model.ui.area = '99';
  assert.equal(await runB5RowActionCore(coordinator, persistedRow(), { kind: 'area', areaText: '99' }, OPTS, io, model.callbacks), false);
  assert.equal(model.ui.area, '99');
  assert.deepEqual(model.reverts, []);
  assert.deepEqual(model.errors, { area: 'upsert failed' });
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 25);
});

test('a successful retry clears only the corresponding error', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failNext } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow();
  failNext('site');
  failNext('upsert');
  await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, model.callbacks);
  await runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '33' }, OPTS, io, model.callbacks);
  assert.deepEqual(model.errors, { site: 'site failed', area: 'upsert failed' });
  // Retry the Site: its error clears; the Area error is untouched.
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, model.callbacks), true);
  assert.deepEqual(model.errors, { area: 'upsert failed' });
  // Retry the Area: its error clears.
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '33' }, OPTS, io, model.callbacks), true);
  assert.deepEqual(model.errors, {});
});

test('unrelated successful writes preserve outstanding errors (Site, Omit, deletion)', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failNext } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow();
  failNext('site');
  await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, model.callbacks);
  failNext('delete');
  assert.equal(await runB5RowDeleteCore(coordinator, row, io, model.callbacks), false);
  await runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, model.callbacks);
  await runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '44' }, OPTS, io, model.callbacks);
  await runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io, model.callbacks);
  assert.deepEqual(model.errors, { site: 'site failed', delete: 'delete failed' });
});

test('failed Omit and N/A writes revert to the accepted flag; a newer toggle is never overwritten', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failUpsertIf } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow();
  failUpsertIf((params) => params.p_set_omitted === true);
  model.ui.isOmitted = true;
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io, model.callbacks), false);
  assert.equal(model.ui.isOmitted, false);
  assert.deepEqual(model.errors, { omit: 'upsert failed' });

  // Table-level N/A on a row whose write fails: the row's N/A reverts.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  const m2 = makeUiModel(uiOfPersisted());
  io2.failNext('upsert');
  m2.ui.isNa = true;
  assert.equal(await runB5RowActionCore(c2, row, { kind: 'na', isNa: true }, OPTS, io2.io, m2.callbacks), false);
  assert.equal(m2.ui.isNa, false);
  assert.deepEqual(m2.errors, { na: 'upsert failed' });

  // Older Omit fails while a newer Omit toggle succeeds: no rollback.
  const c3 = new B5RowCoordinator('report-1');
  const io3 = makeIo();
  const m3 = makeUiModel(uiOfPersisted());
  io3.failNext('upsert');
  m3.ui.isOmitted = true;
  const t1 = runB5RowActionCore(c3, row, { kind: 'omit', isOmitted: true }, OPTS, io3.io, m3.callbacks);
  m3.ui.isOmitted = false;
  const t2 = runB5RowActionCore(c3, row, { kind: 'omit', isOmitted: false }, OPTS, io3.io, m3.callbacks);
  assert.deepEqual(await Promise.all([t1, t2]), [false, true]);
  assert.deepEqual(m3.reverts, []);
  assert.equal(m3.ui.isOmitted, false);
  assert.deepEqual(m3.errors, {});
  // Accepted flags follow successful writes only.
  assert.deepEqual(c3.persistedFlags(UUID_A), { isNa: false, isOmitted: false });
});

// ---------------------------------------------------------------------------
// Partial Omit / N/A failures: read-back reconciliation
// ---------------------------------------------------------------------------

/** UI model with reconciliation / uncertainty tracking. */
const makeReconcileModel = (initial: UiRow) => {
  const base = makeUiModel(initial);
  const reconciled: B5RowField[] = [];
  const uncertain: B5RowField[] = [];
  base.callbacks.onReconciled = (_key, field) => { reconciled.push(field); };
  base.callbacks.onUncertain = (_key, field) => {
    uncertain.push(field);
    base.errors[field] = `${base.errors[field] ?? ''} ${B5_UNCONFIRMED_STATE_MESSAGE}`.trim();
  };
  return { ...base, reconciled, uncertain };
};

test('read-back interpretation matches hydration (any flagged answer flags the row)', () => {
  assert.deepEqual(interpretB5RowFlags([]), { isNa: false, isOmitted: false });
  assert.deepEqual(interpretB5RowFlags([{ value_jsonb: { unit: 'ha' } }, { value_jsonb: { omitted_sensitive: true } }]), { isNa: false, isOmitted: true });
  assert.deepEqual(interpretB5RowFlags([{ value_jsonb: null }, { value_jsonb: { na: true } }, {}]), { isNa: true, isOmitted: false });
});

test('Omit upsert succeeds, metadata write fails, read-back confirms Omitted', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failMetadata, setReadBack } = makeIo();
  const model = makeReconcileModel(uiOfPersisted());
  const row = persistedRow();
  failMetadata('omit');
  setReadBack({ isNa: false, isOmitted: true });
  model.ui.isOmitted = true;
  const omit = runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io, model.callbacks);
  // A later queued edit runs only after reconciliation.
  const later = runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, model.callbacks);
  assert.deepEqual(await Promise.all([omit, later]), [false, true]);
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'omit', 'readback', 'upsert']);
  assert.deepEqual(coordinator.persistedFlags(UUID_A), { isNa: false, isOmitted: true });
  // UI keeps the database truth (Omitted), the error is retained, CTA refreshed.
  assert.equal(model.ui.isOmitted, true);
  assert.deepEqual(model.reverts, [['omit', true]]);
  assert.deepEqual(model.errors, { omit: 'omit metadata failed' });
  assert.deepEqual(model.reconciled, ['omit']);
});

test('partial N/A metadata failure is reconciled from the database', async () => {
  // Some N/A metadata reached the database: the row reads back as N/A.
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failMetadata, setReadBack } = makeIo();
  const model = makeReconcileModel(uiOfPersisted());
  failMetadata('na');
  setReadBack({ isNa: true, isOmitted: false });
  model.ui.isNa = true;
  assert.equal(await runB5RowActionCore(coordinator, persistedRow(), { kind: 'na', isNa: true }, OPTS, io, model.callbacks), false);
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'na', 'readback']);
  assert.deepEqual(coordinator.persistedFlags(UUID_A), { isNa: true, isOmitted: false });
  assert.equal(model.ui.isNa, true);
  assert.deepEqual(model.errors, { na: 'na metadata failed' });
  assert.deepEqual(model.reconciled, ['na']);

  // Nothing reached the database: the read-back reverts the UI.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  const m2 = makeReconcileModel(uiOfPersisted());
  io2.failMetadata('na');
  io2.setReadBack({ isNa: false, isOmitted: false });
  m2.ui.isNa = true;
  assert.equal(await runB5RowActionCore(c2, persistedRow(), { kind: 'na', isNa: true }, OPTS, io2.io, m2.callbacks), false);
  assert.equal(m2.ui.isNa, false);
  assert.deepEqual(m2.errors, { na: 'na metadata failed' });
});

test('failed reconciliation read-back: no restore is claimed, uncertainty is shown, retry recovers', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failMetadata, setReadBack } = makeIo();
  const model = makeReconcileModel(uiOfPersisted());
  const row = persistedRow();
  failMetadata('omit');
  setReadBack(new Error('read-back failed'));
  model.ui.isOmitted = true;
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io, model.callbacks), false);
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'omit', 'readback']);
  assert.deepEqual(model.reverts, []);
  assert.deepEqual(model.uncertain, ['omit']);
  assert.deepEqual(model.reconciled, []);
  assert.equal(model.errors.omit, `omit metadata failed ${B5_UNCONFIRMED_STATE_MESSAGE}`);
  assert.equal(model.ui.isOmitted, true);
  // Retry succeeds: the error (including the uncertainty) is cleared.
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io, model.callbacks), true);
  assert.deepEqual(model.errors, {});
  assert.deepEqual(coordinator.persistedFlags(UUID_A), { isNa: false, isOmitted: true });
});

test('reconciliation never overwrites a newer queued edit of the same field', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failMetadata, setReadBack } = makeIo();
  const model = makeReconcileModel(uiOfPersisted());
  const row = persistedRow();
  failMetadata('omit');
  setReadBack({ isNa: false, isOmitted: true });
  model.ui.isOmitted = true;
  const older = runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: true }, OPTS, io, model.callbacks);
  model.ui.isOmitted = false;
  const newer = runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: false }, OPTS, io, model.callbacks);
  assert.deepEqual(await Promise.all([older, newer]), [false, true]);
  // The read-back ran before the newer write, and did not touch the newer draft.
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'omit', 'readback', 'upsert', 'omit']);
  assert.deepEqual(model.reverts, []);
  assert.equal(model.ui.isOmitted, false);
  assert.deepEqual(coordinator.persistedFlags(UUID_A), { isNa: false, isOmitted: false });
  assert.deepEqual(model.errors, {});
});

test('failed N/A removal while the table stays N/A is visible at card level', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failMetadata, setReadBack } = makeIo();
  const rowA = persistedRow({ isNa: true });
  const rowB = persistedRow({ id: UUID_B, isNa: true });
  const ui: Record<string, { isNa: boolean }> = { [UUID_A]: { isNa: true }, [UUID_B]: { isNa: true } };
  const errorMap: Record<string, string> = {};
  const callbacks: B5RowCallbacks = {
    onSaved: (key, field) => { delete errorMap[`b5:${key}:${field}`]; },
    onError: (key, error, field) => { errorMap[`b5:${key}:${field}`] = error instanceof Error ? error.message : String(error); },
    onRevert: (key, field, value) => { if (field === 'na') ui[key].isNa = value === true; },
  };
  // Table-level N/A removal: row A's metadata write fails; A is still N/A in the database.
  failMetadata('na');
  setReadBack({ isNa: true, isOmitted: false });
  ui[UUID_A].isNa = false;
  ui[UUID_B].isNa = false;
  const results = await Promise.all([
    runB5RowActionCore(coordinator, rowA, { kind: 'na', isNa: false }, OPTS, io, callbacks),
    runB5RowActionCore(coordinator, rowB, { kind: 'na', isNa: false }, OPTS, io, callbacks),
  ]);
  assert.equal(results.filter((ok) => ok === false).length, 1);
  const failedKey = results[0] === false ? UUID_A : UUID_B;
  assert.equal(ui[failedKey].isNa, true);
  // The card-level text (rows hidden while N/A) carries the failed row's error.
  const cardText = b5ErrorTextFor([UUID_A, UUID_B], (errorKey) => errorMap[errorKey]);
  assert.equal(cardText, 'na metadata failed');
  // Row-level text for the successful row stays empty.
  const okKey = failedKey === UUID_A ? UUID_B : UUID_A;
  assert.equal(b5ErrorTextFor([okKey], (errorKey) => errorMap[errorKey]), '');
});

test('error text: field order, de-duplicated across rows, empty when none', () => {
  const lookup = (k: string) => ({
    'b5:r1:site': 'Site failed.',
    'b5:r1:area': 'Area failed.',
    'b5:r2:na': 'Site failed.',
  } as Record<string, string>)[k];
  assert.equal(b5ErrorTextFor(['r1'], lookup), 'Site failed. Area failed.');
  assert.equal(b5ErrorTextFor(['r1', 'r2'], lookup), 'Site failed. Area failed.');
  assert.equal(b5ErrorTextFor(['r3'], lookup), '');
});

// ---------------------------------------------------------------------------
// Post-persistence callback failures never change the database result
// ---------------------------------------------------------------------------

/** Callbacks whose UI / refresh steps throw, recording what was reported. */
const makeThrowingCallbacks = (throwOn: Array<keyof B5RowCallbacks>) => {
  const events: string[] = [];
  const thrower = (name: string) => { throw new Error(`${name} refresh failed`); };
  const callbacks: B5RowCallbacks = {
    onSaving: (key) => { events.push(`saving:${key}`); if (throwOn.includes('onSaving')) thrower('onSaving'); },
    onInstanceResolved: (key) => { events.push(`resolved:${key}`); if (throwOn.includes('onInstanceResolved')) thrower('onInstanceResolved'); },
    onSaved: async (key, field) => { events.push(`saved:${key}:${field}`); if (throwOn.includes('onSaved')) thrower('onSaved'); },
    onError: (key, _error, field) => { events.push(`error:${key}:${field}`); if (throwOn.includes('onError')) thrower('onError'); },
    onRevert: (key, field) => { events.push(`revert:${key}:${field}`); },
    onReconciled: async (key, field) => { events.push(`reconciled:${key}:${field}`); if (throwOn.includes('onReconciled')) thrower('onReconciled'); },
    onRemoved: (key) => { events.push(`removed:${key}`); if (throwOn.includes('onRemoved')) thrower('onRemoved'); },
    onSyncError: (key, field, error) => { events.push(`sync:${key}:${field}:${error instanceof Error ? error.message : String(error)}`); },
  };
  return { events, callbacks };
};

test('successful delete followed by a failed CTA refresh stays a successful delete', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const { events, callbacks } = makeThrowingCallbacks(['onSaved']);
  assert.equal(await runB5RowDeleteCore(coordinator, persistedRow(), io, callbacks), true);
  assert.deepEqual(calls.map((c) => c.op), ['delete']);
  assert.equal(coordinator.isDeleted(UUID_A), true);
  assert.equal(coordinator.isDeletePending(UUID_A), false);
  assert.ok(events.includes(`removed:${UUID_A}`));
  assert.ok(events.includes(`sync:${UUID_A}:delete:onSaved refresh failed`));
  assert.ok(!events.some((e) => e.startsWith('error:')));
  // A second delete request is not repeated.
  assert.equal(await runB5RowDeleteCore(coordinator, persistedRow(), io, callbacks), false);
  assert.deepEqual(calls.map((c) => c.op), ['delete']);
});

test('after a successful delete with failing callbacks, queued edits make no RPC calls', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, gates, hold, release } = makeIo();
  const { events, callbacks } = makeThrowingCallbacks(['onRemoved', 'onSaved']);
  const row = persistedRow();
  hold('delete');
  const del = runB5RowDeleteCore(coordinator, row, io, callbacks);
  await flush();
  // Edits made while the delete is in flight wait for its outcome.
  const duringArea = runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '5' }, OPTS, io, callbacks);
  const duringSite = runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, callbacks);
  release('delete');
  gates.delete[0].resolve();
  assert.deepEqual(await Promise.all([del, duringArea, duringSite]), [true, false, false]);
  // Edits after completion are rejected immediately.
  assert.equal(await runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks), false);
  assert.deepEqual(calls.map((c) => c.op), ['delete']);
  assert.equal(coordinator.isDeleted(UUID_A), true);
  assert.deepEqual(events.filter((e) => e.startsWith('sync:')), [
    `sync:${UUID_A}:delete:onRemoved refresh failed`,
    `sync:${UUID_A}:delete:onSaved refresh failed`,
  ]);
});

test('successful Area / Site / Relation writes with failing refresh keep the acknowledged values', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const { events, callbacks } = makeThrowingCallbacks(['onSaving', 'onInstanceResolved', 'onSaved']);
  const row = persistedRow();
  assert.deepEqual(await Promise.all([
    runB5RowActionCore(coordinator, row, { kind: 'area', areaText: '70' }, OPTS, io, callbacks),
    runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, callbacks),
    runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks),
  ]), [true, true, true]);
  // Each write happened exactly once; none was repeated or rolled back.
  assert.deepEqual(calls.map((c) => c.op), ['upsert', 'site', 'upsert']);
  assert.deepEqual(coordinator.persistedRow(UUID_A), { instanceId: UUID_A, linkedSiteInstanceId: SITE_2, relationChoice: 'near', area: 70 });
  assert.ok(!events.some((e) => e.startsWith('error:') || e.startsWith('revert:')));
  assert.equal(events.filter((e) => e.startsWith('sync:') && e.endsWith('onSaved refresh failed')).length, 3);
});

test('a draft creation with a failing UI callback still persists once', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const { events, callbacks } = makeThrowingCallbacks(['onInstanceResolved', 'onSaved']);
  assert.equal(await runB5RowActionCore(coordinator, draftRow(), { kind: 'site', linkedSiteInstanceId: SITE_1 }, OPTS, io, callbacks), true);
  assert.deepEqual(calls.map((c) => c.op), ['create', 'site']);
  assert.equal(coordinator.persistedRow('b5-row-draft-1')?.linkedSiteInstanceId, SITE_1);
  assert.ok(events.includes('sync:b5-row-draft-1:site:onInstanceResolved refresh failed'));
  assert.ok(!events.some((e) => e.startsWith('error:')));
});

test('real database failures keep their recovery behaviour even when callbacks throw', async () => {
  // Deletion failure: marker cleared, row kept, retry possible.
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext, failUpsertIf } = makeIo();
  const { events, callbacks } = makeThrowingCallbacks(['onError']);
  failNext('delete');
  assert.equal(await runB5RowDeleteCore(coordinator, persistedRow(), io, callbacks), false);
  assert.equal(coordinator.isDeleted(UUID_A), false);
  assert.equal(coordinator.isDeletePending(UUID_A), false);
  assert.ok(events.includes(`error:${UUID_A}:delete`));
  assert.ok(!events.some((e) => e.startsWith('removed:')));
  // Write failure: reported and rolled back to the accepted value.
  failUpsertIf((params) => params.p_relation_choice === 'near');
  assert.equal(await runB5RowActionCore(coordinator, persistedRow(), { kind: 'relation', relationChoice: 'near' }, OPTS, io, callbacks), false);
  assert.ok(events.includes(`error:${UUID_A}:relation`));
  assert.ok(events.includes(`revert:${UUID_A}:relation`));
  assert.equal(coordinator.persistedRow(UUID_A)?.relationChoice, 'in');
  // Retry of the delete succeeds.
  assert.equal(await runB5RowDeleteCore(coordinator, persistedRow(), io, callbacks), true);
  assert.deepEqual(calls.filter((c) => c.op === 'delete').length, 2);

  // Partial Omit failure: reconciliation still applies when its refresh throws.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  const cb2 = makeThrowingCallbacks(['onReconciled']);
  io2.failMetadata('omit');
  io2.setReadBack({ isNa: false, isOmitted: true });
  assert.equal(await runB5RowActionCore(c2, persistedRow(), { kind: 'omit', isOmitted: true }, OPTS, io2.io, cb2.callbacks), false);
  assert.deepEqual(c2.persistedFlags(UUID_A), { isNa: false, isOmitted: true });
  assert.ok(cb2.events.includes(`sync:${UUID_A}:omit:onReconciled refresh failed`));
  assert.ok(cb2.events.includes(`revert:${UUID_A}:omit`));
});

// ---------------------------------------------------------------------------
// P2B.1: Area numeric input contract (shared parser, exact transport, blur)
// ---------------------------------------------------------------------------

const areaRun = (coordinator: InstanceType<typeof B5RowCoordinator>, row: B5RowLike, text: string, io: B5RowIo, callbacks?: B5RowCallbacks) => (
  runB5RowActionCore(coordinator, row, { kind: 'area', areaText: text }, OPTS, io, callbacks)
);

test('Area: comma, dot and valid space grouping', () => {
  const cases: Array<[string, number]> = [
    ['12345', 12345], ['12 345', 12345], ['12 345,678', 12345.678], ['12 345.678', 12345.678],
    ['3,5', 3.5], ['3.5', 3.5], ['1\u00a0234,5', 1234.5], ['1\u202f234', 1234],
  ];
  for (const [text, value] of cases) assert.deepEqual(resolveB5AreaCommit(text), { kind: 'value', value }, text);
});

test('Area: zero, empty and high fractional precision', () => {
  assert.deepEqual(resolveB5AreaCommit('0'), { kind: 'value', value: 0 });
  assert.deepEqual(resolveB5AreaCommit('0,000'), { kind: 'value', value: 0 });
  assert.deepEqual(resolveB5AreaCommit('0,001'), { kind: 'value', value: 0.001 });
  assert.deepEqual(resolveB5AreaCommit('12,345678901234'), { kind: 'value', value: 12.345678901234 });
  assert.deepEqual(resolveB5AreaCommit(''), { kind: 'empty' });
  assert.deepEqual(resolveB5AreaCommit('   '), { kind: 'empty' });
  // Existing permissive negative policy is unchanged (no new B5 restriction).
  assert.deepEqual(resolveB5AreaCommit('-5'), { kind: 'value', value: -5 });
  // Zero is persisted as a value, never as a clear.
  const plan = planB5RowSave({ kind: 'area', areaText: '0,000' }, stateOf(), OPTS);
  assert.equal(plan.kind, 'upsert');
  assert.equal((plan as { params: B5UpsertParams }).params.p_area_numeric, 0);
  assert.equal((plan as { params: B5UpsertParams }).params.p_clear_area, undefined);
});

test('Area: invalid syntax and unrepresentable values are rejected', () => {
  for (const text of ['12 34', '1.234,56', 'abc', '3,', '1e3', '1,2,3', '12abc', '-']) {
    assert.deepEqual(resolveB5AreaCommit(text), { kind: 'invalid', message: B5_AREA_INVALID_MESSAGE }, text);
  }
  assert.deepEqual(resolveB5AreaCommit('9007199254740993'), { kind: 'invalid', message: B5_AREA_PRECISION_MESSAGE });
  assert.deepEqual(resolveB5AreaCommit('0,1000000000000000055511'), { kind: 'invalid', message: B5_AREA_PRECISION_MESSAGE });
});

test('Area: invalid input makes no RPC, creates no instance and reports a failed validation', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const model = makeUiModel({ site: null, relation: null, area: '', isNa: false, isOmitted: false });
  model.ui.area = '12 34';
  assert.equal(await areaRun(coordinator, draftRow(), '12 34', io, model.callbacks), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(model.errors, { area: B5_AREA_INVALID_MESSAGE });
  assert.equal(model.ui.area, '12 34');
  assert.deepEqual(model.reverts, []);
  assert.equal(coordinator.persistedRow('b5-row-draft-1')?.instanceId, null);
});

test('Area: the accepted value survives an invalid or failed edit', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls, failNext } = makeIo();
  const row = persistedRow({ hydratedAreaText: '25' });
  assert.equal(await areaRun(coordinator, row, 'abc', io), false);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 25);
  assert.equal(calls.length, 0);
  failNext('upsert');
  assert.equal(await areaRun(coordinator, row, '30,5', io), false);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 25);
  assert.equal(ofOp(calls, 'upsert')[0].params.p_area_numeric, 30.5);
});

test('Area: accepted state is never seeded from a dirty Area draft', async () => {
  // Hydrated 25, uncommitted draft 99: a Site action first must not promote 99.
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const dirty = persistedRow({ area: '99', hydratedAreaText: '25' });
  await runB5RowActionCore(coordinator, dirty, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 25);
  assert.deepEqual(calls.map((c) => c.op), ['site']);

  // Hydrated empty, dirty draft 50: clearing the Relation with no Site sees an
  // empty accepted Area (the uncommitted 50 is not treated as persisted).
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  const dirtyEmpty = persistedRow({ linkedSiteInstanceId: null, area: '50', hydratedAreaText: '' });
  await runB5RowActionCore(c2, dirtyEmpty, { kind: 'relation', relationChoice: null }, OPTS, io2.io);
  assert.equal(ofOp(io2.calls, 'upsert')[0].params.p_clear_row, true);
  assert.equal(c2.persistedRow(UUID_A)?.area, null);
  // The draft is persisted only by its own commit.
  assert.equal(await areaRun(c2, dirtyEmpty, '50', io2.io), true);
  assert.equal(ofOp(io2.calls, 'upsert')[1].params.p_area_numeric, 50);
  assert.equal(c2.persistedRow(UUID_A)?.area, 50);
});

test('Area: area-only clear preserves Site, Relation and the instance', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const row = persistedRow({ hydratedAreaText: '25' });
  assert.equal(await areaRun(coordinator, row, '', io), true);
  assert.deepEqual(calls, [{ op: 'upsert', instanceId: UUID_A, params: { p_clear_area: true } }]);
  assert.deepEqual(coordinator.persistedRow(UUID_A), { instanceId: UUID_A, linkedSiteInstanceId: SITE_1, relationChoice: 'in', area: null });
  // A second blur on the now-empty field writes nothing (untouched).
  assert.equal(await areaRun(coordinator, row, '', io), true);
  assert.equal(calls.length, 1);
});

test('Area: clearing an untouched draft creates no instance', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  assert.equal(await areaRun(coordinator, draftRow(), '', io), true);
  assert.equal(await areaRun(coordinator, draftRow(), '   ', io), true);
  assert.deepEqual(calls, []);
});

test('Area: trusted hydrated exponent values stay valid and untouched', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow({ area: '1e-7', hydratedAreaText: '1e-7' });
  assert.deepEqual(resolveB5AreaCommit('1e-7', '1e-7'), { kind: 'value', value: 1e-7 });
  // Blur without editing: accepted value, no write, no error.
  assert.equal(await areaRun(coordinator, row, '1e-7', io, model.callbacks), true);
  assert.deepEqual(calls, []);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 1e-7);
  assert.deepEqual(model.errors, {});
  // Editing it into a different exponent form is user input: rejected.
  assert.equal(await areaRun(coordinator, row, '1e-8', io, model.callbacks), false);
  assert.deepEqual(model.errors, { area: B5_AREA_INVALID_MESSAGE });
  assert.deepEqual(calls, []);
});

test('Area: rapid commits keep the existing queue order', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const row = persistedRow({ hydratedAreaText: '25' });
  assert.deepEqual(await Promise.all([
    areaRun(coordinator, row, '1 000,5', io),
    areaRun(coordinator, row, '2 000.25', io),
    areaRun(coordinator, row, '0,001', io),
  ]), [true, true, true]);
  assert.deepEqual(ofOp(calls, 'upsert').map((u) => u.params.p_area_numeric), [1000.5, 2000.25, 0.001]);
  assert.equal(coordinator.persistedRow(UUID_A)?.area, 0.001);
});

test('Area: correcting an invalid or failed draft clears only the Area error', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, failNext } = makeIo();
  const model = makeUiModel(uiOfPersisted());
  const row = persistedRow({ hydratedAreaText: '25' });
  failNext('site');
  await runB5RowActionCore(coordinator, row, { kind: 'site', linkedSiteInstanceId: SITE_2 }, OPTS, io, model.callbacks);
  await areaRun(coordinator, row, 'abc', io, model.callbacks);
  assert.deepEqual(model.errors, { site: 'site failed', area: B5_AREA_INVALID_MESSAGE });
  // Unrelated successful writes keep the Area error.
  await runB5RowActionCore(coordinator, row, { kind: 'relation', relationChoice: 'near' }, OPTS, io, model.callbacks);
  await runB5RowActionCore(coordinator, row, { kind: 'omit', isOmitted: false }, OPTS, io, model.callbacks);
  assert.deepEqual(model.errors, { site: 'site failed', area: B5_AREA_INVALID_MESSAGE });
  // Correction persists and clears only the Area error.
  assert.equal(await areaRun(coordinator, row, '12,5', io, model.callbacks), true);
  assert.deepEqual(model.errors, { site: 'site failed' });

  // Correcting back to the accepted value: no write, Area error cleared.
  const c2 = new B5RowCoordinator('report-1');
  const io2 = makeIo();
  const m2 = makeUiModel(uiOfPersisted());
  await areaRun(c2, row, 'abc', io2.io, m2.callbacks);
  assert.deepEqual(m2.errors, { area: B5_AREA_INVALID_MESSAGE });
  assert.equal(await areaRun(c2, row, '25', io2.io, m2.callbacks), true);
  assert.deepEqual(io2.calls, []);
  assert.deepEqual(m2.errors, {});
});

test('Area: invalid on a new draft, then emptied: the Area error clears with zero persistence calls', async () => {
  const coordinator = new B5RowCoordinator('report-1');
  const { io, calls } = makeIo();
  const model = makeUiModel({ site: null, relation: null, area: '', isNa: false, isOmitted: false });
  const saved: string[] = [];
  const callbacks: B5RowCallbacks = {
    ...model.callbacks,
    onSaving: (key, field) => { saved.push(`saving:${key}:${field}`); },
    onSaved: (key, field) => { saved.push(`saved:${key}:${field}`); },
  };
  // An unrelated outstanding error on the same row must be preserved.
  model.errors.site = 'site failed';
  const row = draftRow();
  // 1-2. Invalid Area on a new draft: validation error.
  assert.equal(await areaRun(coordinator, row, '12 34', io, callbacks), false);
  assert.deepEqual(model.errors, { site: 'site failed', area: B5_AREA_INVALID_MESSAGE });
  // 3. Clear the Area completely and commit again.
  assert.equal(await areaRun(coordinator, row, '', io, callbacks), true);
  // 4. Only the Area error is resolved.
  assert.deepEqual(model.errors, { site: 'site failed' });
  // Zero persistence calls throughout: no instance, no RPC, no save, no refresh.
  assert.deepEqual(calls, []);
  assert.deepEqual(saved, []);
  assert.equal(coordinator.persistedRow('b5-row-draft-1')?.instanceId, null);
  assert.equal(coordinator.resolvedInstanceId('b5-row-draft-1'), null);
});
