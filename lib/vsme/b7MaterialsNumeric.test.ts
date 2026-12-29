/**
 * Tests for lib/vsme/b7MaterialsNumeric.ts (P5A.2b, B7 Relevant Materials).
 *
 *   node --test lib/vsme/b7MaterialsNumeric.test.ts
 *
 * Persistence is an in-memory store emulating the repository RPCs:
 * - save_b7_relevant_material_answer: a NULL / empty p_name_text DELETES the
 *   name answer; a value + unit writes one branch and deletes the other;
 *   p_clear_numeric deletes both branches; numeric / name upserts strip na and
 *   omitted_sensitive from the written answer;
 * - update_b7_relevant_material_row_context: axis duplicate validation;
 * - recalculate_b7_relevant_material_totals: the APPROVED P5A.2b semantics
 *   (stored omitted values included, N/A excluded, an omitted input without a
 *   value makes the total NULL, derived omitted when any branch input is
 *   omitted, derived na removed on upsert);
 * - save_b7_relevant_materials_table_na: atomic, recomputes on removal.
 * Ordering goes through the real NumericCommitCoordinator, wired like the
 * Materials chain in VsmeSectionClient (one report-keyed chain).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import type { B7MaterialPersistedAnswer, B7MaterialPersistedRow, B7MaterialRowState, B7MaterialConcealToken } from './b7MaterialsNumeric';
import type { B7Unit } from './b7WasteNumeric';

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
const m: typeof import('./b7MaterialsNumeric') = await import('./b7MaterialsNumeric.ts');
// @ts-expect-error -- see above.
const waste: typeof import('./b7WasteNumeric') = await import('./b7WasteNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const enterMod: typeof import('../numericEnterKey') = await import('../numericEnterKey.ts');

const { NumericCommitCoordinator, NUMERIC_INPUT_INVALID_MESSAGE, NUMERIC_INPUT_PRECISION_MESSAGE, planNumericCommitSettlement } = commitMod;
const { handleNumericEnterKey, numericEnterDecision } = enterMod;
const { applyB7TableNaResult, b7RowAfterTableNa, b7RowsAfterDelete, b7WasteTableNaActive, runB7RowDelete, runB7TableNaToggle, B7_ANSWER_STATE_BLOCKED_MESSAGE, B7_NEGATIVE_MESSAGE, B7_SELECT_UNIT_MESSAGE } = waste;

const R1 = 'report-1';
const R2 = 'report-2';
const CHAIN = 'b7:relevant-materials';

// --- In-memory store ----------------------------------------------------------

type Kind = 'name' | 'mass' | 'volume';
type StoredAnswer = { valueText?: string | null; valueNumeric?: number | null; unit?: string | null; jsonb: Record<string, unknown>; seq: number };
type Derived = { valueNumeric: number | null; unit: string; jsonb: Record<string, unknown> } | null;

const makeStore = () => {
  const instances = new Map<string, { axis: string; label: string | null }>();
  const answers = new Map<string, StoredAnswer>();
  const derived: { mass: Derived; volume: Derived } = { mass: null, volume: null };
  const calls: string[] = [];
  /** op -> remaining failures; 'uncertain:<op>' commits but reports failure. */
  const failures = new Map<string, number>();
  let seq = 0;
  let created = 0;
  const key = (instanceId: string, kind: Kind) => `${instanceId}:${kind}`;
  const shouldFail = (op: string) => {
    const left = failures.get(op) ?? 0;
    if (left <= 0) return false;
    failures.set(op, left - 1);
    return true;
  };
  const strip = (jsonb: Record<string, unknown>) => {
    const next = { ...jsonb };
    delete next.na;
    delete next.omitted_sensitive;
    return next;
  };
  const failNext = (op: string, times = 1) => failures.set(op, times);

  const recompute = () => {
    const rows = [...answers.entries()].filter(([k]) => !k.endsWith(':name'));
    const totals = { mass: { sum: null as number | null, has: false, omittedMissing: false, omitted: false }, volume: { sum: null as number | null, has: false, omittedMissing: false, omitted: false } };
    for (const [k, a] of rows) {
      const branch = k.endsWith(':mass') ? 'mass' : 'volume';
      const t = totals[branch];
      if (a.jsonb.omitted_sensitive === true) t.omitted = true;
      if (a.jsonb.na === true) continue;
      t.has = true;
      if (a.jsonb.omitted_sensitive === true && a.valueNumeric == null) t.omittedMissing = true;
      if (a.valueNumeric != null) {
        const value = branch === 'mass' && String(a.unit ?? '').toLowerCase() === 'kg' ? a.valueNumeric / 1000 : a.valueNumeric;
        t.sum = (t.sum ?? 0) + value;
      }
    }
    for (const branch of ['mass', 'volume'] as const) {
      const t = totals[branch];
      const existing = derived[branch]?.jsonb ?? {};
      derived[branch] = {
        valueNumeric: t.has && !t.omittedMissing ? t.sum : null,
        unit: branch === 'mass' ? 't' : 'm3',
        jsonb: { ...strip(existing), source: 'system', derived: true, derived_from: 'B7_RELEVANT_MATERIALS_TABLE', ...(t.omitted ? { omitted_sensitive: true } : {}) },
      };
    }
  };

  const io = {
    async create(): Promise<string | null> {
      calls.push('create');
      if (shouldFail('create')) return null;
      created += 1;
      const id = `00000000-0000-4000-8000-${String(created).padStart(12, '0')}`;
      instances.set(id, { axis: `material_${id}`, label: null });
      return id;
    },
    async updateContext(instanceId: string, name: string): Promise<'ok' | 'duplicate' | 'failed'> {
      calls.push(`context:${name}`);
      if (shouldFail('context')) return 'failed';
      const axis = name ? name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || `material_${instanceId}` : `material_${instanceId}`;
      for (const [id, instance] of instances) if (id !== instanceId && instance.axis.toLowerCase() === axis) return 'duplicate';
      instances.set(instanceId, { axis, label: name || 'Material 1' });
      return 'ok';
    },
    async save(instanceId: string, p: { name: string | null; value?: number | null; unit?: string | null; clear?: boolean }): Promise<boolean> {
      calls.push(`save:${p.name ?? 'NULL'}:${p.clear ? 'clear' : `${p.value ?? 'null'}:${p.unit ?? 'null'}`}`);
      const uncertain = shouldFail('uncertain:save');
      if (!uncertain && shouldFail('save')) return false;
      if (!instances.has(instanceId)) return false;
      const name = String(p.name ?? '').trim();
      if (!name) answers.delete(key(instanceId, 'name'));
      else {
        const existing = answers.get(key(instanceId, 'name'));
        answers.set(key(instanceId, 'name'), { valueText: name, jsonb: { ...strip(existing?.jsonb ?? {}), source: 'user' }, seq: ++seq });
      }
      if (p.clear) {
        answers.delete(key(instanceId, 'mass'));
        answers.delete(key(instanceId, 'volume'));
        return !uncertain;
      }
      if (p.value == null && !p.unit) return !uncertain;
      const branch: Kind = p.unit === 'm3' ? 'volume' : 'mass';
      const other: Kind = branch === 'mass' ? 'volume' : 'mass';
      const existing = answers.get(key(instanceId, branch));
      answers.set(key(instanceId, branch), { valueNumeric: p.value ?? null, unit: p.unit ?? null, jsonb: { ...strip(existing?.jsonb ?? {}), source: 'user' }, seq: ++seq });
      answers.delete(key(instanceId, other));
      return !uncertain;
    },
    async omit(instanceId: string, branch: 'mass' | 'volume', unit: B7Unit, next: boolean): Promise<boolean> {
      calls.push(`omit:${branch}:${next}`);
      const uncertain = shouldFail('uncertain:omit');
      if (!uncertain && shouldFail('omit')) return false;
      const existing = answers.get(key(instanceId, branch));
      if (existing) {
        const jsonb = { ...existing.jsonb };
        if (next) { jsonb.omitted_sensitive = true; delete jsonb.na; } else delete jsonb.omitted_sensitive;
        answers.set(key(instanceId, branch), { ...existing, jsonb });
      } else if (next) {
        answers.set(key(instanceId, branch), { valueNumeric: null, unit, jsonb: { omitted_sensitive: true }, seq: ++seq });
      }
      return !uncertain;
    },
    async deleteRow(instanceId: string): Promise<boolean> {
      calls.push('delete');
      if (shouldFail('delete')) return false;
      for (const kind of ['name', 'mass', 'volume'] as const) answers.delete(key(instanceId, kind));
      return instances.delete(instanceId);
    },
    async recompute(): Promise<boolean> {
      calls.push('recompute');
      if (shouldFail('recompute')) return false;
      recompute();
      return true;
    },
    async tableNa(next: boolean): Promise<boolean> {
      calls.push(`tableNa:${next}`);
      if (shouldFail('tableNa')) return false;
      for (const [k, a] of answers) {
        const jsonb = { ...a.jsonb };
        if (next) { delete jsonb.omitted_sensitive; jsonb.na = true; } else delete jsonb.na;
        answers.set(k, { ...a, jsonb });
      }
      if (next) {
        for (const branch of ['mass', 'volume'] as const) {
          const d = derived[branch];
          const jsonb = { ...(d?.jsonb ?? {}) };
          delete jsonb.omitted_sensitive;
          jsonb.na = true;
          derived[branch] = { valueNumeric: d?.valueNumeric ?? null, unit: d?.unit ?? (branch === 'mass' ? 't' : 'm3'), jsonb };
        }
      } else {
        for (const branch of ['mass', 'volume'] as const) {
          const d = derived[branch];
          if (d) { const jsonb = { ...d.jsonb }; delete jsonb.na; derived[branch] = { ...d, jsonb }; }
        }
        recompute(); // the RPC's own internal recompute
      }
      return true;
    },
    async readBack(instanceId: string): Promise<B7MaterialPersistedRow | null> {
      calls.push('readBack');
      if (shouldFail('readBack')) return null;
      const instance = instances.get(instanceId);
      if (!instance) return null;
      return m.interpretB7MaterialRow(instance.label, persistedAnswers(instanceId));
    },
  };
  const persistedAnswers = (instanceId: string): B7MaterialPersistedAnswer[] => (['name', 'mass', 'volume'] as const).flatMap((kind) => {
    const a = answers.get(key(instanceId, kind));
    return a ? [{ kind, valueText: a.valueText ?? null, valueNumeric: a.valueNumeric ?? null, unit: a.unit ?? null, isNa: a.jsonb.na === true, isOmitted: a.jsonb.omitted_sensitive === true, updatedAt: new Date(1_700_000_000_000 + a.seq * 1000).toISOString() }] : [];
  });
  const writeCalls = () => calls.filter((c) => !c.startsWith('readBack'));
  return { instances, answers, derived, calls, writeCalls, io, failNext, persistedAnswers, key, failures, otherOmittedB7: false, summaryCalls: 0,
    summary: {
      catalogQuestionId: 'q-summary',
      lookup: async (): Promise<{ id: string | null; error: unknown }> => ({ id: 'q-summary', error: null }),
      persisted: null as string[] | null,
      afterPersist: undefined as undefined | (() => Promise<void> | void),
    },
  };
};
type Store = ReturnType<typeof makeStore>;

// --- Harness wired like the Materials chain in VsmeSectionClient --------------

type Row = {
  rowId: string;
  instanceId: string | null;
  materialName: string;
  unsavedLabel?: boolean;
  unit: string;
  amount: string;
  amountUnit?: string;
  issue?: 'ambiguous' | 'unconfirmed' | null;
  isNa?: boolean;
  isOmitted?: boolean;
};

const toState = (row: Row, tableNa: boolean): B7MaterialRowState => {
  const unit = waste.normalizeB7Unit(row.unit);
  const amount = row.amount.trim();
  return {
    instanceId: row.instanceId,
    name: row.materialName.trim(),
    hasUnsavedLabel: row.unsavedLabel === true,
    unit,
    amount: amount ? { text: amount, unit: (waste.normalizeB7Unit(row.amountUnit) || unit) as B7Unit } : null,
    issue: row.issue ?? null,
    isNa: row.isNa === true,
    isOmitted: row.isOmitted === true,
    tableNa,
  };
};

