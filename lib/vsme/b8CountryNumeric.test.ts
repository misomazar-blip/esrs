/**
 * Tests for the B8 Phase 2B.1 Country numeric input and persistence migration.
 *
 *   node --test lib/vsme/b8CountryNumeric.test.ts
 *
 * - The Country employee resolver: the shared parser and exact transport with
 *   the non-negative policy, plus the local NUMERIC(20,4) storage check on the
 *   canonical decimal string; trusted persisted values and Enter.
 * - Ordered persistence through the REAL NumericCommitCoordinator, wired as
 *   VsmeSectionClient wires the Country table: one report-scoped chain for
 *   employee commits, country changes, lazy creation, row deletion and
 *   table-level N/A / Omit; every operation evaluated against the latest
 *   ACCEPTED row when it runs, against an in-memory fake of the existing RPCs.
 * - Lifecycle contracts: surviving instance UUID / NULL, compensating orphan
 *   cleanup outcomes and read-back reconciliation.
 * - Exact allocation summary.
 * - Static guards on the client wiring and the protected SQL contracts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';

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
const country: typeof import('./b8CountryNumeric') = await import('./b8CountryNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const enterMod: typeof import('../numericEnterKey') = await import('../numericEnterKey.ts');
// @ts-expect-error -- see above.
const materialsMod: typeof import('./b7MaterialsNumeric') = await import('./b7MaterialsNumeric.ts');

type Row = import('./b8CountryNumeric').B8CountryAcceptedRow;
type RowIo = import('./b8CountryNumeric').B8CountryRowIo;
type WriteResult = import('./b8CountryNumeric').B8CountryWriteResult;

const {
  B8_COUNTRY_CHAIN_ID,
  B8_COUNTRY_DUPLICATE_MESSAGE,
  B8_COUNTRY_EMPLOYEES_CAPACITY_MESSAGE,
  B8_COUNTRY_EMPLOYEES_POLICY,
  B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE,
  B8_COUNTRY_SELECT_FIRST_MESSAGE,
  B8_COUNTRY_TABLE_LOCKED_MESSAGE,
  b8CountryAllocationMessage,
  b8CountryCodesInOtherRows,
  b8CountryEmployeesParam,
  b8CountryNumericSaveOutcome,
  b8CountryRowsAfterDelete,
  beginB8CountryTableSaving,
  checkB8CountryEmployeesStorage,
  computeB8CountryAllocation,
  formatB8CountryExactValue,
  isB8CountryEmployeesInputAvailable,
  isB8CountryRowDeletable,
  isB8CountryRowEmpty,
  isB8CountryTableSaving,
  resolveB8CountryEmployeesCommit,
  runB8CountryCountryChange,
  runB8CountryEmployeesCommit,
  runB8CountryRowDelete,
  runB8CountryRowWrite,
  runB8CountryTableState,
  sameB8CountryEmployees,
} = country;
const {
  NUMERIC_INPUT_INVALID_MESSAGE,
  NUMERIC_INPUT_NEGATIVE_MESSAGE,
  NUMERIC_INPUT_PRECISION_MESSAGE,
  NumericCommitChainClosedError,
  NumericCommitCoordinator,
  planNumericCommitSettlement,
} = commitMod;

const valueOf = (raw: string, accepted?: string) => {
  const resolution = resolveB8CountryEmployeesCommit(raw, accepted);
  return resolution.kind === 'value' ? resolution.canonical : resolution.kind === 'empty' ? '<empty>' : `invalid:${resolution.message}`;
};

// --- Numeric policy -----------------------------------------------------------

test('Country policy: zero, decimals with comma or dot, space grouping, trailing zeros', () => {
  assert.equal(valueOf('0'), '0');
  assert.equal(valueOf('0,0000'), '0.0000');
  assert.equal(valueOf('12'), '12');
  assert.equal(valueOf('12,5'), '12.5');
  assert.equal(valueOf('12.5'), '12.5');
  assert.equal(valueOf('12.1234'), '12.1234');
  assert.equal(valueOf('12,12340'), '12.12340');
  assert.equal(valueOf('12.123400000'), '12.123400000');
  assert.equal(valueOf('1 234,5'), '1234.5');
  assert.equal(valueOf('1 234 567,25'), '1234567.25');
  assert.equal(valueOf(',5'), '0.5');
  assert.equal(valueOf('-0'), '0');
  assert.deepEqual(B8_COUNTRY_EMPLOYEES_POLICY, { allowNegative: false });
});

test('Country policy: invalid syntax and negatives are rejected with the shared messages', () => {
  for (const raw of ['abc', '1,2.3', '1.2.3', '12 34', '1 234 5', '3,', '-', '1e3', '0x10']) {
    assert.equal(valueOf(raw), `invalid:${NUMERIC_INPUT_INVALID_MESSAGE}`, raw);
  }
  for (const raw of ['-1', '-0,5', '−12']) {
    assert.equal(valueOf(raw), `invalid:${NUMERIC_INPUT_NEGATIVE_MESSAGE}`, raw);
  }
  assert.equal(valueOf('   '), '<empty>');
});

test('Country policy: values needing rounding or exceeding NUMERIC(20,4) are rejected, never rounded', () => {
  assert.equal(valueOf('12.12345'), `invalid:${B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE}`);
  assert.equal(valueOf('0,00001'), `invalid:${B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE}`);
  assert.equal(valueOf('12.123450'), `invalid:${B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE}`);
  // 16 integer digits fit; 17 do not (exactly transportable, still too large).
  assert.equal(valueOf('1000000000000000'), '1000000000000000');
  assert.equal(valueOf('100000000000000000'), `invalid:${B8_COUNTRY_EMPLOYEES_CAPACITY_MESSAGE}`);
  // Not exactly transportable as a JSON number: refused by the shared transport check.
  assert.equal(valueOf('0.1234567890123456789'), `invalid:${NUMERIC_INPUT_PRECISION_MESSAGE}`);
  assert.equal(valueOf('9007199254740993'), `invalid:${NUMERIC_INPUT_PRECISION_MESSAGE}`);
});

test('storage check works on decimal strings only (no floating point, no epsilon)', () => {
  assert.equal(checkB8CountryEmployeesStorage('12.12340'), null);
  assert.equal(checkB8CountryEmployeesStorage('12.1234000000000000000000001'), B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE);
  assert.equal(checkB8CountryEmployeesStorage('0.0001'), null);
  assert.equal(checkB8CountryEmployeesStorage('1e-4'), null);
  assert.equal(checkB8CountryEmployeesStorage('1e-5'), B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE);
  assert.equal(checkB8CountryEmployeesStorage('9999999999999999.9999'), null);
  assert.equal(checkB8CountryEmployeesStorage('10000000000000000'), B8_COUNTRY_EMPLOYEES_CAPACITY_MESSAGE);
  const source = fs.readFileSync(new URL('./b8CountryNumeric.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /EPSILON|toFixed\(|Math\.round/);
});

test('trusted persisted values: the untouched accepted text is accepted unchanged', () => {
  assert.equal(valueOf('12.5', '12.5'), '12.5');
  assert.equal(valueOf('0.0001', '0.0001'), '0.0001');
  assert.ok(sameB8CountryEmployees('12.5', '12.50'));
  assert.ok(sameB8CountryEmployees('0', '0.0000'));
  assert.ok(!sameB8CountryEmployees('12.5', '12.5001'));
  assert.ok(!sameB8CountryEmployees('', '0'));
  assert.ok(sameB8CountryEmployees('', ''));
});

test('exact transport parameter: null clears, exact numbers only', () => {
  assert.equal(b8CountryEmployeesParam(''), null);
  assert.equal(b8CountryEmployeesParam('12.50'), 12.5);
  assert.equal(b8CountryEmployeesParam('0'), 0);
  assert.equal(b8CountryEmployeesParam('9007199254740993'), undefined);
  assert.equal(b8CountryEmployeesParam('not a number'), undefined);
});

test('Enter confirms through one real blur for valid input and keeps focus for invalid input', () => {
  const press = (value: string) => {
    let blurred = 0;
    let shown = 0;
    const event = {
      key: 'Enter', repeat: false, keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
      nativeEvent: {}, preventDefault: () => undefined, isDefaultPrevented: () => false,
      currentTarget: { value, disabled: false, readOnly: false, blur: () => { blurred += 1; } },
    };
    const result = enterMod.handleNumericEnterKey(event, (raw) => enterMod.numericEnterDecision(
      resolveB8CountryEmployeesCommit(raw, '10'),
      () => { shown += 1; },
    ));
    return { result, blurred, shown };
  };
  assert.deepEqual(press('12,5'), { result: 'commit', blurred: 1, shown: 0 });
  assert.deepEqual(press(''), { result: 'commit', blurred: 1, shown: 0 });
  assert.deepEqual(press('12.12345'), { result: 'invalid', blurred: 0, shown: 1 });
  assert.deepEqual(press('-3'), { result: 'invalid', blurred: 0, shown: 1 });
});

// --- In-memory RPC fake -----------------------------------------------------------

type Deferred = { promise: Promise<void>; release: () => void };
const deferred = (): Deferred => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};

class FakeCountryDb {
  instances = new Map<string, { country: string | null; employees: number | null }>();
  calls: string[] = [];
  private seq = 0;
  createError: Error | null = null;
  upsertError: Error | null = null;
  rollbackOutcome: 'deleted' | 'retained' | 'not_found' | Error = 'deleted';
  readBackResult: { countryCode: string; employees: string } | 'gone' | Error = 'gone';
  deleteError: Error | null = null;
  refreshOk = true;
  upsertGate: Deferred | null = null;

  seed(id: string, countryCode: string | null, employees: number | null) {
    this.instances.set(id, { country: countryCode, employees });
  }

  io(): RowIo & { deleteInstance: (id: string) => Promise<void> } {
    return {
      create: async () => {
        this.calls.push('create');
        if (this.createError) throw this.createError;
        const id = `inst-${++this.seq}`;
        this.instances.set(id, { country: null, employees: null });
        return id;
      },
      upsert: async (instanceId, countryCode, employees) => {
        this.calls.push(`upsert:${instanceId}:${countryCode}:${employees}`);
        if (this.upsertGate) await this.upsertGate.promise;
        if (this.upsertError) throw this.upsertError;
        for (const [id, value] of this.instances) {
          if (id !== instanceId && countryCode && value.country === countryCode) {
            throw new Error(`Country ${countryCode} is already used in this table`);
          }
        }
        if (countryCode === null && employees === null) {
          this.instances.delete(instanceId);
          return null;
        }
        this.instances.set(instanceId, { country: countryCode, employees });
        return instanceId;
      },
      deleteIfOrphaned: async (instanceId) => {
        this.calls.push(`rollback:${instanceId}`);
        if (this.rollbackOutcome instanceof Error) throw this.rollbackOutcome;
        if (this.rollbackOutcome === 'deleted') this.instances.delete(instanceId);
        return this.rollbackOutcome;
      },
      readBack: async (instanceId) => {
        this.calls.push(`readBack:${instanceId}`);
        if (this.readBackResult instanceof Error) throw this.readBackResult;
        return this.readBackResult;
      },
      refresh: async () => {
        this.calls.push('refresh');
        return this.refreshOk;
      },
      deleteInstance: async (instanceId) => {
        this.calls.push(`delete:${instanceId}`);
        if (this.deleteError) throw this.deleteError;
        this.instances.delete(instanceId);
      },
    };
  }

  rpcCalls() {
    return this.calls.filter((call) => call !== 'refresh');
  }
}

/**
 * The client wiring in miniature: accepted rows (synchronous source for
 * queued operations), shared numeric drafts with coordinator generations,
 * one report-scoped chain, table lock read when an operation RUNS.
 */
