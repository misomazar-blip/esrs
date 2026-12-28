/**
 * Tests for lib/exactNumericTransport.ts (shared by B4 Amount and B5 Area).
 *
 *   node --test lib/exactNumericTransport.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Node's native TypeScript runner needs the explicit .ts
// extension, which this tsconfig does not enable; type checking of the
// imported module is unaffected.
import { normalizeDecimalString, toExactJsonNumber } from './exactNumericTransport.ts';

test('normalizeDecimalString: plain and exponent forms compare equal', () => {
  assert.equal(normalizeDecimalString('1.50'), '1.5');
  assert.equal(normalizeDecimalString('007'), '7');
  assert.equal(normalizeDecimalString('0.000'), '0');
  assert.equal(normalizeDecimalString('-0'), '0');
  assert.equal(normalizeDecimalString('1e-7'), '0.0000001');
  assert.equal(normalizeDecimalString('1.5e-7'), '0.00000015');
  assert.equal(normalizeDecimalString('1e+21'), '1000000000000000000000');
  assert.equal(normalizeDecimalString('1.5e+21'), '1500000000000000000000');
  assert.equal(normalizeDecimalString('-2.5e+2'), '-250');
  assert.equal(normalizeDecimalString('1.2345e+2'), '123.45');
});

test('toExactJsonNumber: exact values pass, unrepresentable values are rejected', () => {
  // Exact (values the B4 integration accepts).
  assert.equal(toExactJsonNumber('3.5'), 3.5);
  assert.equal(toExactJsonNumber('1234.56'), 1234.56);
  assert.equal(toExactJsonNumber('0.001'), 0.001);
  assert.equal(toExactJsonNumber('0'), 0);
  assert.equal(toExactJsonNumber('-5'), -5);
  assert.equal(toExactJsonNumber('2.50'), 2.5);
  assert.equal(toExactJsonNumber('12.345678'), 12.345678);
  assert.equal(toExactJsonNumber('0.0000001'), 1e-7);
  assert.equal(toExactJsonNumber('123456789012345'), 123456789012345);
  assert.equal(toExactJsonNumber('100000000000000000000'), 1e20);
  assert.equal(toExactJsonNumber('1' + '0'.repeat(25)), 1e25);
  // Not exactly transportable (rejected by the B4 integration).
  assert.equal(toExactJsonNumber('9007199254740993'), null);
  assert.equal(toExactJsonNumber('0.1000000000000000055511'), null);
  assert.equal(toExactJsonNumber('1' + '0'.repeat(400)), null);
  assert.equal(toExactJsonNumber('0.' + '0'.repeat(400) + '1'), null);
});
