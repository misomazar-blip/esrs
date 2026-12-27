/**
 * Tests for lib/formatNumericDisplay.ts.
 *
 * Run with Node's built-in test runner (native TypeScript type stripping,
 * no extra dependencies):
 *
 *   node --test lib/formatNumericDisplay.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';

// formatNumericDisplay.ts imports './parseNumericInput' without an extension,
// as the Next.js bundler expects. Node's ESM resolver needs the extension, so
// this test registers a local resolve hook that retries extensionless
// relative specifiers with ".ts". No project configuration is involved.
// (module.registerHooks exists at runtime in Node >= 22.15; the installed
// @types/node predates its typings, hence the narrow cast.)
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
const formatModule: typeof import('./formatNumericDisplay') = await import('./formatNumericDisplay.ts');
const { formatLosslessNumericInputDisplay, formatNumericDisplay, formatNumericInputDisplay } = formatModule;

const NBSP = ' ';
const NNBSP = ' ';

test('lossless: approved editable display examples', () => {
  const cases: Array<[string, string]> = [
    ['0,001', '0.001'],
    ['0.001', '0.001'],
    ['3,456', '3.456'],
    ['1234.56789', '1 234.56789'],
    ['1 234,5678', '1 234.5678'],
    ['4500', '4 500'],
    ['0', '0'],
    ['', ''],
  ];
  for (const [input, expected] of cases) assert.equal(formatLosslessNumericInputDisplay(input), expected, input);
});

test('decimal comma and decimal dot display identically with a dot', () => {
  assert.equal(formatLosslessNumericInputDisplay('3,5'), '3.5');
  assert.equal(formatLosslessNumericInputDisplay('3.5'), '3.5');
  assert.equal(formatLosslessNumericInputDisplay('1 234,56'), '1 234.56');
  assert.equal(formatLosslessNumericInputDisplay('1 234.56'), '1 234.56');
  assert.equal(formatLosslessNumericInputDisplay('1,234'), '1.234');
});

test('small non-zero values and long fractions are never rounded', () => {
  assert.equal(formatLosslessNumericInputDisplay('0,0001'), '0.0001');
  assert.equal(formatLosslessNumericInputDisplay('0.000000001'), '0.000000001');
  assert.equal(formatLosslessNumericInputDisplay(',5'), '0.5');
  assert.equal(formatLosslessNumericInputDisplay('12.3456'), '12.3456');
  assert.equal(formatLosslessNumericInputDisplay('12,345678901234'), '12.345678901234');
});

test('insignificant trailing fractional zeros are dropped from the display only', () => {
  const cases: Array<[string, string]> = [
    ['0.000', '0'],
    ['3.5000', '3.5'],
    ['1234.5600', '1 234.56'],
    ['0.00100', '0.001'],
    ['0.00001', '0.00001'],
    ['4500.00', '4 500'],
    ['3,50', '3.5'],
    ['1 000,000', '1 000'],
    ['0,0', '0'],
    ['-0,000', '0'],
    ['-12,3400', '-12.34'],
    ['1000', '1 000'],
    ['10.05', '10.05'],
    ['0,000000000100', '0.0000000001'],
  ];
  for (const [input, expected] of cases) assert.equal(formatLosslessNumericInputDisplay(input), expected, input);
  // Significant digits beyond JavaScript precision survive the trimming.
  assert.equal(formatLosslessNumericInputDisplay('12345678901234567890,1234567890000'), '12 345 678 901 234 567 890.123456789');
  // Integer trailing zeros are significant and stay.
  assert.equal(formatLosslessNumericInputDisplay('100,00'), '100');
});

test('thousands grouping with spaces', () => {
  assert.equal(formatLosslessNumericInputDisplay('1000'), '1 000');
  assert.equal(formatLosslessNumericInputDisplay('999'), '999');
  assert.equal(formatLosslessNumericInputDisplay('12345'), '12 345');
  assert.equal(formatLosslessNumericInputDisplay('123456'), '123 456');
  assert.equal(formatLosslessNumericInputDisplay('1234567'), '1 234 567');
  assert.equal(formatLosslessNumericInputDisplay('1 234 567'), '1 234 567');
  assert.equal(formatLosslessNumericInputDisplay(`1${NBSP}234${NNBSP}567,5`), '1 234 567.5');
});

test('large decimal strings keep every digit', () => {
  assert.equal(formatLosslessNumericInputDisplay('9007199254740993'), '9 007 199 254 740 993');
  assert.equal(formatLosslessNumericInputDisplay('12345678901234567890,123456789'), '12 345 678 901 234 567 890.123456789');
  assert.equal(formatLosslessNumericInputDisplay('0,1000000000000000055511151231257827'), '0.1000000000000000055511151231257827');
});

test('negative values', () => {
  assert.equal(formatLosslessNumericInputDisplay('-5'), '-5');
  assert.equal(formatLosslessNumericInputDisplay('-1234,5'), '-1 234.5');
  assert.equal(formatLosslessNumericInputDisplay('−0,001'), '-0.001');
  assert.equal(formatLosslessNumericInputDisplay('-0'), '0');
});

test('zero', () => {
  assert.equal(formatLosslessNumericInputDisplay('0'), '0');
  assert.equal(formatLosslessNumericInputDisplay('000'), '0');
  assert.equal(formatLosslessNumericInputDisplay(0), '0');
});

test('empty, whitespace-only, null and undefined display as empty', () => {
  assert.equal(formatLosslessNumericInputDisplay(''), '');
  assert.equal(formatLosslessNumericInputDisplay('   '), '');
  assert.equal(formatLosslessNumericInputDisplay(NBSP), '');
  assert.equal(formatLosslessNumericInputDisplay(null), '');
  assert.equal(formatLosslessNumericInputDisplay(undefined), '');
});

test('malformed input is returned unchanged, never shown as a valid number', () => {
  for (const input of [
    '12 34', '1 2 3', '1,2,3', '1.2.3', '1,234.56', '1.234,56', '3,', '-', ',',
    '1e3', '0x10', 'abc', '12abc', 'Infinity', 'NaN', '1\t234', ' 12abc ',
  ]) {
    assert.equal(formatLosslessNumericInputDisplay(input), input, JSON.stringify(input));
  }
});

test('persisted values in scientific notation stay visible unchanged', () => {
  assert.equal(formatLosslessNumericInputDisplay('1e-7'), '1e-7');
  assert.equal(formatLosslessNumericInputDisplay('1.5e-7'), '1.5e-7');
  assert.equal(formatLosslessNumericInputDisplay('1e+21'), '1e+21');
  assert.equal(formatLosslessNumericInputDisplay(1e-7), '1e-7');
  assert.equal(formatLosslessNumericInputDisplay(1e21), '1e+21');
});

test('plain JavaScript numbers display losslessly', () => {
  assert.equal(formatLosslessNumericInputDisplay(0.001), '0.001');
  assert.equal(formatLosslessNumericInputDisplay(1234.56789), '1 234.56789');
  assert.equal(formatLosslessNumericInputDisplay(-42), '-42');
});

test('formatNumericDisplay keeps its existing rounding and display behaviour', () => {
  assert.equal(formatNumericDisplay(0.001), '0');
  assert.equal(formatNumericDisplay('0.001'), '0');
  assert.equal(formatNumericDisplay(12.3456), '12.35');
  assert.equal(formatNumericDisplay('3,456'), '3.46');
  assert.equal(formatNumericDisplay(1234.56789), '1 234.57');
  assert.equal(formatNumericDisplay(4500), '4 500');
  assert.equal(formatNumericDisplay('1 234,56'), '1 234.56');
  assert.equal(formatNumericDisplay(-0), '0');
  assert.equal(formatNumericDisplay(0), '0');
  assert.equal(formatNumericDisplay(null), '—');
  assert.equal(formatNumericDisplay(undefined), '—');
  assert.equal(formatNumericDisplay('abc'), '—');
  assert.equal(formatNumericDisplay('abc', 'n/a'), 'n/a');
});

test('legacy formatNumericInputDisplay keeps its committed behaviour (non-migrated fields)', () => {
  assert.equal(formatNumericInputDisplay('0,001'), '0');
  assert.equal(formatNumericInputDisplay('3,456'), '3.46');
  assert.equal(formatNumericInputDisplay('3,5000'), '3.5');
  assert.equal(formatNumericInputDisplay('1234.56789'), '1 234.57');
  assert.equal(formatNumericInputDisplay('4500'), '4 500');
  assert.equal(formatNumericInputDisplay('12 34'), '1 234');
  assert.equal(formatNumericInputDisplay('1e3'), '1 000');
  assert.equal(formatNumericInputDisplay('1.234,56'), '1.234,56');
  assert.equal(formatNumericInputDisplay('  12abc  '), '12abc');
  assert.equal(formatNumericInputDisplay(''), '');
  assert.equal(formatNumericInputDisplay('   '), '');
  assert.equal(formatNumericInputDisplay(null), '');
  assert.equal(formatNumericInputDisplay(undefined), '');
});

test('legacy and lossless paths side by side', () => {
  assert.equal(formatNumericInputDisplay('0,001'), '0');
  assert.equal(formatLosslessNumericInputDisplay('0,001'), '0.001');
  assert.equal(formatNumericInputDisplay('3,456'), '3.46');
  assert.equal(formatLosslessNumericInputDisplay('3,456'), '3.456');
  assert.equal(formatLosslessNumericInputDisplay('3,5000'), '3.5');
  // Invalid input: the lossless path keeps the raw text instead of
  // presenting it as a different valid number.
  for (const input of ['12 34', '1e3', '3,', 'abc', '1.234,56']) {
    assert.equal(formatLosslessNumericInputDisplay(input), input, input);
  }
});
