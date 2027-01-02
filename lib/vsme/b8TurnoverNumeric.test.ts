/**
 * Tests for the B8 Phase 2C Employee Turnover Rate helper-input migration.
 *
 *   node --test lib/vsme/b8TurnoverNumeric.test.ts
 *
 * - Helper-input resolution (shared parser, exact transport, trusted values,
 *   the existing non-negative B8 policy; no Country storage restriction).
 * - The one turnover calculation and the persisted-answer plan (hybrid
 *   derived-datapoint contract, provenance, unrelated JSONB metadata).
 * - The exact workforce consistency check.
 * - Ordered persistence through the REAL NumericCommitCoordinator, wired as
 *   VsmeSectionClient wires EmployeeTurnoverRate: three draft identities, one
 *   chain per report and question shared with the existing N/A / Omit
 *   actions, each commit re-reading the persisted answer when it runs,
 *   against an in-memory answer row that stores value_numeric as NUMERIC(20,4).
 * - Static guards on the client wiring.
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
const turnover: typeof import('./b8TurnoverNumeric') = await import('./b8TurnoverNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const enterMod: typeof import('../numericEnterKey') = await import('../numericEnterKey.ts');

type Field = import('./b8TurnoverNumeric').B8TurnoverField;
type Inputs = import('./b8TurnoverNumeric').B8TurnoverInputs;
type CommitResult = import('./b8TurnoverNumeric').B8TurnoverCommitResult;

const {
  B8_TURNOVER_CALCULATION_FAILED_MESSAGE,
  B8_TURNOVER_LOCKED_MESSAGE,
  B8_TURNOVER_NUMERIC_POLICY,
  b8TurnoverAcceptedInputs,
  b8TurnoverConsistency,
  b8TurnoverDraftId,
  b8TurnoverNumericSaveOutcome,
  beginB8TurnoverSaving,
  calculateB8Turnover,
  isB8TurnoverSaving,
  exactHalfDecimal,
  planB8TurnoverWrite,
  resolveB8TurnoverInputCommit,
  runB8TurnoverCommit,
  sameB8TurnoverValue,
} = turnover;
const {
  NUMERIC_INPUT_INVALID_MESSAGE,
  NUMERIC_INPUT_NEGATIVE_MESSAGE,
  NUMERIC_INPUT_PRECISION_MESSAGE,
  NumericCommitChainClosedError,
  NumericCommitCoordinator,
  planNumericCommitSettlement,
} = commitMod;

const valueOf = (raw: string, accepted?: string) => {
  const resolution = resolveB8TurnoverInputCommit(raw, accepted);
  return resolution.kind === 'value' ? resolution.canonical : resolution.kind === 'empty' ? '<empty>' : `invalid:${resolution.message}`;
};
const inputs = (beginning: string, end: string, left: string): Inputs => ({ beginning, end, left });

// --- Numeric behaviour ---------------------------------------------------------

test('helper inputs: zero, fractions, comma and dot, thousands grouping', () => {
  assert.equal(valueOf('0'), '0');
  assert.equal(valueOf('12,5'), '12.5');
  assert.equal(valueOf('12.5'), '12.5');
  assert.equal(valueOf(',25'), '0.25');
  assert.equal(valueOf('1 234,5'), '1234.5');
  assert.equal(valueOf('1 234 567'), '1234567');
  assert.deepEqual(B8_TURNOVER_NUMERIC_POLICY, { allowNegative: false });
});

test('helper inputs: no maximum, integer rule or fixed scale (no Country NUMERIC(20,4) restriction)', () => {
  assert.equal(valueOf('12.12345678'), '12.12345678');
  assert.equal(valueOf('100000000000000000'), '100000000000000000');
});

test('helper inputs: negative, invalid and non-exact input are rejected, never read as empty', () => {
  for (const raw of ['-1', '−3,5']) assert.equal(valueOf(raw), `invalid:${NUMERIC_INPUT_NEGATIVE_MESSAGE}`, raw);
  for (const raw of ['abc', '1,2.3', '12 34', '3,', '1e3', '0x1']) assert.equal(valueOf(raw), `invalid:${NUMERIC_INPUT_INVALID_MESSAGE}`, raw);
  assert.equal(valueOf('0.1234567890123456789'), `invalid:${NUMERIC_INPUT_PRECISION_MESSAGE}`);
  assert.equal(valueOf('9007199254740993'), `invalid:${NUMERIC_INPUT_PRECISION_MESSAGE}`);
  assert.equal(valueOf('  '), '<empty>');
});

test('untouched historical values are trusted (exact JavaScript number serialization)', () => {
  assert.equal(valueOf('1e-7', '1e-7'), '1e-7');
  assert.equal(valueOf('1e-7'), `invalid:${NUMERIC_INPUT_INVALID_MESSAGE}`);
  assert.deepEqual(b8TurnoverAcceptedInputs({ inputs: { beginning: 100, end: '120', left: 1e-7 }, source: 'system' }), inputs('100', '120', '1e-7'));
  assert.deepEqual(b8TurnoverAcceptedInputs(null), inputs('', '', ''));
  assert.deepEqual(b8TurnoverAcceptedInputs({ inputs: { beginning: 'x', end: null } }), inputs('', '', ''));
  assert.ok(sameB8TurnoverValue('12.5', '12.50'));
  assert.ok(!sameB8TurnoverValue('0', ''));
});

test('Enter confirms through one real blur; invalid keeps focus with feedback', () => {
  const press = (value: string) => {
    let blurred = 0;
    let shown = 0;
    const event = {
      key: 'Enter', repeat: false, keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
      nativeEvent: {}, preventDefault: () => undefined, isDefaultPrevented: () => false,
      currentTarget: { value, disabled: false, readOnly: false, blur: () => { blurred += 1; } },
    };
    const result = enterMod.handleNumericEnterKey(event, (raw) => enterMod.numericEnterDecision(
      resolveB8TurnoverInputCommit(raw, '100'),
      () => { shown += 1; },
    ));
    return { result, blurred, shown };
  };
  assert.deepEqual(press('120,5'), { result: 'commit', blurred: 1, shown: 0 });
  assert.deepEqual(press(''), { result: 'commit', blurred: 1, shown: 0 });
  assert.deepEqual(press('-1'), { result: 'invalid', blurred: 0, shown: 1 });
});

// --- Calculation ---------------------------------------------------------------------

test('calculation: the existing formula, no cap, NULL prerequisites', () => {
  assert.equal(calculateB8Turnover(inputs('100', '120', '22')).rate, 20);
  assert.equal(calculateB8Turnover(inputs('100', '120', '22')).average, 110);
  assert.equal(calculateB8Turnover(inputs('100', '100', '0')).rate, 0);
  assert.equal(calculateB8Turnover(inputs('100', '100', '150')).rate, 150);
  const zero = calculateB8Turnover(inputs('0', '0', '0'));
  assert.deepEqual([zero.rate, zero.averageNonPositive, zero.hasAllInputs], [null, true, true]);
  for (const missing of [inputs('', '100', '1'), inputs('100', '', '1'), inputs('100', '100', '')]) {
    const result = calculateB8Turnover(missing);
    assert.deepEqual([result.rate, result.average, result.hasAllInputs], [null, null, false]);
  }
  assert.equal(calculateB8Turnover(inputs('10.5', '9.5', '2.5')).rate, 25);
});

test('calculation: non-finite results never reach persistence', () => {
  const huge = calculateB8Turnover(inputs('1e308', '1e308', '1'));
  assert.deepEqual([huge.rate, huge.rateNotFinite], [null, true]);
  const overflow = calculateB8Turnover(inputs('1e-300', '1e-300', '1e300'));
  assert.deepEqual([overflow.rate, overflow.rateNotFinite], [null, true]);
  const plan = planB8TurnoverWrite({ inputs: { beginning: 1e-300, end: 1e-300 } }, 'left', '1e+300');
  assert.deepEqual(plan, { kind: 'invalid', message: B8_TURNOVER_CALCULATION_FAILED_MESSAGE });
});

test('plan: only the targeted input changes; provenance and unrelated metadata follow the existing contract', () => {
  const persisted = { inputs: { beginning: 100, end: 120 }, note: 'keep', audit: { by: 'x' } };
  const plan = planB8TurnoverWrite(persisted, 'left', '22');
  assert.deepEqual(plan, {
    kind: 'write',
    valueNumeric: 20,
    valueJsonb: { inputs: { beginning: 100, end: 120, left: 22 }, note: 'keep', audit: { by: 'x' }, source: 'system', derived: true },
    hasAllInputs: true,
  });
  // Clearing one input keeps the other two; incomplete inputs carry no derived provenance.
  const cleared = planB8TurnoverWrite({ inputs: { beginning: 100, end: 120, left: 22 }, source: 'system', derived: true, note: 'keep' }, 'end', '');
  assert.deepEqual(cleared, {
    kind: 'write',
    valueNumeric: null,
    valueJsonb: { inputs: { beginning: 100, left: 22 }, note: 'keep' },
    hasAllInputs: false,
  });
  // Clearing the last input removes the inputs object.
  const empty = planB8TurnoverWrite({ inputs: { left: 1 } }, 'left', '');
  assert.ok(empty.kind === 'write' && !('inputs' in empty.valueJsonb));
  // 0 / 0: all inputs present (derived provenance), official value NULL.
  const zero = planB8TurnoverWrite({ inputs: { beginning: 0, end: 0 } }, 'left', '0');
  assert.ok(zero.kind === 'write' && zero.valueNumeric === null && zero.valueJsonb.derived === true);
  // Same value: no write.
  assert.deepEqual(planB8TurnoverWrite({ inputs: { beginning: 12.5 } }, 'beginning', '12.50'), { kind: 'unchanged' });
  // N/A or Omitted persisted: never silently cleared by a helper commit.
  assert.deepEqual(planB8TurnoverWrite({ na: true, inputs: {} }, 'left', '1'), { kind: 'locked' });
  assert.deepEqual(planB8TurnoverWrite({ omitted_sensitive: true }, 'left', '1'), { kind: 'locked' });
});

// --- Consistency ----------------------------------------------------------------------

test('consistency: exact AOP and EOP comparisons without epsilon or rounding', () => {
  assert.deepEqual(b8TurnoverConsistency({ method: 'average', b1Total: 110, inputs: inputs('100', '120', '5') }), { visible: true, state: 'match', comparable: '110' });
  assert.deepEqual(b8TurnoverConsistency({ method: 'end', b1Total: 120, inputs: inputs('100', '120', '5') }), { visible: true, state: 'match', comparable: '120' });
  // 0.1 + 0.3 = 2 * 0.2 exactly (floating point: (0.1 + 0.3) / 2 = 0.2 only by luck; 0.1 + 0.2 != 0.3).
  assert.deepEqual(b8TurnoverConsistency({ method: 'average', b1Total: 0.2, inputs: inputs('0.1', '0.3', '0') }), { visible: true, state: 'match', comparable: '0.2' });
  assert.deepEqual(b8TurnoverConsistency({ method: 'average', b1Total: 0.15, inputs: inputs('0.1', '0.2', '0') }), { visible: true, state: 'match', comparable: '0.15' });
  assert.deepEqual(b8TurnoverConsistency({ method: 'average', b1Total: 100, inputs: inputs('100', '100.0000001', '0') }), { visible: true, state: 'mismatch', comparable: '100.00000005' });
  assert.deepEqual(b8TurnoverConsistency({ method: 'end', b1Total: 50.0001, inputs: inputs('1', '50', '0') }).visible && 'shown', 'shown');
  assert.equal((b8TurnoverConsistency({ method: 'end', b1Total: 50.0001, inputs: inputs('1', '50', '0') }) as { state: string }).state, 'mismatch');
  // Missing B1, missing inputs, unresolved method.
  assert.deepEqual(b8TurnoverConsistency({ method: 'average', b1Total: null, inputs: inputs('1', '1', '1') }), { visible: false });
  assert.deepEqual(b8TurnoverConsistency({ method: 'average', b1Total: 5, inputs: inputs('1', '', '1') }), { visible: false });
  assert.deepEqual(b8TurnoverConsistency({ method: null, b1Total: 5, inputs: inputs('1', '1', '1') }), { visible: true, state: 'undetermined', comparable: null });
  assert.equal(exactHalfDecimal('0.3'), '0.15');
  assert.equal(exactHalfDecimal('221'), '110.5');
  assert.equal(exactHalfDecimal('0'), '0');
  const source = fs.readFileSync(new URL('./b8TurnoverNumeric.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /EPSILON|1e-9|toFixed\(|Math\.round|Math\.abs/);
});

test('consistency has no completion effect: it is not part of the persisted plan', () => {
  const plan = planB8TurnoverWrite({ inputs: { beginning: 100, end: 120 } }, 'left', '22');
  assert.ok(plan.kind === 'write');
  assert.deepEqual(Object.keys(plan.valueJsonb).sort(), ['derived', 'inputs', 'source']);
});

// --- Ordered persistence -----------------------------------------------------------------

type Deferred = { promise: Promise<void>; release: () => void };
const deferred = (): Deferred => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};

/** One persisted EmployeeTurnoverRate row; value_numeric stored as NUMERIC(20,4). */
class FakeAnswerRow {
  row: { valueNumeric: number | null; valueJsonb: Record<string, unknown> | null } | null = null;
  calls: string[] = [];
  writeError: Error | null = null;
  readErrorAfterWrite = false;
  refreshOk = true;
  writeGate: Deferred | null = null;
  private written = false;

