/**
 * Tests for lib/numericEnterKey.ts (P4B, shared Enter-key confirmation).
 *
 *   node --test lib/numericEnterKey.test.ts
 *
 * Drives the production keyboard handler with a DOM-like input double (a real
 * blur fires onBlur once, and only while focused) and the production commit
 * resolvers / NumericCommitCoordinator, wired the way VsmeSectionClient wires
 * FormattedNumberInput: onBlur is the only commit admission, `enterConfirm`
 * resolves the raw text with the field's own resolver.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import type { NumericKeyEventLike } from './numericEnterKey';
import type { NumericSaveOutcome } from './numericAnswerCommit';

// Sibling imports without an extension (Next.js style) need a resolve hook.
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
const enter: typeof import('./numericEnterKey') = await import('./numericEnterKey.ts');
// @ts-expect-error -- see above.
const commitMod: typeof import('./numericAnswerCommit') = await import('./numericAnswerCommit.ts');
// @ts-expect-error -- see above.
const b5: typeof import('./vsme/b5RowPersistence') = await import('./vsme/b5RowPersistence.ts');
const { createNumericKeyDownHandler, handleNumericEnterKey, numericEnterDecision } = enter;
const { NumericCommitCoordinator, NUMERIC_INPUT_INVALID_MESSAGE, NUMERIC_INPUT_PRECISION_MESSAGE, resolveNumericAnswerCommit } = commitMod;
const { resolveB5AreaCommit } = b5;

/** DOM-like input: focus state, value, and a blur that fires onBlur once while focused. */
const makeInput = (value: string, options: { disabled?: boolean; readOnly?: boolean } = {}) => {
  const blurs: string[] = [];
  const input = {
    value,
    disabled: options.disabled ?? false,
    readOnly: options.readOnly ?? false,
    focused: true,
    blur() {
      if (!input.focused) return; // the DOM fires no blur for an unfocused element
      input.focused = false;
      blurs.push(input.value);
    },
  };
  return { input, blurs };
};

