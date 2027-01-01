/**
 * Exact decimal arithmetic on decimal strings (Numeric Input & Persistence).
 *
 * Pure TypeScript, no dependencies beyond normalizeDecimalString. Values are
 * canonical decimals ("12.5", "-3", "0.001") or trusted finite persisted
 * number serializations in exponent form ("1e-7", "1.5e+21"). Arithmetic uses
 * BigInt on the aligned digit strings: no conversion through a JavaScript
 * number, no rounding, no epsilon and no fixed decimal scale.
 *
 * addExactDecimals was extracted unchanged from lib/vsme/b3EnergyBreakdown.ts
 * (which re-exports it for its existing importers).
 */
import { normalizeDecimalString } from './exactNumericTransport';

const splitDecimal = (canonical: string) => {
  const normalized = normalizeDecimalString(canonical);
  const negative = normalized.startsWith('-');
  const [integerDigits, fractionDigits = ''] = (negative ? normalized.slice(1) : normalized).split('.');
  return { negative, integerDigits, fractionDigits };
};

/**
 * Exact sum of canonical decimals (plain or exponent form). No conversion
 * through a JavaScript number, no rounding. Returns a normalized decimal.
 */
export const addExactDecimals = (values: readonly string[]): string => {
  const parts = values.map(splitDecimal);
  const scale = parts.reduce((max, part) => Math.max(max, part.fractionDigits.length), 0);
  let sum = BigInt(0);
  for (const part of parts) {
    const digits = BigInt(`${part.integerDigits}${part.fractionDigits.padEnd(scale, '0')}`);
    sum += part.negative ? -digits : digits;
  }
  const negative = sum < BigInt(0);
  const digits = (negative ? -sum : sum).toString().padStart(scale + 1, '0');
  const integerDigits = digits.slice(0, digits.length - scale);
  const fractionDigits = scale > 0 ? digits.slice(digits.length - scale) : '';
  return normalizeDecimalString(`${negative ? '-' : ''}${integerDigits}${fractionDigits ? `.${fractionDigits}` : ''}`);
};

/** Exact negation of a decimal (plain or exponent form); "0" stays "0". */
const negateExactDecimal = (value: string): string => {
  const normalized = normalizeDecimalString(value);
  if (normalized === '0') return '0';
  return normalized.startsWith('-') ? normalized.slice(1) : `-${normalized}`;
};

/**
 * Exact comparison of two decimals (plain or exponent form): -1 when a < b,
 * 0 when equal, 1 when a > b. Computed as the sign of the exact difference
 * a - b (addExactDecimals); nothing is converted to a JavaScript number.
 */
export const compareExactDecimals = (a: string, b: string): -1 | 0 | 1 => {
  const difference = addExactDecimals([a, negateExactDecimal(b)]);
  if (difference === '0') return 0;
  return difference.startsWith('-') ? -1 : 1;
};

/** Plain decimals and the exponent form JavaScript serializes ("1e-7", "1.5e+21"). */
const DECIMAL_TEXT_RE = /^-?\d+(?:\.\d+)?(?:e[+-]\d+)?$/;

/**
 * Decimal text of an accepted value for exact arithmetic, or null when it is
 * not one: a finite number becomes its shortest round-trip serialization
 * (String(value), which reproduces the exact decimal it was parsed from under
 * the exact transport contract); a string must already be a plain decimal or
 * a JavaScript exponent serialization. No rounding; nothing is re-parsed as
 * user input.
 */
export const toExactDecimalText = (value: number | string): string | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  const text = value.trim();
  return DECIMAL_TEXT_RE.test(text) ? text : null;
};
