/**
 * Tests for the B8 Phase 2A numeric migration (Contract type & Gender).
 *
 *   node --test lib/vsme/b8WorkforceNumeric.test.ts
 *
 * - The shared resolver with the explicit B8 policy (and its unchanged
 *   default), exact transport, trusted persisted values and Enter.
 * - Ordered persistence through the real NumericCommitCoordinator, wired as
 *   VsmeSectionClient wires the B8 fields: Permanent on its own question
 *   chain, Male / Female / Other (commits and Omit actions) on the shared
 *   Gender chain, business validation evaluated when an operation RUNS
 *   against an in-memory store of accepted values.
 * - The existing server-derived contracts (SQL artifacts, unchanged) and the
 *   follow-up outcome classification used for "saved, not synchronized".
 * - Static guards on the client wiring.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';
import type { NumericSaveOutcome } from '../numericAnswerCommit';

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
const b8: typeof import('./b8WorkforceNumeric') = await import('./b8WorkforceNumeric.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const enterMod: typeof import('../numericEnterKey') = await import('../numericEnterKey.ts');

const {
  B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  B8_GENDER_NUMERIC_CHAIN_ID,
  B8_PERMANENT_EXCEEDS_TOTAL_MESSAGE,
  B8_WORKFORCE_NUMERIC_POLICY,
  b8NumericChainKeyFor,
  classifyB8GenderRecalcResponse,
  isB8DerivedSyncComplete,
  isB8WorkforceNumericDatapoint,
  resolveB8AcceptedNumeric,
  validateB8GenderCommit,
  validateB8PermanentCommit,
} = b8;
const {
  NUMERIC_INPUT_INVALID_MESSAGE,
  NUMERIC_INPUT_NEGATIVE_MESSAGE,
  NUMERIC_INPUT_PRECISION_MESSAGE,
  NumericCommitCoordinator,
  isRefusedNonFiniteNumericValue,
  planNumericCommitSettlement,
  resolveNumericAnswerCommit,
} = commitMod;
const { handleNumericEnterKey, numericEnterDecision } = enterMod;

const resolveB8 = (raw: string, accepted?: string) => resolveNumericAnswerCommit(raw, accepted, B8_WORKFORCE_NUMERIC_POLICY);

// ---------------------------------------------------------------- input policy

test('B8 policy: zero, decimals with comma or dot, space-grouped thousands', () => {
  assert.deepEqual(resolveB8('0'), { kind: 'value', canonical: '0', value: 0 });
  assert.deepEqual(resolveB8('12.5'), { kind: 'value', canonical: '12.5', value: 12.5 });
  assert.deepEqual(resolveB8('12,5'), { kind: 'value', canonical: '12.5', value: 12.5 });
  assert.deepEqual(resolveB8('1 234.5'), { kind: 'value', canonical: '1234.5', value: 1234.5 });
  assert.deepEqual(resolveB8('1 234,5'), { kind: 'value', canonical: '1234.5', value: 1234.5 });
  // Fractional values are valid (no integer restriction).
  assert.deepEqual(resolveB8('0,25'), { kind: 'value', canonical: '0.25', value: 0.25 });
});

test('B8 policy: invalid grouping, mixed separators and typed notation are invalid', () => {
  for (const raw of ['12 34', '1 234 5', '1,234.5', '1.234,5', '1.2.3', '1e3', '0x10', 'abc', '3,']) {
    assert.deepEqual(resolveB8(raw), { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE }, raw);
  }
});

test('B8 policy: negative values are invalid; negative zero is zero', () => {
  assert.deepEqual(resolveB8('-3'), { kind: 'invalid', message: NUMERIC_INPUT_NEGATIVE_MESSAGE });
  assert.deepEqual(resolveB8('−0,5'), { kind: 'invalid', message: NUMERIC_INPUT_NEGATIVE_MESSAGE });
  assert.deepEqual(resolveB8('-0'), { kind: 'value', canonical: '0', value: 0 });
});

test('default policy is unchanged for every existing caller (negatives allowed)', () => {
  assert.deepEqual(resolveNumericAnswerCommit('-3'), { kind: 'value', canonical: '-3', value: -3 });
  assert.deepEqual(resolveNumericAnswerCommit('-3', null, {}), { kind: 'value', canonical: '-3', value: -3 });
  assert.deepEqual(resolveNumericAnswerCommit('-3', null, { allowNegative: true }), { kind: 'value', canonical: '-3', value: -3 });
});

test('non-exact and non-finite transport values are refused, never rounded', () => {
  assert.deepEqual(resolveB8('0.1000000000000000055511151231257827'), { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE });
  assert.deepEqual(resolveB8(`1${'0'.repeat(400)}`), { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE });
  assert.equal(isRefusedNonFiniteNumericValue('number', 'NaN'), true);
  assert.equal(isRefusedNonFiniteNumericValue('number', 'Infinity'), true);
  assert.equal(isRefusedNonFiniteNumericValue('number', '12.5'), false);
});

test('explicit empty input is the clear contract, not zero and not invalid', () => {
  assert.deepEqual(resolveB8(''), { kind: 'empty' });
  assert.deepEqual(resolveB8('   '), { kind: 'empty' });
});

test('trusted persisted values: untouched hydrated text is accepted, also historical negatives', () => {
  assert.deepEqual(resolveB8('1e-7', '1e-7'), { kind: 'value', canonical: '1e-7', value: 1e-7 });
  // A historical value predating the policy is not rewritten or cleared.
  assert.deepEqual(resolveB8('-2', '-2'), { kind: 'value', canonical: '-2', value: -2 });
  // Newly typed exponent notation stays invalid.
  assert.deepEqual(resolveB8('1e-7', '5'), { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE });
});

const enterEvent = (value: string, overrides: Partial<{ repeat: boolean }> = {}) => {
  let blurs = 0;
  let prevented = false;
  const event = {
    key: 'Enter',
    repeat: overrides.repeat ?? false,
    keyCode: 13,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    nativeEvent: { isComposing: false },
    currentTarget: { value, disabled: false, readOnly: false, blur: () => { blurs += 1; } },
    preventDefault: () => { prevented = true; },
    isDefaultPrevented: () => prevented,
  };
  return { event, blurs: () => blurs };
};

test('Enter confirms through one real blur for valid input and keeps focus for invalid input', () => {
  let invalidShown = 0;
  const confirm = (raw: string) => numericEnterDecision(resolveB8(raw), () => { invalidShown += 1; });

  const valid = enterEvent('12,5');
  assert.equal(handleNumericEnterKey(valid.event, confirm), 'commit');
  assert.equal(valid.blurs(), 1);

  const negative = enterEvent('-1');
  assert.equal(handleNumericEnterKey(negative.event, confirm), 'invalid');
  assert.equal(negative.blurs(), 0);
  assert.equal(invalidShown, 1);

  const repeated = enterEvent('5', { repeat: true });
  assert.equal(handleNumericEnterKey(repeated.event, confirm), 'repeat');
  assert.equal(repeated.blurs(), 0);
});

// ---------------------------------------------------------------- validation rules

test('accepted numeric resolution: an explicit local clear never falls back to the snapshot', () => {
  assert.equal(resolveB8AcceptedNumeric({ value_numeric: '' }, 40), null);
  assert.equal(resolveB8AcceptedNumeric({ value_numeric: null }, 40), null);
  assert.equal(resolveB8AcceptedNumeric({ value_numeric: '12.5' }, 40), 12.5);
  assert.equal(resolveB8AcceptedNumeric({}, 40), 40);
  assert.equal(resolveB8AcceptedNumeric(undefined, '7'), 7);
  assert.equal(resolveB8AcceptedNumeric(undefined, null), null);
});

test('Permanent: rejected only above an Answered B1 total', () => {
  assert.equal(validateB8PermanentCommit({ permanent: 11, totalState: 'answered', total: 10 }), B8_PERMANENT_EXCEEDS_TOTAL_MESSAGE);
  assert.equal(validateB8PermanentCommit({ permanent: 10, totalState: 'answered', total: 10 }), null);
  assert.equal(validateB8PermanentCommit({ permanent: 0, totalState: 'answered', total: 10 }), null);
  for (const totalState of ['missing', 'na', 'omitted'] as const) {
    assert.equal(validateB8PermanentCommit({ permanent: 99, totalState, total: 10 }), null, totalState);
  }
  assert.equal(validateB8PermanentCommit({ permanent: null, totalState: 'answered', total: 10 }), null);
});

test('Gender: rejected only when all inputs are Answered and the sum exceeds the total', () => {
  const answered = (value: number) => ({ state: 'answered' as const, value });
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 10, fields: [answered(5), answered(5), answered(1)] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 10, fields: [answered(5), answered(5), answered(0)] }), null);
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 10, fields: [answered(9), { state: 'omitted', value: null }, answered(9)] }),
    null,
  );
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 10, fields: [answered(9), { state: 'missing', value: null }, answered(9)] }),
    null,
  );
  for (const totalState of ['missing', 'na', 'omitted'] as const) {
    assert.equal(validateB8GenderCommit({ totalState, total: 1, fields: [answered(5), answered(5), answered(5)] }), null, totalState);
  }
});

test('Gender (2A.1): exact decimal sum -- 0.1 + 0.2 + 0 against 0.3 is accepted', () => {
  const answered = (value: number | string) => ({ state: 'answered' as const, value });
  assert.notEqual(0.1 + 0.2 + 0, 0.3, 'floating-point precondition of this regression');
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 0.3, fields: [answered(0.1), answered(0.2), answered(0)] }), null);
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: '0.3', fields: [answered('0.1'), answered('0.2'), answered('0')] }), null);
});

test('Gender (2A.1): fractional sums exactly at, below and above the B1 total', () => {
  const answered = (value: number | string) => ({ state: 'answered' as const, value });
  // Exactly equal, mixed scales.
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 10.75, fields: [answered(5.5), answered(5.25), answered(0)] }), null);
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 1, fields: [answered(0.7), answered(0.2), answered(0.1)] }), null);
  // Genuinely below.
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 0.3, fields: [answered(0.1), answered(0.1), answered(0.05)] }), null);
  // Genuinely above.
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 0.3, fields: [answered(0.1), answered(0.2), answered(0.01)] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
});

test('Gender (2A.1): small representable differences are not ignored (no epsilon)', () => {
  const answered = (value: number | string) => ({ state: 'answered' as const, value });
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 0.3, fields: [answered(0.1), answered(0.2), answered(1e-15)] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: '10', fields: [answered('9.999999999999999999999'), answered('0'), answered('0.000000000000000000001')] }),
    null,
    'exactly equal beyond JavaScript precision',
  );
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: '10', fields: [answered('9.999999999999999999999'), answered('0'), answered('0.000000000000000000002')] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
});

test('Gender (2A.1): zero and trusted persisted exponent representations', () => {
  const answered = (value: number | string) => ({ state: 'answered' as const, value });
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 0, fields: [answered(0), answered(0), answered(0)] }), null);
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 0, fields: [answered(0), answered(1e-7), answered(0)] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: '2e-7', fields: [answered('1e-7'), answered(1e-7), answered(0)] }), null);
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 1.5e21, fields: [answered(1.5e21), answered(0), answered(1)] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
});

test('Gender (2A.1): historical negatives are summed as values under the existing contract', () => {
  const answered = (value: number | string) => ({ state: 'answered' as const, value });
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 5, fields: [answered(-2), answered(6), answered(1)] }), null);
  assert.equal(
    validateB8GenderCommit({ totalState: 'answered', total: 4.9, fields: [answered(-0.1), answered(5), answered(0.1)] }),
    B8_GENDER_EXCEEDS_TOTAL_MESSAGE,
  );
});

test('Gender (2A.1): Missing, N/A and Omitted prerequisites unchanged; non-exact values never reject', () => {
  const answered = (value: number | string) => ({ state: 'answered' as const, value });
  for (const state of ['missing', 'na', 'omitted'] as const) {
    assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 0.1, fields: [answered(5), { state, value: 5 }, answered(5)] }), null, state);
    assert.equal(validateB8GenderCommit({ totalState: state, total: 0.1, fields: [answered(5), answered(5), answered(5)] }), null, state);
  }
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: null, fields: [answered(5), answered(5), answered(5)] }), null);
  assert.equal(validateB8GenderCommit({ totalState: 'answered', total: 1, fields: [answered(Number.NaN), answered(5), answered(5)] }), null);
});

test('client (2A.1): the card-level Gender message uses the shared validator', () => {
  const renderer = fs.readFileSync(
    new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url),
    'utf8',
  ).replace(/\r\n/g, '\n');
  assert.match(renderer, /const showGenderValidation = validateB8GenderCommit\(\{/);
  assert.doesNotMatch(renderer, /\(maleNumeric \+ femaleNumeric \+ otherGenderNumeric\)/);
  assert.doesNotMatch(renderer, /\(maleNumeric \+ femaleNumeric \+ otherNumeric\)/);
});

test('chain mapping: Male / Female / Other share the Gender chain, Permanent keeps its own', () => {
  assert.equal(b8NumericChainKeyFor('q-male', ['NUMBEROFMALEEMPLOYEES', '']), B8_GENDER_NUMERIC_CHAIN_ID);
  assert.equal(b8NumericChainKeyFor('q-female', ['', 'NUMBEROFFEMALEEMPLOYEES']), B8_GENDER_NUMERIC_CHAIN_ID);
  assert.equal(b8NumericChainKeyFor('q-other', ['NUMBEROFOTHERGENDEREMPLOYEES']), B8_GENDER_NUMERIC_CHAIN_ID);
  assert.equal(b8NumericChainKeyFor('q-perm', ['NUMBEROFPERMANENTCONTRACTEMPLOYEES']), 'q-perm');
  assert.equal(b8NumericChainKeyFor('q-any', ['SOMETHINGELSE']), 'q-any');
  // Derived datapoints and the B1 total are not migrated fields.
  assert.equal(isB8WorkforceNumericDatapoint('NUMBEROFNONREPORTEDGENDEREMPLOYEES'), false);
  assert.equal(isB8WorkforceNumericDatapoint('NUMBEROFTEMPORARYCONTRACTEMPLOYEES'), false);
  assert.equal(isB8WorkforceNumericDatapoint('NUMBEROFEMPLOYEES'), false);
  assert.equal(isB8WorkforceNumericDatapoint('NUMBEROFMALEEMPLOYEES'), true);
});

// ---------------------------------------------------------------- follow-up outcome

test('Gender recalculation response classification (invalid result writes nothing)', () => {
  assert.equal(classifyB8GenderRecalcResponse({ state: 'answered', value_numeric: 3 }, null), 'ok');
  assert.equal(classifyB8GenderRecalcResponse({ state: 'omitted' }, null), 'ok');
  assert.equal(classifyB8GenderRecalcResponse({ state: 'invalid', validation_error: 'x' }, null), 'invalid');
  assert.equal(classifyB8GenderRecalcResponse(null, { message: 'boom' }), 'failed');
});

test('derived synchronization is complete only after recalculation and refresh', () => {
  assert.equal(isB8DerivedSyncComplete('ok', true), true);
  assert.equal(isB8DerivedSyncComplete('ok', null), true);
  assert.equal(isB8DerivedSyncComplete('ok', false), false);
  assert.equal(isB8DerivedSyncComplete('invalid', true), false);
  assert.equal(isB8DerivedSyncComplete('failed', null), false);
});

// ---------------------------------------------------------------- ordered persistence

type Accepted = { value: number | null; omitted: boolean };
const REPORT_A = 'report-a';
const REPORT_B = 'report-b';
const QUESTION = {
  total: 'q-total',
  permanent: 'q-permanent',
  male: 'q-male',
  female: 'q-female',
  other: 'q-other',
} as const;
const chainOf = (questionId: string) => b8NumericChainKeyFor(
  questionId,
  [{ [QUESTION.male]: 'NUMBEROFMALEEMPLOYEES', [QUESTION.female]: 'NUMBEROFFEMALEEMPLOYEES', [QUESTION.other]: 'NUMBEROFOTHERGENDEREMPLOYEES' }[questionId] ?? ''],
);

/**
 * In-memory report store + the client's wiring: drafts, accepted values,
 * a write log, recalculation and CTA counters; commits go through the real
 * coordinator with the B8 policy, the chain key and a run-time guard.
 */
