/**
 * Tests for B8 Phase 3A authoritative status icons.
 *
 *   node --test lib/vsme/b8CompletionPresentation.test.ts
 *
 * - Canonical question identity and the seven icon datapoints / groups.
 * - The icon state comes only from the CTA projection (the REAL reducer and
 *   resolver of lib/vsme/ctaCompletionProjection.ts); every uncertainty,
 *   pending or unsynchronized group operation, or disagreement with the
 *   accepted presentation suppresses it -- never reclassifies it.
 * - Dependent icons (Temporary, Not reported, EmployeeTurnoverRate) stay
 *   suppressed while an operation of their group runs on the REAL
 *   NumericCommitCoordinator, tracked with the client's report-keyed counts.
 * - Static guards on the client wiring (placement, slots, no Country icon,
 *   no icons on helper data or totals).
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
const presentation: typeof import('./b8CompletionPresentation') = await import('./b8CompletionPresentation.ts');
// @ts-expect-error -- see above.
const projectionMod: typeof import('./ctaCompletionProjection') = await import('./ctaCompletionProjection.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('../numericAnswerCommit') = await import('../numericAnswerCommit.ts');

type State = import('./ctaCompletionProjection').CtaCompletionAnswerState;
type Projection = import('./ctaCompletionProjection').CtaCompletionProjectionState;

const {
  B8_STATUS_ICON_DATAPOINTS,
  b8CanonicalQuestionId,
  b8StatusIcon,
  b8StatusIconChainId,
  b8StatusIconGroupFor,
} = presentation;
const {
  ctaCompletionSectionsFrom,
  initialCtaCompletionProjection,
  normalizeCtaCompletionAnswerStates,
  operationCountKey,
  operationCountsAfter,
  reduceCtaCompletionProjection,
  resolveCtaCompletionAnswerState,
} = projectionMod;
const { NumericCommitCoordinator } = commitMod;

const PERMANENT = '11111111-1111-4111-8111-111111111111';
const TEMPORARY = '22222222-2222-4222-8222-222222222222';
const MALE = '33333333-3333-4333-8333-333333333333';
const NOT_REPORTED = '44444444-4444-4444-8444-444444444444';
const TURNOVER = '55555555-5555-4555-8555-555555555555';
const LETTERED = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

/** A projection published for `reportId` through the real reducer. */
const published = (reportId: string, states: Record<string, unknown>, seq = 1): Projection => {
  let projection = reduceCtaCompletionProjection(initialCtaCompletionProjection(), { type: 'reset', reportId });
  projection = reduceCtaCompletionProjection(projection, { type: 'admit', reportId, seq });
  const sections = ctaCompletionSectionsFrom([
    { section_code: 'B8', completion_answer_states: normalizeCtaCompletionAnswerStates(states) },
  ]);
  return reduceCtaCompletionProjection(projection, { type: 'publish', reportId, seq, sections });
};
const icon = (
  projection: Projection,
  reportId: string,
  questionId: string,
  accepted: { state: State; valueShown: boolean } | null,
  suppressed = false,
) => b8StatusIcon({
  authoritative: resolveCtaCompletionAnswerState(projection, reportId, 'B8', questionId),
  accepted,
  suppressed,
});

// --- Identity ----------------------------------------------------------------

test('canonical question identity: exactly one distinct valid UUID', () => {
  assert.equal(b8CanonicalQuestionId([PERMANENT]), PERMANENT);
  assert.equal(b8CanonicalQuestionId([PERMANENT, ` ${PERMANENT.toUpperCase()} `]), PERMANENT);
  assert.equal(b8CanonicalQuestionId([]), null);
  assert.equal(b8CanonicalQuestionId([PERMANENT, TEMPORARY]), null);
  assert.equal(b8CanonicalQuestionId(['']), null);
  assert.equal(b8CanonicalQuestionId(['not-a-uuid']), null);
  assert.equal(b8CanonicalQuestionId([PERMANENT, '']), null);
  assert.equal(b8CanonicalQuestionId([42]), null);
});