type KeyInit = Partial<Omit<NumericKeyEventLike, 'currentTarget' | 'preventDefault' | 'isDefaultPrevented' | 'nativeEvent'>> & { isComposing?: boolean };
const keyEvent = (target: NumericKeyEventLike['currentTarget'], init: KeyInit = {}) => {
  let prevented = false;
  const event: NumericKeyEventLike = {
    key: 'Enter',
    repeat: false,
    keyCode: 13,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...init,
    nativeEvent: { isComposing: init.isComposing ?? false },
    currentTarget: target,
    preventDefault: () => { prevented = true; },
    isDefaultPrevented: () => prevented,
  };
  return { event, prevented: () => prevented };
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const settled = async () => {
  for (let i = 0; i < 10; i += 1) await flush();
};

/**
 * A migrated standard numeric field, wired like commitNumericDraft /
 * confirmNumericDraftOnEnter: onBlur commits through the coordinator; Enter
 * resolves with resolveNumericAnswerCommit and the same accepted text.
 */
const makeStandardField = (rawText: string, acceptedText = '') => {
  const coordinator = new NumericCommitCoordinator();
  const writes: string[] = [];
  const feedback: string[] = [];
  const commit = (text: string) => {
    const { resolution, done } = coordinator.commit({
      reportId: 'r1',
      questionId: 'q1',
      rawText: text,
      acceptedText,
      directAdmission: false,
      isReportActive: () => true,
      write: async (canonical): Promise<NumericSaveOutcome> => { writes.push(canonical); return { status: 'saved' }; },
    });
    if (!done && resolution.kind === 'invalid') feedback.push(resolution.message);
  };
  const { input, blurs } = makeInput(rawText);
  const onBlur = () => commit(input.value);
  const confirm = (raw: string) => numericEnterDecision(resolveNumericAnswerCommit(raw, acceptedText), () => commit(raw));
  const pressEnter = (init: KeyInit = {}) => {
    const blurCountBefore = blurs.length;
    const { event, prevented } = keyEvent(input, init);
    const result = handleNumericEnterKey(event, confirm);
    // The real blur runs the field's onBlur exactly once.
    for (let i = blurCountBefore; i < blurs.length; i += 1) onBlur();
    return { result, prevented: prevented() };
  };
  const clickOutside = () => {
    const blurCountBefore = blurs.length;
    input.blur();
    for (let i = blurCountBefore; i < blurs.length; i += 1) onBlur();
  };
  return { input, blurs, writes, feedback, pressEnter, clickOutside };
};

// --- 1, 9, 10: exactly one commit -----------------------------------------------

test('1. valid Enter blurs once; onBlur commits exactly once', async () => {
  const field = makeStandardField('12 345,75');
  const { result, prevented } = field.pressEnter();
  assert.equal(result, 'commit');
  assert.equal(prevented, true, 'a handled Enter never submits a form');
  assert.equal(field.input.focused, false, 'the input is left (blurred formatting applies)');
  await settled();
  assert.deepEqual(field.writes, ['12345.75']);
  assert.deepEqual(field.feedback, []);
});

test('9. Enter followed by clicking outside causes no second write', async () => {
  const field = makeStandardField('5');
  field.pressEnter();
  field.clickOutside();
  await settled();
  assert.deepEqual(field.blurs, ['5'], 'no second blur event');
  assert.deepEqual(field.writes, ['5']);
});

test('10. holding Enter (key repeat) commits once', async () => {
  const field = makeStandardField('7');
  field.pressEnter();
  // Repeats would target whatever has focus now; even if one reached the
  // input, it is swallowed without a commit.
  field.input.focused = true;
  const repeat = field.pressEnter({ repeat: true });
  assert.equal(repeat.result, 'repeat');
  assert.equal(repeat.prevented, true);
  await settled();
  assert.deepEqual(field.writes, ['7']);
});

// --- 2, 3: invalid and corrected ---------------------------------------------

test('2. invalid Enter shows the existing feedback, keeps focus, writes nothing', async () => {
  for (const text of ['abc', '12 34', '1,2,3', '1.234,56', '1e3', '0x10', '3,']) {
    const field = makeStandardField(text);
    const { result, prevented } = field.pressEnter();
    assert.equal(result, 'invalid', text);
    assert.equal(prevented, true);
    assert.equal(field.input.focused, true, `${text}: focus stays`);
    assert.deepEqual(field.blurs, [], `${text}: no blur, none faked`);
    assert.deepEqual(field.feedback, [NUMERIC_INPUT_INVALID_MESSAGE], `${text}: the field's own message`);
    await settled();
    assert.deepEqual(field.writes, [], `${text}: no persistence`);
  }
});

test('3. correcting an invalid draft and pressing Enter commits it', async () => {
  const field = makeStandardField('12 34');
  assert.equal(field.pressEnter().result, 'invalid');
  field.input.value = '12 345';
  assert.equal(field.pressEnter().result, 'commit');
  await settled();
  assert.deepEqual(field.writes, ['12345']);
});

test('Tab / clicking outside with an invalid draft still leaves the field (no trap); blur shows the same feedback', async () => {
  const field = makeStandardField('abc');
  const tab = keyEvent(field.input, { key: 'Tab', keyCode: 9 });
  assert.equal(handleNumericEnterKey(tab.event, () => 'invalid'), 'ignored');
  assert.equal(tab.prevented(), false, 'Tab keeps its default navigation');
  field.clickOutside();
  assert.equal(field.input.focused, false);
  assert.deepEqual(field.feedback, [NUMERIC_INPUT_INVALID_MESSAGE], 'blur and Enter use the same validation');
  await settled();
  assert.deepEqual(field.writes, []);
});

// --- 4 - 8: values via the production resolvers --------------------------------

test('4. zero is a valid value and is committed', async () => {
  // The canonical keeps the typed fraction digits (parser contract): still zero.
  for (const [text, canonical] of [['0', '0'], ['0,0', '0.0'], ['-0', '0']]) {
    const field = makeStandardField(text);
    assert.equal(field.pressEnter().result, 'commit', text);
    await settled();
    assert.deepEqual(field.writes, [canonical], text);
  }
});

test('5. empty input leaves the field; onBlur applies the field\'s clearing semantics', async () => {
  const field = makeStandardField('', '42');
  assert.equal(field.pressEnter().result, 'commit');
  await settled();
  assert.deepEqual(field.writes, [''], 'the existing commit path clears with ""');
  assert.equal(numericEnterDecision(resolveB5AreaCommit('', '25'), () => assert.fail('no feedback')), 'commit');
});

test('6. comma, dot and grouped input are valid for every resolver', () => {
  const noFeedback = () => assert.fail('valid input must not show feedback');
  for (const text of ['123456,78', '123456.78', '123 456,78', '123 456.78', '123 456,78', '123 456']) {
    assert.equal(numericEnterDecision(resolveNumericAnswerCommit(text), noFeedback), 'commit', text);
    assert.equal(numericEnterDecision(resolveB5AreaCommit(text), noFeedback), 'commit', text);
  }
});

test('7. precision-exceeded input stays invalid, with the precision message', () => {
  const field = makeStandardField('9007199254740993');
  assert.equal(field.pressEnter().result, 'invalid');
  assert.deepEqual(field.feedback, [NUMERIC_INPUT_PRECISION_MESSAGE]);
  const b5Messages: string[] = [];
  const b5Commit = resolveB5AreaCommit('9007199254740993');
  assert.equal(numericEnterDecision(b5Commit, () => b5Messages.push((b5Commit as { message: string }).message)), 'invalid');
  assert.equal(b5Messages.length, 1);
});

test('8. an untouched hydrated exponent value stays valid (trusted accepted text)', async () => {
  const field = makeStandardField('1e-7', '1e-7');
  assert.equal(field.pressEnter().result, 'commit');
  await settled();
  assert.deepEqual(field.writes, ['1e-7']);
  assert.equal(numericEnterDecision(resolveB5AreaCommit('1e-7', '1e-7'), () => assert.fail('trusted')), 'commit');
  // The same text typed by the user is not trusted.
  assert.equal(numericEnterDecision(resolveNumericAnswerCommit('1e-7', ''), () => undefined), 'invalid');
});

// --- 11 - 14: keyboard safeguards and opt-in ------------------------------------

test('11. Enter during IME composition is left alone', () => {
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    const { input, blurs } = makeInput('5');
    const { event, prevented } = keyEvent(input, init);
    let confirmed = false;
    assert.equal(handleNumericEnterKey(event, () => { confirmed = true; return 'commit'; }), 'ignored');
    assert.equal(confirmed, false);
    assert.equal(prevented(), false);
    assert.deepEqual(blurs, []);
  }
});