const makeTable = (initialRows: Row[], options: { reportId?: string } = {}) => {
  const db = new FakeCountryDb();
  const coordinator = new NumericCommitCoordinator();
  const state = {
    activeReportId: options.reportId ?? 'report-a',
    rows: initialRows.map((row) => ({ ...row })),
    locked: false,
    drafts: {} as Record<string, string>,
    feedback: {} as Record<string, { kind: string; message: string }>,
    rowErrors: {} as Record<string, string>,
    syncError: false,
  };
  let placeholderSeq = 0;
  const draftKey = (reportId: string, rowId: string) => NumericCommitCoordinator.key(reportId, `b8country:${rowId}:employees`);
  const latest = (rowId: string) => state.rows.find((row) => row.id === rowId) ?? null;
  const isActive = (reportId: string) => state.activeReportId === reportId;
  const apply = (reportId: string, rowId: string, result: WriteResult) => {
    if (!isActive(reportId)) return;
    const patch = result.kind === 'saved' || result.kind === 'local' || result.kind === 'not_saved' ? result.patch : null;
    if (patch) state.rows = state.rows.map((row) => (row.id === rowId ? { ...row, ...patch } : row));
    if (result.kind === 'saved') state.syncError = result.syncFailed;
  };
  const enqueue = (reportId: string, operation: () => Promise<void>) => coordinator.enqueue(reportId, B8_COUNTRY_CHAIN_ID, async () => {
    if (!isActive(reportId)) return;
    await operation();
  }).catch((error: unknown) => {
    if (!(error instanceof NumericCommitChainClosedError)) throw error;
  });

  const editEmployees = (rowId: string, text: string) => {
    coordinator.noteEdit(state.activeReportId, `b8country:${rowId}:employees`);
    state.drafts[draftKey(state.activeReportId, rowId)] = text;
  };
  const commitEmployees = (rowId: string, rawText: string): Promise<void> | 'untouched' | 'invalid' => {
    const reportId = state.activeReportId;
    const key = draftKey(reportId, rowId);
    if (!(key in state.drafts)) return 'untouched';
    const row = latest(rowId);
    if (!row) return 'untouched';
    const resolution = resolveB8CountryEmployeesCommit(rawText, row.employees);
    if (resolution.kind === 'invalid') {
      state.feedback[key] = { kind: 'invalid', message: resolution.message };
      return 'invalid';
    }
    let settled: WriteResult | null = null;
    const { done } = coordinator.commit({
      reportId,
      questionId: `b8country:${rowId}:employees`,
      chainQuestionId: B8_COUNTRY_CHAIN_ID,
      rawText,
      acceptedText: row.employees,
      policy: B8_COUNTRY_EMPLOYEES_POLICY,
      directAdmission: false,
      isReportActive: isActive,
      write: async (canonical) => {
        const result = await runB8CountryEmployeesCommit({
          row: latest(rowId), canonical, tableLocked: state.locked, rows: state.rows, io: db.io(),
        });
        settled = result;
        apply(reportId, rowId, result);
        return b8CountryNumericSaveOutcome(result);
      },
    });
    assert.ok(done);
    delete state.feedback[key];
    return done.then((result) => {
      if (!isActive(reportId)) return;
      const settlement = planNumericCommitSettlement(result);
      if (settlement.clearDraft) delete state.drafts[key];
      if (!result.latest) return;
      const outcome = settled as WriteResult | null;
      if (settlement.feedback === 'sync') state.feedback[key] = { kind: 'sync', message: 'sync' };
      else if (outcome && (outcome.kind === 'refused' || outcome.kind === 'not_saved')) {
        state.feedback[key] = { kind: 'invalid', message: outcome.message };
      }
    });
  };
  const changeCountry = (rowId: string, code: string) => {
    const reportId = state.activeReportId;
    return enqueue(reportId, async () => {
      const result = await runB8CountryCountryChange({
        row: latest(rowId), countryCode: code, tableLocked: state.locked, rows: state.rows, io: db.io(),
      });
      apply(reportId, rowId, result);
      if (result.kind === 'refused' || result.kind === 'not_saved') state.rowErrors[rowId] = result.message;
    });
  };
  const deleteRow = (rowId: string) => {
    const reportId = state.activeReportId;
    return enqueue(reportId, async () => {
      const result = await runB8CountryRowDelete({ row: latest(rowId), tableLocked: state.locked, io: db.io() });
      if (!isActive(reportId)) return;
      if (result.kind === 'deleted') {
        state.rows = b8CountryRowsAfterDelete(state.rows, rowId, () => ({ id: `placeholder-${++placeholderSeq}`, instanceId: null, countryCode: '', employees: '' }));
        delete state.drafts[draftKey(reportId, rowId)];
      } else if (result.kind !== 'skipped') {
        state.rowErrors[rowId] = result.message;
      }
    });
  };
  const setTableState = (locked: boolean, ioOverrides: { fail?: boolean; refreshOk?: boolean; summaryOk?: boolean } = {}) => {
    const reportId = state.activeReportId;
    return enqueue(reportId, async () => {
      const result = await runB8CountryTableState({
        write: async () => {
          db.calls.push(`table:${locked}`);
          if (ioOverrides.fail) throw new Error('table write failed');
          state.locked = locked;
        },
        refresh: async () => ioOverrides.refreshOk ?? true,
        syncSummary: async () => ioOverrides.summaryOk ?? true,
      });
      if (result.kind === 'saved') state.syncError = result.syncFailed;
    });
  };
  return { db, coordinator, state, editEmployees, commitEmployees, changeCountry, deleteRow, setTableState, draftKey };
};