const createHarness = (initial: Record<string, Accepted>, options: { syncFails?: boolean; deferWrites?: boolean } = {}) => {
  const coordinator = new NumericCommitCoordinator();
  const accepted: Record<string, Accepted> = { ...initial };
  const drafts: Record<string, string> = {};
  const feedback: Record<string, string> = {};
  const log: string[] = [];
  let activeReport = REPORT_A;
  let recalculations = 0;
  let ctaRefreshes = 0;
  const pendingWrites: Array<() => void> = [];

  const stateOf = (questionId: string) => {
    const entry = accepted[questionId];
    if (!entry) return 'missing' as const;
    if (entry.omitted) return 'omitted' as const;
    return entry.value === null ? 'missing' as const : 'answered' as const;
  };
  const guard = (questionId: string, canonical: string): string | null => {
    if (canonical === '') return null;
    const committed = Number(canonical);
    const total = accepted[QUESTION.total]?.value ?? null;
    if (questionId === QUESTION.permanent) {
      return validateB8PermanentCommit({ permanent: committed, totalState: stateOf(QUESTION.total), total });
    }
    return validateB8GenderCommit({
      totalState: stateOf(QUESTION.total),
      total,
      fields: [QUESTION.male, QUESTION.female, QUESTION.other].map((id) => (
        id === questionId ? { state: 'answered' as const, value: committed } : { state: stateOf(id), value: accepted[id]?.value ?? null }
      )),
    });
  };

  const edit = (questionId: string, text: string) => {
    coordinator.noteEdit(activeReport, questionId);
    drafts[`${activeReport}::${questionId}`] = text;
  };

  const commit = (questionId: string) => {
    const reportId = activeReport;
    const key = `${reportId}::${questionId}`;
    if (!(key in drafts)) return null;
    const chainKey = chainOf(questionId);
    let guardMessage: string | null = null;
    const { resolution, done } = coordinator.commit({
      reportId,
      questionId,
      rawText: drafts[key],
      acceptedText: accepted[questionId]?.value != null ? String(accepted[questionId]?.value) : '',
      directAdmission: false,
      chainQuestionId: chainKey === questionId ? undefined : chainKey,
      policy: B8_WORKFORCE_NUMERIC_POLICY,
      isReportActive: (candidate) => activeReport === candidate,
      write: async (canonical): Promise<NumericSaveOutcome> => {
        const blocked = guard(questionId, canonical);
        if (blocked) {
          guardMessage = blocked;
          return { status: 'not_saved' };
        }
        if (options.deferWrites) await new Promise<void>((resolve) => pendingWrites.push(resolve));
        log.push(`write ${questionId}=${canonical}`);
        accepted[questionId] = { value: canonical === '' ? null : Number(canonical), omitted: accepted[questionId]?.omitted ?? false };
        recalculations += 1;
        ctaRefreshes += 1;
        return options.syncFails ? { status: 'saved_sync_failed' } : { status: 'saved' };
      },
    });
    if (!done) {
      if (resolution.kind === 'invalid') feedback[key] = resolution.message;
      return null;
    }
    delete feedback[key];
    return done.then((result) => {
      const settlement = planNumericCommitSettlement(result);
      if (settlement.clearDraft) delete drafts[key];
      if (settlement.feedback === 'sync') feedback[key] = 'sync';
      if (guardMessage && result.latest) feedback[key] = guardMessage;
      return result;
    });
  };

  const omit = (questionId: string, nextOmitted: boolean) => coordinator.enqueue(activeReport, chainOf(questionId), async () => {
    log.push(`omit ${questionId}=${nextOmitted}`);
    accepted[questionId] = { value: accepted[questionId]?.value ?? null, omitted: nextOmitted };
    recalculations += 1;
    ctaRefreshes += 1;
  });

  return {
    accepted,
    drafts,
    feedback,
    log,
    edit,
    commit,
    omit,
    draftOf: (questionId: string) => drafts[`${activeReport}::${questionId}`],
    feedbackOf: (questionId: string) => feedback[`${activeReport}::${questionId}`],
    navigate: (reportId: string) => { activeReport = reportId; },
    releaseWrites: () => { for (const resolve of pendingWrites.splice(0)) resolve(); },
    counters: () => ({ recalculations, ctaRefreshes, writes: log.filter((line) => line.startsWith('write')).length }),
  };
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('invalid draft: no write, recalculation or CTA refresh; previous answer and draft kept', async () => {
  const h = createHarness({ [QUESTION.permanent]: { value: 4, omitted: false } });
  h.edit(QUESTION.permanent, '-3');
  assert.equal(h.commit(QUESTION.permanent), null);
  await flush();
  assert.deepEqual(h.counters(), { recalculations: 0, ctaRefreshes: 0, writes: 0 });
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 4, omitted: false });
  assert.equal(h.draftOf(QUESTION.permanent), '-3');
  assert.equal(h.feedbackOf(QUESTION.permanent), NUMERIC_INPUT_NEGATIVE_MESSAGE);
});