  io() {
    return {
      read: async () => {
        this.calls.push('read');
        if (this.written && this.readErrorAfterWrite) throw new Error('read-back failed');
        return this.row ? { valueNumeric: this.row.valueNumeric, valueJsonb: structuredClone(this.row.valueJsonb) } : null;
      },
      write: async (valueNumeric: number | null, valueJsonb: Record<string, unknown>) => {
        this.calls.push(`write:${valueNumeric}:${JSON.stringify(valueJsonb.inputs ?? null)}`);
        if (this.writeGate) await this.writeGate.promise;
        if (this.writeError) throw this.writeError;
        if (valueNumeric !== null && Math.abs(valueNumeric) >= 1e16) throw new Error('numeric field overflow');
        this.row = {
          valueNumeric: valueNumeric === null ? null : Number(valueNumeric.toFixed(4)),
          valueJsonb: structuredClone(valueJsonb),
        };
        this.written = true;
      },
      refresh: async () => {
        this.calls.push('refresh');
        return this.refreshOk;
      },
    };
  }

  writes() {
    return this.calls.filter((call) => call.startsWith('write:'));
  }
}

const QUESTION = 'q-turnover';

/**
 * The client wiring in miniature: accepted answer (what the UI shows),
 * shared drafts with coordinator generations, commits on the question chain,
 * and the existing N/A / Omit toggles admitted to the same chain (their
 * read-merge-write of value_jsonb flags).
 */