const row = (id: string, instanceId: string | null, countryCode: string, employees: string): Row => ({ id, instanceId, countryCode, employees });

// --- Ordered persistence ---------------------------------------------------------------

test('untouched accepted value: focus and blur without an edit writes nothing', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '12.5')]);
  t.db.seed('inst-a', 'SK', 12.5);
  assert.equal(t.commitEmployees('ui-1', '12.5'), 'untouched');
  // An edit back to the same value settles without any RPC.
  t.editEmployees('ui-1', '12,50');
  await t.commitEmployees('ui-1', '12,50');
  assert.deepEqual(t.db.calls, []);
  assert.equal(t.state.rows[0].employees, '12.5');
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], undefined);
});

test('invalid draft: no instance, no write, no refresh; accepted row and draft kept', () => {
  const t = makeTable([row('ui-1', null, 'SK', '')]);
  t.editEmployees('ui-1', '12.12345');
  assert.equal(t.commitEmployees('ui-1', '12.12345'), 'invalid');
  assert.deepEqual(t.db.calls, []);
  assert.deepEqual(t.state.rows[0], row('ui-1', null, 'SK', ''));
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], '12.12345');
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')].message, B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE);
});

test('valid commit creates the instance lazily and accepts the exact value', async () => {
  const t = makeTable([row('ui-1', null, 'SK', '')]);
  t.editEmployees('ui-1', '12,1234');
  await t.commitEmployees('ui-1', '12,1234');
  assert.deepEqual(t.db.rpcCalls(), ['create', 'upsert:inst-1:SK:12.1234']);
  assert.deepEqual(t.state.rows[0], row('ui-1', 'inst-1', 'SK', '12.1234'));
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], undefined);
  assert.equal(t.state.syncError, false);
});

test('zero is a valid accepted value; trailing zeros are accepted as the same decimal', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '3')]);
  t.db.seed('inst-a', 'SK', 3);
  t.editEmployees('ui-1', '0,0000');
  await t.commitEmployees('ui-1', '0,0000');
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:SK:0']);
  assert.equal(t.state.rows[0].employees, '0');
});

test('write succeeded but synchronization failed: accepted, draft cleared, "saved, not synchronized"', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  t.db.refreshOk = false;
  t.editEmployees('ui-1', '2.5');
  await t.commitEmployees('ui-1', '2.5');
  assert.equal(t.state.rows[0].employees, '2.5');
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], undefined);
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')].kind, 'sync');
  // No second upsert, no rollback.
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:SK:2.5']);
});

test('write failed: the accepted value is not replaced and the draft stays with feedback', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  t.db.upsertError = new Error('network down');
  t.editEmployees('ui-1', '2');
  await t.commitEmployees('ui-1', '2');
  assert.equal(t.state.rows[0].employees, '1');
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], '2');
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')].message, 'network down');
  // An existing instance is never cleaned up after a failed write.
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:SK:2']);
});

test('Country change while the employee draft is invalid: the accepted count is written, the draft stays', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '10')]);
  t.db.seed('inst-a', 'SK', 10);
  t.editEmployees('ui-1', '1,2.3');
  assert.equal(t.commitEmployees('ui-1', '1,2.3'), 'invalid');
  await t.changeCountry('ui-1', 'CZ');
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:CZ:10']);
  assert.deepEqual(t.state.rows[0], row('ui-1', 'inst-a', 'CZ', '10'));
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], '1,2.3');
});

test('consecutive Country and employee changes run in order against the latest accepted row', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '10')]);
  t.db.seed('inst-a', 'SK', 10);
  const gate = deferred();
  t.db.upsertGate = gate;
  const countryDone = t.changeCountry('ui-1', 'CZ');
  t.editEmployees('ui-1', '7,5');
  const employeesDone = t.commitEmployees('ui-1', '7,5') as Promise<void>;
  const backDone = t.changeCountry('ui-1', 'AT');
  await Promise.resolve();
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:CZ:10']);
  t.db.upsertGate = null;
  gate.release();
  await Promise.all([countryDone, employeesDone, backDone]);
  // The employee commit used the accepted CZ; the last country change the accepted 7.5.
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:CZ:10', 'upsert:inst-a:CZ:7.5', 'upsert:inst-a:AT:7.5']);
  assert.deepEqual(t.state.rows[0], row('ui-1', 'inst-a', 'AT', '7.5'));
});

test('an older settlement never clears or attaches feedback to a newer draft', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  const gate = deferred();
  t.db.upsertGate = gate;
  t.editEmployees('ui-1', '2');
  const first = t.commitEmployees('ui-1', '2') as Promise<void>;
  t.editEmployees('ui-1', '3,');
  gate.release();
  t.db.upsertGate = null;
  await first;
  // Accepted from the confirmed write although a newer draft exists.
  assert.equal(t.state.rows[0].employees, '2');
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], '3,');
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')], undefined);
});

test('duplicate country: refused before any RPC (accepted rows) and by the RPC guard', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1'), row('ui-2', null, '', '')]);
  t.db.seed('inst-a', 'SK', 1);
  await t.changeCountry('ui-2', 'sk');
  assert.equal(t.state.rowErrors['ui-2'], B8_COUNTRY_DUPLICATE_MESSAGE);
  assert.deepEqual(t.db.calls, []);
  // The persistence-layer guard stays authoritative (e.g. another session).
  t.db.seed('inst-x', 'CZ', 4);
  await t.changeCountry('ui-2', 'CZ');
  assert.match(t.state.rowErrors['ui-2'], /Country CZ is already used/);
  assert.equal(t.state.rows[1].countryCode, '');
  // UI helper: accepted and requested codes of the other rows.
  assert.deepEqual([...b8CountryCodesInOtherRows(t.state.rows, 'ui-2', { 'ui-1': 'AT' })].sort(), ['AT', 'SK']);
});