test('draft and accepted state stay separate until the write succeeds', async () => {
  const h = createHarness({ [QUESTION.permanent]: { value: 4, omitted: false } }, { deferWrites: true });
  h.edit(QUESTION.permanent, '6,5');
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 4, omitted: false });
  const pending = h.commit(QUESTION.permanent);
  await flush();
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 4, omitted: false });
  assert.equal(h.draftOf(QUESTION.permanent), '6,5');
  h.releaseWrites();
  await pending;
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 6.5, omitted: false });
  assert.equal(h.draftOf(QUESTION.permanent), undefined);
});

test('zero is an answered value and explicit empty clears through the write path', async () => {
  const h = createHarness({ [QUESTION.permanent]: { value: 4, omitted: false } });
  h.edit(QUESTION.permanent, '0');
  await h.commit(QUESTION.permanent);
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 0, omitted: false });
  h.edit(QUESTION.permanent, '');
  await h.commit(QUESTION.permanent);
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: null, omitted: false });
  assert.deepEqual(h.log, [`write ${QUESTION.permanent}=0`, `write ${QUESTION.permanent}=`]);
});

test('Permanent above the B1 total is rejected at run time; persisted answer untouched', async () => {
  const h = createHarness({ [QUESTION.total]: { value: 10, omitted: false }, [QUESTION.permanent]: { value: 4, omitted: false } });
  h.edit(QUESTION.permanent, '11');
  const result = await h.commit(QUESTION.permanent);
  assert.equal(result?.status, 'not_saved');
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 4, omitted: false });
  assert.equal(h.draftOf(QUESTION.permanent), '11');
  assert.equal(h.feedbackOf(QUESTION.permanent), B8_PERMANENT_EXCEEDS_TOTAL_MESSAGE);
  assert.equal(h.counters().writes, 0);
});