const makeCard = (initial: FakeAnswerRow['row'] = null) => {
  const db = new FakeAnswerRow();
  db.row = initial ? structuredClone(initial) : null;
  const coordinator = new NumericCommitCoordinator();
  const state = {
    activeReportId: 'report-a',
    accepted: (initial ? structuredClone(initial) : null) as FakeAnswerRow['row'],
    unconfirmed: false,
    drafts: {} as Record<string, string>,
    feedback: {} as Record<string, { kind: string; message: string }>,
  };
  const key = (field: Field, reportId = state.activeReportId) => NumericCommitCoordinator.key(reportId, b8TurnoverDraftId(QUESTION, field));
  const acceptedInputs = () => b8TurnoverAcceptedInputs(state.accepted?.valueJsonb ?? null);
  const isActive = (reportId: string) => state.activeReportId === reportId;
  const edit = (field: Field, text: string) => {
    coordinator.noteEdit(state.activeReportId, b8TurnoverDraftId(QUESTION, field));
    state.drafts[key(field)] = text;
  };
  const commit = (field: Field, rawText: string): Promise<void> | 'untouched' | 'invalid' => {
    const reportId = state.activeReportId;
    const draftKey = key(field, reportId);
    if (!(draftKey in state.drafts)) return 'untouched';
    const acceptedText = acceptedInputs()[field];
    const resolution = resolveB8TurnoverInputCommit(rawText, acceptedText);
    if (resolution.kind === 'invalid') {
      state.feedback[draftKey] = { kind: 'invalid', message: resolution.message };
      return 'invalid';
    }
    let settled: CommitResult | null = null;
    const { done } = coordinator.commit({
      reportId,
      questionId: b8TurnoverDraftId(QUESTION, field),
      chainQuestionId: QUESTION,
      rawText,
      acceptedText,
      policy: B8_TURNOVER_NUMERIC_POLICY,
      directAdmission: false,
      isReportActive: isActive,
      write: async (canonical) => {
        const result = await runB8TurnoverCommit({ field, canonical, io: db.io() });
        settled = result;
        if (isActive(reportId) && result.kind === 'saved') {
          if (result.confirmed) {
            state.accepted = result.confirmed;
            state.unconfirmed = false;
          } else {
            state.accepted = { valueNumeric: state.accepted?.valueNumeric ?? null, valueJsonb: result.written.valueJsonb };
            state.unconfirmed = true;
          }
        }
        return b8TurnoverNumericSaveOutcome(result);
      },
    });
    assert.ok(done);
    delete state.feedback[draftKey];
    return done.then((result) => {
      if (!isActive(reportId)) return;
      const settlement = planNumericCommitSettlement(result);
      if (settlement.clearDraft) delete state.drafts[draftKey];
      if (!result.latest) return;
      const outcome = settled as CommitResult | null;
      if (settlement.feedback === 'sync') state.feedback[draftKey] = { kind: 'sync', message: 'sync' };
      else if (outcome && (outcome.kind === 'refused' || outcome.kind === 'not_saved')) state.feedback[draftKey] = { kind: 'invalid', message: outcome.message };
    });
  };
  // The existing toggles' read-merge-write, admitted to the question chain.
  const toggle = (flags: { na?: boolean; omitted?: boolean; clearNaOnMark?: boolean }) => {
    const reportId = state.activeReportId;
    return coordinator.enqueue(reportId, QUESTION, async () => {
      if (!isActive(reportId)) return;
      const jsonb = { ...((db.row?.valueJsonb ?? {}) as Record<string, unknown>) };
      if (flags.na === true) { jsonb.na = true; delete jsonb.omitted_sensitive; }
      if (flags.na === false) delete jsonb.na;
      if (flags.omitted === true) { jsonb.omitted_sensitive = true; if (flags.clearNaOnMark) delete jsonb.na; }
      if (flags.omitted === false) delete jsonb.omitted_sensitive;
      db.calls.push(`toggle:${JSON.stringify(flags)}`);
      db.row = { valueNumeric: db.row?.valueNumeric ?? null, valueJsonb: jsonb };
      if (isActive(reportId)) state.accepted = structuredClone(db.row);
    }).catch((error: unknown) => {
      if (!(error instanceof NumericCommitChainClosedError)) throw error;
    });
  };
  return { db, coordinator, state, edit, commit, toggle, key, acceptedInputs };
};

