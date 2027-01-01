/**
 * Tests for lib/exactDecimalArithmetic.ts (Phase 2A.1).
 *
 *   node --test lib/exactDecimalArithmetic.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';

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
const mod: typeof import('./exactDecimalArithmetic') = await import('./exactDecimalArithmetic.ts');
// @ts-expect-error -- see above.
const b3: typeof import('./vsme/b3EnergyBreakdown') = await import('./vsme/b3EnergyBreakdown.ts');
// @ts-expect-error -- see above.
const b7: typeof import('./vsme/b7WasteNumeric') = await import('./vsme/b7WasteNumeric.ts');
const { addExactDecimals, compareExactDecimals, toExactDecimalText } = mod;

test('addExactDecimals: existing behaviour preserved (same cases as the B3 suite)', () => {
  assert.equal(addExactDecimals(['0.1', '0.2']), '0.3');
  assert.equal(addExactDecimals(['0.001', '0.002']), '0.003');
  assert.equal(addExactDecimals(['0.0000001', '1e-7']), '0.0000002');
  assert.equal(addExactDecimals(['-1.5', '1.5']), '0');
  assert.equal(addExactDecimals(['12345.75', '12345.75', '12345.75']), '37037.25');
  assert.equal(addExactDecimals([]), '0');
  assert.equal(addExactDecimals(['1.50', '0']), '1.5', 'normalized result format');
  assert.equal(addExactDecimals(['1.5e+21', '1']), '1500000000000000000001');
});

test('B3 keeps exporting the same addExactDecimals (import compatibility, no duplicate)', () => {
  assert.equal(b3.addExactDecimals, addExactDecimals);
  assert.equal(b3.addExactDecimals(['0.1', '0.2']), '0.3');
  // B7 imports it through the B3 module; its aggregation still sums exactly.
  assert.equal(
    b7.b7AcceptedRowTotal({ diverted: { unit: 't', text: '0.1' }, disposal: { unit: 't', text: '0.2' }, issue: null } as never),
    '0.3',
  );
});

test('compareExactDecimals: exact sign of a - b, mixed scales and exponent forms', () => {
  assert.equal(compareExactDecimals(addExactDecimals(['0.1', '0.2', '0']), '0.3'), 0);
  assert.equal(compareExactDecimals('0.30000000000000004', '0.3'), 1);
  assert.equal(compareExactDecimals('0.3', '0.30000000000000004'), -1);
  assert.equal(compareExactDecimals('1.50', '1.5'), 0);
  assert.equal(compareExactDecimals('0', '-0'), 0);
  assert.equal(compareExactDecimals('-2', '1'), -1);
  assert.equal(compareExactDecimals('1e-7', '0.0000001'), 0);
  assert.equal(compareExactDecimals('1e-7', '0.00000009'), 1);
  assert.equal(compareExactDecimals('1.5e+21', '1500000000000000000000.1'), -1);
  assert.equal(compareExactDecimals('10', '9.999999999999999999999'), 1);
});

test('toExactDecimalText: finite numbers and decimal / JS exponent text only', () => {
  assert.equal(toExactDecimalText(0.1), '0.1');
  assert.equal(toExactDecimalText(1e-7), '1e-7');
  assert.equal(toExactDecimalText(1.5e21), '1.5e+21');
  assert.equal(toExactDecimalText(-2), '-2');
  assert.equal(toExactDecimalText(Number.NaN), null);
  assert.equal(toExactDecimalText(Number.POSITIVE_INFINITY), null);
  assert.equal(toExactDecimalText(' 12.50 '), '12.50');
  assert.equal(toExactDecimalText('1e-7'), '1e-7');
  assert.equal(toExactDecimalText('1,5'), null);
  assert.equal(toExactDecimalText('1 234'), null);
  assert.equal(toExactDecimalText(''), null);
  assert.equal(toExactDecimalText('abc'), null);
});