const makeApp = (store: Store, options: { reportId?: string; rows?: Row[]; tableNa?: boolean } = {}) => {
  const app = {
    active: options.reportId ?? R1,
    reportId: options.reportId ?? R1,
    rows: options.rows ?? [{ rowId: 'placeholder-1', instanceId: null, materialName: '', unit: '', amount: '' }] as Row[],
    drafts: new Map<string, string>(),
    feedback: new Map<string, string>(),
    tableNa: { reportId: options.reportId ?? R1, na: options.tableNa === true } as { reportId: string | null; na: boolean },
    syncErrorFor: null as string | null,
    tokens: [] as B7MaterialConcealToken[],
    seq: 0,
    nameGen: new Map<string, number>(),
    /** Derived totals as the client holds them: replaced only by a successful recompute + refresh. */
    derivedSeen: JSON.parse(JSON.stringify(store.derived)) as Store['derived'],
    /** ListOfOmittedDisclosures... as the client last synchronized it (section codes). */
    summary: [] as string[],
  };
  const coordinator = new NumericCommitCoordinator({ beforeQueuedOperation: () => new Promise<void>((resolve) => setImmediate(resolve)) });
  const isActive = (r: string) => app.active === r;
  const known = (r: string) => app.tableNa.reportId === r;
  const tableNaFor = (r: string) => !known(r) || app.tableNa.na;
  const latest = (rowId: string) => app.rows.find((row) => row.rowId === rowId) ?? null;
  const patch = (r: string, rowId: string, p: Partial<Row>) => {
    if (!isActive(r)) return;
    app.rows = app.rows.map((row) => (row.rowId === rowId ? { ...row, ...p } : row));
  };
  const draftKey = (rowId: string, field: string) => NumericCommitCoordinator.key(app.reportId, `b7mat:${rowId}:${field}`);
  const noteSync = (r: string, admissionSeq: number, syncFailed: boolean) => {
    if (!isActive(r)) return;
    app.syncErrorFor = syncFailed ? r : null;
    if (!syncFailed) app.tokens = m.b7MaterialTokensAfterRefresh(app.tokens, r, admissionSeq);
  };
  /**
   * syncOmittedSensitiveSummary emulation: reads EVERY persisted answer of the
   * report with omitted_sensitive (raw and derived) -- never local row flags.
   */
  const syncSummary = async (r: string) => {
    store.summaryCalls += 1;
    // The REAL outcome logic (runOmittedSummarySync); only persistence is emulated.
    const run = m.runOmittedSummarySync({
      catalogQuestionId: store.summary.catalogQuestionId,
      lookupQuestionId: () => store.summary.lookup(),
      isViewActive: () => isActive(r),
      persist: async () => {
        if (store.failures.get('summary')) {
          store.failures.set('summary', (store.failures.get('summary') ?? 1) - 1);
          throw new Error('summary persistence failed');
        }
        const omitted = [...store.answers.values()].some((a) => a.jsonb.omitted_sensitive === true)
          || Object.values(store.derived).some((d) => d?.jsonb.omitted_sensitive === true)
          || store.otherOmittedB7;
        const persisted = omitted ? ['B7'] : [];
        store.summary.persisted = persisted;
        await store.summary.afterPersist?.();
        return () => { app.summary = persisted; };
      },
    });
    // syncB7MaterialOmittedSummaryFor (P5A.2h): the actual outcome.
    try { return (await run) === true; } catch { return false; }
  };
  const recomputeFor = async (r: string) => {
    if (tableNaFor(r)) return true;
    const ok = await store.io.recompute();
    if (ok && isActive(r)) app.derivedSeen = JSON.parse(JSON.stringify(store.derived));
    return ok;
  };
  const enqueue = (op: (r: string, admissionSeq: number) => Promise<void>) => {
    const r = app.reportId;
    const admissionSeq = app.seq;
    return coordinator.enqueue(r, CHAIN, async () => {
      if (!isActive(r)) return;
      await op(r, admissionSeq);
    }).catch(() => undefined);
  };
  const ensureInstance = (rowId: string) => async () => {
    const r = app.reportId;
    const existing = latest(rowId)?.instanceId;
    if (existing) return existing;
    const id = await store.io.create();
    if (id) patch(r, rowId, { instanceId: id });
    return id;
  };
  const amountIo = (r: string, rowId: string) => ({
    ensureInstance: ensureInstance(rowId),
    save: (id: string, w: { name: string | null; value: number; unit: B7Unit }) => store.io.save(id, { name: w.name, value: w.value, unit: w.unit }),
    clear: (id: string, name: string | null) => store.io.save(id, { name, clear: true }),
    readBack: (id: string) => store.io.readBack(id),
    recompute: () => recomputeFor(r),
  });
  const applyWrite = (r: string, rowId: string, admissionSeq: number, result: import('./b7MaterialsNumeric').B7MaterialWriteResult) => {
    if (result.kind === 'saved') {
      patch(r, rowId, { instanceId: result.instanceId, amount: result.amount?.text ?? '', amountUnit: result.amount?.unit, ...(result.amount ? { unit: result.amount.unit } : {}) });
      noteSync(r, admissionSeq, result.syncFailed);
      return { status: 'saved' as const };
    }
    if (result.kind === 'unchanged') return { status: 'saved' as const };
    if (result.kind === 'skipped') return { status: 'skipped' as const };
    if (result.kind === 'unconfirmed') {
      patch(r, rowId, { instanceId: result.instanceId, issue: 'unconfirmed' });
      noteSync(r, admissionSeq, result.syncFailed);
      return { status: 'not_saved' as const };
    }
    if (result.kind === 'not_saved' && result.confirmed) {
      const c = result.confirmed;
      patch(r, rowId, { materialName: c.name, unsavedLabel: c.unsavedLabel !== null, amount: c.amount?.text ?? '', amountUnit: c.amount?.unit, issue: c.issue, isOmitted: c.isOmitted, ...(c.amount ? { unit: c.unit } : {}) });
    }
    return { status: 'not_saved' as const };
  };

  const api = {
    app,
    coordinator,
    idle: () => coordinator.enqueue(app.reportId, CHAIN, async () => undefined).catch(() => undefined),
    /** The client's total presentation for one branch of the active report (VsmeSectionClient b7MaterialTotalPresentationFor). */
    present(branch: 'mass' | 'volume') {
      return m.b7MaterialTotalPresentation({
        derivedOmitted: app.derivedSeen[branch]?.jsonb.omitted_sensitive === true,
        derivedNa: app.derivedSeen[branch]?.jsonb.na === true,
        branchHasOmittedRow: app.rows.some((row) => m.b7MaterialRowProtectsBranch(toState(row, false), branch)),
        pending: m.b7MaterialBranchPending(app.tokens, app.active, branch),
        ready: true,
      });
    },
    /** reconcileB7MaterialRow: read back only; releases the row's unconfirmed tokens. */
    reconcile(rowId: string) {
      return enqueue(async (target) => {
        const row = latest(rowId);
        if (!row?.instanceId) return;
        const c = await store.io.readBack(row.instanceId);
        if (!c || !isActive(target)) return;
        patch(target, rowId, { materialName: c.name, unsavedLabel: c.unsavedLabel !== null, amount: c.amount?.text ?? '', amountUnit: c.amount?.unit, issue: c.issue, isOmitted: c.isOmitted, ...(c.amount ? { unit: c.unit } : {}) });
        app.tokens = m.b7MaterialTokensAfterRowConfirmed(app.tokens, target, rowId);
      });
    },
    /** Client hydration of one persisted row (P5A.2c unsaved-label recovery). */
    hydrateRow(rowId: string, instanceId: string) {
      const p = m.interpretB7MaterialRow(store.instances.get(instanceId)?.label, store.persistedAnswers(instanceId));
      const row: Row = {
        rowId, instanceId, materialName: p.name, unsavedLabel: p.unsavedLabel !== null,
        unit: p.unit, amount: p.amount?.text ?? '', amountUnit: p.amount?.unit, issue: p.issue, isNa: p.isNa, isOmitted: p.isOmitted,
      };
      app.rows = app.rows.some((r) => r.rowId === rowId) ? app.rows.map((r) => (r.rowId === rowId ? row : r)) : [...app.rows, row];
      if (p.unsavedLabel) {
        if (!app.drafts.has(draftKey(rowId, 'name'))) app.drafts.set(draftKey(rowId, 'name'), p.unsavedLabel);
        app.feedback.set(draftKey(rowId, 'name'), m.B7_MATERIAL_NAME_UNSAVED_MESSAGE);
      }
      return row;
    },
    switchReport(next: string) {
      app.active = next;
      app.reportId = next;
    },
    editAmount(rowId: string, text: string) {
      coordinator.noteEdit(app.reportId, `b7mat:${rowId}:amount`);
      app.drafts.set(draftKey(rowId, 'amount'), text);
    },
    editName(rowId: string, text: string) {
      const k = draftKey(rowId, 'name');
      app.nameGen.set(k, (app.nameGen.get(k) ?? 0) + 1);
      app.drafts.set(k, text);
    },
    /** commitB7MaterialAmount */
    commitAmount(rowId: string, raw: string) {
      const r = app.reportId;
      const k = draftKey(rowId, 'amount');
      if (!app.drafts.has(k)) return null;
      const row = latest(rowId);
      if (!row) return null;
      const resolution = m.resolveB7MaterialAmountCommit(raw, row.amount);
      if (resolution.kind === 'invalid') {
        app.feedback.set(k, resolution.message);
        return null;
      }
      const admissionSeq = app.seq;
      let outcome: import('./b7MaterialsNumeric').B7MaterialWriteResult | null = null;
      const { done } = coordinator.commit({
        reportId: r,
        questionId: `b7mat:${rowId}:amount`,
        chainQuestionId: CHAIN,
        rawText: raw,
        acceptedText: row.amount,
        directAdmission: false,
        isReportActive: isActive,
        write: async (canonical) => {
          const current = latest(rowId);
          outcome = await m.runB7MaterialAmountCommit(current ? toState(current, tableNaFor(r)) : null, canonical, amountIo(r, rowId));
          return applyWrite(r, rowId, admissionSeq, outcome);
        },
      });
      return done?.then((result) => {
        if (!isActive(r)) return result;
        if (planNumericCommitSettlement(result).clearDraft) app.drafts.delete(k);
        const settled = outcome as import('./b7MaterialsNumeric').B7MaterialWriteResult | null;
        if (result.latest && settled?.kind === 'refused') app.feedback.set(k, settled.message);
        return result;
      }) ?? null;
    },
    /** commitB7MaterialName */
    commitName(rowId: string, raw: string) {
      const r = app.reportId;
      const k = draftKey(rowId, 'name');
      if (!app.drafts.has(k)) return Promise.resolve(null);
      const generation = app.nameGen.get(k) ?? 0;
      let out: import('./b7MaterialsNumeric').B7MaterialNameResult | null = null;
      return enqueue(async () => {
        const current = latest(rowId);
        out = await m.runB7MaterialNameCommit(current ? toState(current, tableNaFor(r)) : null, raw, {
          ensureInstance: ensureInstance(rowId),
          updateContext: (id, name) => store.io.updateContext(id, name),
          saveName: (id, name) => store.io.save(id, { name }),
          readBack: (id) => store.io.readBack(id),
        });
        if (!isActive(r)) return;
        const isLatest = (app.nameGen.get(k) ?? 0) === generation;
        if (out.kind === 'saved') {
          patch(r, rowId, { instanceId: out.instanceId, materialName: out.name, unsavedLabel: false });
          if (isLatest) app.drafts.delete(k);
        } else if (out.kind === 'unchanged') {
          if (isLatest) app.drafts.delete(k);
        } else if (out.kind === 'partial') {
          patch(r, rowId, { materialName: out.confirmed.name });
          app.feedback.set(k, m.B7_MATERIAL_NAME_PARTIAL_MESSAGE);
        } else if (out.kind === 'unconfirmed') {
          patch(r, rowId, { instanceId: out.instanceId, issue: 'unconfirmed' });
          app.feedback.set(k, m.B7_MATERIAL_NAME_SAVE_FAILED_MESSAGE);
        } else if (out.kind === 'refused') {
          app.feedback.set(k, out.message);
        }
      }).then(() => out);
    },
    /** requestB7MaterialUnitChange */
    unitChange(rowId: string, unit: string) {
      const k = draftKey(rowId, 'amount');
      const row = latest(rowId);
      const draft = app.drafts.get(k);
      if (row && draft !== undefined && m.resolveB7MaterialAmountCommit(draft, row.amount).kind === 'invalid') {
        app.feedback.set(draftKey(rowId, 'unit'), m.B7_MATERIAL_UNIT_PENDING_MESSAGE);
        return Promise.resolve();
      }
      return enqueue(async (target, admissionSeq) => {
        const current = latest(rowId);
        if (!current) return;
        const state = toState(current, tableNaFor(target));
        const plan = m.planB7MaterialUnitChange(state, unit, app.drafts.has(k));
        if (plan.kind === 'refused') { app.feedback.set(draftKey(rowId, 'unit'), plan.message); return; }
        if (plan.kind === 'unchanged') return;
        if (plan.kind === 'local') { patch(target, rowId, { unit: plan.unit }); return; }
        const result = await m.runB7MaterialUnitChange(state, plan, amountIo(target, rowId));
        applyWrite(target, rowId, admissionSeq, result);
        if (result.kind === 'not_saved') app.feedback.set(draftKey(rowId, 'unit'), m.B7_MATERIAL_UNIT_CHANGE_FAILED_MESSAGE);
      });
    },
    /** toggleB7MaterialRowOmitted (P5A.2d token lifecycle, same production helpers). */
    omit(rowId: string, next: boolean, allowOmit = true) {
      const r = app.reportId;
      const tokenId = ++app.seq;
      app.tokens = [...app.tokens, m.b7MaterialOmitRequestToken(tokenId, r, rowId)];
      const release = () => { app.tokens = m.b7MaterialTokenReleased(app.tokens, tokenId); };
      let started = false;
      let out: import('./b7MaterialsNumeric').B7MaterialOmitResult | null = null;
      return enqueue(async (target, admissionSeq) => {
        started = true;
        const current = latest(rowId);
        out = await m.runB7MaterialOmitToggle(current ? toState(current, tableNaFor(target)) : null, next, allowOmit, {
          beforePersist: (branch) => { app.tokens = m.b7MaterialTokenNarrowed(app.tokens, tokenId, branch); },
          persist: (id, br, unit, n) => store.io.omit(id, br, unit, n),
          readBack: (id) => store.io.readBack(id),
          recompute: () => recomputeFor(target),
        });
        if (out.kind === 'skipped' || out.kind === 'unchanged' || out.kind === 'refused' || out.kind === 'not_saved') {
          release();
          if (out.kind === 'refused') app.feedback.set(draftKey(rowId, 'row'), out.message);
          return;
        }
        if (out.kind === 'unconfirmed') {
          app.tokens = m.b7MaterialTokenUnconfirmed(app.tokens, tokenId);
          patch(target, rowId, { issue: 'unconfirmed' });
        } else patch(target, rowId, { isOmitted: out.isOmitted });
        const summarized = await syncSummary(target);
        noteSync(target, admissionSeq, out.syncFailed || !summarized);
      }).finally(() => { if (!started) release(); }).then(() => out);
    },
    /** toggleB7MaterialsTableNa */
    toggleNa(next: boolean, refreshOk = true) {
      let out: unknown = null;
      return enqueue(async (target, admissionSeq) => {
        const decision = m.decideB7MaterialTableNa({
          stateKnown: known(target), currentNa: app.tableNa.na, nextNa: next,
          hasOmittedRow: app.rows.some((row) => row.isOmitted === true), allowNa: true,
        });
        out = decision;
        if (decision.kind !== 'run') return;
        const result = await runB7TableNaToggle(next, {
          persist: (n) => store.io.tableNa(n),
          applyConfirmed: (n) => {
            if (!isActive(target)) return;
            app.tableNa = { reportId: target, na: n };
            app.rows = app.rows.map((row) => b7RowAfterTableNa(row, n));
          },
          reconcileDerivedState: async () => true,
          refreshDerived: async () => refreshOk,
          refreshProgress: async () => true,
        });
        out = result;
        if (result.kind === 'saved') noteSync(target, admissionSeq, result.syncFailed);
      }).then(() => out);
    },
    /** retryB7MaterialSync: recompute + refresh only (never repeats a raw write). */
    retrySync() {
      return enqueue(async (target, admissionSeq) => {
        const recomputed = await recomputeFor(target);
        const summarized = await syncSummary(target);
        noteSync(target, admissionSeq, !(recomputed && summarized));
      });
    },
    /** removeB7MaterialDraftRow */
    remove(rowId: string, placeholder: () => Row) {
      let out: unknown = null;
      return enqueue(async (target, admissionSeq) => {
        const row = latest(rowId);
        if (!row) return;
        const result = await runB7RowDelete(row.instanceId, { deleteInstance: (id) => store.io.deleteRow(id), recompute: () => recomputeFor(target) });
        out = result;
        if (result.kind === 'failed') return;
        if (result.kind === 'deleted') {
          // P5A.2g (as VsmeSectionClient): every confirmed persisted deletion re-syncs the summary.
          const summarized = await syncSummary(target);
          noteSync(target, admissionSeq, result.syncFailed || !summarized);
          // P5A.2e/f (as VsmeSectionClient): confirmed deletion -> release (synchronized)
          // or keep as a normal pending token with its original id.
          app.tokens = m.b7MaterialTokensAfterRowDeleted(app.tokens, target, rowId, !result.syncFailed && summarized);
        }
        if (!isActive(target)) return;
        app.rows = b7RowsAfterDelete(app.rows, rowId, placeholder);
        for (const field of ['name', 'amount', 'unit', 'row']) app.drafts.delete(draftKey(rowId, field));
      }).then(() => out);
    },
  };
  return api;
};