test('focus and blur without an edit, or an edit back to the same value, writes nothing', async () => {
  const card = makeCard({ valueNumeric: 20, valueJsonb: { inputs: { beginning: 100, end: 120, left: 22 }, source: 'system', derived: true } });
  assert.equal(card.commit('beginning', '100'), 'untouched');
  card.edit('beginning', '100,0');
  await card.commit('beginning', '100,0');
  assert.deepEqual(card.db.writes(), []);
  assert.equal(card.state.drafts[card.key('beginning')], undefined);
});

test('invalid draft: no read, write or refresh; accepted answer and draft kept', () => {
  const card = makeCard({ valueNumeric: 20, valueJsonb: { inputs: { beginning: 100, end: 120, left: 22 } } });
  card.edit('left', '-3');
  assert.equal(card.commit('left', '-3'), 'invalid');
  assert.deepEqual(card.db.calls, []);
  assert.equal(card.acceptedInputs().left, '22');
  assert.equal(card.state.drafts[card.key('left')], '-3');
  assert.equal(card.state.feedback[card.key('left')].message, NUMERIC_INPUT_NEGATIVE_MESSAGE);
});

test('consecutive commits to different inputs preserve both; official value from the authoritative read-back', async () => {
  const card = makeCard(null);
  const gate = deferred();
  card.db.writeGate = gate;
  card.edit('beginning', '100');
  const first = card.commit('beginning', '100') as Promise<void>;
  card.edit('end', '120');
  const second = card.commit('end', '120') as Promise<void>;
  card.edit('left', '7');
  const third = card.commit('left', '7') as Promise<void>;
  card.db.writeGate = null;
  gate.release();
  await Promise.all([first, second, third]);
  assert.deepEqual(card.db.writes(), [
    'write:null:{"beginning":100}',
    'write:null:{"beginning":100,"end":120}',
    'write:6.363636363636363:{"beginning":100,"end":120,"left":7}',
  ]);
  // NUMERIC(20,4) storage: the displayed official value is the persisted one.
  assert.equal(card.state.accepted?.valueNumeric, 6.3636);
  assert.deepEqual(card.acceptedInputs(), inputs('100', '120', '7'));
  assert.equal(card.state.accepted?.valueJsonb?.source, 'system');
});