test('consecutive Gender commits validate against the latest accepted values', async () => {
  const h = createHarness({
    [QUESTION.total]: { value: 10, omitted: false },
    [QUESTION.male]: { value: 2, omitted: false },
    [QUESTION.female]: { value: 2, omitted: false },
    [QUESTION.other]: { value: 0, omitted: false },
  }, { deferWrites: true });
  // Both admitted while Male's write is still in flight: Female must see
  // Male = 6 (accepted by then), so 6 + 5 + 0 > 10 is rejected.
  h.edit(QUESTION.male, '6');
  const male = h.commit(QUESTION.male);
  h.edit(QUESTION.female, '5');
  const female = h.commit(QUESTION.female);
  await flush();
  h.releaseWrites();
  const [maleResult, femaleResult] = await Promise.all([male, female]);
  assert.equal(maleResult?.status, 'saved');
  assert.equal(femaleResult?.status, 'not_saved');
  assert.deepEqual(h.accepted[QUESTION.male], { value: 6, omitted: false });
  assert.deepEqual(h.accepted[QUESTION.female], { value: 2, omitted: false });
  assert.equal(h.feedbackOf(QUESTION.female), B8_GENDER_EXCEEDS_TOTAL_MESSAGE);
  assert.equal(h.draftOf(QUESTION.female), '5');
  assert.deepEqual(h.log, [`write ${QUESTION.male}=6`]);
});