test('the seven icon datapoints and their dependency groups; nothing else has an icon', () => {
  assert.deepEqual({ ...B8_STATUS_ICON_DATAPOINTS }, {
    NUMBEROFPERMANENTCONTRACTEMPLOYEES: 'contract',
    NUMBEROFTEMPORARYCONTRACTEMPLOYEES: 'contract',
    NUMBEROFMALEEMPLOYEES: 'gender',
    NUMBEROFFEMALEEMPLOYEES: 'gender',
    NUMBEROFOTHERGENDEREMPLOYEES: 'gender',
    NUMBEROFNONREPORTEDGENDEREMPLOYEES: 'gender',
    EMPLOYEETURNOVERRATE: 'turnover',
  });
  for (const id of [
    'COUNTRYOFEMPLOYMENTCONTRACTAXIS',
    'NUMBEROFEMPLOYEESFORCOUNTRYOFEMPLOYMENTCONTRACT',
    'NUMBEROFEMPLOYEESFORCOUNTRYOFEMPLOYMENTCONTRACTTABLE',
    'NUMBEROFEMPLOYEES',
    '',
  ]) assert.equal(b8StatusIconGroupFor([id]), null, id);
  assert.equal(b8StatusIconGroupFor(['', 'EMPLOYEETURNOVERRATE']), 'turnover');
  assert.notEqual(b8StatusIconChainId('contract'), b8StatusIconChainId('gender'));
});

// --- Authoritative state ------------------------------------------------------------

test('all four published states are shown when the accepted presentation agrees; zero is Answered', () => {
  const projection = published('report-a', { [PERMANENT]: 'answered', [TEMPORARY]: 'missing', [MALE]: 'na', [TURNOVER]: 'omitted' });
  assert.equal(icon(projection, 'report-a', PERMANENT, { state: 'answered', valueShown: true }), 'answered');
  assert.equal(icon(projection, 'report-a', TEMPORARY, { state: 'missing', valueShown: false }), 'missing');
  assert.equal(icon(projection, 'report-a', MALE, { state: 'na', valueShown: false }), 'na');
  assert.equal(icon(projection, 'report-a', TURNOVER, { state: 'omitted', valueShown: false }), 'omitted');
  // Numeric zero (valueShown) reported Answered.
  assert.equal(icon(published('report-a', { [PERMANENT]: 'answered' }), 'report-a', PERMANENT, { state: 'answered', valueShown: true }), 'answered');
});

test('absent, malformed or ambiguous projection entries suppress the icon (never a default Missing)', () => {
  const projection = published('report-a', {
    [PERMANENT]: 'answered',
    [TEMPORARY]: 'complete',
    [LETTERED]: 'missing',
    [LETTERED.toUpperCase()]: 'missing',
  });
  assert.equal(icon(projection, 'report-a', NOT_REPORTED, { state: 'missing', valueShown: false }), null);
  assert.equal(icon(projection, 'report-a', TEMPORARY, { state: 'answered', valueShown: true }), null);
  assert.equal(icon(projection, 'report-a', LETTERED, { state: 'missing', valueShown: false }), null);
  assert.equal(icon(projection, 'report-a', 'not-a-uuid', { state: 'missing', valueShown: false }), null);
  assert.equal(icon(initialCtaCompletionProjection('report-a'), 'report-a', PERMANENT, { state: 'answered', valueShown: true }), null);
});

test('another report, a pending refresh or a failed refresh suppresses the icon', () => {
  const projection = published('report-a', { [PERMANENT]: 'answered' });
  const accepted = { state: 'answered' as const, valueShown: true };
  assert.equal(icon(projection, 'report-b', PERMANENT, accepted), null);
  const pending = reduceCtaCompletionProjection(projection, { type: 'admit', reportId: 'report-a', seq: 2 });
  assert.equal(icon(pending, 'report-a', PERMANENT, accepted), null);
  const failed = reduceCtaCompletionProjection(pending, { type: 'fail', reportId: 'report-a', seq: 2 });
  assert.equal(icon(failed, 'report-a', PERMANENT, accepted), null);
  // Navigation resets: report A's projection never survives for report B.
  const switched = reduceCtaCompletionProjection(projection, { type: 'reset', reportId: 'report-b' });
  assert.equal(icon(switched, 'report-a', PERMANENT, accepted), null);
  assert.equal(icon(switched, 'report-b', PERMANENT, accepted), null);
  // A late response admitted before the switch is never applied after returning.
  const back = reduceCtaCompletionProjection(switched, { type: 'reset', reportId: 'report-a' });
  const late = reduceCtaCompletionProjection(back, { type: 'publish', reportId: 'report-a', seq: 1, sections: projection.sections ?? {} });
  assert.equal(icon(late, 'report-a', PERMANENT, accepted), null);
});