test('creation followed by a failed upsert: compensating cleanup outcomes', async () => {
  const cases: Array<{ outcome: FakeCountryDb['rollbackOutcome']; readBack?: FakeCountryDb['readBackResult']; expected: Partial<Row> }> = [
    { outcome: 'deleted', expected: { instanceId: null, countryCode: '', employees: '' } },
    { outcome: 'not_found', expected: { instanceId: null, countryCode: '', employees: '' } },
    { outcome: 'retained', expected: { instanceId: 'inst-1', countryCode: '', employees: '' } },
    { outcome: new Error('rollback unknown'), readBack: 'gone', expected: { instanceId: null, countryCode: '', employees: '' } },
    { outcome: new Error('rollback unknown'), readBack: { countryCode: 'sk', employees: '4' }, expected: { instanceId: 'inst-1', countryCode: 'SK', employees: '4' } },
    { outcome: new Error('rollback unknown'), readBack: new Error('read failed'), expected: { instanceId: 'inst-1', countryCode: '', employees: '' } },
  ];
  for (const testCase of cases) {
    const db = new FakeCountryDb();
    db.upsertError = new Error('upsert failed');
    db.rollbackOutcome = testCase.outcome;
    if (testCase.readBack !== undefined) db.readBackResult = testCase.readBack;
    const start = row('ui-1', null, '', '');
    const result = await runB8CountryRowWrite({ row: start, next: { countryCode: 'SK', employees: '3' }, tableLocked: false, rows: [start], io: db.io() });
    assert.equal(result.kind, 'not_saved');
    assert.ok(result.kind === 'not_saved' && result.message === 'upsert failed');
    const after = { ...start, ...(result.kind === 'not_saved' ? result.patch : {}) };
    assert.deepEqual({ instanceId: after.instanceId, countryCode: after.countryCode, employees: after.employees }, { ...{ instanceId: null, countryCode: '', employees: '' }, ...testCase.expected }, String(testCase.outcome));
    assert.ok(db.calls.includes('rollback:inst-1'));
  }
  // A failed creation sends no upsert and no cleanup.
  const db = new FakeCountryDb();
  db.createError = new Error('create failed');
  const start = row('ui-1', null, '', '');
  const result = await runB8CountryRowWrite({ row: start, next: { countryCode: 'SK', employees: '' }, tableLocked: false, rows: [start], io: db.io() });
  assert.deepEqual(result, { kind: 'not_saved', message: 'create failed', patch: null });
  assert.deepEqual(db.calls, ['create']);
});

test('partial row and NULL clear: country cleared keeps the stored count; clearing both removes the instance', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '30.3'), row('ui-2', 'inst-b', 'CZ', '70.2')]);
  t.db.seed('inst-a', 'SK', 30.3);
  t.db.seed('inst-b', 'CZ', 70.2);
  await t.changeCountry('ui-1', '');
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:null:30.3']);
  assert.deepEqual(t.state.rows[0], row('ui-1', 'inst-a', '', '30.3'));
  assert.equal(computeB8CountryAllocation(t.state.rows, 100.5).allocated, '70.2');
  // A countryless partial row refuses a new count (the existing "select a country first").
  t.editEmployees('ui-1', '5');
  await t.commitEmployees('ui-1', '5');
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')].message, B8_COUNTRY_SELECT_FIRST_MESSAGE);
  // Clearing the stored count of the partial row: surviving instance NULL.
  t.editEmployees('ui-1', '');
  await t.commitEmployees('ui-1', '');
  assert.deepEqual(t.state.rows[0], row('ui-1', null, '', ''));
  assert.equal(t.db.instances.has('inst-a'), false);
  // Clearing the count of a populated row keeps the row and its country.
  t.editEmployees('ui-2', '');
  await t.commitEmployees('ui-2', '');
  assert.deepEqual(t.state.rows[1], row('ui-2', 'inst-b', 'CZ', ''));
});

test('an unpersisted row with nothing to persist is accepted locally, without RPCs', async () => {
  const start = row('ui-1', null, '', '');
  const db = new FakeCountryDb();
  const result = await runB8CountryCountryChange({ row: start, countryCode: '', tableLocked: false, rows: [start], io: db.io() });
  assert.deepEqual(result, { kind: 'unchanged' });
  assert.ok(isB8CountryRowEmpty(start));
  assert.ok(!isB8CountryRowEmpty(row('ui-2', 'inst', '', '')));
  assert.deepEqual(db.calls, []);
});

test('delete while an operation is pending: the earlier write runs first, a later one reaches nothing', async () => {
  const t = makeTable([row('ui-1', null, 'SK', ''), row('ui-2', 'inst-b', 'CZ', '2')]);
  t.db.seed('inst-b', 'CZ', 2);
  const gate = deferred();
  t.db.upsertGate = gate;
  t.editEmployees('ui-1', '4');
  const commit = t.commitEmployees('ui-1', '4') as Promise<void>;
  const deletion = t.deleteRow('ui-1');
  const stale = t.changeCountry('ui-1', 'AT');
  gate.release();
  t.db.upsertGate = null;
  await Promise.all([commit, deletion, stale]);
  assert.deepEqual(t.db.rpcCalls(), ['create', 'upsert:inst-1:SK:4', 'delete:inst-1']);
  assert.equal(t.db.instances.has('inst-1'), false);
  assert.deepEqual(t.state.rows.map((candidate) => candidate.id), ['ui-2']);
});

test('no stale operation reaches a replacement row; a deleted UI identity is never reused', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  const gate = deferred();
  t.db.upsertGate = gate;
  t.editEmployees('ui-1', '9');
  const gated = t.changeCountry('ui-1', 'CZ');
  const deletion = t.deleteRow('ui-1');
  const staleCommit = t.commitEmployees('ui-1', '9') as Promise<void>;
  gate.release();
  t.db.upsertGate = null;
  await Promise.all([gated, deletion, staleCommit]);
  assert.equal(t.state.rows.length, 1);
  assert.notEqual(t.state.rows[0].id, 'ui-1');
  assert.deepEqual(t.state.rows[0], row(t.state.rows[0].id, null, '', ''));
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:CZ:1', 'delete:inst-a']);
  assert.equal(t.db.instances.size, 0);
});

test('delete failure keeps the row; a delete refresh failure is "saved, not synchronized"', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1'), row('ui-2', 'inst-b', 'CZ', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  t.db.seed('inst-b', 'CZ', 1);
  t.db.deleteError = new Error('delete failed');
  await t.deleteRow('ui-1');
  assert.equal(t.state.rows.length, 2);
  assert.equal(t.state.rowErrors['ui-1'], 'delete failed');
  const db = new FakeCountryDb();
  db.refreshOk = false;
  const result = await runB8CountryRowDelete({ row: row('ui-2', 'inst-b', 'CZ', '1'), tableLocked: false, io: db.io() });
  assert.deepEqual(result, { kind: 'deleted', persisted: true, syncFailed: true });
});

test('N/A / Omit on the same chain: queued row writes after it are refused; rows restored afterwards', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '10')]);
  t.db.seed('inst-a', 'SK', 10);
  const gate = deferred();
  t.db.upsertGate = gate;
  t.editEmployees('ui-1', '11');
  const before = t.commitEmployees('ui-1', '11') as Promise<void>;
  const na = t.setTableState(true);
  const countryAfter = t.changeCountry('ui-1', 'CZ');
  const deleteAfter = t.deleteRow('ui-1');
  gate.release();
  t.db.upsertGate = null;
  await Promise.all([before, na, countryAfter, deleteAfter]);
  assert.deepEqual(t.db.calls, ['upsert:inst-a:SK:11', 'refresh', 'table:true']);
  assert.equal(t.state.rowErrors['ui-1'], B8_COUNTRY_TABLE_LOCKED_MESSAGE);
  assert.deepEqual(t.state.rows, [row('ui-1', 'inst-a', 'SK', '11')]);
  // Restoration: the preserved rows are editable again.
  await t.setTableState(false);
  await t.changeCountry('ui-1', 'CZ');
  assert.deepEqual(t.state.rows, [row('ui-1', 'inst-a', 'CZ', '11')]);
});