/** A persisted row in the store and its confirmed UI row. */
const seedRow = async (store: Store, rowId: string, p: { name?: string; value?: number; unit?: B7Unit; omitted?: boolean }) => {
  const id = (await store.io.create()) as string;
  if (p.name) await store.io.updateContext(id, p.name);
  await store.io.save(id, { name: p.name ?? null, value: p.value ?? null, unit: p.unit ?? null });
  if (p.omitted && p.unit) await store.io.omit(id, waste.b7BranchOfUnit(p.unit) as 'mass' | 'volume', p.unit, true);
  await store.io.recompute();
  store.calls.length = 0;
  const persisted = m.interpretB7MaterialRow(store.instances.get(id)?.label, store.persistedAnswers(id));
  const row: Row = {
    rowId, instanceId: id, materialName: persisted.name, unsavedLabel: persisted.unsavedLabel !== null,
    unit: persisted.unit, amount: persisted.amount?.text ?? '', amountUnit: persisted.amount?.unit,
    issue: persisted.issue, isNa: persisted.isNa, isOmitted: persisted.isOmitted,
  };
  return { id, row };
};

// =============================================================================
// Numeric input
// =============================================================================

test('amount resolver: decimal comma, grouping spaces, zero, negative and precision', () => {
  assert.deepEqual(m.resolveB7MaterialAmountCommit('1,5'), { kind: 'value', canonical: '1.5', value: 1.5 });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('1 234,56'), { kind: 'value', canonical: '1234.56', value: 1234.56 });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('12 345'), { kind: 'value', canonical: '12345', value: 12345 });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('0'), { kind: 'value', canonical: '0', value: 0 });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('-1'), { kind: 'invalid', message: B7_NEGATIVE_MESSAGE });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('12 34'), { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('12345678901234567890.1'), { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE });
  assert.deepEqual(m.resolveB7MaterialAmountCommit('   '), { kind: 'empty' });
  // An untouched hydrated serialization is trusted (never re-parsed as typed input).
  assert.deepEqual(m.resolveB7MaterialAmountCommit('1e-7', '1e-7'), { kind: 'value', canonical: '1e-7', value: 1e-7 });
});

test('amount commit: exact canonical value with the confirmed unit and name; zero is a value', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { name: 'Steel' });
  const h = makeApp(store, { rows: [{ ...row, unit: 'kg' }] });
  h.editAmount('r1', '1 234,5');
  await h.commitAmount('r1', '1 234,5');
  assert.deepEqual(store.writeCalls(), ['save:Steel:1234.5:kg', 'recompute']);
  assert.equal(h.app.rows[0].amount, '1234.5');
  assert.equal(store.answers.get(store.key(row.instanceId as string, 'name'))?.valueText, 'Steel');

  h.editAmount('r1', '0');
  await h.commitAmount('r1', '0');
  assert.equal(store.answers.get(store.key(row.instanceId as string, 'mass'))?.valueNumeric, 0);
  assert.equal(h.app.rows[0].amount, '0');
  assert.equal(store.derived.mass?.valueNumeric, 0);
});

test('invalid input writes nothing and keeps the persisted value and totals', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 100, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  for (const raw of ['abc', '-5', '1,2,3', '12345678901234567890.1']) {
    h.editAmount('r1', raw);
    assert.equal(h.commitAmount('r1', raw), null);
  }
  await h.idle();
  assert.deepEqual(store.writeCalls(), []);
  assert.equal(store.derived.mass?.valueNumeric, 100);
  assert.equal(h.app.rows[0].amount, '100');
  assert.ok(h.app.drafts.has(NumericCommitCoordinator.key(R1, 'b7mat:r1:amount')), 'the invalid draft stays visible');
});

test('empty input clears only the numeric answer (the confirmed name is passed through)', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { name: 'Glass', value: 5, unit: 'm3' });
  const h = makeApp(store, { rows: [row] });
  h.editAmount('r1', '');
  await h.commitAmount('r1', '');
  assert.deepEqual(store.writeCalls(), ['save:Glass:clear', 'recompute']);
  assert.equal(store.answers.has(store.key(id, 'volume')), false);
  assert.equal(store.answers.get(store.key(id, 'name'))?.valueText, 'Glass');
  assert.equal(h.app.rows[0].amount, '');
  assert.equal(h.app.rows[0].unit, 'm3', 'the selected unit stays (existing empty-amount semantics)');
});

test('no write on an unchanged blur: focus/blur without edit, and a draft equal to the confirmed value', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 12.5, unit: 'kg' });
  const h = makeApp(store, { rows: [row] });
  assert.equal(h.commitAmount('r1', '12.5'), null, 'no draft -> no commit');
  h.editAmount('r1', '12,50');
  await h.commitAmount('r1', '12,50');
  assert.deepEqual(store.writeCalls(), []);
  assert.equal(h.app.drafts.size, 0, 'the unchanged draft is settled');
});

test('Enter confirms through one real blur: a single commit, never a form submission', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { unit: 't' });
  const h = makeApp(store, { rows: [{ ...row, unit: 't' }] });
  h.editAmount('r1', '7');
  let commits = 0;
  let prevented = false;
  const input = { value: '7', disabled: false, readOnly: false, blur: () => { commits += 1; void h.commitAmount('r1', '7'); } };
  const event = {
    key: 'Enter', repeat: false, keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
    nativeEvent: { isComposing: false }, currentTarget: input,
    preventDefault: () => { prevented = true; }, isDefaultPrevented: () => prevented,
  };
  const confirm = (raw: string) => numericEnterDecision(m.resolveB7MaterialAmountCommit(raw, ''), () => undefined);
  assert.equal(handleNumericEnterKey(event, confirm), 'commit');
  let repeatPrevented = false;
  const repeatEvent = { ...event, repeat: true, preventDefault: () => { repeatPrevented = true; }, isDefaultPrevented: () => repeatPrevented };
  assert.equal(handleNumericEnterKey(repeatEvent, confirm), 'repeat', 'a held Enter never commits again');
  assert.equal(repeatPrevented, true);
  await h.idle();
  assert.equal(commits, 1);
  assert.equal(prevented, true);
  assert.deepEqual(store.writeCalls().filter((c) => c.startsWith('save')), ['save:NULL:7:t']);
});

test('a newer draft survives the settlement of an older commit', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  h.editAmount('r1', '2');
  const first = h.commitAmount('r1', '2');
  h.editAmount('r1', '3'); // newer edit while the first commit runs
  const result = await first;
  assert.equal(result?.latest, false);
  assert.equal(h.app.drafts.get(NumericCommitCoordinator.key(R1, 'b7mat:r1:amount')), '3');
  assert.equal(h.app.rows[0].amount, '2', 'the older commit is confirmed, but never clears the newer draft');
});

// =============================================================================
// Material Name
// =============================================================================

test('name: saved only on confirmation (context, then name-only save); an unchanged name writes nothing', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { name: 'Steel', value: 3, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  h.editName('r1', 'Ste');
  h.editName('r1', 'Steel plate');
  assert.deepEqual(store.writeCalls(), [], 'editing never writes');
  await h.commitName('r1', 'Steel plate');
  assert.deepEqual(store.writeCalls(), ['context:Steel plate', 'save:Steel plate:null:null']);
  assert.equal(store.answers.get(store.key(row.instanceId as string, 'mass'))?.valueNumeric, 3, 'the amount is untouched');
  store.calls.length = 0;
  h.editName('r1', ' Steel plate ');
  await h.commitName('r1', ' Steel plate ');
  assert.deepEqual(store.writeCalls(), []);
});

test('untouched or cleared empty placeholder never creates an instance (name, amount, Omit)', async () => {
  const store = makeStore();
  const h = makeApp(store);
  h.editName('placeholder-1', '');
  await h.commitName('placeholder-1', '');
  h.editAmount('placeholder-1', '');
  await h.commitAmount('placeholder-1', '');
  await h.omit('placeholder-1', true);
  await h.idle();
  assert.deepEqual(store.writeCalls(), []);
  assert.equal(h.app.rows[0].instanceId, null);
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:placeholder-1:row')), m.B7_MATERIAL_OMIT_NEEDS_ROW_MESSAGE);
});

test('a first name on a placeholder creates the instance with a generated axis, then validates the name', async () => {
  const store = makeStore();
  const h = makeApp(store);
  h.editName('placeholder-1', 'Copper');
  await h.commitName('placeholder-1', 'Copper');
  assert.deepEqual(store.writeCalls(), ['create', 'context:Copper', 'save:Copper:null:null']);
  const id = h.app.rows[0].instanceId as string;
  assert.ok(id);
  assert.equal(store.instances.get(id)?.label, 'Copper');
});

test('cleared name stays empty after hydration; generated labels are never names; meaningful labels are only unsaved', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { name: 'Steel', value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  h.editName('r1', '');
  await h.commitName('r1', '');
  assert.equal(store.answers.has(store.key(id, 'name')), false);
  assert.equal(store.instances.get(id)?.axis, `material_${id}`, 'instance-unique generated axis');
  const rehydrated = m.interpretB7MaterialRow(store.instances.get(id)?.label, store.persistedAnswers(id));
  assert.equal(rehydrated.name, '');
  assert.equal(rehydrated.unsavedLabel, null);

  for (const label of ['Material 1', 'Material 12', 'material_3', `material_${id}`, '', null]) {
    assert.equal(m.interpretB7MaterialRow(label, []).name, '', String(label));
  }
  assert.deepEqual(
    { name: m.interpretB7MaterialRow('Recycled PET', []).name, unsavedLabel: m.interpretB7MaterialRow('Recycled PET', []).unsavedLabel },
    { name: '', unsavedLabel: 'Recycled PET' },
  );
  for (const label of ['Material 1', `material_${id}`]) assert.equal(m.interpretB7MaterialRow(label, []).unsavedLabel, null);
  // A stored name answer is the factual authority over any label.
  assert.equal(m.interpretB7MaterialRow('Material 1', [{ kind: 'name', valueText: 'Material 1' }]).name, 'Material 1');
  assert.equal(m.interpretB7MaterialRow('Old label', [{ kind: 'name', valueText: 'Aluminium' }]).name, 'Aluminium');
});

test('an amount write never persists an unconfirmed name draft, and never materializes a label-only name', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { name: 'Steel', value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  h.editName('r1', 'Draft name (not committed)');
  h.editAmount('r1', '2');
  await h.commitAmount('r1', '2');
  assert.deepEqual(store.writeCalls(), ['save:Steel:2:t', 'recompute']);
  assert.equal(store.answers.get(store.key(id, 'name'))?.valueText, 'Steel');

  // Legacy label-only name: shown, but an amount write passes NULL (deletes nothing).
  const legacy = makeStore();
  const legacyId = (await legacy.io.create()) as string;
  legacy.instances.set(legacyId, { axis: 'recycled_pet', label: 'Recycled PET' });
  const h2 = makeApp(legacy, { rows: [{ rowId: 'l1', instanceId: legacyId, materialName: '', unsavedLabel: true, unit: 'kg', amount: '' }] });
  legacy.calls.length = 0;
  h2.editAmount('l1', '10');
  await h2.commitAmount('l1', '10');
  assert.deepEqual(legacy.writeCalls(), ['save:NULL:10:kg', 'recompute']);
  assert.equal(legacy.answers.has(legacy.key(legacyId, 'name')), false);
  assert.equal(legacy.instances.get(legacyId)?.label, 'Recycled PET');
});

test('name: duplicate refused without a name write; partial and unconfirmed failures are reconciled', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { name: 'Steel', value: 1, unit: 't' });
  const b = await seedRow(store, 'b', { name: 'Glass', value: 2, unit: 't' });
  const h = makeApp(store, { rows: [a.row, b.row] });

  h.editName('b', 'steel');
  const dup = await h.commitName('b', 'steel');
  assert.equal(dup?.kind, 'refused');
  assert.equal(store.answers.get(store.key(b.id, 'name'))?.valueText, 'Glass');
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:b:name')), m.B7_MATERIAL_NAME_DUPLICATE_MESSAGE);

  // Context succeeds, name save fails, read-back shows the old answer -> partial.
  store.calls.length = 0;
  store.failNext('save');
  h.editName('b', 'Glass cullet');
  const partial = await h.commitName('b', 'Glass cullet');
  assert.equal(partial?.kind, 'partial');
  assert.equal(h.app.rows[1].materialName, 'Glass', 'never claims the name');
  assert.equal(h.app.drafts.get(NumericCommitCoordinator.key(R1, 'b7mat:b:name')), 'Glass cullet', 'draft kept for retry');
  // Retry (same draft) completes.
  const retried = await h.commitName('b', 'Glass cullet');
  assert.equal(retried?.kind, 'saved');
  assert.equal(store.answers.get(store.key(b.id, 'name'))?.valueText, 'Glass cullet');

  // Save fails AND read-back fails -> unconfirmed: amount / unit writes are blocked.
  store.failNext('save');
  store.failNext('readBack');
  h.editName('a', 'Steel coil');
  const unconfirmed = await h.commitName('a', 'Steel coil');
  assert.equal(unconfirmed?.kind, 'unconfirmed');
  assert.equal(h.app.rows[0].issue, 'unconfirmed');
  store.calls.length = 0;
  h.editAmount('a', '9');
  await h.commitAmount('a', '9');
  await h.unitChange('a', 'kg');
  assert.deepEqual(store.writeCalls(), [], 'no write may overwrite the unknown confirmed name');
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:a:amount')), m.B7_MATERIAL_ROW_UNCONFIRMED_MESSAGE);
});