test('a rejected Gender sum does not overwrite persisted data', async () => {
  const h = createHarness({
    [QUESTION.total]: { value: 10, omitted: false },
    [QUESTION.male]: { value: 4, omitted: false },
    [QUESTION.female]: { value: 4, omitted: false },
    [QUESTION.other]: { value: 1, omitted: false },
  });
  h.edit(QUESTION.other, '3');
  const result = await h.commit(QUESTION.other);
  assert.equal(result?.status, 'not_saved');
  assert.deepEqual(h.accepted[QUESTION.other], { value: 1, omitted: false });
  assert.deepEqual(h.counters(), { recalculations: 0, ctaRefreshes: 0, writes: 0 });
});

test('Gender validation is skipped while another Gender field is Omitted (existing rule)', async () => {
  const h = createHarness({
    [QUESTION.total]: { value: 10, omitted: false },
    [QUESTION.male]: { value: 9, omitted: true },
    [QUESTION.female]: { value: 4, omitted: false },
    [QUESTION.other]: { value: 1, omitted: false },
  });
  h.edit(QUESTION.female, '9');
  const result = await h.commit(QUESTION.female);
  assert.equal(result?.status, 'saved');
});

test('rapid edits: an older settlement never clears a newer draft', async () => {
  const h = createHarness({ [QUESTION.male]: { value: 1, omitted: false } }, { deferWrites: true });
  h.edit(QUESTION.male, '2');
  const first = h.commit(QUESTION.male);
  h.edit(QUESTION.male, '3');
  await flush();
  h.releaseWrites();
  const result = await first;
  assert.equal(result?.latest, false);
  assert.equal(h.draftOf(QUESTION.male), '3');
});