test('a valid commit while another input holds an invalid draft is not contaminated', async () => {
  const card = makeCard({ valueNumeric: null, valueJsonb: { inputs: { beginning: 100 } } });
  card.edit('beginning', '1,2.3');
  assert.equal(card.commit('beginning', '1,2.3'), 'invalid');
  card.edit('end', '120');
  await card.commit('end', '120');
  assert.deepEqual(card.db.writes(), ['write:null:{"beginning":100,"end":120}']);
  assert.equal(card.state.drafts[card.key('beginning')], '1,2.3');
});

test('rapid edits of one field: the older settlement never clears or decorates the newer draft', async () => {
  const card = makeCard({ valueNumeric: null, valueJsonb: { inputs: {} } });
  const gate = deferred();
  card.db.writeGate = gate;
  card.edit('left', '5');
  const first = card.commit('left', '5') as Promise<void>;
  card.edit('left', '6,');
  card.db.writeGate = null;
  gate.release();
  await first;
  assert.equal(card.acceptedInputs().left, '5');
  assert.equal(card.state.drafts[card.key('left')], '6,');
  assert.equal(card.state.feedback[card.key('left')], undefined);
});

test('commit followed by N/A / Omit keeps the committed input; later commits are refused while locked', async () => {
  const card = makeCard({ valueNumeric: null, valueJsonb: { inputs: { beginning: 100, end: 120 }, note: 'keep' } });
  const gate = deferred();
  card.db.writeGate = gate;
  card.edit('left', '22');
  const before = card.commit('left', '22') as Promise<void>;
  const na = card.toggle({ na: true });
  card.edit('end', '130');
  const after = card.commit('end', '130') as Promise<void>;
  card.db.writeGate = null;
  gate.release();
  await Promise.all([before, na, after]);
  assert.deepEqual(card.db.writes(), ['write:20:{"beginning":100,"end":120,"left":22}']);
  assert.deepEqual(card.db.row?.valueJsonb, { inputs: { beginning: 100, end: 120, left: 22 }, note: 'keep', source: 'system', derived: true, na: true });
  assert.equal(card.state.feedback[card.key('end')].message, B8_TURNOVER_LOCKED_MESSAGE);
  assert.equal(card.state.drafts[card.key('end')], '130');
  // N/A -> Omit confirmation (clearNaOnMark), then restoration.
  await card.toggle({ omitted: true, clearNaOnMark: true });
  const persistedFlags = (card.db.row?.valueJsonb ?? {}) as Record<string, unknown>;
  assert.equal(persistedFlags.na, undefined);
  assert.equal(persistedFlags.omitted_sensitive, true);
  await card.toggle({ omitted: false });
  assert.deepEqual(card.acceptedInputs(), inputs('100', '120', '22'));
  assert.equal(card.state.accepted?.valueNumeric, 20);
  // Restored: the kept draft commits normally.
  await card.commit('end', '130');
  assert.deepEqual(card.acceptedInputs(), inputs('100', '130', '22'));
});

test('failed write: previous accepted values kept, draft kept with feedback, no refresh', async () => {
  const card = makeCard({ valueNumeric: 20, valueJsonb: { inputs: { beginning: 100, end: 120, left: 22 } } });
  card.db.writeError = new Error('network down');
  card.edit('left', '30');
  await card.commit('left', '30');
  assert.equal(card.acceptedInputs().left, '22');
  assert.equal(card.state.accepted?.valueNumeric, 20);
  assert.equal(card.state.drafts[card.key('left')], '30');
  assert.equal(card.state.feedback[card.key('left')].message, 'network down');
  assert.ok(!card.db.calls.includes('refresh'));
});

test('storage failure of the calculated value is a failed write, not a silent clear', async () => {
  const card = makeCard({ valueNumeric: 5, valueJsonb: { inputs: { beginning: 0.0001, end: 0.0001, left: 1 } } });
  card.edit('left', '1000000000000');
  await card.commit('left', '1000000000000');
  assert.equal(card.state.feedback[card.key('left')].message, 'numeric field overflow');
  assert.equal(card.db.row?.valueNumeric, 5);
  assert.equal(card.acceptedInputs().left, '1');
});