test('name: an uncertain save that actually landed is confirmed by read-back', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { name: 'Steel' });
  const h = makeApp(store, { rows: [row] });
  store.failNext('uncertain:save');
  h.editName('r1', 'Stainless');
  const result = await h.commitName('r1', 'Stainless');
  assert.equal(result?.kind, 'saved');
  assert.equal(store.answers.get(store.key(id, 'name'))?.valueText, 'Stainless');
  assert.equal(h.app.rows[0].materialName, 'Stainless');
});

// =============================================================================
// Units
// =============================================================================

test('unit change relabels without conversion: 100 kg -> 100 t -> 100 m3 (incompatible branch removed)', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { name: 'Sand', value: 100, unit: 'kg' });
  const h = makeApp(store, { rows: [row] });
  assert.equal(store.derived.mass?.valueNumeric, 0.1);
  await h.unitChange('r1', 't');
  assert.deepEqual(store.answers.get(store.key(id, 'mass')), { ...store.answers.get(store.key(id, 'mass'))!, valueNumeric: 100, unit: 't' });
  assert.equal(store.derived.mass?.valueNumeric, 100);
  await h.unitChange('r1', 'm3');
  assert.equal(store.answers.has(store.key(id, 'mass')), false);
  assert.equal(store.answers.get(store.key(id, 'volume'))?.valueNumeric, 100);
  assert.equal(store.answers.get(store.key(id, 'name'))?.valueText, 'Sand', 'the confirmed name is passed through');
  assert.equal(store.derived.mass?.valueNumeric, null);
  assert.equal(store.derived.volume?.valueNumeric, 100);
  assert.deepEqual({ unit: h.app.rows[0].unit, amount: h.app.rows[0].amount, amountUnit: h.app.rows[0].amountUnit }, { unit: 'm3', amount: '100', amountUnit: 'm3' });
});

test('an unresolved amount draft blocks a unit change (zero writes)', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 5, unit: 'kg' });
  const h = makeApp(store, { rows: [row] });
  h.editAmount('r1', '5,,');
  await h.unitChange('r1', 't');
  assert.deepEqual(store.writeCalls(), []);
  assert.equal(h.app.rows[0].unit, 'kg');
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:r1:unit')), m.B7_MATERIAL_UNIT_PENDING_MESSAGE);
  // A valid but uncommitted draft is never persisted indirectly either.
  const state: B7MaterialRowState = toState(row, false);
  assert.deepEqual(m.planB7MaterialUnitChange(state, 't', true), { kind: 'refused', message: m.B7_MATERIAL_UNIT_PENDING_MESSAGE });
});

test('failed unit change keeps the confirmed state; an uncertain success is confirmed by read-back', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { value: 8, unit: 'kg' });
  const h = makeApp(store, { rows: [row] });
  store.failNext('save');
  await h.unitChange('r1', 't');
  assert.deepEqual({ unit: h.app.rows[0].unit, amountUnit: h.app.rows[0].amountUnit }, { unit: 'kg', amountUnit: 'kg' });
  assert.equal(store.answers.get(store.key(id, 'mass'))?.unit, 'kg');
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:r1:unit')), m.B7_MATERIAL_UNIT_CHANGE_FAILED_MESSAGE);
  assert.equal(store.calls.includes('recompute'), false, 'nothing changed -> no recompute');

  store.failNext('uncertain:save');
  await h.unitChange('r1', 't');
  assert.equal(h.app.rows[0].unit, 't');
  assert.equal(store.answers.get(store.key(id, 'mass'))?.unit, 't');

  store.failNext('save');
  store.failNext('readBack');
  await h.unitChange('r1', 'm3');
  assert.equal(h.app.rows[0].issue, 'unconfirmed');
  assert.equal(h.app.rows[0].unit, 't', 'never applied optimistically');
});

test('empty amount / unit: unit-only selection stays local; a unit with a confirmed amount cannot be cleared', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { name: 'Wood' });
  const h = makeApp(store, { rows: [row] });
  await h.unitChange('r1', 'kg');
  await h.unitChange('r1', 'm3');
  await h.unitChange('r1', '');
  assert.deepEqual(store.writeCalls(), [], 'no measurement-mode field is persisted');
  assert.equal(h.app.rows[0].unit, '');
  const withAmount: B7MaterialRowState = { ...toState(row, false), unit: 'kg', amount: { text: '0', unit: 'kg' } };
  assert.deepEqual(m.planB7MaterialUnitChange(withAmount, '', false), { kind: 'refused', message: m.B7_MATERIAL_UNIT_CLEAR_MESSAGE });
  const noUnit: B7MaterialRowState = { ...toState(row, false), unit: '' };
  assert.deepEqual(await m.runB7MaterialAmountCommit(noUnit, '5', {} as never), { kind: 'refused', message: B7_SELECT_UNIT_MESSAGE });
});

test('ambiguous history (amounts in both branches) is surfaced, preserved and never overwritten', async () => {
  const persisted = m.interpretB7MaterialRow('Steel', [
    { kind: 'name', valueText: 'Steel' },
    { kind: 'mass', valueNumeric: 10, unit: 't', updatedAt: '2025-01-02T00:00:00Z' },
    { kind: 'volume', valueNumeric: 4, unit: 'm3', updatedAt: '2025-01-01T00:00:00Z' },
  ]);
  assert.deepEqual({ issue: persisted.issue, amount: persisted.amount, unit: persisted.unit }, { issue: 'ambiguous', amount: null, unit: '' });
  // A unit contradicting its branch is ambiguous too.
  assert.equal(m.interpretB7MaterialRow(null, [{ kind: 'volume', valueNumeric: 1, unit: 'kg' }]).issue, 'ambiguous');

  const state: B7MaterialRowState = { instanceId: 'i', name: 'Steel', unit: '', amount: null, issue: 'ambiguous' };
  const io = { ensureInstance: async () => 'i', save: async () => { throw new Error('no write'); }, clear: async () => { throw new Error('no write'); }, readBack: async () => null, recompute: async () => true };
  assert.deepEqual(await m.runB7MaterialAmountCommit(state, '5', io), { kind: 'refused', message: m.B7_MATERIAL_ROW_AMBIGUOUS_MESSAGE });
  assert.deepEqual(await m.runB7MaterialAmountCommit(state, '', io), { kind: 'refused', message: m.B7_MATERIAL_ROW_AMBIGUOUS_MESSAGE });
  assert.deepEqual(m.planB7MaterialUnitChange(state, 't', false), { kind: 'refused', message: m.B7_MATERIAL_ROW_AMBIGUOUS_MESSAGE });
  assert.equal((await m.runB7MaterialOmitToggle(state, true, true, { persist: async () => { throw new Error('no write'); }, readBack: async () => null, recompute: async () => true })).kind, 'refused');
});

test('hydration keeps the exact stored text (no extra Number round trip) and reads unit-less mass as tonnes', () => {
  assert.equal(m.b7PersistedNumericText('123456789.123456789'), '123456789.123456789');
  assert.equal(m.b7PersistedNumericText(0), '0');
  assert.equal(m.b7PersistedNumericText(null), null);
  assert.deepEqual(m.interpretB7MaterialRow(null, [{ kind: 'mass', valueNumeric: '0.000001', unit: 'kg' }]).amount, { text: '0.000001', unit: 'kg' });
  assert.deepEqual(m.interpretB7MaterialRow(null, [{ kind: 'mass', valueNumeric: 3, unit: null }]).amount, { text: '3', unit: 't' });
  // A flag-only Omitted answer keeps its stored unit / branch.
  const flagOnly = m.interpretB7MaterialRow(null, [{ kind: 'volume', valueNumeric: null, unit: 'm3', isOmitted: true }]);
  assert.deepEqual({ unit: flagOnly.unit, amount: flagOnly.amount, isOmitted: flagOnly.isOmitted }, { unit: 'm3', amount: null, isOmitted: true });
});

// =============================================================================
// Ordering and report isolation
// =============================================================================

test('ordering: a queued amount edit followed by a unit change relabels the NEW amount', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { value: 1, unit: 'kg' });
  const h = makeApp(store, { rows: [row] });
  h.editAmount('r1', '250');
  void h.commitAmount('r1', '250');
  await h.unitChange('r1', 't');
  await h.idle();
  assert.equal(store.answers.get(store.key(id, 'mass'))?.valueNumeric, 250);
  assert.equal(store.answers.get(store.key(id, 'mass'))?.unit, 't');
  assert.deepEqual({ amount: h.app.rows[0].amount, unit: h.app.rows[0].unit }, { amount: '250', unit: 't' });
});

test('ordering: a queued edit followed by table N/A lands first; an edit queued after N/A is refused', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  h.editAmount('r1', '42');
  void h.commitAmount('r1', '42');
  void h.toggleNa(true);
  h.editAmount('r1', '43');
  void h.commitAmount('r1', '43');
  await h.idle();
  assert.equal(store.answers.get(store.key(id, 'mass'))?.valueNumeric, 42, 'value preserved under N/A');
  assert.equal(store.answers.get(store.key(id, 'mass'))?.jsonb.na, true);
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:r1:amount')), B7_ANSWER_STATE_BLOCKED_MESSAGE);
  assert.deepEqual(store.writeCalls().filter((c) => c.startsWith('save')), ['save:NULL:42:t']);
});

test('ordering: a queued edit followed by Omit keeps the stored value and includes it in the total', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 100, unit: 't' });
  const b = await seedRow(store, 'b', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  h.editAmount('b', '50');
  void h.commitAmount('b', '50');
  await h.omit('b', true);
  h.editAmount('b', '60'); // through confirmed Omitted: refused
  await h.commitAmount('b', '60');
  assert.equal(store.answers.get(store.key(b.id, 'mass'))?.valueNumeric, 50);
  assert.equal(store.answers.get(store.key(b.id, 'mass'))?.jsonb.omitted_sensitive, true);
  assert.equal(store.derived.mass?.valueNumeric, 150, '100 t + 50 t omitted = 150 t');
  assert.equal(store.derived.mass?.jsonb.omitted_sensitive, true);
  assert.equal(store.derived.volume?.jsonb.omitted_sensitive, undefined, 'the unrelated branch is not Omitted');
});

test('ordering: an edit queued for a row deleted earlier is skipped and never recreates it', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  let n = 0;
  const placeholder = () => ({ rowId: `fresh-${++n}`, instanceId: null, materialName: '', unit: '', amount: '' });
  void h.remove('r1', placeholder);
  h.editAmount('r1', '9');
  void h.commitAmount('r1', '9');
  h.editName('r1', 'Ghost');
  void h.commitName('r1', 'Ghost');
  await h.idle();
  assert.deepEqual(store.writeCalls(), ['delete', 'recompute']);
  assert.equal(store.instances.size, 0);
  assert.deepEqual(h.app.rows.map((r) => r.rowId), ['fresh-1']);
});

test('report isolation: an operation admitted for one report never runs for or paints another', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  // Queued behind a running operation, then the report switches.
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  h.editAmount('r1', '77');
  const pending = h.commitAmount('r1', '77');
  h.switchReport(R2);
  release();
  const result = await pending;
  assert.equal(result?.status, 'skipped');
  assert.deepEqual(store.writeCalls(), []);

  // In flight when the report switches: the write lands for its own report,
  // but nothing is applied to the next report's rows.
  const store2 = makeStore();
  const seeded = await seedRow(store2, 'x', { value: 1, unit: 't' });
  const h2 = makeApp(store2, { rows: [seeded.row] });
  const originalSave = store2.io.save;
  store2.io.save = async (...args) => { h2.switchReport(R2); return originalSave(...args); };
  h2.app.rows = [seeded.row];
  h2.app.reportId = R1;
  h2.app.active = R1;
  h2.editAmount('x', '5');
  await h2.commitAmount('x', '5');
  assert.equal(store2.answers.get(store2.key(seeded.id, 'mass'))?.valueNumeric, 5);
  assert.equal(h2.app.rows[0].amount, '1', 'no stale UI application');
  assert.equal(h2.app.syncErrorFor, null);
});

// =============================================================================
// Table N/A
// =============================================================================

test('table N/A: exactly one atomic RPC per accepted toggle, no client recompute, values preserved', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { name: 'Steel', value: 10, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  await h.toggleNa(true);
  assert.deepEqual(store.writeCalls(), ['tableNa:true']);
  assert.equal(h.app.tableNa.na, true);
  assert.equal(store.derived.mass?.jsonb.na, true);
  await h.toggleNa(true); // unchanged: nothing
  store.calls.length = 0;
  await h.toggleNa(false);
  assert.deepEqual(store.writeCalls(), ['tableNa:false'], 'the RPC recomputes itself; the client does not');
  assert.equal(store.answers.get(store.key(id, 'mass'))?.valueNumeric, 10);
  assert.equal(store.answers.get(store.key(id, 'name'))?.valueText, 'Steel');
  assert.equal(store.derived.mass?.valueNumeric, 10);
  assert.equal(store.derived.mass?.jsonb.na, undefined);
});

test('table N/A: a failed RPC applies nothing; success with a failed refresh is reported separately', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 10, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  store.failNext('tableNa');
  const failed = await h.toggleNa(true);
  assert.deepEqual(failed, { kind: 'failed' });
  assert.equal(h.app.tableNa.na, false);
  const saved = await h.toggleNa(true, false);
  assert.deepEqual(saved, { kind: 'saved', syncFailed: true });
  assert.equal(h.app.tableNa.na, true, 'the confirmed result is applied despite the refresh failure');
  assert.equal(h.app.syncErrorFor, R1);
});