test('a disagreement with the accepted presentation suppresses the icon instead of reclassifying', () => {
  const projection = published('report-a', { [PERMANENT]: 'answered', [TEMPORARY]: 'missing', [MALE]: 'na' });
  assert.equal(icon(projection, 'report-a', PERMANENT, { state: 'missing', valueShown: false }), null);
  assert.equal(icon(projection, 'report-a', PERMANENT, { state: 'answered', valueShown: false }), null);
  assert.equal(icon(projection, 'report-a', TEMPORARY, { state: 'missing', valueShown: true }), null);
  assert.equal(icon(projection, 'report-a', TEMPORARY, { state: 'answered', valueShown: true }), null);
  assert.equal(icon(projection, 'report-a', MALE, { state: 'omitted', valueShown: false }), null);
  assert.equal(icon(projection, 'report-a', MALE, null), null);
});

test('a pending or unsynchronized group outcome suppresses the icon', () => {
  const projection = published('report-a', { [TURNOVER]: 'answered' });
  assert.equal(icon(projection, 'report-a', TURNOVER, { state: 'answered', valueShown: true }, true), null);
  assert.equal(icon(projection, 'report-a', TURNOVER, { state: 'answered', valueShown: true }, false), 'answered');
});

test('no classification from drafts: the icon has no draft input, only accepted presentation', () => {
  // Whatever a draft holds, the inputs are the published state and the accepted presentation.
  const projection = published('report-a', { [MALE]: 'missing' });
  const accepted = { state: 'missing' as const, valueShown: false };
  const draftsThatMustNotMatter = ['12', 'abc', ''];
  for (const draft of draftsThatMustNotMatter) {
    void draft;
    assert.equal(icon(projection, 'report-a', MALE, accepted), 'missing');
  }
});

// --- Dependent groups on the real coordinator --------------------------------------------

type Deferred = { promise: Promise<void>; release: () => void };
const deferred = (): Deferred => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
};

test('dependent icons: a Permanent or Gender operation suppresses Temporary / Not reported until it settles', async () => {
  const coordinator = new NumericCommitCoordinator();
  let counts: Readonly<Record<string, number>> = {};
  // The client's trackB8IconOperation: report-keyed, reactive, released on settlement.
  const track = <T,>(reportId: string, group: 'contract' | 'gender' | 'turnover', settled: Promise<T>): Promise<T> => {
    const key = operationCountKey(reportId, b8StatusIconChainId(group));
    counts = operationCountsAfter(counts, key, 1);
    const release = () => { counts = operationCountsAfter(counts, key, -1); };
    settled.then(release, release);
    return settled;
  };
  const suppressed = (reportId: string, group: 'contract' | 'gender' | 'turnover') => (
    (counts[operationCountKey(reportId, b8StatusIconChainId(group))] ?? 0) > 0
  );
  const projection = published('report-a', { [TEMPORARY]: 'answered', [NOT_REPORTED]: 'answered' });
  const tempAccepted = { state: 'answered' as const, valueShown: true };

  const gate = deferred();
  const permanentCommit = track('report-a', 'contract', coordinator.enqueue('report-a', PERMANENT, async () => { await gate.promise; }));
  assert.equal(icon(projection, 'report-a', TEMPORARY, tempAccepted, suppressed('report-a', 'contract')), null);
  // The Gender group and another report are unaffected.
  assert.equal(icon(projection, 'report-a', NOT_REPORTED, tempAccepted, suppressed('report-a', 'gender')), 'answered');
  assert.equal(suppressed('report-b', 'contract'), false);
  gate.release();
  await permanentCommit;
  await Promise.resolve();
  assert.equal(icon(projection, 'report-a', TEMPORARY, tempAccepted, suppressed('report-a', 'contract')), 'answered');

  // Two queued Gender operations: the first settling keeps Not reported suppressed.
  const first = deferred();
  const second = deferred();
  const maleCommit = track('report-a', 'gender', coordinator.enqueue('report-a', 'b8-gender-breakdown', async () => { await first.promise; }));
  const femaleOmit = track('report-a', 'gender', coordinator.enqueue('report-a', 'b8-gender-breakdown', async () => { await second.promise; }));
  first.release();
  await maleCommit;
  await Promise.resolve();
  assert.equal(suppressed('report-a', 'gender'), true);
  second.release();
  await femaleOmit;
  await Promise.resolve();
  assert.equal(suppressed('report-a', 'gender'), false);

  // A closed chain (unmount) settles a queued operation: the count is released.
  const blocker = deferred();
  const running = track('report-a', 'turnover', coordinator.enqueue('report-a', TURNOVER, async () => { await blocker.promise; }));
  const queued = track('report-a', 'turnover', coordinator.enqueue('report-a', TURNOVER, async () => undefined).catch(() => undefined));
  coordinator.close();
  await queued;
  blocker.release();
  await running;
  await Promise.resolve();
  assert.equal(suppressed('report-a', 'turnover'), false);
});