test('saved, not synchronized: failed CTA refresh or failed read-back; no repeat write, no rollback', async () => {
  const card = makeCard({ valueNumeric: null, valueJsonb: { inputs: { beginning: 100, end: 120 } } });
  card.db.refreshOk = false;
  card.edit('left', '22');
  await card.commit('left', '22');
  assert.equal(card.state.feedback[card.key('left')].kind, 'sync');
  assert.equal(card.state.accepted?.valueNumeric, 20);
  assert.equal(card.state.drafts[card.key('left')], undefined);
  assert.equal(card.db.writes().length, 1);

  const unconfirmed = makeCard({ valueNumeric: null, valueJsonb: { inputs: { beginning: 100, end: 120 } } });
  unconfirmed.db.readErrorAfterWrite = true;
  unconfirmed.edit('left', '22');
  await unconfirmed.commit('left', '22');
  assert.equal(unconfirmed.state.feedback[unconfirmed.key('left')].kind, 'sync');
  // The written inputs are accepted; the client-calculated rate is not.
  assert.deepEqual(unconfirmed.acceptedInputs(), inputs('100', '120', '22'));
  assert.equal(unconfirmed.state.accepted?.valueNumeric, null);
  assert.equal(unconfirmed.state.unconfirmed, true);
  assert.equal(unconfirmed.db.writes().length, 1);
});

test('report navigation during a write: database write completes, no UI update of the new report', async () => {
  const card = makeCard({ valueNumeric: null, valueJsonb: { inputs: { beginning: 100, end: 120 } } });
  const gate = deferred();
  card.db.writeGate = gate;
  card.edit('left', '22');
  const running = card.commit('left', '22') as Promise<void>;
  card.edit('beginning', '90');
  const queued = card.commit('beginning', '90') as Promise<void>;
  card.state.activeReportId = 'report-b';
  const acceptedBefore = structuredClone(card.state.accepted);
  card.db.writeGate = null;
  gate.release();
  await Promise.all([running, queued]);
  assert.deepEqual(card.db.writes(), ['write:20:{"beginning":100,"end":120,"left":22}']);
  assert.deepEqual(card.state.accepted, acceptedBefore);
  assert.equal(planNumericCommitSettlement({ status: 'saved', latest: true, reportActive: false }).clearDraft, false);
});

test('unmount: a closed chain cancels commits and toggles that have not started', async () => {
  const card = makeCard({ valueNumeric: null, valueJsonb: { inputs: {} } });
  const gate = deferred();
  card.db.writeGate = gate;
  card.edit('beginning', '1');
  const first = card.commit('beginning', '1') as Promise<void>;
  const na = card.toggle({ na: true });
  card.coordinator.close();
  card.db.writeGate = null;
  gate.release();
  await Promise.all([first, na]);
  assert.deepEqual(card.db.calls.filter((call) => call.startsWith('write') || call.startsWith('toggle')), ['write:null:{"beginning":1}']);
});

test('run result mapping and the persisted-read failure', async () => {
  assert.deepEqual(b8TurnoverNumericSaveOutcome({ kind: 'unchanged' }), { status: 'saved' });
  assert.deepEqual(b8TurnoverNumericSaveOutcome({ kind: 'refused', message: 'x' }), { status: 'not_saved' });
  const result = await runB8TurnoverCommit({
    field: 'left',
    canonical: '1',
    io: {
      read: async () => { throw new Error('read failed'); },
      write: async () => { throw new Error('must not write'); },
      refresh: async () => true,
    },
  });
  assert.deepEqual(result, { kind: 'not_saved', message: 'read failed' });
});

// --- Static guards ----------------------------------------------------------------------