test('table N/A admission: unknown state refused; unavailable while a row is Omitted; result application', () => {
  const base = { stateKnown: true, currentNa: false, nextNa: true, hasOmittedRow: false, allowNa: true };
  assert.deepEqual(m.decideB7MaterialTableNa(base), { kind: 'run' });
  assert.equal(m.decideB7MaterialTableNa({ ...base, stateKnown: false }).kind, 'refused');
  assert.equal(m.decideB7MaterialTableNa({ ...base, hasOmittedRow: true }).kind, 'refused');
  assert.equal(m.decideB7MaterialTableNa({ ...base, allowNa: false }).kind, 'refused');
  assert.deepEqual(m.decideB7MaterialTableNa({ ...base, currentNa: true }), { kind: 'unchanged' });
  assert.deepEqual(m.decideB7MaterialTableNa({ ...base, currentNa: true, nextNa: false, hasOmittedRow: true }), { kind: 'run' });
  const answers: Record<string, { na?: boolean; omitted_sensitive?: boolean; value_numeric?: string }> = {
    m: { na: false, omitted_sensitive: true, value_numeric: '5' },
    v: { na: false },
  };
  const applied = applyB7TableNaResult(answers, ['m', 'v'], true);
  assert.equal(b7WasteTableNaActive(applied, ['m', 'v'], 2), true);
  assert.equal(applied.m.omitted_sensitive, false);
  assert.equal(applied.m.value_numeric, '5', 'stored values preserved');
});

// =============================================================================
// Omitted and confidentiality
// =============================================================================

test('recompute semantics: omitted zero and omitted unknown amount; N/A excluded', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 100, unit: 't' });
  const b = await seedRow(store, 'b', { value: 0, unit: 't', omitted: true });
  assert.equal(store.derived.mass?.valueNumeric, 100, '100 + omitted 0 = 100');
  assert.equal(store.derived.mass?.jsonb.omitted_sensitive, true);

  // An Omitted row without a stored amount (flag-only, keeps its unit).
  const c = await seedRow(store, 'c', { name: 'Secret' });
  const h = makeApp(store, { rows: [a.row, b.row, { ...c.row, unit: 't' }] });
  await h.omit('c', true);
  assert.equal(store.answers.get(store.key(c.id, 'mass'))?.unit, 't', 'flag-only answer keeps the selected unit');
  assert.equal(store.answers.get(store.key(c.id, 'mass'))?.valueNumeric, null);
  assert.equal(store.derived.mass?.valueNumeric, null, 'an omitted unknown amount is never treated as zero');
  assert.equal(store.derived.mass?.jsonb.omitted_sensitive, true);
  assert.equal(store.derived.volume?.jsonb.omitted_sensitive, undefined, 'the Volume branch is not Omitted');

  // Removing Omitted from every relevant input clears the propagated state
  // through the authoritative recompute.
  await h.omit('c', false);
  assert.equal(store.derived.mass?.jsonb.omitted_sensitive, true, 'row b is still Omitted');
  await h.omit('b', false);
  assert.equal(store.derived.mass?.jsonb.omitted_sensitive, undefined);
  assert.equal(store.derived.mass?.valueNumeric, 100);

  // N/A raw inputs are excluded from the aggregation.
  const naStore = makeStore();
  const n1 = await seedRow(naStore, 'n1', { value: 7, unit: 't' });
  naStore.answers.set(naStore.key(n1.id, 'mass'), { ...naStore.answers.get(naStore.key(n1.id, 'mass'))!, jsonb: { na: true } });
  await seedRow(naStore, 'n2', { value: 3, unit: 't' });
  assert.equal(naStore.derived.mass?.valueNumeric, 3);
});

test('Omitted: a valid branch is required; policy respected; refused through N/A', async () => {
  const persist = async () => { throw new Error('no write'); };
  const io = { persist, readBack: async () => null, recompute: async () => true };
  const row: B7MaterialRowState = { instanceId: 'i', name: '', unit: '', amount: null, issue: null };
  assert.deepEqual(await m.runB7MaterialOmitToggle(row, true, true, io), { kind: 'refused', message: B7_SELECT_UNIT_MESSAGE });
  assert.deepEqual(await m.runB7MaterialOmitToggle({ ...row, unit: 'kg' }, true, false, io), { kind: 'refused', message: m.B7_MATERIAL_OMIT_NOT_ALLOWED_MESSAGE });
  assert.deepEqual(await m.runB7MaterialOmitToggle({ ...row, unit: 'kg', tableNa: true }, true, true, io), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(await m.runB7MaterialOmitToggle({ ...row, unit: 'kg', isOmitted: true }, true, true, io), { kind: 'unchanged' });
});

test('Omitted: a failed flag write is reconciled by read-back; confirmed raw Omit with a failed recompute stays concealed', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { value: 50, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  store.failNext('omit');
  const failed = await h.omit('r1', true);
  assert.equal(failed?.kind, 'not_saved');
  assert.equal(h.app.rows[0].isOmitted, false);
  assert.deepEqual(h.app.tokens, [], 'nothing changed: the concealment is released');

  store.failNext('recompute');
  const saved = await h.omit('r1', true);
  assert.deepEqual(saved, { kind: 'saved', isOmitted: true, branch: 'mass', syncFailed: true });
  assert.equal(store.answers.get(store.key(id, 'mass'))?.jsonb.omitted_sensitive, true);
  assert.equal(h.app.rows[0].isOmitted, true);
  assert.equal(h.app.syncErrorFor, R1);
  assert.equal(h.app.tokens.length, 1, 'kept until an authoritative refresh succeeds');
  // The derived flag is stale (recompute failed) -- the confirmed row alone conceals.
  const presentation = m.b7MaterialTotalPresentation({
    derivedOmitted: store.derived.mass?.jsonb.omitted_sensitive === true,
    derivedNa: false,
    branchHasOmittedRow: h.app.rows.some((r) => m.b7MaterialRowProtectsBranch(toState(r, false), 'mass')),
    pending: m.b7MaterialBranchPending(h.app.tokens, R1, 'mass'),
    ready: true,
  });
  assert.equal(store.derived.mass?.jsonb.omitted_sensitive, undefined, 'stale derived flag');
  assert.equal(presentation, 'omitted');

  // An uncertain flag write that landed counts as saved.
  store.failNext('uncertain:omit');
  const unomit = await h.omit('r1', false);
  assert.equal(unomit?.kind, 'saved');
  assert.equal(h.app.rows[0].isOmitted, false);
  assert.deepEqual(h.app.tokens, [], 'a successful refresh releases every earlier concealment');
});

test('presentation: derived flag alone conceals; branch-specific; pending Omit / unomit never reveal', () => {
  const p = (o: Partial<Parameters<typeof m.b7MaterialTotalPresentation>[0]>) => m.b7MaterialTotalPresentation({
    derivedOmitted: false, derivedNa: false, branchHasOmittedRow: false, pending: false, ready: true, ...o,
  });
  assert.equal(p({}), 'value');
  assert.equal(p({ derivedOmitted: true }), 'omitted', 'no matching local row needed');
  assert.equal(p({ branchHasOmittedRow: true }), 'omitted');
  assert.equal(p({ pending: true }), 'concealed');
  assert.equal(p({ ready: false }), 'concealed');
  assert.equal(p({ derivedNa: true }), 'na');
  assert.equal(p({ derivedNa: true, derivedOmitted: true }), 'omitted');

  const massOmitted = { isOmitted: true, unit: 'kg', amount: { text: '1', unit: 'kg' }, issue: null } as const;
  assert.equal(m.b7MaterialRowProtectsBranch(massOmitted, 'mass'), true);
  assert.equal(m.b7MaterialRowProtectsBranch(massOmitted, 'volume'), false);
  assert.equal(m.b7MaterialRowProtectsBranch({ isOmitted: true, unit: '', amount: null, issue: null }, 'volume'), true, 'unknown branch protects both');

  const tokens: B7MaterialConcealToken[] = [{ id: 3, reportId: R1, branch: 'mass' }, { id: 5, reportId: R1, branch: 'volume' }, { id: 1, reportId: R2, branch: 'mass' }];
  assert.equal(m.b7MaterialBranchPending(tokens, R1, 'mass'), true);
  assert.equal(m.b7MaterialBranchPending(tokens, R2, 'volume'), false, 'tokens are report-scoped');
  // A refresh by an operation admitted at seq 4 releases only token 3 of R1.
  assert.deepEqual(m.b7MaterialTokensAfterRefresh(tokens, R1, 4).map((t) => t.id), [5, 1]);
});

test('no client write ever targets the derived Materials totals (server recompute only)', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [a.row] });
  const derivedBefore = JSON.stringify(store.derived);
  h.editAmount('a', '2');
  await h.commitAmount('a', '2');
  await h.omit('a', true);
  await h.omit('a', false);
  const ops = store.writeCalls().map((c) => c.split(':')[0]);
  assert.ok(ops.every((op) => ['save', 'omit', 'recompute'].includes(op)), ops.join(','));
  assert.notEqual(JSON.stringify(store.derived), derivedBefore, 'changed by the server recompute');
  const source = fs.readFileSync(new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url), 'utf8');
  assert.equal(source.includes('syncB7MaterialDerivedTotalsOmittedState'), false, 'the client derived Omitted writer is removed');
});

// =============================================================================
// Delete / placeholders
// =============================================================================

test('delete: last persisted row deletable; the only empty placeholder is not', () => {
  assert.equal(m.b7MaterialRowDeletable(1, true), true);
  assert.equal(m.b7MaterialRowDeletable(1, false), false);
  assert.equal(m.b7MaterialRowDeletable(2, false), true);
});

test('delete: the replacement placeholder gets a fresh id; ids are never recycled', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  const seen = new Set<string>();
  await h.remove('r1', () => ({ rowId: m.nextB7MaterialPlaceholderRowId(), instanceId: null, materialName: '', unit: '', amount: '' }));
  assert.equal(h.app.rows.length, 1);
  assert.equal(h.app.rows[0].instanceId, null);
  seen.add('r1');
  for (let index = 0; index < 50; index += 1) {
    const id = m.nextB7MaterialPlaceholderRowId();
    assert.equal(seen.has(id), false);
    seen.add(id);
  }
  assert.equal(seen.has(h.app.rows[0].rowId), false, 'never the deleted id');
});

