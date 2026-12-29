/**
 * Tests for lib/vsme/ctaCompletionProjection.ts (CTA.3, B7 authoritative
 * completion status icons).
 *
 *   node --test lib/vsme/ctaCompletionProjection.test.ts
 *
 * The payloads mirror the CTA.2 RPC contract (sections[].completion_answer_states
 * keyed by real disclosure_question UUIDs; inactive, unauthorized and
 * excluded questions absent; synthetic items unmapped). The refresh
 * lifecycle tests drive the reducer with the event sequences refreshCta
 * emits (admit at admission; publish / fail only from the newest request
 * of the viewed report). Static checks pin the VsmeSectionClient wiring.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import * as fs from 'node:fs';
import type { CtaCompletionProjectionEvent, CtaCompletionProjectionState, OperationCounts } from './ctaCompletionProjection';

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
const projectionModule: typeof import('./ctaCompletionProjection') = await import('./ctaCompletionProjection.ts');
// @ts-expect-error -- see above.
const materialsModule: typeof import('./b7MaterialsNumeric') = await import('./b7MaterialsNumeric.ts');
const {
  ctaCompletionSectionsFrom,
  derivedTotalPresentationFromDisplay,
  derivedTotalPresentationFromSafeState,
  derivedTotalStatusIcon,
  initialCtaCompletionProjection,
  normalizeCtaCompletionAnswerStates,
  operationCountKey,
  operationCountsAfter,
  reduceCtaCompletionProjection,
  resolveCtaCompletionAnswerState,
} = projectionModule;
const { b7MaterialTotalPresentation } = materialsModule;

// Real-looking question ids of the eight B7 derived totals (resolved in the
// client from the datapoint-to-question mapping, never hard-coded there).
const Q = {
  hazMass: '0f5a1b2c-0000-4000-8000-000000000001',
  nonHazMass: '0f5a1b2c-0000-4000-8000-000000000002',
  totalMass: '0f5a1b2c-0000-4000-8000-000000000003',
  hazVol: '0f5a1b2c-0000-4000-8000-000000000004',
  nonHazVol: '0f5a1b2c-0000-4000-8000-000000000005',
  totalVol: '0f5a1b2c-0000-4000-8000-000000000006',
  matMass: '0f5a1b2c-0000-4000-8000-000000000007',
  matVol: '0f5a1b2c-0000-4000-8000-000000000008',
  other: '0f5a1b2c-0000-4000-8000-000000000009',
} as const;
const REPORT_A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const REPORT_B = 'bbbbbbbb-0000-4000-8000-00000000000b';

const sectionsOf = (rawSections: Array<{ section_code: string; completion_answer_states?: unknown }>) => ctaCompletionSectionsFrom(
  rawSections.map((section) => {
    const states = normalizeCtaCompletionAnswerStates(section.completion_answer_states);
    return states ? { section_code: section.section_code, completion_answer_states: states } : { section_code: section.section_code };
  }),
);
const run = (events: CtaCompletionProjectionEvent[], start: CtaCompletionProjectionState = initialCtaCompletionProjection(REPORT_A)) => (
  events.reduce(reduceCtaCompletionProjection, start)
);
const published = (reportId: string, states: Record<string, unknown>, seq = 1) => run([
  { type: 'reset', reportId },
  { type: 'admit', reportId, seq },
  { type: 'publish', reportId, seq, sections: sectionsOf([{ section_code: 'B7', completion_answer_states: states }]) },
], initialCtaCompletionProjection(reportId));

// ---------------------------------------------------------------- normalization

test('normalization: a valid map keeps every UUID key with a supported state (keys lower-cased)', () => {
  const states = normalizeCtaCompletionAnswerStates({
    [Q.hazMass]: 'answered',
    [Q.totalMass.toUpperCase()]: 'missing',
    [Q.matMass]: 'na',
    [Q.matVol]: 'omitted',
  });
  assert.ok(states);
  assert.deepEqual({ ...states }, { [Q.hazMass]: 'answered', [Q.totalMass]: 'missing', [Q.matMass]: 'na', [Q.matVol]: 'omitted' });
  assert.equal(Object.isFrozen(states), true);
  assert.equal(Object.getPrototypeOf(states), null);
});

test('normalization: a missing or non-object projection yields no map', () => {
  for (const raw of [undefined, null, 'x', 42, true, [], [[Q.hazMass, 'answered']], new Map([[Q.hazMass, 'answered']]), new Date()]) {
    assert.equal(normalizeCtaCompletionAnswerStates(raw), undefined, String(raw));
  }
  assert.deepEqual({ ...normalizeCtaCompletionAnswerStates({})! }, {});
});

test('normalization: malformed entries are dropped individually (no default state)', () => {
  const states = normalizeCtaCompletionAnswerStates({
    [Q.hazMass]: 'answered',
    [Q.nonHazMass]: 'Answered',
    [Q.totalMass]: 1,
    [Q.hazVol]: null,
    [Q.nonHazVol]: { state: 'missing' },
    [Q.totalVol]: 'complete',
    'not-a-uuid': 'answered',
    '': 'missing',
    __proto__: 'answered',
    constructor: 'missing',
  });
  assert.deepEqual({ ...states! }, { [Q.hazMass]: 'answered' });
});

test('normalization: keys that collide after case normalization are ambiguous and dropped', () => {
  const states = normalizeCtaCompletionAnswerStates({ [Q.hazMass]: 'answered', [Q.hazMass.toUpperCase()]: 'missing', [Q.totalMass]: 'missing' });
  assert.deepEqual({ ...states! }, { [Q.totalMass]: 'missing' });
});

test('sections: a section without a valid map and duplicate section entries carry no projection', () => {
  const sections = sectionsOf([
    { section_code: 'b7', completion_answer_states: { [Q.hazMass]: 'answered' } },
    { section_code: 'B3' },
    { section_code: 'B4', completion_answer_states: 'oops' },
    { section_code: 'B5', completion_answer_states: { [Q.other]: 'missing' } },
    { section_code: 'B5', completion_answer_states: { [Q.other]: 'answered' } },
  ]);
  assert.deepEqual(Object.keys(sections), ['B7']);
});

test('duplicates: case-variant question keys exclude that question whatever the validity of either value, in both orders', () => {
  const upper = Q.hazMass.toUpperCase();
  const combos: Array<[string, unknown, string, unknown]> = [
    [Q.hazMass, 'answered', upper, 'answered'],
    [Q.hazMass, 'answered', upper, 'bogus'],
    [upper, 'bogus', Q.hazMass, 'answered'],
    [Q.hazMass, 'answered', upper, null],
    [upper, 42, Q.hazMass, 'missing'],
    [Q.hazMass, { state: 'na' }, upper, 'na'],
  ];
  for (const [k1, v1, k2, v2] of combos) {
    for (const entries of [[[k1, v1], [k2, v2]], [[k2, v2], [k1, v1]]] as Array<Array<[string, unknown]>>) {
      const raw = Object.fromEntries([...entries, [Q.totalMass, 'missing'], [Q.matVol, 'omitted']]);
      const states = normalizeCtaCompletionAnswerStates(raw);
      assert.deepEqual({ ...states! }, { [Q.totalMass]: 'missing', [Q.matVol]: 'omitted' }, JSON.stringify(entries));
    }
  }
  // A third variant and padded keys normalize to the same UUID too.
  const triple = normalizeCtaCompletionAnswerStates({ [Q.hazVol]: 'bad', [` ${Q.hazVol} `]: 'answered', [Q.totalVol]: 'answered' });
  assert.deepEqual({ ...triple! }, { [Q.totalVol]: 'answered' });
});

test('duplicates: a repeated section code excludes the whole section whatever the validity of either map, in both orders', () => {
  const valid = { [Q.hazMass]: 'answered' };
  const variants: Array<{ section_code: string; completion_answer_states?: unknown }> = [
    { section_code: 'B7', completion_answer_states: valid },
    { section_code: 'b7', completion_answer_states: { [Q.totalMass]: 'missing' } },
    { section_code: ' B7 ' },
    { section_code: 'B7', completion_answer_states: 'oops' },
    { section_code: 'B7', completion_answer_states: [] },
    { section_code: 'B7', completion_answer_states: null },
  ];
  const others = [
    { section_code: 'B3', completion_answer_states: { [Q.other]: 'answered' } },
    { section_code: 'B4', completion_answer_states: {} },
  ];
  for (const second of variants.slice(1)) {
    for (const pair of [[variants[0], second], [second, variants[0]]]) {
      const sections = sectionsOf([others[0], ...pair, others[1]]);
      assert.equal('B7' in sections, false, JSON.stringify(pair));
      assert.deepEqual(Object.keys(sections).sort(), ['B3', 'B4']);
      assert.deepEqual({ ...sections.B3 }, { [Q.other]: 'answered' });
      const projection = run([{ type: 'admit', reportId: REPORT_A, seq: 1 }, { type: 'publish', reportId: REPORT_A, seq: 1, sections }]);
      assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B7', Q.hazMass), null);
      assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B3', Q.other), 'answered');
    }
  }
  // Two malformed occurrences: excluded as well; a single malformed one is simply absent.
  assert.deepEqual(Object.keys(sectionsOf([{ section_code: 'B7' }, { section_code: 'B7', completion_answer_states: 'x' }])), []);
});

// ---------------------------------------------------------------- resolution

test('resolution: authoritative Answered and Missing come only from the published map', () => {
  const projection = published(REPORT_A, { [Q.hazMass]: 'answered', [Q.totalMass]: 'missing' });
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B7', Q.hazMass), 'answered');
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'b7', Q.totalMass.toUpperCase()), 'missing');
});

test('resolution: missing map, missing key, unresolved question or another section yield no state', () => {
  const projection = published(REPORT_A, { [Q.hazMass]: 'answered' });
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B7', Q.nonHazMass), null);
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B7', undefined), null);
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B7', ''), null);
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B7', 'b7-total-mass'), null);
  assert.equal(resolveCtaCompletionAnswerState(projection, REPORT_A, 'B3', Q.hazMass), null);
  const noMap = run([{ type: 'admit', reportId: REPORT_A, seq: 1 }, { type: 'publish', reportId: REPORT_A, seq: 1, sections: sectionsOf([{ section_code: 'B7' }]) }]);
  assert.equal(resolveCtaCompletionAnswerState(noMap, REPORT_A, 'B7', Q.hazMass), null);
  assert.equal(resolveCtaCompletionAnswerState(initialCtaCompletionProjection(REPORT_A), REPORT_A, 'B7', Q.hazMass), null);
});

test('resolution: inactive branch, unauthorized and excluded questions are absent and show no state', () => {
  // Mass-only Waste and Materials: the CTA omits the inactive volume totals;
  // an unauthorized (restricted topic) or excluded question is never a key.
  const massOnly = published(REPORT_A, {
    [Q.hazMass]: 'answered', [Q.nonHazMass]: 'answered', [Q.totalMass]: 'answered', [Q.matMass]: 'answered',
  });
  for (const id of [Q.hazVol, Q.nonHazVol, Q.totalVol, Q.matVol, Q.other]) {
    assert.equal(resolveCtaCompletionAnswerState(massOnly, REPORT_A, 'B7', id), null);
  }
  const volumeOnly = published(REPORT_A, { [Q.hazVol]: 'answered', [Q.nonHazVol]: 'missing', [Q.totalVol]: 'answered', [Q.matVol]: 'answered' });
  for (const id of [Q.hazMass, Q.nonHazMass, Q.totalMass, Q.matMass]) {
    assert.equal(resolveCtaCompletionAnswerState(volumeOnly, REPORT_A, 'B7', id), null);
  }
  assert.equal(resolveCtaCompletionAnswerState(volumeOnly, REPORT_A, 'B7', Q.nonHazVol), 'missing');
  const mixed = published(REPORT_A, Object.fromEntries(Object.values(Q).slice(0, 8).map((id) => [id, 'answered'])));
  for (const id of Object.values(Q).slice(0, 8)) assert.equal(resolveCtaCompletionAnswerState(mixed, REPORT_A, 'B7', id), 'answered');
});

// ---------------------------------------------------------------- refresh lifecycle

test('lifecycle: an unresolved refresh suppresses, its success publishes', () => {
  const pending = run([{ type: 'admit', reportId: REPORT_A, seq: 1 }]);
  assert.equal(resolveCtaCompletionAnswerState(pending, REPORT_A, 'B7', Q.hazMass), null);
  const settled = reduceCtaCompletionProjection(pending, {
    type: 'publish', reportId: REPORT_A, seq: 1, sections: sectionsOf([{ section_code: 'B7', completion_answer_states: { [Q.hazMass]: 'answered' } }]),
  });
  assert.equal(resolveCtaCompletionAnswerState(settled, REPORT_A, 'B7', Q.hazMass), 'answered');
  // A later refresh suppresses the previously published state until it settles.
  const refreshing = reduceCtaCompletionProjection(settled, { type: 'admit', reportId: REPORT_A, seq: 2 });
  assert.equal(resolveCtaCompletionAnswerState(refreshing, REPORT_A, 'B7', Q.hazMass), null);
});

test('lifecycle: a failed refresh suppresses; a following successful refresh restores icons', () => {
  const before = published(REPORT_A, { [Q.hazMass]: 'answered' });
  const failed = run([{ type: 'admit', reportId: REPORT_A, seq: 2 }, { type: 'fail', reportId: REPORT_A, seq: 2 }], before);
  assert.equal(failed.failed, true);
  assert.equal(resolveCtaCompletionAnswerState(failed, REPORT_A, 'B7', Q.hazMass), null);
  const recovered = run([
    { type: 'admit', reportId: REPORT_A, seq: 3 },
    { type: 'publish', reportId: REPORT_A, seq: 3, sections: sectionsOf([{ section_code: 'B7', completion_answer_states: { [Q.hazMass]: 'missing' } }]) },
  ], failed);
  assert.equal(resolveCtaCompletionAnswerState(recovered, REPORT_A, 'B7', Q.hazMass), 'missing');
});

test('lifecycle: overlapping refreshes -- a stale response never overwrites the newer state', () => {
  const newer = sectionsOf([{ section_code: 'B7', completion_answer_states: { [Q.hazMass]: 'answered' } }]);
  const stale = sectionsOf([{ section_code: 'B7', completion_answer_states: { [Q.hazMass]: 'missing' } }]);
  // seq 1 and 2 overlap; seq 2 settles first, seq 1 arrives late.
  const state = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'admit', reportId: REPORT_A, seq: 2 },
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: stale },
  ]);
  assert.equal(state.pendingSeq, 2);
  assert.equal(resolveCtaCompletionAnswerState(state, REPORT_A, 'B7', Q.hazMass), null);
  const settled = run([
    { type: 'publish', reportId: REPORT_A, seq: 2, sections: newer },
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: stale },
    { type: 'fail', reportId: REPORT_A, seq: 1 },
    { type: 'admit', reportId: REPORT_A, seq: 1 },
  ], state);
  assert.equal(resolveCtaCompletionAnswerState(settled, REPORT_A, 'B7', Q.hazMass), 'answered');
  assert.equal(settled.failed, false);
});

test('report isolation: switching reports, including switching back, never shows another report', () => {
  const a = published(REPORT_A, { [Q.hazMass]: 'answered' });
  const onB = reduceCtaCompletionProjection(a, { type: 'reset', reportId: REPORT_B });
  assert.equal(resolveCtaCompletionAnswerState(onB, REPORT_B, 'B7', Q.hazMass), null);
  assert.equal(resolveCtaCompletionAnswerState(onB, REPORT_A, 'B7', Q.hazMass), null);
  // A late response for report A (seq 5) cannot publish into report B.
  const late = reduceCtaCompletionProjection(onB, {
    type: 'publish', reportId: REPORT_A, seq: 5, sections: sectionsOf([{ section_code: 'B7', completion_answer_states: { [Q.hazMass]: 'missing' } }]),
  });
  assert.equal(late, onB);
  // Back to A: nothing from the earlier visit until A refreshes again.
  const backOnA = reduceCtaCompletionProjection(late, { type: 'reset', reportId: REPORT_A });
  assert.equal(resolveCtaCompletionAnswerState(backOnA, REPORT_A, 'B7', Q.hazMass), null);
  const refreshed = run([
    { type: 'admit', reportId: REPORT_A, seq: 6 },
    { type: 'publish', reportId: REPORT_A, seq: 6, sections: sectionsOf([{ section_code: 'B7', completion_answer_states: { [Q.hazMass]: 'missing' } }]) },
  ], backOnA);
  assert.equal(resolveCtaCompletionAnswerState(refreshed, REPORT_A, 'B7', Q.hazMass), 'missing');
  // Reset for the report in hand keeps its state (initial effect after admission).
  assert.equal(reduceCtaCompletionProjection(refreshed, { type: 'reset', reportId: REPORT_A }), refreshed);
});

// ---------------------------------------------------------------- CTA.3a: previous-view responses

const b7Sections = (states: Record<string, unknown>) => sectionsOf([{ section_code: 'B7', completion_answer_states: states }]);
const STALE = b7Sections({ [Q.hazMass]: 'missing' });
const FRESH = b7Sections({ [Q.hazMass]: 'answered' });

test('CTA.3a: Copilot reproduction A -> B -> A -- the original A response is rejected', () => {
  const state = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'reset', reportId: REPORT_B },
    { type: 'reset', reportId: REPORT_A },
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: STALE },
  ]);
  assert.equal(state.sections, null);
  assert.equal(resolveCtaCompletionAnswerState(state, REPORT_A, 'B7', Q.hazMass), null);
});

test('CTA.3a: an old success arriving before the new A request is admitted is rejected', () => {
  const backOnA = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'reset', reportId: REPORT_B },
    { type: 'admit', reportId: REPORT_B, seq: 2 },
    { type: 'publish', reportId: REPORT_B, seq: 2, sections: FRESH },
    { type: 'reset', reportId: REPORT_A },
  ]);
  const late = reduceCtaCompletionProjection(backOnA, { type: 'publish', reportId: REPORT_A, seq: 1, sections: STALE });
  assert.equal(late, backOnA);
  assert.equal(resolveCtaCompletionAnswerState(late, REPORT_A, 'B7', Q.hazMass), null);
});

test('CTA.3a: an old success or failure arriving while a new A request is pending is rejected', () => {
  const pendingNewA = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'reset', reportId: REPORT_B },
    { type: 'reset', reportId: REPORT_A },
    { type: 'admit', reportId: REPORT_A, seq: 3 },
  ]);
  assert.equal(pendingNewA.pendingSeq, 3);
  for (const event of [
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: STALE },
    { type: 'fail', reportId: REPORT_A, seq: 1 },
  ] as CtaCompletionProjectionEvent[]) {
    const after = reduceCtaCompletionProjection(pendingNewA, event);
    assert.equal(after, pendingNewA, event.type);
    assert.equal(after.failed, false);
  }
  const fresh = reduceCtaCompletionProjection(pendingNewA, { type: 'publish', reportId: REPORT_A, seq: 3, sections: FRESH });
  assert.equal(resolveCtaCompletionAnswerState(fresh, REPORT_A, 'B7', Q.hazMass), 'answered');
});

test('CTA.3a: a response without a matching admission is rejected (fresh view, settled view, unknown sequence)', () => {
  const fresh = initialCtaCompletionProjection(REPORT_A);
  assert.equal(reduceCtaCompletionProjection(fresh, { type: 'publish', reportId: REPORT_A, seq: 7, sections: FRESH }), fresh);
  assert.equal(reduceCtaCompletionProjection(fresh, { type: 'fail', reportId: REPORT_A, seq: 7 }), fresh);
  const settled = published(REPORT_A, { [Q.hazMass]: 'answered' }, 4);
  assert.equal(reduceCtaCompletionProjection(settled, { type: 'publish', reportId: REPORT_A, seq: 9, sections: STALE }), settled);
  assert.equal(reduceCtaCompletionProjection(settled, { type: 'fail', reportId: REPORT_A, seq: 9 }), settled);
  const pending = run([{ type: 'admit', reportId: REPORT_A, seq: 5 }]);
  assert.equal(reduceCtaCompletionProjection(pending, { type: 'publish', reportId: REPORT_A, seq: 6, sections: STALE }), pending);
  assert.equal(reduceCtaCompletionProjection(pending, { type: 'publish', reportId: REPORT_B, seq: 5, sections: STALE }), pending);
});

test('CTA.3a: a request started for a non-active report is not admitted, so it cannot publish after that report becomes active', () => {
  // refreshCta dispatches 'admit' only when the target is the viewed report:
  // request 2 for B starts while A is viewed (no admission), then B becomes active.
  const onB = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: FRESH },
    { type: 'reset', reportId: REPORT_B },
  ]);
  const late = reduceCtaCompletionProjection(onB, { type: 'publish', reportId: REPORT_B, seq: 2, sections: STALE });
  assert.equal(late, onB);
  assert.equal(resolveCtaCompletionAnswerState(late, REPORT_B, 'B7', Q.hazMass), null);
  // The B view's own load refresh is admitted and publishes.
  const own = run([
    { type: 'admit', reportId: REPORT_B, seq: 3 },
    { type: 'publish', reportId: REPORT_B, seq: 3, sections: FRESH },
  ], late);
  assert.equal(resolveCtaCompletionAnswerState(own, REPORT_B, 'B7', Q.hazMass), 'answered');
});

test('CTA.3a: admission in the new view may precede its reset effect (same commit); fresh publication after returning to a report', () => {
  // Admission for the newly viewed report before the reset effect runs.
  const admittedFirst = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: STALE },
    { type: 'admit', reportId: REPORT_B, seq: 2 },
    { type: 'reset', reportId: REPORT_B },
  ]);
  assert.equal(admittedFirst.reportId, REPORT_B);
  assert.equal(admittedFirst.pendingSeq, 2);
  const backToA = run([
    { type: 'publish', reportId: REPORT_B, seq: 2, sections: FRESH },
    { type: 'reset', reportId: REPORT_A },
    { type: 'admit', reportId: REPORT_A, seq: 4 },
    { type: 'publish', reportId: REPORT_A, seq: 4, sections: FRESH },
  ], admittedFirst);
  assert.equal(resolveCtaCompletionAnswerState(backToA, REPORT_A, 'B7', Q.hazMass), 'answered');
});

test('CTA.3a: ordinary supersession and failed-refresh recovery are preserved', () => {
  const superseded = run([
    { type: 'admit', reportId: REPORT_A, seq: 1 },
    { type: 'admit', reportId: REPORT_A, seq: 2 },
    { type: 'publish', reportId: REPORT_A, seq: 1, sections: STALE },
    { type: 'fail', reportId: REPORT_A, seq: 1 },
  ]);
  assert.equal(superseded.pendingSeq, 2);
  assert.equal(superseded.failed, false);
  const newest = reduceCtaCompletionProjection(superseded, { type: 'publish', reportId: REPORT_A, seq: 2, sections: FRESH });
  assert.equal(resolveCtaCompletionAnswerState(newest, REPORT_A, 'B7', Q.hazMass), 'answered');
  const failed = run([{ type: 'admit', reportId: REPORT_A, seq: 3 }, { type: 'fail', reportId: REPORT_A, seq: 3 }], newest);
  assert.equal(failed.failed, true);
  assert.equal(resolveCtaCompletionAnswerState(failed, REPORT_A, 'B7', Q.hazMass), null);
  // A late repeat of the settled request cannot clear or overwrite anything.
  assert.equal(reduceCtaCompletionProjection(failed, { type: 'publish', reportId: REPORT_A, seq: 3, sections: STALE }), failed);
  const recovered = run([{ type: 'admit', reportId: REPORT_A, seq: 4 }, { type: 'publish', reportId: REPORT_A, seq: 4, sections: STALE }], failed);
  assert.equal(recovered.failed, false);
  assert.equal(resolveCtaCompletionAnswerState(recovered, REPORT_A, 'B7', Q.hazMass), 'missing');
});

// ---------------------------------------------------------------- icon gate

test('icon gate: numeric zero is shown as Answered only because the RPC says answered', () => {
  const presentation = derivedTotalPresentationFromDisplay({ displayedText: '0.000', na: false, omitted: false });
  assert.equal(presentation, 'number');
  assert.equal(derivedTotalStatusIcon('answered', presentation), 'answered');
  // The value never upgrades or downgrades the RPC state on its own.
  assert.equal(derivedTotalStatusIcon('missing', presentation), null);
  assert.equal(derivedTotalStatusIcon(null, presentation), null);
});

test('icon gate: conflicts between the CTA state and the safe presentation suppress the icon', () => {
  const empty = derivedTotalPresentationFromDisplay({ displayedText: '—', na: false, omitted: false });
  assert.equal(empty, 'empty');
  assert.equal(derivedTotalStatusIcon('missing', empty), 'missing');
  assert.equal(derivedTotalStatusIcon('answered', empty), null);
  assert.equal(derivedTotalStatusIcon('omitted', empty), null);
  const na = derivedTotalPresentationFromDisplay({ displayedText: '—', na: true, omitted: false });
  assert.equal(derivedTotalStatusIcon('na', na), 'na');
  assert.equal(derivedTotalStatusIcon('missing', na), null);
  // A displayed number with a published Omitted / N/A / Missing: no icon.
  for (const state of ['omitted', 'na', 'missing'] as const) {
    assert.equal(derivedTotalStatusIcon(state, 'number'), null);
  }
  // A concealed Omitted total never carries an icon (no Omitted reveal).
  const hidden = derivedTotalPresentationFromDisplay({ displayedText: '—', na: false, omitted: true });
  for (const state of ['answered', 'missing', 'na', 'omitted'] as const) {
    assert.equal(derivedTotalStatusIcon(state, hidden), null);
  }
});

test('Materials confidentiality: pending, Omitted, unloaded or N/A presentations follow the existing decision', () => {
  const base = { derivedOmitted: false, derivedNa: false, branchHasOmittedRow: false, pending: false, ready: true };
  const decide = (input: Partial<typeof base>, text: string) => (
    derivedTotalPresentationFromSafeState(b7MaterialTotalPresentation({ ...base, ...input }), text)
  );
  // Pending Omit / unomit or rows not loaded: concealed -> no icon whatever the CTA says.
  for (const input of [{ pending: true }, { ready: false }, { branchHasOmittedRow: true }, { derivedOmitted: true }]) {
    const presentation = decide(input, '—');
    assert.equal(presentation, 'hidden', JSON.stringify(input));
    for (const state of ['answered', 'missing', 'na', 'omitted'] as const) assert.equal(derivedTotalStatusIcon(state, presentation), null);
  }
  assert.equal(derivedTotalStatusIcon('answered', decide({}, '12.5')), 'answered');
  assert.equal(derivedTotalStatusIcon('missing', decide({}, '—')), 'missing');
  assert.equal(derivedTotalStatusIcon('na', decide({ derivedNa: true }, '—')), 'na');
});

test('table N/A and branch Omitted: the existing messages replace the values, so no icon is resolved', () => {
  // The client never asks for an icon while a message is shown (table N/A /
  // branch Omitted); the gate also refuses a hidden presentation outright.
  const tableNa = published(REPORT_A, Object.fromEntries(Object.values(Q).slice(0, 6).map((id) => [id, 'na'])));
  assert.equal(resolveCtaCompletionAnswerState(tableNa, REPORT_A, 'B7', Q.totalMass), 'na');
  assert.equal(derivedTotalStatusIcon('na', 'hidden'), null);
  const omittedBranch = published(REPORT_A, { [Q.totalVol]: 'omitted' });
  assert.equal(derivedTotalStatusIcon(resolveCtaCompletionAnswerState(omittedBranch, REPORT_A, 'B7', Q.totalVol), 'hidden'), null);
});

// ---------------------------------------------------------------- operation tracking

test('operation tracking: counts per report and chain; rejected and no-op operations release', async () => {
  let counts: OperationCounts = {};
  const track = <T,>(reportId: string, chain: string, settled: Promise<T>) => {
    const key = operationCountKey(reportId, chain);
    counts = operationCountsAfter(counts, key, 1);
    const release = () => { counts = operationCountsAfter(counts, key, -1); };
    settled.then(release, release);
    return settled;
  };
  const wasteA = operationCountKey(REPORT_A, 'b7:waste-generated');
  const materialsA = operationCountKey(REPORT_A, 'b7:relevant-materials');
  const wasteB = operationCountKey(REPORT_B, 'b7:waste-generated');
  let finish!: () => void;
  const running = track(REPORT_A, 'b7:waste-generated', new Promise<void>((resolve) => { finish = resolve; }));
  const rejected = track(REPORT_A, 'b7:waste-generated', Promise.reject(new Error('closed'))).catch(() => undefined);
  const noop = track(REPORT_A, 'b7:relevant-materials', Promise.resolve({ status: 'skipped' }));
  const otherReport = track(REPORT_B, 'b7:waste-generated', Promise.resolve());
  assert.equal(counts[wasteA], 2);
  assert.equal(counts[materialsA], 1);
  assert.equal(counts[wasteB], 1);
  await Promise.all([rejected, noop, otherReport]);
  await Promise.resolve();
  assert.equal(counts[wasteA], 1);
  assert.equal(counts[materialsA], undefined);
  assert.equal(counts[wasteB], undefined);
  finish();
  await running;
  await Promise.resolve();
  assert.deepEqual(counts, {});
  // Never negative; an unchanged count keeps the same object.
  assert.equal(operationCountsAfter(counts, wasteA, -1), counts);
});

// ---------------------------------------------------------------- client wiring (static)

const CLIENT = fs.readFileSync(new URL('../../app/[locale]/reports/[id]/sections/[sectionCode]/VsmeSectionClient.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const between = (start: string, end: string) => {
  const i = CLIENT.indexOf(start);
  const j = CLIENT.indexOf(end, i);
  assert.ok(i >= 0 && j > i, `${start} .. ${end}`);
  return CLIENT.slice(i, j);
};

test('client: one CTA RPC call site; refreshCta admits, publishes and fails into the projection', () => {
  assert.equal(CLIENT.split("rpc('get_vsme_ctas_for_report_v2'").length - 1, 1);
  const refresh = between('const refreshCta = useCallback(', '}, [dispatchCtaCompletionProjection]);');
  assert.match(refresh, /if \(targetReportId === reportIdRef\.current\) \{\n\s+dispatchCtaCompletionProjection\(\{ type: 'admit', reportId: targetReportId, seq \}\);/);
  assert.equal(refresh.split("type: 'fail'").length - 1, 2);
  assert.equal(refresh.split("type: 'publish'").length - 1, 1);
  // Counters and the return-value semantics are unchanged.
  for (const field of ['total', 'completed', 'answered_count', 'na_count', 'omitted_count', 'missing_count', 'progress_ratio']) {
    assert.ok(refresh.includes(`${field}: Number(section?.${field} ?? 0),`), field);
  }
  assert.ok(refresh.includes('if (newer) return settle(await newer.outcome);'));
  assert.ok(refresh.includes('if (targetReportId !== reportIdRef.current) return settle(true);'));
  // The publish follows setCta for the viewed report only.
  assert.ok(refresh.indexOf("type: 'publish'") > refresh.indexOf('if (targetReportId !== reportIdRef.current) return settle(true);'));
});

test('client: exactly eight B7 derived totals carry an icon slot, resolved from the published projection', () => {
  const slots = CLIENT.match(/\{renderB7TotalStatusSlot\((b7WasteTotalStatusIcon|b7MaterialTotalStatusIcon)\(([A-Z0-9_]+)\)\)\}/g) ?? [];
  assert.deepEqual(slots.map((slot) => slot.replace(/.*\(([A-Z0-9_]+)\)\)\}$/, '$1')).sort(), [
    'B7_MATERIAL_TOTAL_MASS_DATAPOINT_ID',
    'B7_MATERIAL_TOTAL_VOLUME_DATAPOINT_ID',
    'B7_TOTAL_HAZARDOUS_MASS_DATAPOINT_ID',
    'B7_TOTAL_HAZARDOUS_VOLUME_DATAPOINT_ID',
    'B7_TOTAL_MASS_DATAPOINT_ID',
    'B7_TOTAL_NONHAZARDOUS_MASS_DATAPOINT_ID',
    'B7_TOTAL_NONHAZARDOUS_VOLUME_DATAPOINT_ID',
    'B7_TOTAL_VOLUME_DATAPOINT_ID',
  ]);
  assert.equal(CLIENT.split('renderB7TotalStatusSlot(').length - 1, 8);
  const resolvers = between('const b7WasteIconsAvailable', 'const applyConfirmedB7TableNa')
    + between('const b7MaterialIconsAvailable', 'const applyConfirmedB7MaterialTableNa');
  assert.doesNotMatch(resolvers, /getQuestionStatus/);
  assert.equal(resolvers.split("resolveCtaCompletionAnswerState(ctaCompletionProjection, reportId, 'B7', questionId)").length - 1, 2);
  assert.ok(resolvers.includes('b7DerivedTotalQuestionIdByDatapoint.get(datapointId)'));
  assert.ok(resolvers.includes('b7MaterialDerivedQuestionIdByDatapoint.get(datapointId)'));
  assert.ok(resolvers.includes('b7MaterialTotalPresentationFor(datapointId)'));
  for (const guard of ['b7WasteSyncErrorFor !== reportId', 'b7MaterialSyncErrorFor !== reportId', '!b7TableNaActive', '!b7MaterialsTableNaActive']) {
    assert.ok(resolvers.includes(guard), guard);
  }
  // 16px, informational, xl only, fixed slot.
  assert.ok(CLIENT.includes('<span className="hidden xl:mr-2 xl:flex xl:h-5 xl:w-4 xl:shrink-0 xl:items-center xl:self-start">'));
  assert.ok(CLIENT.includes('<QuestionStatusIcon status={status} size={16} />'));
});

test('client: every B7 queued operation and direct numeric commit is tracked; the coordinator call sequence is unchanged', () => {
  assert.equal(CLIENT.split('trackB7IconOperation(targetReportId, B7_WASTE_CHAIN_ID, numericCommitCoordinator.enqueue(targetReportId, B7_WASTE_CHAIN_ID,').length - 1, 1);
  assert.equal(CLIENT.split('trackB7IconOperation(targetReportId, B7_MATERIALS_CHAIN_ID, numericCommitCoordinator.enqueue(targetReportId, B7_MATERIALS_CHAIN_ID,').length - 1, 1);
  assert.equal(CLIENT.split('void trackB7IconOperation(targetReportId, B7_WASTE_CHAIN_ID, done);').length - 1, 1);
  assert.equal(CLIENT.split('void trackB7IconOperation(targetReportId, B7_MATERIALS_CHAIN_ID, done);').length - 1, 1);
  const b7Block = between('const renderB7CustomBlock = ', '// ...existing code...\n  const handleB4OmitClick');
  // Exactly the four tracked coordinator entry points exist in the B7 block.
  assert.equal(b7Block.split('numericCommitCoordinator.enqueue(').length - 1, 2);
  assert.equal(b7Block.split('numericCommitCoordinator.commit(').length - 1, 2);
});