test('12. disabled and read-only inputs are unaffected', () => {
  for (const options of [{ disabled: true }, { readOnly: true }]) {
    const { input, blurs } = makeInput('5', options);
    const { event, prevented } = keyEvent(input);
    assert.equal(handleNumericEnterKey(event, () => 'commit'), 'ignored');
    assert.equal(prevented(), false);
    assert.deepEqual(blurs, []);
  }
});

test('13. without enterConfirm the caller\'s own onKeyDown is used unchanged', () => {
  const original = () => undefined;
  assert.equal(createNumericKeyDownHandler(original, undefined), original);
  assert.equal(createNumericKeyDownHandler(undefined, undefined), undefined, 'no handler installed');
});

test('14. caller onKeyDown runs first and keeps its preventDefault; navigation keys pass through', () => {
  const calls: string[] = [];
  const { input, blurs } = makeInput('5');
  const preventing = createNumericKeyDownHandler<NumericKeyEventLike>((event) => { calls.push('caller'); event.preventDefault(); }, () => {
    calls.push('confirm');
    return 'commit';
  })!;
  preventing(keyEvent(input).event);
  assert.deepEqual(calls, ['caller'], 'a caller that prevented the default wins');
  assert.deepEqual(blurs, []);

  calls.length = 0;
  const passive = createNumericKeyDownHandler<NumericKeyEventLike>(() => { calls.push('caller'); }, () => {
    calls.push('confirm');
    return 'commit';
  })!;
  passive(keyEvent(input).event);
  assert.deepEqual(calls, ['caller', 'confirm'], 'caller first, then Enter confirmation');

  for (const init of [{ key: 'Tab', keyCode: 9 }, { key: 'Tab', keyCode: 9, shiftKey: true }, { key: 'Escape', keyCode: 27 }, { key: 'a', keyCode: 65 }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
    const fresh = makeInput('5');
    const { event, prevented } = keyEvent(fresh.input, init);
    assert.equal(handleNumericEnterKey(event, () => 'commit'), 'ignored', JSON.stringify(init));
    assert.equal(prevented(), false, `${JSON.stringify(init)}: default behaviour kept`);
    assert.deepEqual(fresh.blurs, [], 'no focus change');
  }
});