test('delete: a failed deletion keeps the row; deletion followed by a sync failure is still a deletion', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  store.failNext('delete');
  const failed = await h.remove('r1', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  assert.deepEqual(failed, { kind: 'failed' });
  assert.equal(h.app.rows[0].rowId, 'r1');
  store.failNext('recompute');
  const deleted = await h.remove('r1', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  assert.deepEqual(deleted, { kind: 'deleted', syncFailed: true });
  assert.equal(h.app.rows[0].rowId, 'p');
  assert.equal(h.app.syncErrorFor, R1);
});

// =============================================================================
// SQL source patch
// =============================================================================

test('SQL: exact approved recompute body; the other five Materials bodies unchanged', () => {
  const sql = fs.readFileSync(new URL('../../database/add_b7_relevant_materials_table_rpc.sql', import.meta.url), 'utf8');
  const bodies = new Map<string, string>();
  const re = /CREATE (?:OR REPLACE )?FUNCTION public\.(\w+)\([\s\S]*?AS \$\$([\s\S]*?)\$\$;/g;
  for (let match = re.exec(sql); match; match = re.exec(sql)) bodies.set(match[1], match[2]);
  const md5 = (name: string) => crypto.createHash('md5').update((bodies.get(name) ?? '').replace(/\r\n/g, '\n')).digest('hex');
  assert.equal(md5('recalculate_b7_relevant_material_totals'), 'a6c29cb634d9d6747e64d06a30a21ce9');
  // LF-normalized bodies of the repository / live-verified versions.
  assert.equal(md5('create_b7_relevant_material_row'), '499eed724bd96004eb2c853713e82f70');
  assert.equal(md5('update_b7_relevant_material_row_context'), '86b52a911f5285ac2923c9f4adf9f694');
  assert.equal(md5('delete_b7_relevant_material_row'), '603c6717853efd551cbd61e121659e10');
  assert.equal(md5('save_b7_relevant_material_answer'), '467deb6e091547855f9fd8e3217ac571');
  assert.equal(md5('save_b7_relevant_materials_table_na'), 'd1536ccc34e9ea106c82e770165740c9');
  assert.match(sql, /IS 'Recomputes B7 relevant material totals, including stored omitted values and excluding N\/A values\. Missing omitted values prevent a complete numeric total\.';/);
});

// =============================================================================
// P5A.2c -- report / section readiness (Relevant Materials and Waste Generated)
// =============================================================================

const SECTION = 'B7';
const marker = (reportId: string, sectionCode = SECTION) => ({ reportId, sectionCode });

test('readiness requires BOTH the table rows and the section answers of the current report / section', () => {
  const ready = (hydratedFor: string | null, sectionReadyFor: { reportId: string; sectionCode: string } | null, reportId: string | null = R1) => (
    m.b7RepeatableTableReady({ reportId, sectionCode: SECTION, hydratedFor, sectionReadyFor })
  );
  assert.equal(ready(R1, null), false, 'rows loaded before the section answers');
  assert.equal(ready(null, marker(R1)), false, 'section answers loaded before the rows');
  assert.equal(ready(R1, marker(R1)), true);
  assert.equal(ready(R1, marker(R2)), false, 'section answers of a previous report');
  assert.equal(ready(R2, marker(R1)), false, 'rows of a previous report');
  assert.equal(ready(R1, marker(R1, 'B6')), false, 'answers of another section');
  assert.equal(ready(R1, marker(R1), null), false, 'no report');
  // Published table N/A state: unknown until ready, whatever stale answers say.
  assert.deepEqual(m.b7PublishedTableNaState(R1, false, true), { reportId: null, na: false });
  assert.deepEqual(m.b7PublishedTableNaState(R1, true, true), { reportId: R1, na: true });
  assert.deepEqual(m.b7PublishedTableNaState(R1, true, false), { reportId: R1, na: false });
});

test('Materials: queued mutations are refused at execution time while readiness is unknown', async () => {
  const store = makeStore();
  const { row } = await seedRow(store, 'r1', { name: 'Steel', value: 5, unit: 't' });
  const h = makeApp(store, { rows: [row] });
  h.app.tableNa = m.b7PublishedTableNaState(R1, false, false); // rows loaded, section answers not yet
  h.editAmount('r1', '6');
  await h.commitAmount('r1', '6');
  h.editName('r1', 'Steel bar');
  await h.commitName('r1', 'Steel bar');
  await h.unitChange('r1', 'kg');
  await h.omit('r1', true);
  const na = await h.toggleNa(true);
  assert.deepEqual(store.writeCalls(), [], 'no write while the table state is unknown');
  assert.equal((na as { kind: string }).kind, 'refused');
  assert.equal(h.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:r1:amount')), B7_ANSWER_STATE_BLOCKED_MESSAGE);
  assert.equal(h.app.drafts.get(NumericCommitCoordinator.key(R1, 'b7mat:r1:amount')), '6', 'the draft is kept');
  // Once ready (section answers arrived), the same commit proceeds.
  h.app.tableNa = m.b7PublishedTableNaState(R1, true, false);
  await h.commitAmount('r1', '6');
  assert.deepEqual(store.writeCalls(), ['save:Steel:6:t', 'recompute']);
});

test('report switch with different table N/A states: stale answers never publish a state for the next report', async () => {
  // R1 is N/A; the user switches to R2 (not N/A). R2's rows arrive first while
  // the section answers in hand still belong to R1.
  const staleR1Na = true;
  const notReady = m.b7RepeatableTableReady({ reportId: R2, sectionCode: SECTION, hydratedFor: R2, sectionReadyFor: marker(R1) });
  assert.equal(notReady, false);
  const published = m.b7PublishedTableNaState(R2, notReady, notReady && staleR1Na);
  assert.deepEqual(published, { reportId: null, na: false }, 'unknown -- neither R1 N/A nor confirmed "not N/A"');
  // Execution-time view of a queued R2 write: unknown blocks like N/A.
  const tableNaFor = (target: string) => published.reportId !== target || published.na;
  assert.equal(tableNaFor(R2), true);
  // After R2's own section answers: known, not N/A, writes admitted.
  const ready = m.b7RepeatableTableReady({ reportId: R2, sectionCode: SECTION, hydratedFor: R2, sectionReadyFor: marker(R2) });
  const r2 = m.b7PublishedTableNaState(R2, ready, false);
  assert.equal(r2.reportId !== R2 || r2.na, false);

  const store = makeStore();
  const { row } = await seedRow(store, 'x', { value: 1, unit: 't' });
  const h = makeApp(store, { reportId: R2, rows: [row] });
  h.app.tableNa = published;
  h.editAmount('x', '2');
  await h.commitAmount('x', '2');
  assert.deepEqual(store.writeCalls(), []);
  h.app.tableNa = r2;
  await h.commitAmount('x', '2');
  assert.deepEqual(store.writeCalls(), ['save:NULL:2:t', 'recompute']);
});

test('previous-report totals stay concealed while loading (stale derived values / flags are not used)', () => {
  const p = (o: Partial<Parameters<typeof m.b7MaterialTotalPresentation>[0]>) => m.b7MaterialTotalPresentation({
    derivedOmitted: false, derivedNa: false, branchHasOmittedRow: false, pending: false, ready: false, ...o,
  });
  assert.equal(p({}), 'concealed', 'a stale numeric total of the previous report is not shown');
  assert.equal(p({ derivedOmitted: true }), 'concealed', 'a stale Omitted flag of the previous report is not presented');
  assert.equal(p({ derivedNa: true }), 'concealed', 'a stale N/A of the previous report is not presented');
  // Rows of THIS report are loaded and Omitted: still protected.
  assert.equal(p({ branchHasOmittedRow: true }), 'omitted');
});

test('successful empty-table hydration admits edits on one unpersisted placeholder', async () => {
  const store = makeStore();
  // No instances, no raw answers, no derived answers: rows = one placeholder.
  const h = makeApp(store);
  const ready = m.b7RepeatableTableReady({ reportId: R1, sectionCode: SECTION, hydratedFor: R1, sectionReadyFor: marker(R1) });
  // No derived answers persisted: not N/A (a confirmed absence, because ready).
  h.app.tableNa = m.b7PublishedTableNaState(R1, ready, false);
  assert.deepEqual(h.app.tableNa, { reportId: R1, na: false });
  assert.equal(h.app.rows.length, 1);
  assert.equal(m.b7MaterialRowDeletable(1, false), false, 'no Delete on the only empty placeholder');
  await h.unitChange('placeholder-1', 'kg');
  h.editAmount('placeholder-1', '12');
  await h.commitAmount('placeholder-1', '12');
  assert.deepEqual(store.writeCalls(), ['create', 'save:NULL:12:kg', 'recompute']);
  assert.ok(h.app.rows[0].instanceId);
});

test('Waste readiness regression: an unknown table state refuses quantity, unit and add-row writes', async () => {
  const published = m.b7PublishedTableNaState(R1, false, false);
  // VsmeSectionClient: confirmedB7TableNaFor(target) = ref.reportId !== target || ref.na
  const tableNa = published.reportId !== R1 || published.na;
  assert.equal(tableNa, true);
  const row = {
    instanceId: '00000000-0000-4000-8000-000000000001', unit: 'kg' as const,
    diverted: { text: '1', unit: 'kg' as const }, disposal: null, issue: null, tableNa,
  };
  const io = { ensureInstance: async () => null, save: async () => { throw new Error('no write'); }, clear: async () => { throw new Error('no write'); }, recompute: async () => true };
  assert.deepEqual(await waste.runB7FieldCommit(row, 'diverted', '2', io), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.deepEqual(waste.planB7UnitChange(row, 't', []), { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE });
  assert.equal(waste.b7AddRowBlocked(tableNa), true);
  // Ready (rows + section answers of this report): the same write proceeds.
  const ready = m.b7RepeatableTableReady({ reportId: R1, sectionCode: SECTION, hydratedFor: R1, sectionReadyFor: marker(R1) });
  const known = m.b7PublishedTableNaState(R1, ready, false);
  const saves: string[] = [];
  const result = await waste.runB7FieldCommit({ ...row, tableNa: known.reportId !== R1 || known.na }, 'diverted', '2', {
    ...io, save: async (_id: string, field: string, value: number, unit: string) => { saves.push(`${field}:${value}:${unit}`); return true; },
  });
  assert.equal(result.kind, 'saved');
  assert.deepEqual(saves, ['diverted:2:kg']);
});

// =============================================================================
// P5A.2c -- Material Name recovery after partial persistence
// =============================================================================

test('name recovery: unnamed row, context saved, name save failed, reload -> unsaved draft (never confirmed)', async () => {
  const store = makeStore();
  const { row, id } = await seedRow(store, 'r1', { value: 4, unit: 't' }); // initially unnamed
  const h = makeApp(store, { rows: [row] });
  store.failNext('save');
  h.editName('r1', 'Copper');
  const partial = await h.commitName('r1', 'Copper');
  assert.equal(partial?.kind, 'partial');
  assert.equal(store.instances.get(id)?.label, 'Copper', 'context updated');
  assert.equal(store.answers.has(store.key(id, 'name')), false, 'no NameOfMaterialUsed answer');
  assert.equal(h.app.rows[0].materialName, '', 'never claimed in the session');

  // Reload.
  const reloaded = makeApp(store, { rows: [] });
  const hydrated = reloaded.hydrateRow('r1', id);
  assert.deepEqual({ name: hydrated.materialName, unsaved: hydrated.unsavedLabel }, { name: '', unsaved: true });
  const nameKey = NumericCommitCoordinator.key(R1, 'b7mat:r1:name');
  assert.equal(reloaded.app.drafts.get(nameKey), 'Copper', 'offered as a draft');
  assert.equal(reloaded.app.feedback.get(nameKey), m.B7_MATERIAL_NAME_UNSAVED_MESSAGE, 'clearly marked as not saved');
  assert.equal(store.writeCalls().filter((c) => c.startsWith('context') || c === 'create').length, 1, 'hydration never persists it');

  // Amount and Unit writes never materialize the draft / label.
  store.calls.length = 0;
  reloaded.editAmount('r1', '5');
  await reloaded.commitAmount('r1', '5');
  await reloaded.unitChange('r1', 'kg');
  assert.deepEqual(store.writeCalls(), ['save:NULL:5:t', 'recompute', 'save:NULL:5:kg', 'recompute']);
  assert.equal(store.answers.has(store.key(id, 'name')), false);
  assert.equal(reloaded.app.drafts.get(nameKey), 'Copper', 'the recovered draft survives unrelated writes');

  // Explicit confirmation of the UNCHANGED recovered draft: same instance, own axis is no conflict.
  store.calls.length = 0;
  const confirmed = await reloaded.commitName('r1', 'Copper');
  assert.equal(confirmed?.kind, 'saved');
  assert.deepEqual(store.writeCalls(), ['context:Copper', 'save:Copper:null:null'], 'no new instance');
  assert.equal(store.instances.size, 1);
  assert.equal(store.answers.get(store.key(id, 'name'))?.valueText, 'Copper');
  assert.deepEqual({ name: reloaded.app.rows[0].materialName, unsaved: reloaded.app.rows[0].unsavedLabel }, { name: 'Copper', unsaved: false });
  assert.equal(reloaded.app.drafts.has(nameKey), false);
  assert.equal(m.interpretB7MaterialRow(store.instances.get(id)?.label, store.persistedAnswers(id)).unsavedLabel, null);
});

test('name recovery: failed confirmation keeps the draft; duplicates are still refused; clearing resets the context', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { name: 'Steel', value: 1, unit: 't' });
  const b = await seedRow(store, 'b', { value: 2, unit: 't' });
  store.instances.set(b.id, { axis: `material_${b.id}`, label: 'steel' }); // label-only, collides by axis
  const h = makeApp(store, { rows: [a.row] });
  h.hydrateRow('b', b.id);
  const nameKey = NumericCommitCoordinator.key(R1, 'b7mat:b:name');
  const dup = await h.commitName('b', 'steel');
  assert.equal(dup?.kind, 'refused');
  assert.equal(h.app.feedback.get(nameKey), m.B7_MATERIAL_NAME_DUPLICATE_MESSAGE);
  assert.equal(h.app.drafts.get(nameKey), 'steel', 'recoverable draft kept');
  assert.equal(store.answers.has(store.key(b.id, 'name')), false);

  // A different recovered name whose confirmation fails: confirmed state preserved, draft kept.
  store.instances.set(b.id, { axis: 'glass', label: 'Glass' });
  const h2 = makeApp(store, { rows: [a.row] });
  h2.hydrateRow('b', b.id);
  store.failNext('save');
  const failed = await h2.commitName('b', 'Glass');
  assert.equal(failed?.kind, 'partial');
  assert.equal(h2.app.rows[1].materialName, '');
  assert.equal(h2.app.drafts.get(NumericCommitCoordinator.key(R1, 'b7mat:b:name')), 'Glass');
  assert.equal(h2.app.feedback.get(NumericCommitCoordinator.key(R1, 'b7mat:b:name')), m.B7_MATERIAL_NAME_PARTIAL_MESSAGE);

  // Clearing the recovered draft is a confirmed clear: generated, instance-unique context.
  h2.editName('b', '');
  const cleared = await h2.commitName('b', '');
  assert.equal(cleared?.kind, 'saved');
  assert.equal(store.instances.get(b.id)?.axis, `material_${b.id}`);
  assert.equal(m.interpretB7MaterialRow(store.instances.get(b.id)?.label, store.persistedAnswers(b.id)).unsavedLabel, null);
});

// =============================================================================
// P5A.2c -- Materials hydration Retry (attempt guard)
// =============================================================================

test('hydration attempts: only the latest attempt of the active report applies; retry reads only', async () => {
  // Emulates the client effect: each run bumps the sequence; isCurrent() gates every apply.
  const state = { activeReport: R1 as string | null, seq: 0, applied: [] as string[], loadErrorFor: null as string | null, hydratedFor: null as string | null };
  const runAttempt = (reportId: string, read: () => Promise<string[]>) => {
    state.seq += 1;
    const attempt = { reportId, seq: state.seq };
    const isCurrent = () => m.b7HydrationAttemptCurrent(attempt, { reportId: state.activeReport, seq: state.seq });
    return read().then((rows) => {
      if (!isCurrent()) return;
      state.applied = rows;
      state.hydratedFor = reportId;
      state.loadErrorFor = null;
    }, () => {
      if (isCurrent()) state.loadErrorFor = reportId;
    });
  };
  // 1) Initial failure: blocked (not hydrated), error shown.
  await runAttempt(R1, async () => { throw new Error('read failed'); });
  assert.deepEqual({ error: state.loadErrorFor, hydrated: state.hydratedFor }, { error: R1, hydrated: null });
  // 2) Retry without reload succeeds; a late response of the superseded attempt is ignored.
  let releaseOld!: (rows: string[]) => void;
  const old = runAttempt(R1, () => new Promise<string[]>((resolve) => { releaseOld = resolve; }));
  await runAttempt(R1, async () => ['fresh-row']);
  releaseOld(['stale-row']);
  await old;
  assert.deepEqual({ rows: state.applied, hydrated: state.hydratedFor, error: state.loadErrorFor }, { rows: ['fresh-row'], hydrated: R1, error: null });
  // 3) A response for a report the user has left is ignored.
  let releaseR1!: (rows: string[]) => void;
  const pending = runAttempt(R1, () => new Promise<string[]>((resolve) => { releaseR1 = resolve; }));
  state.activeReport = R2;
  releaseR1(['r1-late']);
  await pending;
  assert.deepEqual(state.applied, ['fresh-row']);
  assert.equal(m.b7HydrationAttemptCurrent({ reportId: R1, seq: 3 }, { reportId: R1, seq: 4 }), false);
  assert.equal(m.b7HydrationAttemptCurrent({ reportId: R1, seq: 4 }, { reportId: R1, seq: 4 }), true);
});

// =============================================================================
// P5A.2d -- Omit / unomit confidentiality token lifecycle (queue race)
// =============================================================================

/** Records the presentation of both totals at each instrumented moment. */
const probe = (h: ReturnType<typeof makeApp>, store: Store) => {
  const seen: Array<{ at: string; mass: string; volume: string; tokens: string }> = [];
  const snap = (at: string) => seen.push({
    at, mass: h.present('mass'), volume: h.present('volume'),
    tokens: h.app.tokens.map((t) => `${t.id}:${t.branch}${t.unconfirmed ? ':unconfirmed' : ''}`).join(','),
  });
  const omit = store.io.omit;
  store.io.omit = async (...args) => { snap('persist'); return omit(...args); };
  const recompute = store.io.recompute;
  store.io.recompute = async () => { snap('recompute'); return recompute(); };
  return { seen, snap };
};

test('queue race (Copilot reproduction): kg -> m3 unit change queued before Omit never exposes the Volume total', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 100, unit: 'kg' });
  const b = await seedRow(store, 'b', { value: 50, unit: 'm3' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  const { seen, snap } = probe(h, store);
  void h.unitChange('a', 'm3'); // a: 100 kg -> 100 m3 (Volume total becomes 150)
  void h.omit('a', true);       // requested while the row is still kg
  snap('queued');
  await h.idle();
  snap('done');
  // Every moment from the request until the authoritative result: Volume never shown as a value.
  for (const s of seen.filter((x) => x.at !== 'done')) {
    if (s.at === 'recompute' && s.tokens === '') continue; // the unit change's own recompute (before the Omit)
    assert.notEqual(s.volume, 'value', JSON.stringify(s));
  }
  const queued = seen.find((s) => s.at === 'queued')!;
  assert.deepEqual({ mass: queued.mass, volume: queued.volume }, { mass: 'concealed', volume: 'concealed' }, 'both protected while queued');
  const persist = seen.find((s) => s.at === 'persist')!;
  assert.equal(persist.volume, 'concealed');
  assert.match(persist.tokens, /:volume$/, 'narrowed to the branch actually written');
  assert.equal(store.answers.get(store.key(a.id, 'volume'))?.jsonb.omitted_sensitive, true);
  const done = seen.at(-1)!;
  assert.deepEqual({ mass: done.mass, volume: done.volume, tokens: done.tokens }, { mass: 'value', volume: 'omitted', tokens: '' });
  assert.equal(store.derived.volume?.valueNumeric, 150, 'the server total includes the stored omitted value');
});

test('queue race: m3 -> kg unit change queued before Omit never exposes the Mass total', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 7, unit: 'm3' });
  const b = await seedRow(store, 'b', { value: 3, unit: 't' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  const { seen, snap } = probe(h, store);
  void h.unitChange('a', 'kg');
  void h.omit('a', true);
  snap('queued');
  await h.idle();
  const queued = seen.find((s) => s.at === 'queued')!;
  assert.equal(queued.mass, 'concealed');
  const persist = seen.find((s) => s.at === 'persist')!;
  assert.equal(persist.mass, 'concealed');
  assert.match(persist.tokens, /:mass$/);
  assert.equal(persist.volume, 'value', 'the unaffected branch is presented independently once narrowed');
  const omitRecompute = seen.filter((s) => s.at === 'recompute').at(-1)!;
  assert.equal(omitRecompute.mass, 'concealed', 'after persistence, before recompute / refresh: protected by the narrowed token');
  assert.match(omitRecompute.tokens, /:mass$/);
  assert.equal(store.answers.get(store.key(a.id, 'mass'))?.jsonb.omitted_sensitive, true);
  assert.deepEqual({ mass: h.present('mass'), volume: h.present('volume'), tokens: h.app.tokens }, { mass: 'omitted', volume: 'value', tokens: [] });
});