test('table state: write failure versus synchronization failure (CTA or omitted summary)', async () => {
  const failing = await runB8CountryTableState({
    write: async () => { throw new Error('rpc failed'); },
    refresh: async () => { throw new Error('must not run'); },
    syncSummary: async () => true,
  });
  assert.deepEqual(failing, { kind: 'not_saved', message: 'rpc failed' });
  const order: string[] = [];
  const unsynced = await runB8CountryTableState({
    write: async () => { order.push('write'); },
    refresh: async () => { order.push('refresh'); return true; },
    syncSummary: async () => { order.push('summary'); return false; },
  });
  assert.deepEqual(unsynced, { kind: 'saved', syncFailed: true });
  assert.deepEqual(order, ['write', 'refresh', 'summary']);
  assert.deepEqual(await runB8CountryTableState({
    write: async () => undefined,
    refresh: async () => { throw new Error('cta down'); },
    syncSummary: async () => true,
  }), { kind: 'saved', syncFailed: true });
});

test('2B.1a: navigation during omitted-summary sync -- persisted and successful, inactive view untouched', async () => {
  let activeReportId = 'report-a';
  const isTargetReportActive = () => activeReportId === 'report-a';
  const gate = deferred();
  const persisted: string[] = [];
  const appliedViews: string[] = [];
  const running = runB8CountryTableState({
    write: async () => undefined,
    refresh: async () => true,
    // The existing shared sync, with the guard of the originating operation.
    syncSummary: () => materialsMod.runOmittedSummarySync({
      catalogQuestionId: 'summary-question',
      lookupQuestionId: async () => ({ id: null, error: null }),
      isViewActive: isTargetReportActive,
      persist: async (questionId) => {
        await gate.promise;
        persisted.push(`report-a:${questionId}`);
        return () => { appliedViews.push('report-a'); };
      },
    }),
  });
  await Promise.resolve();
  activeReportId = 'report-b';
  gate.release();
  const result = await running;
  assert.deepEqual(persisted, ['report-a:summary-question']);
  assert.deepEqual(result, { kind: 'saved', syncFailed: false });
  assert.deepEqual(appliedViews, []);
  // Still active: the view update is applied as before.
  const applied: string[] = [];
  assert.equal(await materialsMod.runOmittedSummarySync({
    catalogQuestionId: 'summary-question',
    lookupQuestionId: async () => ({ id: null, error: null }),
    isViewActive: () => true,
    persist: async () => () => { applied.push('view'); },
  }), true);
  assert.deepEqual(applied, ['view']);
});

test('report navigation: operations and settlements of one report never update another', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  const gate = deferred();
  t.db.upsertGate = gate;
  t.editEmployees('ui-1', '2');
  const running = t.commitEmployees('ui-1', '2') as Promise<void>;
  const queued = t.changeCountry('ui-1', 'CZ');
  // Navigate: report B becomes active with its own rows.
  t.state.activeReportId = 'report-b';
  t.state.rows = [row('ui-b', 'inst-b', 'AT', '5')];
  gate.release();
  t.db.upsertGate = null;
  await Promise.all([running, queued]);
  // The running write finished in the database; report B's UI is untouched
  // and the queued report-A operation never started.
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:SK:2']);
  assert.deepEqual(t.state.rows, [row('ui-b', 'inst-b', 'AT', '5')]);
  assert.equal(planNumericCommitSettlement({ status: 'saved', latest: true, reportActive: false }).clearDraft, false);
});

test('unmount: a closed chain cancels operations that have not started', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '1')]);
  t.db.seed('inst-a', 'SK', 1);
  const gate = deferred();
  t.db.upsertGate = gate;
  const first = t.changeCountry('ui-1', 'CZ');
  const second = t.changeCountry('ui-1', 'AT');
  t.coordinator.close();
  gate.release();
  t.db.upsertGate = null;
  await Promise.all([first, second]);
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:CZ:1']);
});

// --- Allocation -----------------------------------------------------------------

const alloc = (rows: Row[], total: number | null) => computeB8CountryAllocation(rows, total);

test('exact allocation: match, under and over without floating-point error', () => {
  const a = alloc([row('1', 'i1', 'SK', '0.1'), row('2', 'i2', 'CZ', '0.2')], 0.3);
  assert.deepEqual(a, { state: 'match', allocated: '0.3', total: '0.3', difference: '0' });
  assert.equal(alloc([row('1', 'i1', 'SK', '70.2'), row('2', 'i2', 'CZ', '30.3')], 100.5).state, 'match');
  const under = alloc([row('1', 'i1', 'SK', '70.2'), row('2', 'i2', 'CZ', '30.3')], 100.5001);
  assert.deepEqual(under, { state: 'under', allocated: '100.5', total: '100.5001', difference: '0.0001' });
  assert.equal(b8CountryAllocationMessage(under), '0.0001 employees still need to be allocated.');
  const over = alloc([row('1', 'i1', 'SK', '1000.25')], 999);
  assert.equal(over.state, 'over');
  assert.equal(b8CountryAllocationMessage(over), 'Country allocation exceeds the total number of employees in Section B1 by 1.25 employees.');
  assert.equal(b8CountryAllocationMessage(alloc([row('1', 'i1', 'SK', '4')], 5)), '1 employee still needs to be allocated.');
  assert.equal(formatB8CountryExactValue(alloc([row('1', 'i1', 'SK', '1234567.0001')], null).allocated), '1 234 567.0001');
});

test('allocation: only accepted rows with both a country and a count; zero counts', () => {
  const rows = [
    row('1', 'i1', 'SK', '0'),
    row('2', 'i2', '', '30.3'), // countryless partial row: persisted, not allocated
    row('3', null, 'CZ', ''), // country without a count
    row('4', 'i4', 'AT', '10'),
  ];
  const a = alloc(rows, 10);
  assert.deepEqual(a, { state: 'match', allocated: '10', total: '10', difference: '0' });
  assert.deepEqual(alloc([], null), { state: 'missing', allocated: '0', total: null, difference: null });
  assert.equal(b8CountryAllocationMessage(alloc([], null)), 'Employee count in Section B1 is missing. Complete B1 to validate the country allocation.');
  assert.equal(formatB8CountryExactValue(null), '—');
});

// --- Static guards ----------------------------------------------------------------