const clientSource = fs.readFileSync(
  new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

test('client: no legacy turnover parsing, draft calculation or persistence remains', () => {
  assert.doesNotMatch(clientSource, /b8TurnoverDraftByQuestionId|persistB8TurnoverDerivedAnswer|parseB8TurnoverDraftNumber|\bB8TurnoverDraft\b|turnoverDraftFromPersisted/);
  assert.doesNotMatch(clientSource, /\(turnoverLeft as number\) \/ turnoverAverageEmployees|b8TurnoverLeft as number/);
  assert.doesNotMatch(clientSource, /Math\.abs\(\(totalEmployeesNumeric as number\) - \(turnoverConsistencyComparableValue/);
});

test('client: both renderers use the shared inputs, calculation and official value', () => {
  assert.equal(clientSource.split("{...b8TurnoverInputProps(turnoverQuestion, turnoverQuestionId, '").length - 1, 3);
  assert.equal(clientSource.split("{...b8TurnoverInputProps(q, questionId, '").length - 1, 3);
  assert.equal(clientSource.split('renderNumericFeedback(b8TurnoverDraftId(').length - 1, 6);
  assert.match(clientSource, /const turnoverCalculation = calculateB8Turnover\(turnoverAcceptedInputs\);/);
  assert.match(clientSource, /calculateB8Turnover\(b8TurnoverAcceptedInputsFor\(q, questionId\)\)/);
  assert.match(clientSource, /const turnoverRate = turnoverQuestionId \? b8TurnoverOfficialValueFor\(turnoverQuestion, turnoverQuestionId\) : null;/);
  assert.match(clientSource, /const b8TurnoverRate = isB8TurnoverQuestion \? b8TurnoverOfficialValueFor\(q, questionId\) : null;/);
  assert.match(clientSource, /const turnoverConsistency = b8TurnoverConsistency\(\{/);
});

test('client: commits and N/A / Omit share the question chain; report-scoped settlements', () => {
  assert.match(clientSource, /chainQuestionId: numericChainKeyFor\(questionId\),\n\s*rawText,\n\s*acceptedText,\n\s*policy: B8_TURNOVER_NUMERIC_POLICY,/);
  assert.match(clientSource, /if \(reportId && turnoverQuestionId\) numericCommitCoordinator\.registerMigratedField\(reportId, turnoverQuestionId\);/);
  assert.match(clientSource, /if \(isB8TurnoverQuestion && reportId\) numericCommitCoordinator\.registerMigratedField\(reportId, questionId\);/);
  const block = clientSource.slice(clientSource.indexOf('const commitB8TurnoverInput = ('), clientSource.indexOf('const confirmB8TurnoverInputOnEnter = ('));
  assert.match(block, /refresh: \(\) => refreshCta\(targetReportId\)/);
  assert.match(block, /void done\.then\(\(result\) => \{\n\s*if \(!isTargetReportActive\(targetReportId\)\) return;/);
  assert.match(block, /if \(isTargetReportActive\(targetReportId\) && result\.kind === 'saved'\) applyB8TurnoverSaved\(targetReportId, questionId, result\);/);
  assert.match(clientSource, /const applyB8TurnoverSaved = \([\s\S]*?if \(reportIdRef\.current !== targetReportId\) return;/);
});

// --- Phase 2C.1: report-scoped saving state ------------------------------------------------

type Counts = Readonly<Record<string, number>>;
/** React-like state cell for the saving counts (functional updates). */
const makeSavingStore = () => {
  let counts: Counts = {};
  return {
    update: (next: (prev: Counts) => Counts) => { counts = next(counts); },
    saving: (reportId: string | null, questionId = QUESTION) => isB8TurnoverSaving(counts, reportId, questionId),
    counts: () => counts,
  };
};

/**
 * A helper-input commit as the client runs it: on the question chain, the
 * report-scoped saving state begun when the queued write starts and released
 * in `finally` when it settles (whatever the outcome or the active report).
 */
const startTurnoverCommit = (input: {
  coordinator: InstanceType<typeof NumericCommitCoordinator>;
  store: ReturnType<typeof makeSavingStore>;
  db: FakeAnswerRow;
  reportId: string;
  isActive: (reportId: string) => boolean;
  field: Field;
  rawText: string;
}) => {
  const { done } = input.coordinator.commit({
    reportId: input.reportId,
    questionId: b8TurnoverDraftId(QUESTION, input.field),
    chainQuestionId: QUESTION,
    rawText: input.rawText,
    acceptedText: '',
    policy: B8_TURNOVER_NUMERIC_POLICY,
    directAdmission: false,
    isReportActive: input.isActive,
    write: async (canonical) => {
      const release = beginB8TurnoverSaving(input.store.update, input.reportId, QUESTION);
      let result: CommitResult;
      try {
        result = await runB8TurnoverCommit({ field: input.field, canonical, io: input.db.io() });
      } finally {
        release();
      }
      return b8TurnoverNumericSaveOutcome(result);
    },
  });
  assert.ok(done);
  return done;
};

test('2C.1: navigation during a save -- report B never inherits it, report A keeps no stale indicator', async () => {
  const coordinator = new NumericCommitCoordinator();
  const store = makeSavingStore();
  const db = new FakeAnswerRow();
  db.row = { valueNumeric: null, valueJsonb: { inputs: { beginning: 100, end: 120 } } };
  let active = 'report-a';
  const isActive = (reportId: string) => active === reportId;
  const gate = deferred();
  db.writeGate = gate;
  const done = startTurnoverCommit({ coordinator, store, db, reportId: 'report-a', isActive, field: 'left', rawText: '22' });
  await Promise.resolve();
  assert.equal(store.saving('report-a'), true);
  // Navigate to report B (same question id).
  active = 'report-b';
  assert.equal(store.saving('report-b'), false);
  db.writeGate = null;
  gate.release();
  const result = await done;
  assert.equal(result.status, 'saved');
  assert.equal(result.reportActive, false);
  // The originating operation finalized its own state although A is inactive.
  assert.equal(store.saving('report-b'), false);
  active = 'report-a';
  assert.equal(store.saving('report-a'), false);
  assert.deepEqual(store.counts(), {});
});

test('2C.1: an older operation never clears a newer saving indicator; release is idempotent', () => {
  const store = makeSavingStore();
  const older = beginB8TurnoverSaving(store.update, 'report-a', QUESTION);
  const newer = beginB8TurnoverSaving(store.update, 'report-a', QUESTION);
  older();
  assert.equal(store.saving('report-a'), true);
  older();
  assert.equal(store.saving('report-a'), true);
  newer();
  assert.equal(store.saving('report-a'), false);
  // Scoped by question too.
  const other = beginB8TurnoverSaving(store.update, 'report-a', 'another-question');
  assert.equal(store.saving('report-a'), false);
  assert.equal(store.saving('report-a', 'another-question'), true);
  other();
  assert.equal(store.saving(null), false);
});

test('2C.1: success, failed write, failed read and saved-not-synchronized all finalize the saving state', async () => {
  const cases: Array<{ name: string; arrange: (db: FakeAnswerRow) => void; status: string }> = [
    { name: 'saved', arrange: () => undefined, status: 'saved' },
    { name: 'failed write', arrange: (db) => { db.writeError = new Error('down'); }, status: 'not_saved' },
    { name: 'sync failed', arrange: (db) => { db.refreshOk = false; }, status: 'saved_sync_failed' },
    { name: 'read-back failed', arrange: (db) => { db.readErrorAfterWrite = true; }, status: 'saved_sync_failed' },
  ];
  for (const testCase of cases) {
    const coordinator = new NumericCommitCoordinator();
    const store = makeSavingStore();
    const db = new FakeAnswerRow();
    db.row = { valueNumeric: null, valueJsonb: { inputs: { beginning: 100, end: 120 } } };
    testCase.arrange(db);
    const gate = deferred();
    db.writeGate = gate;
    const done = startTurnoverCommit({ coordinator, store, db, reportId: 'report-a', isActive: () => true, field: 'left', rawText: '22' });
    await Promise.resolve();
    assert.equal(store.saving('report-a'), true, testCase.name);
    db.writeGate = null;
    gate.release();
    assert.equal((await done).status, testCase.status, testCase.name);
    assert.equal(store.saving('report-a'), false, testCase.name);
  }
  // A persisted-read failure (nothing written) also finalizes it.
  const store = makeSavingStore();
  const release = beginB8TurnoverSaving(store.update, 'report-a', QUESTION);
  try {
    await runB8TurnoverCommit({
      field: 'left',
      canonical: '1',
      io: { read: async () => { throw new Error('read failed'); }, write: async () => undefined, refresh: async () => true },
    });
  } finally {
    release();
  }
  assert.equal(store.saving('report-a'), false);
});

test('2C.1: turnover N/A / Omit saving state is isolated across reports and ordered with commits', async () => {
  const coordinator = new NumericCommitCoordinator();
  const store = makeSavingStore();
  const db = new FakeAnswerRow();
  db.row = { valueNumeric: 20, valueJsonb: { inputs: { beginning: 100, end: 120, left: 22 } } };
  let active = 'report-a';
  const isActive = (reportId: string) => active === reportId;
  const gate = deferred();
  db.writeGate = gate;
  const commit = startTurnoverCommit({ coordinator, store, db, reportId: 'report-a', isActive, field: 'left', rawText: '30' });
  // Omit (toggleSensitive, EmployeeTurnoverRate) admitted to the same chain.
  const omitGate = deferred();
  const omit = coordinator.enqueue('report-a', QUESTION, async () => {
    const release = beginB8TurnoverSaving(store.update, 'report-a', QUESTION);
    try {
      await omitGate.promise;
      db.row = { valueNumeric: db.row?.valueNumeric ?? null, valueJsonb: { ...(db.row?.valueJsonb ?? {}), omitted_sensitive: true } };
    } finally {
      release();
    }
  });
  await Promise.resolve();
  active = 'report-b';
  assert.equal(store.saving('report-b'), false);
  db.writeGate = null;
  gate.release();
  await commit;
  // The commit settled; the queued Omit now runs (saving again, in A only).
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.saving('report-a'), true);
  assert.equal(store.saving('report-b'), false);
  omitGate.release();
  await omit;
  assert.equal(store.saving('report-a'), false);
  assert.equal(db.row?.valueJsonb?.omitted_sensitive, true);
  assert.deepEqual(b8TurnoverAcceptedInputs(db.row?.valueJsonb), inputs('100', '120', '30'));
});

test('2C.1 client: every turnover saving producer and consumer is report-scoped', () => {
  const commitBlock = clientSource.slice(clientSource.indexOf('const commitB8TurnoverInput = ('), clientSource.indexOf('const confirmB8TurnoverInputOnEnter = ('));
  assert.doesNotMatch(commitBlock, /setSavingById/);
  assert.match(commitBlock, /const releaseSaving = beginB8TurnoverSaving\(setB8TurnoverSavingCounts, targetReportId, questionId\);/);
  assert.match(commitBlock, /\} finally \{\n\s*releaseSaving\(\);\n\s*\}/);
  const toggleBlock = clientSource.slice(clientSource.indexOf('  const toggleSensitive = async ('), clientSource.indexOf('  toggleSensitiveRef.current = toggleSensitive;'));
  assert.match(toggleBlock, /const releaseTurnoverSaving = reportId && isB8EmployeeTurnoverQuestionId\(questionId\)\n\s*\? beginB8TurnoverSaving\(setB8TurnoverSavingCounts, reportId, questionId\)\n\s*: null;/);
  // Every savingById write of toggleSensitive is skipped for EmployeeTurnoverRate only.
  assert.equal(toggleBlock.split('setSavingById(').length - 1, 3);
  assert.equal(toggleBlock.split('if (!releaseTurnoverSaving) setSavingById(').length - 1, 3);
  assert.match(toggleBlock, /\} finally \{\n\s*releaseTurnoverSaving\?\.\(\);\n\s*\}/);
  assert.match(clientSource, /const isSaving = isB8TurnoverQuestion\n\s*\? isB8TurnoverSaving\(b8TurnoverSavingCounts, reportId, questionId\)\n\s*: savingById\[questionId\] === true;/);
});