test('token: protection is kept after a failed recompute, and released by a later successful synchronization', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const b = await seedRow(store, 'b', { value: 1, unit: 'm3' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  store.failNext('recompute');
  await h.omit('a', true);
  assert.equal(h.app.tokens.length, 1);
  assert.equal(h.app.tokens[0].branch, 'mass');
  assert.equal(h.present('mass'), 'omitted');
  assert.equal(h.app.derivedSeen.mass?.jsonb.omitted_sensitive, undefined, 'the derived flag in hand is stale');
  // Unomit with a failed refresh: the row is no longer Omitted, the token keeps it concealed.
  store.failNext('recompute');
  await h.omit('a', false);
  assert.equal(h.app.rows[0].isOmitted, false);
  assert.equal(h.present('mass'), 'concealed', 'unomit never reveals the total before an authoritative refresh');
  // A later successful synchronization (Retry-like operation) releases every earlier token.
  h.editAmount('b', '2');
  await h.commitAmount('b', '2');
  assert.deepEqual(h.app.tokens, []);
  assert.equal(h.present('mass'), 'value');
});

test('token: an uncertain outcome keeps protection past other refreshes until the row is confirmed', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const b = await seedRow(store, 'b', { value: 1, unit: 't' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  store.failNext('uncertain:omit'); // landed, but reported as failed ...
  store.failNext('readBack');        // ... and cannot be read back
  const out = await h.omit('a', true);
  assert.equal(out?.kind, 'unconfirmed');
  assert.equal(h.app.rows[0].issue, 'unconfirmed');
  assert.deepEqual(h.app.tokens.map((t) => [t.branch, t.unconfirmed]), [['mass', true]]);
  h.editAmount('b', '5');
  await h.commitAmount('b', '5');
  assert.equal(h.app.tokens.length, 1, 'another operation\'s refresh never releases an unconfirmed token');
  assert.equal(h.present('mass'), 'omitted', 'the refreshed derived flag also protects it here');
  await h.reconcile('a');
  assert.deepEqual(h.app.tokens, [], 'released once the row is confirmed by read-back');
  assert.equal(h.app.rows[0].isOmitted, true);
  assert.equal(h.present('mass'), 'omitted');
});

test('token: overlapping requests keep each other\'s protection; each narrows independently', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const b = await seedRow(store, 'b', { value: 4, unit: 'm3' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  const { seen } = probe(h, store);
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  void h.omit('a', true);
  void h.omit('b', true);
  assert.deepEqual(h.app.tokens.map((t) => t.branch), ['both', 'both'], 'both queued: both branches protected');
  assert.deepEqual({ mass: h.present('mass'), volume: h.present('volume') }, { mass: 'concealed', volume: 'concealed' });
  release();
  await h.idle();
  const persists = seen.filter((s) => s.at === 'persist');
  assert.equal(persists.length, 2);
  // While a's Omit is written, b's request still protects both branches.
  assert.match(persists[0].tokens, /^\d+:mass,\d+:both$/);
  assert.equal(persists[0].volume, 'concealed');
  assert.match(persists[1].tokens, /^\d+:volume$/, "a's token released by its own refresh; b's narrowed");
  assert.deepEqual(h.app.tokens, []);
});

test('token: rejected, skipped and never-started operations release their own protection only', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const b = await seedRow(store, 'b', { value: 4, unit: 'm3' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  // Skipped: the row is deleted earlier on the chain.
  void h.remove('a', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  const skipped = await h.omit('a', true);
  assert.equal(skipped?.kind, 'skipped');
  assert.deepEqual(h.app.tokens, []);
  // Refused through a confirmed table N/A.
  h.app.tableNa = { reportId: R1, na: true };
  const refused = await h.omit('b', true);
  assert.equal(refused?.kind, 'refused');
  assert.deepEqual(h.app.tokens, []);
  assert.equal(store.writeCalls().filter((c) => c.startsWith('omit')).length, 0);
  // Another operation's token survives a rejection.
  h.app.tableNa = { reportId: R1, na: false };
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  const pendingB = h.omit('b', true);
  h.app.rows = [...h.app.rows, { rowId: 'p', instanceId: null, materialName: '', unit: 'kg', amount: '' }];
  const rejected = h.omit('p', true); // unpersisted placeholder: refused, no phantom row
  release();
  assert.equal((await rejected)?.kind, 'refused');
  await pendingB;
  assert.deepEqual(h.app.tokens, []);
  // Never started: the report changes while it is queued.
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  const notStarted = h.omit('b', false);
  assert.equal(h.app.tokens.length, 1);
  h.switchReport(R2);
  release();
  await notStarted;
  assert.deepEqual(h.app.tokens, [], 'nothing was written: released');
});

test('token: report isolation -- an R1 token never conceals R2 totals', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const h = makeApp(store, { rows: [a.row] });
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  const pending = h.omit('a', true);
  assert.equal(h.present('mass'), 'concealed');
  h.switchReport(R2);
  assert.equal(m.b7MaterialBranchPending(h.app.tokens, R2, 'mass'), false);
  assert.equal(m.b7MaterialBranchPending(h.app.tokens, R1, 'mass'), true);
  release();
  await pending;
  assert.equal(store.writeCalls().filter((c) => c.startsWith('omit')).length, 0, 'never runs for the left report');
});

test('token helpers: request protects both; narrowing / release / unconfirmed / confirmation are per token', () => {
  const t1 = m.b7MaterialOmitRequestToken(1, R1, 'a');
  assert.deepEqual(t1, { id: 1, reportId: R1, rowId: 'a', branch: 'both' });
  let tokens = [t1, m.b7MaterialOmitRequestToken(2, R1, 'b'), m.b7MaterialOmitRequestToken(3, R2, 'a')];
  tokens = m.b7MaterialTokenNarrowed(tokens, 1, 'volume');
  tokens = m.b7MaterialTokenNarrowed(tokens, 2, null);
  assert.deepEqual(tokens.map((t) => t.branch), ['volume', 'both', 'both']);
  tokens = m.b7MaterialTokenUnconfirmed(tokens, 1);
  assert.deepEqual(m.b7MaterialTokensAfterRefresh(tokens, R1, 2).map((t) => t.id), [1, 3], 'unconfirmed kept; other report untouched');
  assert.deepEqual(m.b7MaterialTokensAfterRowConfirmed(tokens, R1, 'a').map((t) => t.id), [2, 3]);
  assert.deepEqual(m.b7MaterialTokensAfterRowConfirmed(tokens, R2).map((t) => t.id), [1, 2, 3], 'only unconfirmed tokens are confirmed away');
  assert.deepEqual(m.b7MaterialTokenReleased(tokens, 2).map((t) => t.id), [1, 3]);
});

// =============================================================================
// P5A.2e -- orphaned unconfirmed token after a CONFIRMED deletion
// =============================================================================

/** Rows a (10 t) and b (5 t); a's Omit has an uncertain outcome and cannot be read back. */
const uncertainOmitScenario = async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const b = await seedRow(store, 'b', { value: 5, unit: 't' });
  const h = makeApp(store, { rows: [a.row, b.row] });
  store.failNext('uncertain:omit');
  store.failNext('readBack');
  const out = await h.omit('a', true);
  assert.equal(out?.kind, 'unconfirmed');
  assert.deepEqual(h.app.tokens.map((t) => [t.rowId, t.branch, t.unconfirmed]), [['a', 'mass', true]]);
  const placeholder = () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' });
  return { store, h, a, b, placeholder };
};

test('Copilot reproduction: uncertain Omit, confirmed deletion, failed sync, successful Retry releases the token', async () => {
  const { store, h, placeholder } = await uncertainOmitScenario();
  store.failNext('recompute');
  const deleted = await h.remove('a', placeholder);
  assert.deepEqual(deleted, { kind: 'deleted', syncFailed: true });
  assert.notEqual(h.present('mass'), 'value', 'protected until synchronization succeeds');
  assert.equal(h.app.tokens.length, 1);
  assert.equal(h.app.tokens[0].unconfirmed, undefined, 'now a normal pending token');
  assert.equal(h.app.tokens[0].branch, 'mass', 'branch protection preserved');
  // A failed Retry keeps it.
  store.failNext('recompute');
  await h.retrySync();
  assert.notEqual(h.present('mass'), 'value');
  assert.equal(h.app.tokens.length, 1);
  // A successful Retry releases it; the total is authoritative again.
  await h.retrySync();
  assert.deepEqual(h.app.tokens, []);
  assert.equal(h.present('mass'), 'value');
  assert.equal(h.app.derivedSeen.mass?.valueNumeric, 5);
  assert.equal(h.app.syncErrorFor, null);
});

test('confirmed deletion with a successful synchronization releases the row\'s unconfirmed token at once', async () => {
  const { h, placeholder } = await uncertainOmitScenario();
  const deleted = await h.remove('a', placeholder);
  assert.deepEqual(deleted, { kind: 'deleted', syncFailed: false });
  assert.deepEqual(h.app.tokens, []);
  assert.equal(h.present('mass'), 'value');
});

test('failed or uncertain deletion never releases the unconfirmed protection', async () => {
  const failed = await uncertainOmitScenario();
  failed.store.failNext('delete');
  assert.deepEqual(await failed.h.remove('a', failed.placeholder), { kind: 'failed' });
  await failed.h.retrySync();
  assert.deepEqual(failed.h.app.tokens.map((t) => t.unconfirmed), [true], 'kept: the row still exists and is unconfirmed');
  assert.equal(failed.h.present('mass'), 'omitted', 'the refreshed derived flag (Omit landed) also protects it');

  // Uncertain deletion: the RPC reports failure although the row was deleted.
  const uncertain = await uncertainOmitScenario();
  const realDelete = uncertain.store.io.deleteRow;
  uncertain.store.io.deleteRow = async (id) => { await realDelete(id); return false; };
  assert.deepEqual(await uncertain.h.remove('a', uncertain.placeholder), { kind: 'failed' });
  await uncertain.h.retrySync();
  assert.deepEqual(uncertain.h.app.tokens.map((t) => t.unconfirmed), [true], 'not released on an unconfirmed deletion (reload re-hydrates)');
  assert.equal(uncertain.h.present('mass'), 'concealed');
});

// P5A.2f supersedes the P5A.2e expectation that an earlier-admitted Retry
// executing after the confirmed deletion leaves the token active.
test('Copilot P5A.2f reproduction: a Retry queued before the deletion completes releases the token when it succeeds', async () => {
  const { store, h, placeholder } = await uncertainOmitScenario();   // 1. uncertain Omit outcome
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  store.failNext('recompute');                                          // 4. ... its synchronization fails
  const deleting = h.remove('a', placeholder);                          // 2. confirmed deletion in progress
  const earlyRetry = h.retrySync();                                     // 3. Retry queued before it completes
  release();
  assert.deepEqual(await deleting, { kind: 'deleted', syncFailed: true });
  assert.notEqual(h.present('mass'), 'value', 'protected between the deletion and the Retry');
  assert.equal(h.app.syncErrorFor, R1);
  await earlyRetry;                                                     // 5./6. executes after the deletion, succeeds
  assert.deepEqual(h.app.tokens, [], '7. released');
  assert.equal(h.present('mass'), 'value', 'no stale concealment');
  assert.equal(h.app.derivedSeen.mass?.valueNumeric, 5, 'post-deletion authoritative total');
  assert.equal(h.app.syncErrorFor, null);
});

test('a failed queued Retry keeps the transitioned protection; the next successful synchronization releases it', async () => {
  const { store, h, placeholder } = await uncertainOmitScenario();
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  store.failNext('recompute', 2);                                       // deletion sync AND the queued Retry fail
  const deleting = h.remove('a', placeholder);
  const earlyRetry = h.retrySync();
  release();
  await deleting;
  await earlyRetry;
  assert.equal(h.app.tokens.length, 1);
  assert.equal(h.app.tokens[0].unconfirmed, undefined);
  assert.equal(h.app.tokens[0].branch, 'mass');
  assert.notEqual(h.present('mass'), 'value');
  assert.equal(h.app.syncErrorFor, R1, 'Retry stays available');
  await h.retrySync();
  assert.deepEqual(h.app.tokens, []);
  assert.equal(h.present('mass'), 'value');
});

test('deletion transitions only that row\'s unconfirmed tokens; other rows, reports and newer requests keep theirs', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const c = await seedRow(store, 'c', { value: 2, unit: 'm3' });
  const b = await seedRow(store, 'b', { value: 5, unit: 't' });
  const h = makeApp(store, { rows: [a.row, c.row, b.row] });
  for (const rowId of ['a', 'c']) {
    store.failNext('uncertain:omit');
    store.failNext('readBack');
    await h.omit(rowId, true);
  }
  h.app.tokens = [...h.app.tokens, { id: 900, reportId: R2, rowId: 'a', branch: 'both', unconfirmed: true }];
  // Deletion of a (sync fails) followed by a newer Omit request on b.
  let release!: () => void;
  void h.coordinator.enqueue(R1, CHAIN, () => new Promise<void>((resolve) => { release = resolve; }));
  store.failNext('recompute');
  const deleting = h.remove('a', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  const newer = h.omit('b', true);
  const newerToken = h.app.tokens.at(-1)!;
  assert.equal(newerToken.branch, 'both');
  release();
  await deleting;
  assert.ok(h.app.tokens.some((t) => t.id === newerToken.id), 'the newer queued request keeps its protection');
  await newer;
  const byRow = (rowId: string, reportId = R1) => h.app.tokens.filter((t) => t.rowId === rowId && t.reportId === reportId);
  assert.deepEqual(byRow('c').map((t) => t.unconfirmed), [true], 'another row\'s unconfirmed token is untouched');
  assert.deepEqual(byRow('a', R2).map((t) => t.unconfirmed), [true], 'another report\'s token is untouched');
  assert.equal(byRow('a').length, 0, "a: released by b's successful synchronization, which executed after the deletion");
  await h.retrySync();
  assert.equal(byRow('a').length, 0);
  assert.deepEqual(byRow('c').map((t) => t.unconfirmed), [true]);
  assert.equal(byRow('a', R2).length, 1);
});

test('token helper: deletion releases, or keeps as pending with the ORIGINAL id, only the row\'s unconfirmed tokens', () => {
  const tokens = [
    { id: 1, reportId: R1, rowId: 'a', branch: 'mass' as const, unconfirmed: true },
    { id: 2, reportId: R1, rowId: 'a', branch: 'volume' as const },
    { id: 3, reportId: R1, rowId: 'c', branch: 'mass' as const, unconfirmed: true },
    { id: 4, reportId: R2, rowId: 'a', branch: 'both' as const, unconfirmed: true },
  ];
  assert.deepEqual(m.b7MaterialTokensAfterRowDeleted(tokens, R1, 'a', true).map((t) => t.id), [2, 3, 4]);
  const pending = m.b7MaterialTokensAfterRowDeleted(tokens, R1, 'a', false);
  assert.deepEqual(pending.map((t) => [t.id, t.branch, t.unconfirmed]), [[1, 'mass', undefined], [2, 'volume', undefined], [3, 'mass', true], [4, 'both', true]]);
  assert.deepEqual(m.b7MaterialTokensAfterRefresh(pending, R1, 1).map((t) => t.id), [2, 3, 4], 'the next successful synchronization releases it');
  assert.deepEqual(m.b7MaterialTokensAfterRefresh(pending, R2, 99).map((t) => t.id), [1, 2, 3, 4], 'another report never releases it');
});

// =============================================================================
// P5A.2g -- omitted-disclosure summary after a confirmed Materials deletion
// =============================================================================

test('Copilot P5A.2g reproduction: uncertain Omit then confirmed deletion re-syncs the summary despite isOmitted=false', async () => {
  const { store, h, placeholder } = await uncertainOmitScenario(); // Omit landed; read-back failed
  assert.equal(h.app.rows[0].isOmitted, false, 'the confirmed local row still says not Omitted');
  assert.deepEqual(h.app.summary, ['B7'], 'the summary reflects the persisted Omit');
  const before = store.summaryCalls;
  const deleted = await h.remove('a', placeholder);
  assert.deepEqual(deleted, { kind: 'deleted', syncFailed: false });
  assert.equal(store.summaryCalls, before + 1, 'synchronized although the old local flag was false');
  assert.deepEqual(h.app.summary, [], 'no other omitted B7 answer remains: B7 removed');
  assert.equal(h.app.syncErrorFor, null);
  assert.deepEqual(h.app.tokens, [], 'deletion + full synchronization release the unconfirmed token');
  assert.equal(h.present('mass'), 'value');
});

test('summary after deletion: B7 stays listed while another omitted B7 answer remains', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't', omitted: true });
  const b = await seedRow(store, 'b', { value: 5, unit: 'm3', omitted: true });
  const h = makeApp(store, { rows: [a.row, b.row] });
  h.app.summary = ['B7'];
  await h.remove('a', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  assert.deepEqual(h.app.summary, ['B7'], 'row b is still Omitted');
  await h.remove('b', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  assert.deepEqual(h.app.summary, []);
  // Another omitted B7 answer outside Materials (e.g. Waste) keeps B7 listed.
  const other = makeStore();
  const c = await seedRow(other, 'c', { value: 1, unit: 't' });
  other.otherOmittedB7 = true;
  const h2 = makeApp(other, { rows: [c.row] });
  await h2.remove('c', () => ({ rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }));
  assert.deepEqual(h2.app.summary, ['B7']);
});

test('summary after deletion: a failed summary sync is a synchronization failure (Retry), never a failed deletion', async () => {
  const { store, h, a, placeholder } = await uncertainOmitScenario();
  store.failures.set('summary', 1);
  const deleted = await h.remove('a', placeholder);
  assert.deepEqual(deleted, { kind: 'deleted', syncFailed: false }, 'the deletion stands');
  assert.equal(store.instances.has(a.id), false, 'deleted in the store');
  assert.deepEqual(h.app.rows.map((r) => r.rowId), ['b'], 'row removed locally');
  assert.equal(h.app.syncErrorFor, R1, 'existing Retry path exposed');
  assert.deepEqual(h.app.summary, ['B7'], 'stale until Retry');
  assert.equal(h.app.tokens.length, 1, 'not fully synchronized: the token stays as a normal pending token');
  assert.equal(h.app.tokens[0].unconfirmed, undefined);
  await h.retrySync();
  assert.deepEqual(h.app.summary, [], 'successful Retry restores the correct summary');
  assert.equal(h.app.syncErrorFor, null);
  assert.deepEqual(h.app.tokens, []);
  assert.equal(h.present('mass'), 'value');
});

test('summary after deletion: never for a local placeholder or an unsuccessful deletion', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const h = makeApp(store, { rows: [a.row, { rowId: 'p', instanceId: null, materialName: '', unit: '', amount: '' }] });
  const before = store.summaryCalls;
  assert.deepEqual(await h.remove('p', () => ({ rowId: 'q', instanceId: null, materialName: '', unit: '', amount: '' })), { kind: 'local' });
  store.failNext('delete');
  assert.deepEqual(await h.remove('a', () => ({ rowId: 'q', instanceId: null, materialName: '', unit: '', amount: '' })), { kind: 'failed' });
  assert.equal(store.summaryCalls, before);
});

// =============================================================================
// P5A.2h -- explicit outcome of the omitted-disclosure summary synchronization
// =============================================================================

const summaryIo = (overrides: Partial<import('./b7MaterialsNumeric').OmittedSummarySyncIo> = {}) => {
  const calls = { persisted: [] as string[], applied: 0, lookups: 0 };
  const io: import('./b7MaterialsNumeric').OmittedSummarySyncIo = {
    catalogQuestionId: 'q-summary',
    lookupQuestionId: async () => { calls.lookups += 1; return { id: 'q-fallback', error: null }; },
    persist: async (questionId) => { calls.persisted.push(questionId); return () => { calls.applied += 1; }; },
    ...overrides,
  };
  return { io, calls };
};

test('summary sync outcome: true only after persistence; the view is updated', async () => {
  const { io, calls } = summaryIo();
  assert.equal(await m.runOmittedSummarySync(io), true);
  assert.deepEqual(calls, { persisted: ['q-summary'], applied: 1, lookups: 0 });
  const fallback = summaryIo({ catalogQuestionId: '' });
  assert.equal(await m.runOmittedSummarySync(fallback.io), true);
  assert.deepEqual(fallback.calls, { persisted: ['q-fallback'], applied: 1, lookups: 1 });
});

test('summary sync outcome: an unresolved summary question or a failed fallback lookup returns false (no write)', async () => {
  const missing = summaryIo({ catalogQuestionId: '', lookupQuestionId: async () => ({ id: null, error: null }) });
  assert.equal(await m.runOmittedSummarySync(missing.io), false);
  assert.deepEqual(missing.calls.persisted, []);
  const failedLookup = summaryIo({ catalogQuestionId: '  ', lookupQuestionId: async () => ({ id: null, error: { message: 'lookup failed' } }) });
  assert.equal(await m.runOmittedSummarySync(failedLookup.io), false);
  assert.deepEqual(failedLookup.calls.persisted, []);
  const errorWithId = summaryIo({ catalogQuestionId: '', lookupQuestionId: async () => ({ id: 'q', error: { message: 'x' } }) });
  assert.equal(await m.runOmittedSummarySync(errorWithId.io), false, 'an errored lookup is never trusted');
});

test('summary sync outcome: persistence and lookup exceptions still propagate (existing failure path)', async () => {
  const persistError = new Error('upsert failed');
  await assert.rejects(m.runOmittedSummarySync(summaryIo({ persist: async () => { throw persistError; } }).io), persistError);
  const lookupError = new Error('network');
  await assert.rejects(m.runOmittedSummarySync(summaryIo({ catalogQuestionId: '', lookupQuestionId: async () => { throw lookupError; } }).io), lookupError);
});

test('summary sync outcome: persisted after a view switch -> success, without updating the other view', async () => {
  let active = true;
  const { io, calls } = summaryIo({ isViewActive: () => active });
  const persist = io.persist;
  io.persist = async (questionId) => { const apply = await persist(questionId); active = false; return apply; };
  assert.equal(await m.runOmittedSummarySync(io), true);
  assert.deepEqual({ persisted: calls.persisted, applied: calls.applied }, { persisted: ['q-summary'], applied: 0 });
});

test('Copilot P5A.2h reproduction: unresolved summary question after a confirmed deletion exposes Retry; Retry restores it', async () => {
  const { store, h, placeholder } = await uncertainOmitScenario();
  assert.deepEqual(store.summary.persisted, ['B7']);
  store.summary.catalogQuestionId = '';
  store.summary.lookup = async () => ({ id: null, error: { message: 'lookup failed' } });
  const deleted = await h.remove('a', placeholder);
  assert.deepEqual(deleted, { kind: 'deleted', syncFailed: false }, 'the deletion is not reported as failed');
  assert.equal(h.app.syncErrorFor, R1, 'unsuccessful summary synchronization is recognized: Retry exposed');
  assert.deepEqual(store.summary.persisted, ['B7'], 'nothing persisted: still stale');
  assert.equal(h.app.tokens.length, 1, 'not fully synchronized: pending protection kept');
  assert.notEqual(h.present('mass'), 'value');
  // The question becomes resolvable; Retry synchronizes.
  store.summary.lookup = async () => ({ id: 'q-summary', error: null });
  await h.retrySync();
  assert.deepEqual(store.summary.persisted, [], 'correct summary persisted');
  assert.deepEqual(h.app.summary, []);
  assert.equal(h.app.syncErrorFor, null);
  assert.deepEqual(h.app.tokens, [], 'eligible confidentiality protection released');
  assert.equal(h.present('mass'), 'value');
});

test('summary outcome: an Omit whose summary question cannot be resolved reports a synchronization failure', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const h = makeApp(store, { rows: [a.row] });
  store.summary.catalogQuestionId = '';
  store.summary.lookup = async () => ({ id: null, error: null });
  const out = await h.omit('a', true);
  assert.deepEqual(out, { kind: 'saved', isOmitted: true, branch: 'mass', syncFailed: false }, 'the Omit itself is persisted');
  assert.equal(h.app.syncErrorFor, R1);
  assert.equal(h.app.tokens.length, 1);
  store.summary.catalogQuestionId = 'q-summary';
  await h.retrySync();
  assert.deepEqual(store.summary.persisted, ['B7']);
  assert.equal(h.app.syncErrorFor, null);
  assert.deepEqual(h.app.tokens, []);
});

test('summary outcome: persisted after a report switch never mutates the next report\'s UI', async () => {
  const store = makeStore();
  const a = await seedRow(store, 'a', { value: 10, unit: 't' });
  const h = makeApp(store, { rows: [a.row] });
  h.app.summary = ['previous'];
  store.summary.afterPersist = () => { h.switchReport(R2); };
  await h.omit('a', true);
  assert.deepEqual(store.summary.persisted, ['B7'], 'persisted for its own report');
  assert.deepEqual(h.app.summary, ['previous'], 'the next report\'s view is untouched');
  assert.equal(h.app.syncErrorFor, null, 'no sync error published on the next report');
});