test('numeric commits and Omit actions of the Gender fields run in request order on one chain', async () => {
  const h = createHarness({ [QUESTION.male]: { value: 1, omitted: false }, [QUESTION.female]: { value: 1, omitted: false } }, { deferWrites: true });
  h.edit(QUESTION.male, '2');
  const commit = h.commit(QUESTION.male);
  const omitFemale = h.omit(QUESTION.female, true);
  h.edit(QUESTION.other, '0');
  const commitOther = h.commit(QUESTION.other);
  await flush();
  assert.deepEqual(h.log, []);
  h.releaseWrites();
  await commit;
  await flush();
  h.releaseWrites();
  await Promise.all([omitFemale, commitOther]);
  assert.deepEqual(h.log, [`write ${QUESTION.male}=2`, `omit ${QUESTION.female}=true`, `write ${QUESTION.other}=0`]);
});

test('Permanent commit and its Omit share the Permanent chain; an older commit cannot overtake a newer Omit', async () => {
  const h = createHarness({ [QUESTION.permanent]: { value: 1, omitted: false } }, { deferWrites: true });
  h.edit(QUESTION.permanent, '3');
  const commit = h.commit(QUESTION.permanent);
  const omit = h.omit(QUESTION.permanent, true);
  await flush();
  h.releaseWrites();
  await Promise.all([commit, omit]);
  assert.deepEqual(h.log, [`write ${QUESTION.permanent}=3`, `omit ${QUESTION.permanent}=true`]);
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 3, omitted: true });
});