// --- Static guards -----------------------------------------------------------------------

const clientSource = fs.readFileSync(
  new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const iconBlock = (() => {
  const start = clientSource.indexOf('// --- B8 Phase 3A: authoritative status icons (xl and above)');
  const end = clientSource.indexOf('// B8 desktop (xl): the official calculated disclosure (EmployeeTurnoverRate)', start);
  assert.ok(start > 0 && end > start);
  return clientSource.slice(start, end);
})();

test('client: seven icons from the CTA projection with canonical ids; no draft, no getQuestionStatus, no Country', () => {
  assert.match(iconBlock, /resolveCtaCompletionAnswerState\(ctaCompletionProjection, reportId, 'B8', questionId\)/);
  assert.doesNotMatch(iconBlock, /getQuestionStatus|getNumericDraft|numericDraftByKey|COUNTRY/);
  for (const [datapoint, group] of [
    ['B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT_ID', 'contract'],
    ['B8_TEMPORARY_CONTRACT_EMPLOYEES_DATAPOINT_ID', 'contract'],
    ['B8_MALE_EMPLOYEES_DATAPOINT_ID', 'gender'],
    ['B8_FEMALE_EMPLOYEES_DATAPOINT_ID', 'gender'],
    ['B8_OTHER_GENDER_EMPLOYEES_DATAPOINT_ID', 'gender'],
    ['B8_NON_REPORTED_GENDER_EMPLOYEES_DATAPOINT_ID', 'gender'],
    ['B8_EMPLOYEE_TURNOVER_RATE_DATAPOINT_ID', 'turnover'],
  ]) {
    assert.equal(iconBlock.split(`b8StatusIconFor(${datapoint}, '${group}',`).length - 1, 1, datapoint);
  }
  assert.equal(iconBlock.split('b8StatusIconFor(').length - 1, 7);
  assert.match(iconBlock, /b8CanonicalQuestionId\(\n\s*allB8Questions\.filter\(\(q\) => matchesB8Datapoint\(q, datapointId\)\)\.map\(\(q\) => resolveB8QuestionId\(q\)\),/);
  // Accepted presentations only (states and accepted numerics), plus the unconfirmed turnover guard.
  assert.match(iconBlock, /\{ state: permanentState, valueShown: permanentNumeric !== null \}/);
  assert.match(iconBlock, /\{ state: turnoverState, valueShown: turnoverRate !== null \}/);
  assert.match(iconBlock, /b8TurnoverUnconfirmedByKey\[NumericCommitCoordinator\.key\(reportId, turnoverQuestionId\)\]/);
  assert.match(iconBlock, /getNumericFeedback\(feedbackId\)\?\.kind === 'sync'/);
  assert.match(iconBlock, /b8IconOperationCounts\[operationCountKey\(reportId, b8StatusIconChainId\(group\)\)\]/);
});

test('client: xl-only fixed 16px slots with a 6px gap; icons on the seven rows only, no duplicates', () => {
  assert.match(iconBlock, /<span className="hidden xl:flex xl:h-4 xl:w-4 xl:shrink-0 xl:items-center xl:justify-center">\n\s*\{status \? <QuestionStatusIcon status=\{status\} size=\{16\} \/> : null\}/);
  assert.match(iconBlock, /<span className="xl:flex xl:items-center xl:gap-1\.5">/);
  for (const [label, status] of [
    ['Permanent contract', 'permanentStatusIcon'],
    ['Temporary contract', 'temporaryStatusIcon'],
    ['Male', 'maleStatusIcon'],
    ['Female', 'femaleStatusIcon'],
    ['Other', 'otherGenderStatusIcon'],
    ['Not reported', 'nonReportedGenderStatusIcon'],
  ]) {
    assert.equal(clientSource.split(`{renderB8RowLabel('${label}', ${status})}`).length - 1, 1, label);
  }
  // Total employees rows keep an empty slot; the turnover card has its one icon.
  assert.equal(clientSource.split("{renderB8RowLabel('Total employees', null)}").length - 1, 2);
  assert.equal(clientSource.split('{renderB8StatusIconSlot(turnoverStatusIcon)}').length - 1, 1);
  // Exactly three slot uses (row labels, turnover card and -- Phase 3B.2 --
  // the Country heading) and eight labelled rows: no icon on helper inputs,
  // Average employees, Country rows, allocation or consistency feedback, and
  // no Contract / Gender aggregate or heading icon.
  assert.equal(clientSource.split('renderB8StatusIconSlot(').length - 1, 3);
  assert.equal(clientSource.split('{renderB8StatusIconSlot(countryStatusIcon)}').length - 1, 1);
  assert.equal(clientSource.split('renderB8RowLabel(').length - 1, 8);
  assert.equal(clientSource.split('<QuestionStatusIcon status={status} size={16} />').length - 1, 2);
});

test('client: operations of the icon groups are tracked (commits, clears, N/A, Omit, confirmation)', () => {
  assert.equal(clientSource.split('await trackB8IconOperationFor(admittedReportId, questionId, numericCommitCoordinator.enqueue(').length - 1, 2);
  assert.match(clientSource, /const done = commitNumericDraft\([\s\S]*?if \(done\) void trackB8IconOperationFor\(reportId, questionId, done\);/);
  assert.match(clientSource, /void trackB8IconOperation\(targetReportId, 'turnover', done\);/);
  assert.match(clientSource, /const trackB8IconOperation = useCallback\(<T,>\(targetReportId: string, group: B8StatusIconGroup, settled: Promise<T>\): Promise<T> => \{\n\s*const key = operationCountKey\(targetReportId, b8StatusIconChainId\(group\)\);/);
});

// --- Phase 3A.1: turnover N/A / Omit icon suppression through the real admission path ---

type Group = import('./b8CompletionPresentation').B8StatusIconGroup;
type CatalogueQuestion = { question_id: string; vsme_datapoint_id: string };

/**
 * The client's N/A / Omit admission in miniature, mirroring VsmeSectionClient:
 * - the renderers register the question as a migrated field;
 * - toggleNA / toggleSensitive (non-admitted call): when the field shares the
 *   numeric chain, the action is enqueued on the question's chain and that
 *   promise is wrapped by trackB8IconOperationFor at admission;
 * - trackB8IconOperationFor resolves the group from the catalogue, or from the
 *   rendered section questions while the catalogue is not loaded;
 * - the admitted run skips when its report is no longer active, writes, then
 *   refreshes the CTA (admit -> publish / fail on the real reducer).
 */
const makeClient = (input: { allQuestions: CatalogueQuestion[]; sectionQuestions: CatalogueQuestion[]; reportId?: string }) => {
  const coordinator = new NumericCommitCoordinator();
  const state = {
    activeReportId: input.reportId ?? 'report-a',
    counts: {} as Readonly<Record<string, number>>,
    projection: initialCtaCompletionProjection() as Projection,
    seq: 0,
    published: {} as Record<string, string>,
    refreshOk: true,
    calls: [] as string[],
  };
  state.projection = reduceCtaCompletionProjection(state.projection, { type: 'reset', reportId: state.activeReportId });
  const groupFor = (questionId: string): Group | null => {
    const matches = (candidate: CatalogueQuestion) => candidate.question_id === questionId;
    const question = input.allQuestions.find(matches) ?? input.sectionQuestions.find(matches);
    return question ? b8StatusIconGroupFor([question.vsme_datapoint_id]) : null;
  };
  const track = <T,>(reportId: string, group: Group, settled: Promise<T>): Promise<T> => {
    const key = operationCountKey(reportId, b8StatusIconChainId(group));
    state.counts = operationCountsAfter(state.counts, key, 1);
    const release = () => { state.counts = operationCountsAfter(state.counts, key, -1); };
    settled.then(release, release);
    return settled;
  };
  const trackFor = <T,>(reportId: string, questionId: string, settled: Promise<T>): Promise<T> => {
    const group = groupFor(questionId);
    return group ? track(reportId, group, settled) : settled;
  };
  const refreshCta = async (reportId: string) => {
    state.seq += 1;
    const seq = state.seq;
    state.projection = reduceCtaCompletionProjection(state.projection, { type: 'admit', reportId, seq });
    await Promise.resolve();
    state.projection = state.refreshOk
      ? reduceCtaCompletionProjection(state.projection, {
        type: 'publish',
        reportId,
        seq,
        sections: ctaCompletionSectionsFrom([{ section_code: 'B8', completion_answer_states: normalizeCtaCompletionAnswerStates(state.published) }]),
      })
      : reduceCtaCompletionProjection(state.projection, { type: 'fail', reportId, seq });
  };
  const register = (questionId: string) => coordinator.registerMigratedField(state.activeReportId, questionId);
  /** toggleNA / toggleSensitive as the UI calls them (same admission branch). */
  const toggle = (questionId: string, label: string, gate?: Deferred, nextState?: string) => {
    const admittedReportId = state.activeReportId;
    if (!coordinator.isMigratedField(admittedReportId, questionId)) {
      state.calls.push(`legacy:${label}`);
      return Promise.resolve();
    }
    return trackFor(admittedReportId, questionId, coordinator.enqueue(admittedReportId, questionId, async () => {
      if (state.activeReportId !== admittedReportId) return;
      state.calls.push(`write:${label}`);
      if (gate) await gate.promise;
      if (nextState) state.published[questionId] = nextState;
      await refreshCta(admittedReportId);
    }).catch((error: unknown) => {
      if (!(error instanceof commitMod.NumericCommitChainClosedError)) throw error;
    }));
  };
  /** commitB8TurnoverInput: tracked as 'turnover' at admission, on the same chain. */
  const commitTurnover = (questionId: string, gate: Deferred) => {
    const reportId = state.activeReportId;
    return track(reportId, 'turnover', coordinator.enqueue(reportId, questionId, async () => {
      state.calls.push('commit');
      await gate.promise;
    }));
  };
  const suppressed = (group: Group, reportId = state.activeReportId) => (
    (state.counts[operationCountKey(reportId, b8StatusIconChainId(group))] ?? 0) > 0
  );
  const turnoverIcon = (accepted: { state: State; valueShown: boolean }) => b8StatusIcon({
    authoritative: resolveCtaCompletionAnswerState(state.projection, state.activeReportId, 'B8', TURNOVER),
    accepted,
    suppressed: suppressed('turnover'),
  });
  return { coordinator, state, register, toggle, commitTurnover, suppressed, turnoverIcon, refreshCta, groupFor };
};
const turnoverCatalogue: CatalogueQuestion[] = [
  { question_id: TURNOVER, vsme_datapoint_id: 'EMPLOYEETURNOVERRATE' },
  { question_id: PERMANENT, vsme_datapoint_id: 'NUMBEROFPERMANENTCONTRACTEMPLOYEES' },
  { question_id: MALE, vsme_datapoint_id: 'NUMBEROFMALEEMPLOYEES' },
];

for (const [label, nextState] of [
  ['N/A on', 'na'],
  ['N/A off', 'answered'],
  ['Omit on', 'omitted'],
  ['Omit off', 'answered'],
  ['N/A -> Omit confirmation (clearNaOnMark)', 'omitted'],
] as const) {
  test(`3A.1: turnover ${label} suppresses the icon while running; restored only after a safe publish`, async () => {
    const client = makeClient({ allQuestions: turnoverCatalogue, sectionQuestions: turnoverCatalogue });
    client.register(TURNOVER);
    client.state.published[TURNOVER] = 'answered';
    await client.refreshCta('report-a');
    assert.equal(client.turnoverIcon({ state: 'answered', valueShown: true }), 'answered');
    const gate = deferred();
    const action = client.toggle(TURNOVER, label, gate, nextState);
    // Admission: suppressed before the write even starts its I/O.
    assert.equal(client.suppressed('turnover'), true);
    assert.equal(client.turnoverIcon({ state: 'answered', valueShown: true }), null);
    gate.release();
    await action;
    await Promise.resolve();
    assert.equal(client.suppressed('turnover'), false);
    const accepted = nextState === 'answered' ? { state: 'answered' as const, valueShown: true } : { state: nextState, valueShown: false };
    assert.equal(client.turnoverIcon(accepted), nextState);
    assert.deepEqual(client.state.calls, [`write:${label}`]);
  });
}

test('3A.1: an action queued behind a helper-input commit is tracked from admission until it settles', async () => {
  const client = makeClient({ allQuestions: turnoverCatalogue, sectionQuestions: turnoverCatalogue });
  client.register(TURNOVER);
  client.state.published[TURNOVER] = 'answered';
  await client.refreshCta('report-a');
  const commitGate = deferred();
  const commit = client.commitTurnover(TURNOVER, commitGate);
  const omitGate = deferred();
  const omit = client.toggle(TURNOVER, 'Omit on', omitGate, 'omitted');
  assert.equal(client.state.counts[operationCountKey('report-a', b8StatusIconChainId('turnover'))], 2);
  commitGate.release();
  await commit;
  await Promise.resolve();
  // The queued Omit still holds the suppression (the commit's release does not clear it).
  assert.equal(client.suppressed('turnover'), true);
  assert.equal(client.turnoverIcon({ state: 'answered', valueShown: true }), null);
  omitGate.release();
  await omit;
  await Promise.resolve();
  assert.equal(client.turnoverIcon({ state: 'omitted', valueShown: false }), 'omitted');
});

test('3A.1: failed synchronization after a turnover action exposes no stale icon', async () => {
  const client = makeClient({ allQuestions: turnoverCatalogue, sectionQuestions: turnoverCatalogue });
  client.register(TURNOVER);
  client.state.published[TURNOVER] = 'answered';
  await client.refreshCta('report-a');
  client.state.refreshOk = false;
  await client.toggle(TURNOVER, 'N/A on', undefined, 'na');
  await Promise.resolve();
  assert.equal(client.suppressed('turnover'), false);
  assert.equal(client.turnoverIcon({ state: 'na', valueShown: false }), null);
  assert.equal(client.turnoverIcon({ state: 'answered', valueShown: true }), null);
});

test('3A.1: navigation and cancellation release only the originating operation count', async () => {
  const client = makeClient({ allQuestions: turnoverCatalogue, sectionQuestions: turnoverCatalogue });
  client.register(TURNOVER);
  const commitGate = deferred();
  const commit = client.commitTurnover(TURNOVER, commitGate);
  const queued = client.toggle(TURNOVER, 'N/A on', undefined, 'na');
  assert.equal(client.suppressed('turnover', 'report-a'), true);
  // Navigate to report B: B never inherits A's counts; A's skipped action releases its own.
  client.state.activeReportId = 'report-b';
  assert.equal(client.suppressed('turnover', 'report-b'), false);
  commitGate.release();
  await Promise.all([commit, queued]);
  await Promise.resolve();
  assert.equal(client.suppressed('turnover', 'report-a'), false);
  assert.deepEqual(client.state.calls, ['commit']);
  // Cancellation: a queued action of a closed chain releases its count without running.
  client.state.activeReportId = 'report-a';
  const blocker = deferred();
  const running = client.commitTurnover(TURNOVER, blocker);
  const cancelled = client.toggle(TURNOVER, 'Omit on', undefined, 'omitted');
  client.coordinator.close();
  await cancelled;
  blocker.release();
  await running;
  await Promise.resolve();
  assert.equal(client.suppressed('turnover', 'report-a'), false);
  assert.ok(!client.state.calls.includes('write:Omit on'));
});

test('3A.1: other groups and unrelated questions are unchanged', async () => {
  const unrelated = '66666666-6666-4666-8666-666666666666';
  const client = makeClient({
    allQuestions: [...turnoverCatalogue, { question_id: unrelated, vsme_datapoint_id: 'NUMBEROFEMPLOYEES' }],
    sectionQuestions: turnoverCatalogue,
  });
  client.register(TURNOVER);
  client.register(unrelated);
  const gate = deferred();
  const action = client.toggle(TURNOVER, 'Omit on', gate, 'omitted');
  assert.equal(client.suppressed('contract'), false);
  assert.equal(client.suppressed('gender'), false);
  await client.toggle(unrelated, 'unrelated N/A');
  assert.deepEqual(client.state.counts, { [operationCountKey('report-a', b8StatusIconChainId('turnover'))]: 1 });
  gate.release();
  await action;
  await Promise.resolve();
  assert.deepEqual(client.state.counts, {});
  // A field that is not registered keeps the legacy (untracked, unchained) path.
  await client.toggle(PERMANENT, 'legacy Permanent');
  assert.ok(client.state.calls.includes('legacy:legacy Permanent'));
});

test('3A.1: the reachable gap -- catalogue not loaded yet: the group resolves from the rendered section', async () => {
  // allQuestions (header loader) empty while the section loader already rendered B8.
  const client = makeClient({ allQuestions: [], sectionQuestions: turnoverCatalogue });
  client.register(TURNOVER);
  assert.equal(client.groupFor(TURNOVER), 'turnover');
  const gate = deferred();
  const action = client.toggle(TURNOVER, 'N/A on', gate, 'na');
  assert.equal(client.suppressed('turnover'), true);
  gate.release();
  await action;
  // Without the section fallback the same admitted action would be untracked.
  const catalogueOnly = (questionId: string) => {
    const question = ([] as CatalogueQuestion[]).find((candidate) => candidate.question_id === questionId);
    return question ? b8StatusIconGroupFor([question.vsme_datapoint_id]) : null;
  };
  assert.equal(catalogueOnly(TURNOVER), null);
});

test('3A.1 client: every real turnover N/A / Omit entry point uses the tracked admission path', () => {
  // Both renderers register EmployeeTurnoverRate as a migrated field.
  assert.match(clientSource, /if \(reportId && turnoverQuestionId\) numericCommitCoordinator\.registerMigratedField\(reportId, turnoverQuestionId\);/);
  assert.match(clientSource, /if \(isB8TurnoverQuestion && reportId\) numericCommitCoordinator\.registerMigratedField\(reportId, questionId\);/);
  // Custom controls: N/A on/off, Omit on/off and the N/A -> Omit confirmation.
  const controls = clientSource.slice(
    clientSource.indexOf('const renderTurnoverAnswerStateControls = '),
    clientSource.indexOf('const renderTurnoverCalculatedDisclosure = '),
  );
  assert.match(controls, /void toggleSensitive\(turnoverQuestionId, true, \{ clearNaOnMark: true \}\);/);
  assert.match(controls, /void toggleNA\(turnoverQuestionId, nextChecked\);/);
  assert.match(controls, /void toggleSensitive\(turnoverQuestionId, !turnoverIsSensitive\);/);
  assert.doesNotMatch(controls, /setB8CountryEmploymentTableState|persistFlatDisclosureAnswer|supabase/);
  // Generic fallback controls.
  assert.match(clientSource, /void toggleNA\(questionId, nextChecked\);/);
  assert.match(clientSource, /void toggleSensitive\(questionId, !isSensitive\);/);
  assert.match(clientSource, /onClick=\{\(\) => void toggleSensitive\(questionId, true, \{ clearNaOnMark: true \}\)\}/);
  // The shared chain gate excludes only B3 questions; both toggles wrap their admission.
  assert.match(clientSource, /if \(!reportId \|\| !numericCommitCoordinator\.isMigratedField\(reportId, questionId\)\) return false;\n[^\n]*\n\s*const dp = normalizeDatapointId\(question\?\.vsme_datapoint_id\);\n\s*return !B3_DERIVED_RECOMPUTE_TRIGGER_DATAPOINT_IDS\.has\(dp\)/);
  assert.match(clientSource, /if \(!admittedToNumericChain && sharesNumericCommitChain\(questionId\)\) \{[\s\S]{0,400}await trackB8IconOperationFor\(admittedReportId, questionId, numericCommitCoordinator\.enqueue\(admittedReportId, numericChainKeyFor\(questionId\),/);
  assert.match(clientSource, /if \(!options\?\.admittedToNumericChain && sharesNumericCommitChain\(questionId\)\) \{\n\s*const admittedReportId = reportId;\n\s*await trackB8IconOperationFor\(admittedReportId, questionId, numericCommitCoordinator\.enqueue\(/);
  // Group resolution: catalogue, then the rendered section questions.
  assert.match(clientSource, /const question = allQuestions\.find\(matches\) \?\? sectionQuestions\.find\(matches\);/);
});