const clientSource = fs.readFileSync(
  new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const clientCountryBlock = (() => {
  const start = clientSource.indexOf('// --- Phase 2B.1 B8 Country: ordered persistence');
  const end = clientSource.indexOf('const renderB8CountryTableFeedback', start);
  assert.ok(start > 0 && end > start);
  return clientSource.slice(start, end);
})();

test('client: every Country mutation is on the one report-scoped chain', () => {
  assert.match(clientSource, /numericCommitCoordinator\.enqueue\(targetReportId, B8_COUNTRY_CHAIN_ID,/);
  assert.match(clientCountryBlock, /chainQuestionId: B8_COUNTRY_CHAIN_ID/);
  // An employee commit reports synchronization on its field, not twice.
  assert.match(clientCountryBlock, /applyB8CountryWriteResult\(targetReportId, rowId, result, 'field'\);/);
  assert.match(clientCountryBlock, /policy: B8_COUNTRY_EMPLOYEES_POLICY/);
  // Country change, delete and table state are admitted through the chain helper.
  assert.match(clientCountryBlock, /const requestB8CountryChange[\s\S]*?enqueueB8CountryOperation\(targetReportId/);
  assert.match(clientCountryBlock, /const requestB8CountryRowDelete[\s\S]*?enqueueB8CountryOperation\(targetReportId/);
  assert.match(clientSource, /const setB8CountryEmploymentTableState[\s\S]*?await enqueueB8CountryOperation\(targetReportId/);
  // 2B.1a: the omitted-summary view update is guarded by the originating report.
  assert.match(clientSource, /syncSummary: \(\) => syncOmittedSensitiveSummary\(isTargetReportActive\),/);
  assert.doesNotMatch(clientSource, /syncSummary: \(\) => syncOmittedSensitiveSummary\(\)/);
  assert.match(clientSource, /const isTargetReportActive = \(\) => reportIdRef\.current === targetReportId;/);
  // The RPCs are only called from the chain-run I/O.
  assert.equal(clientSource.split("'upsert_b8_country_employment_row'").length - 1, 1);
  assert.equal(clientSource.split("'create_b8_country_employment_instance'").length - 1, 1);
  assert.equal(clientSource.split("'delete_b8_country_employment_instance'").length - 1, 1);
  assert.equal(clientSource.split("'delete_b8_country_employment_instance_if_orphaned'").length - 1, 1);
  assert.equal(clientSource.split("'set_b8_country_employment_table_state'").length - 1, 1);
});

test('client: drafts are separate from accepted rows; shared input opt-ins and accessibility', () => {
  assert.doesNotMatch(clientSource, /persistB8CountryRow|deleteB8CountryRow\(|ensureB8CountryRowInstanceId|b8CountryCreatePromiseByRowIdRef/);
  assert.doesNotMatch(clientSource, /non-negative integer/);
  assert.match(clientSource, /onChange=\{\(e\) => editNumericDraft\(employeesDraftId, e\.target\.value\)\}/);
  assert.match(clientSource, /onBlur=\{\(e\) => commitB8CountryEmployees\(row\.id, e\.target\.value\)\}/);
  assert.match(clientSource, /enterConfirm=\{\(raw\) => confirmB8CountryEmployeesOnEnter\(row\.id, raw\)\}/);
  assert.match(clientSource, /value=\{employeesDraft !== undefined \? employeesDraft : row\.employees\}/);
  assert.match(clientSource, /\{\.\.\.numericInputA11yProps\(employeesDraftId\)\}/);
  assert.match(clientSource, /\{renderNumericFeedback\(employeesDraftId\)\}/);
  // Queued operations read accepted rows from the synchronously updated ref.
  assert.match(clientSource, /b8CountryRowsRef\.current = next;/);
  assert.match(clientCountryBlock, /row: latestB8CountryRow\(rowId\),/);
  assert.match(clientCountryBlock, /rows: b8CountryRowsRef\.current,/);
  // Hydrated rows get a UI identity independent of the instance id.
  assert.match(clientSource, /id: `b8-country-\$\{crypto\.randomUUID\(\)\}`,\n\s*instanceId,/);
});

test('client: one exact allocation calculation for desktop and below xl', () => {
  assert.match(clientSource, /const b8CountryAllocation = computeB8CountryAllocation\(b8CountryRows, totalEmployeesNumeric\);/);
  assert.equal(clientSource.split('formatB8CountryExactValue(b8CountryAllocation.allocated)').length - 1, 2);
  assert.equal(clientSource.split('formatB8CountryExactValue(b8CountryAllocation.total)').length - 1, 2);
  assert.equal(clientSource.split('{allocationMessage}').length - 1, 2);
  assert.doesNotMatch(clientSource, /allocatedEmployees|allocationDelta/);
});

test('client: the shared country selector and its other consumers are unchanged', () => {
  assert.equal(clientSource.split('{renderSharedCountrySelect({').length - 1, 4);
  assert.match(clientSource, /onCommitCode: \(nextCode\) => \{\n\s*requestB8CountryChange\(row\.id, nextCode\);\n\s*\},/);
});

test('protected contracts: Country SQL and completion artifacts unchanged', () => {
  const sha = (path: string) => createHash('sha256')
    .update(fs.readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
    .digest('hex');
  assert.equal(sha('../../database/add_b8_country_completion_projection.sql'), '135b5b161f34f6b9545f619b835b442cbbc6a4e1ddb5d7bf0df85a3103e5e244');
  assert.equal(sha('../../database/add_b8_country_employment_repeatable_persistence.sql'), 'e47456f98ce34ae767fb4fe4e688fa84fbf8ab37d978eb7b9d71622d0ccb2cd4');
  assert.equal(sha('../../database/fix_b8_country_repeatable_instance_lifecycle.sql'), '45c3b066a795a595f7d51d96a80649bcd2432b1412e7f5252960420a2b5eb4a0');
  assert.equal(sha('../../database/fix_b8_country_decimal_employee_counts.sql'), '56471e836b98cdbaf52daadb572db61b02d91d7663f19259c9f52156148dcfa8');
  assert.equal(sha('../../database/fix_b8_country_decimal_employee_counts_dryrun.sql'), '2c8dee014c55f7c32b822a1335132b72833f88a5b442bbf48957e09533e37e42');
});

// --- Phase 2B.2: report-scoped table-level saving state --------------------------------

/**
 * setB8CountryEmploymentTableState in miniature: the saving state begun when
 * the action is requested (before it is queued), the action admitted to the
 * Country chain (skipped when its report is no longer active, cancelled when
 * the chain closes), the existing write / CTA refresh / omitted-summary
 * sequence, and the release in finally.
 */
const makeTableStateHarness = () => {
  const coordinator = new NumericCommitCoordinator();
  const state = { activeReportId: 'report-a', counts: {} as Readonly<Record<string, number>> };
  const calls: string[] = [];
  const update = (next: (prev: Readonly<Record<string, number>>) => Readonly<Record<string, number>>) => {
    state.counts = next(state.counts);
  };
  const saving = (reportId: string | null) => isB8CountryTableSaving(state.counts, reportId);
  const enqueue = (reportId: string, operation: () => Promise<void>) => coordinator.enqueue(reportId, B8_COUNTRY_CHAIN_ID, async () => {
    if (state.activeReportId !== reportId) return;
    await operation();
  }).catch((error: unknown) => {
    if (!(error instanceof NumericCommitChainClosedError)) throw error;
  });
  const requestTableState = async (
    reportId: string,
    label: string,
    io: { gate?: Deferred; writeFails?: boolean; refreshOk?: boolean; summaryOk?: boolean } = {},
  ) => {
    const release = beginB8CountryTableSaving(update, reportId);
    try {
      await enqueue(reportId, async () => {
        const result = await runB8CountryTableState({
          write: async () => {
            calls.push(`write:${reportId}:${label}`);
            if (io.gate) await io.gate.promise;
            if (io.writeFails) throw new Error('rpc failed');
          },
          refresh: async () => { calls.push('refresh'); return io.refreshOk ?? true; },
          syncSummary: async () => { calls.push('summary'); return io.summaryOk ?? true; },
        });
        calls.push(`result:${result.kind}${result.kind === 'saved' && result.syncFailed ? ':sync_failed' : ''}`);
      });
    } finally {
      release();
    }
  };
  return { coordinator, state, calls, saving, enqueue, requestTableState };
};

for (const action of ['na', 'omit', 'unomit'] as const) {
  test(`2B.2: ${action} in report A, navigate to report B, A settles -- B never disabled, A not stale`, async () => {
    const h = makeTableStateHarness();
    const gate = deferred();
    const pending = h.requestTableState('report-a', action, { gate });
    await Promise.resolve();
    assert.equal(h.saving('report-a'), true);
    h.state.activeReportId = 'report-b';
    assert.equal(h.saving('report-b'), false);
    gate.release();
    await pending;
    assert.equal(h.saving('report-b'), false);
    h.state.activeReportId = 'report-a';
    assert.equal(h.saving('report-a'), false);
    assert.deepEqual(h.state.counts, {});
    assert.deepEqual(h.calls, [`write:report-a:${action}`, 'refresh', 'summary', 'result:saved']);
  });
}

test('2B.2: a table-state action queued behind a row write is saving from admission until settlement', async () => {
  const h = makeTableStateHarness();
  const rowGate = deferred();
  const rowWrite = h.enqueue('report-a', async () => { h.calls.push('row-write'); await rowGate.promise; });
  const pending = h.requestTableState('report-a', 'na');
  await Promise.resolve();
  assert.equal(h.saving('report-a'), true);
  assert.deepEqual(h.calls, ['row-write']);
  rowGate.release();
  await Promise.all([rowWrite, pending]);
  assert.equal(h.saving('report-a'), false);
  assert.deepEqual(h.calls, ['row-write', 'write:report-a:na', 'refresh', 'summary', 'result:saved']);
});

test('2B.2: navigation before a queued action starts releases it without running it', async () => {
  const h = makeTableStateHarness();
  const rowGate = deferred();
  const rowWrite = h.enqueue('report-a', async () => { await rowGate.promise; });
  const pending = h.requestTableState('report-a', 'omit');
  await Promise.resolve();
  h.state.activeReportId = 'report-b';
  rowGate.release();
  await Promise.all([rowWrite, pending]);
  assert.deepEqual(h.calls, []);
  assert.equal(h.saving('report-a'), false);
  assert.equal(h.saving('report-b'), false);
});

test('2B.2: unmount (closed chain) releases a queued action without running it', async () => {
  const h = makeTableStateHarness();
  const rowGate = deferred();
  const rowWrite = h.enqueue('report-a', async () => { await rowGate.promise; });
  const pending = h.requestTableState('report-a', 'na');
  await Promise.resolve();
  assert.equal(h.saving('report-a'), true);
  h.coordinator.close();
  await pending;
  assert.equal(h.saving('report-a'), false);
  rowGate.release();
  await rowWrite;
  assert.deepEqual(h.calls, []);
});

test('2B.2: success, failed write and failed synchronization all finalize the saving state, no retry', async () => {
  const cases = [
    { name: 'saved', io: {}, expected: ['write:report-a:x', 'refresh', 'summary', 'result:saved'] },
    { name: 'write failed', io: { writeFails: true }, expected: ['write:report-a:x', 'result:not_saved'] },
    { name: 'cta failed', io: { refreshOk: false }, expected: ['write:report-a:x', 'refresh', 'summary', 'result:saved:sync_failed'] },
    { name: 'summary failed', io: { summaryOk: false }, expected: ['write:report-a:x', 'refresh', 'summary', 'result:saved:sync_failed'] },
  ];
  for (const testCase of cases) {
    const h = makeTableStateHarness();
    const gate = deferred();
    const pending = h.requestTableState('report-a', 'x', { ...testCase.io, gate });
    await Promise.resolve();
    assert.equal(h.saving('report-a'), true, testCase.name);
    gate.release();
    await pending;
    assert.equal(h.saving('report-a'), false, testCase.name);
    assert.deepEqual(h.calls, testCase.expected, testCase.name);
  }
});

test('2B.2: an older action never clears a newer one; release is idempotent and report-scoped', async () => {
  let counts: Readonly<Record<string, number>> = {};
  const update = (next: (prev: Readonly<Record<string, number>>) => Readonly<Record<string, number>>) => { counts = next(counts); };
  const older = beginB8CountryTableSaving(update, 'report-a');
  const newer = beginB8CountryTableSaving(update, 'report-a');
  const other = beginB8CountryTableSaving(update, 'report-b');
  older();
  older();
  assert.equal(isB8CountryTableSaving(counts, 'report-a'), true);
  newer();
  assert.equal(isB8CountryTableSaving(counts, 'report-a'), false);
  assert.equal(isB8CountryTableSaving(counts, 'report-b'), true);
  other();
  assert.deepEqual(counts, {});
  assert.equal(isB8CountryTableSaving(counts, null), false);
  // Two queued actions of one report: the first settling keeps the second's state.
  const h = makeTableStateHarness();
  const firstGate = deferred();
  const secondGate = deferred();
  const first = h.requestTableState('report-a', 'na', { gate: firstGate });
  const second = h.requestTableState('report-a', 'omit', { gate: secondGate });
  firstGate.release();
  await first;
  assert.equal(h.saving('report-a'), true);
  secondGate.release();
  await second;
  assert.equal(h.saving('report-a'), false);
});

test('2B.2 client: one report-scoped projection for every Country N/A / Omit control', () => {
  assert.doesNotMatch(clientSource, /savingById\[effectiveCountryTableCarrierQuestionId\]/);
  assert.match(clientSource, /const countryTableSaving = isB8CountryTableSaving\(b8CountryTableSavingCounts, reportId\);/);
  // xl N/A + Omit switches, below-xl N/A toggle and options button, and the debug projections.
  assert.equal(clientSource.split('disabled={countryTableIsSensitive || countryTableSaving}').length - 1, 2);
  assert.equal(clientSource.split('disabled={countryTableSaving}').length - 1, 2);
  assert.equal(clientSource.split('toggleDisabled: (countryTableIsSensitive || countryTableSaving),').length - 1, 1);
  assert.equal(clientSource.split('menuDisabled: countryTableSaving,').length - 1, 2);
  const producer = clientSource.slice(
    clientSource.indexOf('const setB8CountryEmploymentTableState = useCallback('),
    clientSource.indexOf('const resolveB8CountryTableCarrierQuestionId = useCallback('),
  );
  assert.doesNotMatch(producer, /setSavingById/);
  assert.match(producer, /const releaseTableSaving = beginB8CountryTableSaving\(setB8CountryTableSavingCounts, targetReportId\);[\s\S]*?try \{\n\s*\/\/ Queued behind[\s\S]*?await enqueueB8CountryOperation\(targetReportId,[\s\S]*?\} finally \{\n\s*releaseTableSaving\(\);\n\s*\}/);
});

// --- Phase 3A: countryless rows with an accepted count stay clearable ----------------

test('3A: employee input availability from accepted values only', () => {
  // No country, no accepted count: disabled.
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', null, '', '')), false);
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', 'inst', '', '')), false);
  // No country, accepted positive count or accepted zero: enabled for clearing.
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', 'inst', '', '30.3')), true);
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', 'inst', '', '0')), true);
  // Accepted or requested country: unchanged behaviour.
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', 'inst', 'SK', '')), true);
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', null, '', ''), 'CZ'), true);
  assert.equal(isB8CountryEmployeesInputAvailable(row('ui-1', null, '', ''), '  '), false);
});

test('3A: an invalid or unsaved draft alone never unlocks an empty row', () => {
  const t = makeTable([row('ui-1', null, '', '')]);
  t.editEmployees('ui-1', '12');
  t.state.feedback[t.draftKey('report-a', 'ui-1')] = { kind: 'invalid', message: 'x' };
  assert.equal(isB8CountryEmployeesInputAvailable(t.state.rows[0]), false);
});

test('3A: clearing a countryless count uses the existing path; NULL persisted, instance removed, no replacement', async () => {
  const t = makeTable([row('ui-1', 'inst-a', '', '30.3'), row('ui-2', 'inst-b', 'CZ', '70.2')]);
  t.db.seed('inst-a', null, 30.3);
  t.db.seed('inst-b', 'CZ', 70.2);
  assert.equal(isB8CountryEmployeesInputAvailable(t.state.rows[0]), true);
  t.editEmployees('ui-1', '');
  await t.commitEmployees('ui-1', '');
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:null:null']);
  assert.equal(t.db.instances.has('inst-a'), false);
  // The row survives as the empty local placeholder (same UI identity, no instance).
  assert.deepEqual(t.state.rows[0], row('ui-1', null, '', ''));
  assert.ok(isB8CountryRowEmpty(t.state.rows[0]));
  assert.equal(isB8CountryEmployeesInputAvailable(t.state.rows[0]), false);
  // Committing the empty placeholder again sends nothing and creates no instance.
  t.editEmployees('ui-1', '');
  await t.commitEmployees('ui-1', '');
  assert.deepEqual(t.db.rpcCalls(), ['upsert:inst-a:null:null']);
  assert.ok(!t.db.calls.includes('create'));
});

test('3A: a new non-empty count without a country stays refused; locked table refuses clearing too', async () => {
  const t = makeTable([row('ui-1', 'inst-a', '', '30.3')]);
  t.db.seed('inst-a', null, 30.3);
  t.editEmployees('ui-1', '5');
  await t.commitEmployees('ui-1', '5');
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')].message, B8_COUNTRY_SELECT_FIRST_MESSAGE);
  assert.deepEqual(t.db.calls, []);
  assert.equal(t.state.rows[0].employees, '30.3');
  t.state.locked = true;
  t.editEmployees('ui-1', '');
  await t.commitEmployees('ui-1', '');
  assert.equal(t.state.feedback[t.draftKey('report-a', 'ui-1')].message, B8_COUNTRY_TABLE_LOCKED_MESSAGE);
  assert.deepEqual(t.db.calls, []);
});

test('3A client: the employee input keeps the table-state and deletion conditions, tooltip only when unavailable', () => {
  assert.match(clientSource, /const employeesInputAvailable = isB8CountryEmployeesInputAvailable\(row, pendingCountryCode\);/);
  assert.match(clientSource, /disabled=\{countryTableLocked \|\| !employeesInputAvailable \|\| rowDeleting\}/);
  assert.match(clientSource, /\{\(!countryTableLocked && !employeesInputAvailable\) \? \(\n\s*<div[^>]*>\n\s*Select a country first\./);
  assert.doesNotMatch(clientSource, /rowHasCountry/);
});

// --- Phase 3B.3: deleting the last Country row ----------------------------------------

test('3B.3: Delete visibility -- several rows unchanged; a single row whenever it holds anything', () => {
  const deletable = (r: Row, rowCount = 1, pendingCountryCode?: string, employeesDraft?: string) => (
    isB8CountryRowDeletable({ rowCount, row: r, pendingCountryCode, employeesDraft })
  );
  // Several rows: always (existing behaviour), also for empty placeholders.
  assert.equal(deletable(row('ui-1', null, '', ''), 2), true);
  assert.equal(deletable(row('ui-1', 'inst', 'SK', '4'), 3), true);
  // Single row with persisted / accepted data (zero included) or a partial row.
  assert.equal(deletable(row('ui-1', 'inst', 'SK', '12.5')), true);
  assert.equal(deletable(row('ui-1', 'inst', 'SK', '0')), true);
  assert.equal(deletable(row('ui-1', 'inst', '', '30.3')), true);
  assert.equal(deletable(row('ui-1', 'inst', 'SK', '')), true);
  assert.equal(deletable(row('ui-1', 'inst', '', '')), true);
  // Single unpersisted row with a pending country or a non-empty draft.
  assert.equal(deletable(row('ui-1', null, '', ''), 1, 'CZ'), true);
  assert.equal(deletable(row('ui-1', null, '', ''), 1, undefined, '7'), true);
  assert.equal(deletable(row('ui-1', null, '', ''), 1, undefined, '1,2.3'), true);
  // The only completely empty local placeholder: hidden.
  assert.equal(deletable(row('ui-1', null, '', '')), false);
  assert.equal(deletable(row('ui-1', null, '', ''), 1, '  ', '   '), false);
});

test('3B.3: deleting the last populated row (zero count) leaves one fresh empty placeholder', async () => {
  const t = makeTable([row('ui-1', 'inst-a', 'SK', '0')]);
  t.db.seed('inst-a', 'SK', 0);
  assert.equal(isB8CountryRowDeletable({ rowCount: 1, row: t.state.rows[0] }), true);
  await t.deleteRow('ui-1');
  assert.deepEqual(t.db.calls, ['delete:inst-a', 'refresh']);
  assert.equal(t.db.instances.size, 0);
  assert.equal(t.state.rows.length, 1);
  const placeholder = t.state.rows[0];
  assert.notEqual(placeholder.id, 'ui-1');
  assert.deepEqual(placeholder, row(placeholder.id, null, '', ''));
  assert.equal(isB8CountryRowDeletable({ rowCount: 1, row: placeholder }), false);
});

test('3B.3: deleting the last partial row removes its instance through the existing path', async () => {
  const t = makeTable([row('ui-1', 'inst-a', '', '30.3')]);
  t.db.seed('inst-a', null, 30.3);
  await t.deleteRow('ui-1');
  assert.deepEqual(t.db.rpcCalls(), ['delete:inst-a']);
  assert.equal(t.state.rows.length, 1);
  assert.notEqual(t.state.rows[0].id, 'ui-1');
  assert.ok(isB8CountryRowEmpty(t.state.rows[0]));
});

test('3B.3: deleting the last row holding only a numeric draft sends no RPC and drops the draft', async () => {
  const t = makeTable([row('ui-1', null, '', '')]);
  t.editEmployees('ui-1', '7');
  assert.equal(isB8CountryRowDeletable({ rowCount: 1, row: t.state.rows[0], employeesDraft: t.state.drafts[t.draftKey('report-a', 'ui-1')] }), true);
  await t.deleteRow('ui-1');
  assert.deepEqual(t.db.calls, []);
  assert.equal(t.state.drafts[t.draftKey('report-a', 'ui-1')], undefined);
  assert.equal(t.state.rows.length, 1);
  assert.notEqual(t.state.rows[0].id, 'ui-1');
});

test('3B.3: deleting the last row with a pending country runs after it, in order, and removes the created instance', async () => {
  const t = makeTable([row('ui-1', null, '', '')]);
  const gate = deferred();
  t.db.upsertGate = gate;
  const change = t.changeCountry('ui-1', 'CZ');
  const deletion = t.deleteRow('ui-1');
  t.db.upsertGate = null;
  gate.release();
  await Promise.all([change, deletion]);
  assert.deepEqual(t.db.rpcCalls(), ['create', 'upsert:inst-1:CZ:null', 'delete:inst-1']);
  assert.equal(t.db.instances.size, 0);
  assert.equal(t.state.rows.length, 1);
  assert.notEqual(t.state.rows[0].id, 'ui-1');
  assert.ok(isB8CountryRowEmpty(t.state.rows[0]));
});

test('3B.3 client: the existing Delete control, handler and conditions, with the new visibility rule', () => {
  assert.doesNotMatch(clientSource, /b8CountryRows\.length > 1 \?/);
  assert.match(clientSource, /\{isB8CountryRowDeletable\(\{\n\s*rowCount: b8CountryRows\.length,\n\s*row,\n\s*pendingCountryCode,\n\s*employeesDraft,\n\s*\}\) \? \(\n\s*<button\n\s*type="button"\n\s*onClick=\{\(\) => \{\n\s*requestB8CountryRowDelete\(row\.id\);/);
  assert.match(clientSource, /aria-label="Delete row"\n\s*title="Delete row"/);
  assert.match(clientSource, /disabled=\{countryTableLocked \|\| rowDeleting\}/);
  assert.match(clientSource, /<span className="xl:hidden">Delete row<\/span>/);
  assert.match(clientSource, /setB8CountryRows\(\(prev\) => b8CountryRowsAfterDelete\(prev, rowId, createEmptyB8CountryRow\)\);/);
});