test('report navigation: a commit admitted for report A never updates report B', async () => {
  const h = createHarness({ [QUESTION.male]: { value: 1, omitted: false } }, { deferWrites: true });
  h.edit(QUESTION.male, '2');
  const pending = h.commit(QUESTION.male);
  h.navigate(REPORT_B);
  await flush();
  h.releaseWrites();
  const result = await pending;
  assert.equal(result?.reportActive, false);
  assert.deepEqual(planNumericCommitSettlement(result!), { clearDraft: false, feedback: 'keep' });
  assert.equal(h.draftOf(QUESTION.male), undefined, 'report B has no draft of its own');
});

test('queued commit of report A is skipped once report A is no longer active', async () => {
  const h = createHarness({ [QUESTION.male]: { value: 1, omitted: false }, [QUESTION.female]: { value: 1, omitted: false } }, { deferWrites: true });
  h.edit(QUESTION.male, '2');
  const first = h.commit(QUESTION.male);
  h.edit(QUESTION.female, '3');
  const second = h.commit(QUESTION.female);
  h.navigate(REPORT_B);
  await flush();
  h.releaseWrites();
  const [, secondResult] = await Promise.all([first, second]);
  assert.equal(secondResult?.status, 'skipped');
  assert.deepEqual(h.log, [`write ${QUESTION.male}=2`]);
});

test('a successful write with failed synchronization is reported as saved, not synchronized', async () => {
  const h = createHarness({ [QUESTION.permanent]: { value: 1, omitted: false } }, { syncFails: true });
  h.edit(QUESTION.permanent, '2');
  const result = await h.commit(QUESTION.permanent);
  assert.equal(result?.status, 'saved_sync_failed');
  assert.deepEqual(planNumericCommitSettlement(result!), { clearDraft: true, feedback: 'sync' });
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: 2, omitted: false });
  assert.equal(h.counters().writes, 1, 'the successful write is not repeated');
  assert.equal(h.feedbackOf(QUESTION.permanent), 'sync');
});

