/**
 * Tests for lib/parseNumericInput.ts.
 *
 * Run with Node's built-in test runner (Node >= 22.18 / 23.6 strips
 * TypeScript types natively; no extra dependencies):
 *
 *   node --test lib/parseNumericInput.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Node's native TypeScript runner needs the explicit .ts
// extension, which this tsconfig does not enable; type checking of the
// imported module is unaffected.
import { parseNumericInput } from './parseNumericInput.ts';
import type { NumericInputInvalidReason, NumericInputOptions, NumericInputResult, NumericInputValid } from './parseNumericInput';

const MINUS = '−';
const NBSP = ' ';
const NNBSP = ' ';
const THIN = ' ';

const canonicalOf = (raw: string, options?: NumericInputOptions): string => {
  const result: NumericInputResult = parseNumericInput(raw, options);
  assert.equal(result.kind, 'valid', `expected ${JSON.stringify(raw)} to be valid, got ${JSON.stringify(result)}`);
  return (result as NumericInputValid).canonical;
};

const reasonOf = (raw: string, options?: NumericInputOptions): NumericInputInvalidReason => {
  const result: NumericInputResult = parseNumericInput(raw, options);
  assert.equal(result.kind, 'invalid', `expected ${JSON.stringify(raw)} to be invalid, got ${JSON.stringify(result)}`);
  return (result as { kind: 'invalid'; reason: NumericInputInvalidReason }).reason;
};

const validOf = (raw: string, options?: NumericInputOptions): NumericInputValid => {
  const result: NumericInputResult = parseNumericInput(raw, options);
  assert.equal(result.kind, 'valid', `expected ${JSON.stringify(raw)} to be valid`);
  return result as NumericInputValid;
};

test('approved contract examples', () => {
  const cases: Array<[string, string]> = [
    ['1000', '1000'],
    ['1 000', '1000'],
    ['3,5', '3.5'],
    ['3.5', '3.5'],
    ['1 234,56', '1234.56'],
    ['1 234.56', '1234.56'],
    ['0,001', '0.001'],
    ['12,345678', '12.345678'],
    ['1,234', '1.234'],
    ['1.234', '1.234'],
  ];
  for (const [raw, expected] of cases) assert.equal(canonicalOf(raw), expected, raw);
});

test('decimal comma and dot are equivalent', () => {
  for (const [comma, dot] of [['0,5', '0.5'], ['12,3456', '12.3456'], ['1 000 000,25', '1 000 000.25']]) {
    assert.equal(canonicalOf(comma), canonicalOf(dot));
  }
});

test('valid grouping, including all approved Unicode grouping spaces', () => {
  assert.equal(canonicalOf('1 234'), '1234');
  assert.equal(canonicalOf('12 345'), '12345');
  assert.equal(canonicalOf('123 456'), '123456');
  assert.equal(canonicalOf('1 234 567'), '1234567');
  assert.equal(canonicalOf('1 234 567,891'), '1234567.891');
  assert.equal(canonicalOf(`1${NBSP}234`), '1234');
  assert.equal(canonicalOf(`1${NNBSP}234`), '1234');
  assert.equal(canonicalOf(`1${THIN}234`), '1234');
  assert.equal(canonicalOf(`1${NBSP}234${NNBSP}567${THIN}890,5`), '1234567890.5');
  assert.equal(canonicalOf('-1 234,5', { allowNegative: true }), '-1234.5');
});

test('surrounding whitespace is trimmed', () => {
  assert.equal(canonicalOf('  3,5  '), '3.5');
  assert.equal(canonicalOf(`${NBSP}42${NNBSP}`), '42');
  assert.equal(canonicalOf('\t7\n'), '7');
});

test('invalid grouping is rejected', () => {
  for (const raw of [
    '12 34', '1 2 3', '1234 567', '1 23', '1 2345', '1  234', '1 234 5',
    ' 1 23,4', '0 123', '1 ,5', '1 234 ,5', '3, 5', '1,234 567', '- 5',
  ]) {
    assert.equal(reasonOf(raw, { allowNegative: true }), 'invalid_grouping', raw);
  }
});

test('other whitespace characters are not grouping separators', () => {
  // Tab, figure space U+2007 and ideographic space U+3000 inside the number.
  for (const raw of ['1\t234', '1 234', '1　234']) {
    assert.equal(reasonOf(raw), 'invalid_character', JSON.stringify(raw));
  }
});

test('mixed and repeated decimal separators are rejected', () => {
  assert.equal(reasonOf('1,234.56'), 'mixed_decimal_separators');
  assert.equal(reasonOf('1.234,56'), 'mixed_decimal_separators');
  assert.equal(reasonOf('1 234,5.6'), 'mixed_decimal_separators');
  assert.equal(reasonOf('1.2.3'), 'multiple_decimal_separators');
  assert.equal(reasonOf('1,2,3'), 'multiple_decimal_separators');
  assert.equal(reasonOf('1,,2'), 'multiple_decimal_separators');
  assert.equal(reasonOf('..5'), 'multiple_decimal_separators');
});

test('zero, negative zero and fractional precision', () => {
  assert.deepEqual(parseNumericInput('0'), { kind: 'valid', canonical: '0', isNegative: false, isZero: true });
  assert.equal(canonicalOf('000'), '0');
  assert.equal(canonicalOf('0,0'), '0.0');
  assert.equal(canonicalOf('0,000'), '0.000');
  // Negative zero is zero: accepted even when negatives are not allowed.
  assert.deepEqual(parseNumericInput('-0'), { kind: 'valid', canonical: '0', isNegative: false, isZero: true });
  assert.equal(canonicalOf('-0,00'), '0.00');
  assert.equal(validOf('-0,00').isNegative, false);
  // Fractional digits are kept exactly as typed (no rounding, no trimming).
  assert.equal(canonicalOf('12.3456'), '12.3456');
  assert.equal(canonicalOf('3,50'), '3.50');
  assert.equal(canonicalOf('0,000000001'), '0.000000001');
  assert.equal(canonicalOf('1,999999999999999999'), '1.999999999999999999');
  // Redundant leading zeros are dropped; the value is unchanged.
  assert.equal(canonicalOf('007'), '7');
  assert.equal(canonicalOf('00,5'), '0.5');
  assert.equal(validOf('0,001').isZero, false);
});

test('leading fractional shorthand', () => {
  assert.equal(canonicalOf('.5'), '0.5');
  assert.equal(canonicalOf(',5'), '0.5');
  assert.equal(canonicalOf(',05'), '0.05');
  assert.equal(canonicalOf('-,5', { allowNegative: true }), '-0.5');
  assert.equal(canonicalOf('-.5', { allowNegative: true }), '-0.5');
  assert.equal(reasonOf('-,5'), 'negative_not_allowed');
});

test('integer validation', () => {
  assert.equal(canonicalOf('42', { integer: true }), '42');
  assert.equal(canonicalOf('1 234', { integer: true }), '1234');
  assert.equal(canonicalOf('3,0', { integer: true }), '3');
  assert.equal(canonicalOf('3.000', { integer: true }), '3');
  assert.equal(canonicalOf(',0', { integer: true }), '0');
  assert.equal(canonicalOf('-0,0', { integer: true }), '0');
  assert.equal(canonicalOf('-12,00', { integer: true, allowNegative: true }), '-12');
  assert.equal(reasonOf('3,5', { integer: true }), 'not_integer');
  assert.equal(reasonOf('3.01', { integer: true }), 'not_integer');
  assert.equal(reasonOf('0,001', { integer: true }), 'not_integer');
  assert.equal(reasonOf('1 234,5', { integer: true }), 'not_integer');
  // Without the integer option, fractional values are fine.
  assert.equal(canonicalOf('3,5'), '3.5');
});

test('negative-value policy is decided by the caller', () => {
  assert.equal(reasonOf('-5'), 'negative_not_allowed');
  assert.equal(reasonOf('-5', { allowNegative: false }), 'negative_not_allowed');
  assert.equal(reasonOf('-3,5', { integer: true }), 'negative_not_allowed');
  assert.deepEqual(parseNumericInput('-5', { allowNegative: true }), {
    kind: 'valid', canonical: '-5', isNegative: true, isZero: false,
  });
  assert.equal(canonicalOf('-1 234,56', { allowNegative: true }), '-1234.56');
  // Only a single leading sign is accepted; "+" is not a sign.
  assert.equal(reasonOf('--5', { allowNegative: true }), 'invalid_character');
  assert.equal(reasonOf('5-', { allowNegative: true }), 'invalid_character');
  assert.equal(reasonOf('+5'), 'invalid_character');
  assert.equal(reasonOf('+5', { allowNegative: true }), 'invalid_character');
});

test('Unicode minus sign (U+2212) is equivalent to the ASCII minus', () => {
  assert.deepEqual(parseNumericInput(`${MINUS}5`, { allowNegative: true }), {
    kind: 'valid', canonical: '-5', isNegative: true, isZero: false,
  });
  assert.equal(canonicalOf(`${MINUS}3,5`, { allowNegative: true }), '-3.5');
  assert.equal(canonicalOf(`${MINUS}1 234,56`, { allowNegative: true }), '-1234.56');
  assert.equal(canonicalOf(`${MINUS},5`, { allowNegative: true }), '-0.5');
  assert.equal(canonicalOf(`${MINUS}12,0`, { allowNegative: true, integer: true }), '-12');
  assert.equal(canonicalOf(` ${MINUS}7 `, { allowNegative: true }), '-7');

  // Negative zero is zero under either policy.
  assert.deepEqual(parseNumericInput(`${MINUS}0`), { kind: 'valid', canonical: '0', isNegative: false, isZero: true });
  assert.deepEqual(parseNumericInput(`${MINUS}0,00`, { allowNegative: true }), {
    kind: 'valid', canonical: '0.00', isNegative: false, isZero: true,
  });

  // The existing negative-value policy applies unchanged.
  assert.equal(reasonOf(`${MINUS}5`), 'negative_not_allowed');
  assert.equal(reasonOf(`${MINUS}3,5`, { allowNegative: false }), 'negative_not_allowed');
  assert.equal(reasonOf(`${MINUS}3,5`, { allowNegative: true, integer: true }), 'not_integer');

  // Repeated or misplaced signs are rejected.
  for (const raw of [`${MINUS}${MINUS}5`, `${MINUS}-5`, `-${MINUS}5`, `5${MINUS}`, `1${MINUS}2`, `${MINUS} 5`]) {
    const reason = reasonOf(raw, { allowNegative: true });
    assert.ok(reason === 'invalid_character' || reason === 'invalid_grouping', `${JSON.stringify(raw)} -> ${reason}`);
  }
  assert.equal(reasonOf(`${MINUS}${MINUS}5`, { allowNegative: true }), 'invalid_character');
  assert.equal(reasonOf(`5${MINUS}`, { allowNegative: true }), 'invalid_character');
  assert.equal(reasonOf(`${MINUS} 5`, { allowNegative: true }), 'invalid_grouping');

  // A lone sign is incomplete at commit time.
  for (const raw of [MINUS, `${MINUS},`, `${MINUS}.`]) {
    assert.equal(reasonOf(raw, { allowNegative: true }), 'incomplete', JSON.stringify(raw));
  }
});

test('empty and whitespace-only input is empty -- not zero, not invalid', () => {
  for (const raw of ['', ' ', '   ', NBSP, `${NNBSP}${THIN}`, '\t\n']) {
    assert.deepEqual(parseNumericInput(raw), { kind: 'empty' }, JSON.stringify(raw));
  }
  assert.deepEqual(parseNumericInput(null), { kind: 'empty' });
  assert.deepEqual(parseNumericInput(undefined), { kind: 'empty' });
  assert.notDeepEqual(parseNumericInput(''), parseNumericInput('0'));
});

test('invalid characters, notations and special values are rejected', () => {
  assert.equal(reasonOf('12abc'), 'invalid_character');
  assert.equal(reasonOf('abc'), 'invalid_character');
  assert.equal(reasonOf('12 kg'), 'invalid_character');
  assert.equal(reasonOf('€12'), 'invalid_character');
  assert.equal(reasonOf('12%'), 'invalid_character');
  assert.equal(reasonOf("1'234"), 'invalid_character');
  assert.equal(reasonOf('1_000'), 'invalid_character');
  assert.equal(reasonOf('Infinity'), 'invalid_character');
  assert.equal(reasonOf('-Infinity', { allowNegative: true }), 'invalid_character');
  assert.equal(reasonOf('NaN'), 'invalid_character');
  assert.equal(reasonOf('1e3'), 'scientific_notation');
  assert.equal(reasonOf('1E3'), 'scientific_notation');
  assert.equal(reasonOf('2,5e-3'), 'scientific_notation');
  assert.equal(reasonOf('1e+21'), 'scientific_notation');
  assert.equal(reasonOf('0x10'), 'hexadecimal');
  assert.equal(reasonOf('0XFF'), 'hexadecimal');
  assert.equal(reasonOf('-0x10', { allowNegative: true }), 'hexadecimal');
});

test('incomplete tokens at commit time are rejected', () => {
  for (const raw of ['-', ',', '.', '3,', '3.', '1 234,', '-,', '-.']) {
    assert.equal(reasonOf(raw, { allowNegative: true }), 'incomplete', raw);
  }
});

test('audit scenario matrix', () => {
  const valid: Array<[string, string]> = [
    ['1000', '1000'], ['3.5', '3.5'], ['3,5', '3.5'], ['0', '0'], ['0.001', '0.001'],
    ['0,001', '0.001'], ['12.3456', '12.3456'], ['1 234', '1234'], ['1 234,56', '1234.56'],
    [`1${NBSP}234`, '1234'], [`1${NNBSP}234`, '1234'], ['1,234', '1.234'], ['1.234', '1.234'],
  ];
  for (const [raw, expected] of valid) assert.equal(canonicalOf(raw), expected, JSON.stringify(raw));
  assert.equal(canonicalOf('-5', { allowNegative: true }), '-5');
  assert.equal(reasonOf('-5'), 'negative_not_allowed');
  assert.equal(reasonOf('1,234.56'), 'mixed_decimal_separators');
  assert.equal(reasonOf('1.234,56'), 'mixed_decimal_separators');
  assert.deepEqual(parseNumericInput(''), { kind: 'empty' });
  assert.deepEqual(parseNumericInput('   '), { kind: 'empty' });
  assert.equal(reasonOf('12abc'), 'invalid_character');
  assert.equal(reasonOf('1.2.3'), 'multiple_decimal_separators');
  assert.equal(reasonOf('3,5', { integer: true }), 'not_integer');
});

test('normalization preserves digits beyond safe JavaScript precision', () => {
  // These lose digits if converted through a JavaScript number.
  assert.equal(canonicalOf('9 007 199 254 740 993'), '9007199254740993');
  assert.notEqual(String(Number('9007199254740993')), '9007199254740993');
  assert.equal(canonicalOf('12345678901234567890,123456789'), '12345678901234567890.123456789');
  assert.equal(canonicalOf('0,1000000000000000055511151231257827'), '0.1000000000000000055511151231257827');
  assert.equal(canonicalOf('99999999999999999999999999999999999999999'), '99999999999999999999999999999999999999999');
});