test('an untouched field (no draft) commits nothing', async () => {
  const h = createHarness({ [QUESTION.permanent]: { value: -2, omitted: false } });
  assert.equal(h.commit(QUESTION.permanent), null);
  await flush();
  assert.deepEqual(h.counters(), { recalculations: 0, ctaRefreshes: 0, writes: 0 });
  assert.deepEqual(h.accepted[QUESTION.permanent], { value: -2, omitted: false });
});

// ---------------------------------------------------------------- server-derived contracts (unchanged SQL)

const readSql = (file: string) => fs.readFileSync(new URL(`../../database/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const temporarySql = readSql('add_b8_recalculate_temporary_contract_employees.sql');
const genderSql = readSql('add_b8_recalculate_non_reported_gender_employees.sql');

test('Temporary contract: Omitted > N/A > Answered > Missing from B1 total and Permanent', () => {
  assert.match(temporarySql, /IF v_total_omitted OR v_perm_omitted THEN\s+v_next_state := 'omitted';/);
  assert.match(temporarySql, /ELSIF v_total_na OR v_perm_na THEN\s+v_next_state := 'na';/);
  assert.match(temporarySql, /ELSIF v_perm_numeric > v_total_numeric THEN\s+v_next_state := 'missing';/);
  assert.match(temporarySql, /v_next_numeric := v_total_numeric - v_perm_numeric;/);
});

test('Not reported: Omitted > N/A > Answered > Missing; an over-total sum returns invalid without writing', () => {
  assert.match(genderSql, /IF v_total_omitted OR v_male_omitted OR v_female_omitted OR v_other_omitted THEN\s+v_next_state := 'omitted';/);
  assert.match(genderSql, /ELSIF v_total_na OR v_male_na OR v_female_na OR v_other_na THEN\s+v_next_state := 'na';/);
  const invalidAt = genderSql.indexOf("'state', 'invalid'");
  const insertAt = genderSql.indexOf('INSERT INTO public.disclosure_answer');
  assert.ok(invalidAt > 0 && insertAt > invalidAt, 'the invalid result returns before the derived write');
  assert.match(genderSql, /v_next_numeric := v_total_numeric - v_input_sum;/);
});

test('zero inputs are Answered in both recalculations (value presence, not truthiness)', () => {
  for (const sql of [temporarySql, genderSql]) {
    assert.match(sql, /OR a\.value_numeric IS NOT NULL/);
  }
});

// ---------------------------------------------------------------- client wiring (static guards)

const client = fs.readFileSync(
  new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const b8Renderer = client.slice(client.indexOf('const renderB8CustomBlock = ('), client.indexOf('const renderB7CustomBlock = ('));
const contractAndGender = b8Renderer.slice(0, b8Renderer.indexOf('const remainingB8Questions'))
  + b8Renderer.slice(b8Renderer.indexOf('Employment by contract type</div>'), b8Renderer.indexOf('Workforce by country of employment'));

test('client: the four editable fields edit drafts only and commit through the shared path', () => {
  assert.doesNotMatch(contractAndGender, /value_numeric: next/);
  assert.equal((contractAndGender.match(/commitB8WorkforceNumericDraft\(/g) ?? []).length, 2);
  assert.equal((contractAndGender.match(/confirmB8WorkforceNumericOnEnter\(/g) ?? []).length, 2);
  assert.equal((contractAndGender.match(/editNumericDraft\(/g) ?? []).length, 2);
  assert.doesNotMatch(contractAndGender, /void saveAnswer\(/);
  assert.match(b8Renderer, /numericCommitCoordinator\.registerMigratedField\(reportId, migratedQuestionId\)/);
});

test('client: N/A / Omit of migrated fields are admitted on the field chain key', () => {
  assert.equal((client.match(/numericCommitCoordinator\.enqueue\(admittedReportId, numericChainKeyFor\(questionId\)/g) ?? []).length, 2);
  assert.match(client, /\{ policy: B8_WORKFORCE_NUMERIC_POLICY, chainQuestionId: chainKey === questionId \? undefined : chainKey \}/);
});

test('client: B8 derived synchronization failure of a migrated commit is saved_sync_failed', () => {
  assert.match(client, /const b8DerivedSynced = await maybeRecalculateB8TemporaryContracts\(currentQuestion, followUpGuard\);\n\s+if \(numericCommit && !b8DerivedSynced\) syncFailed = true;/);
});
