/**
 * Exact numeric transport for RPC parameters sent as JSON numbers
 * (Numeric Input & Persistence; extracted unchanged from the B4 Amount
 * integration, P2A, and shared with B5 Area, P2B.1).
 *
 * A JSON number is serialized with the same shortest round-trip form as
 * String(value). A canonical decimal (from parseNumericInput) is only sent
 * when that serialization reproduces exactly the same decimal value;
 * otherwise the caller must reject it -- never round, truncate, overflow to
 * Infinity or underflow to zero. No fixed significant-digit limit applies.
 */

/**
 * Normalizes a plain or exponent-notation decimal string ("1.50", "1e-7",
 * "1.5e+21") to sign + integer + significant fraction, for exact comparison.
 */
export const normalizeDecimalString = (input: string): string => {
  const exponentMatch = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(input);
  let text = input;
  if (exponentMatch) {
    const [, sign, integerDigits, fractionDigits = '', exponentText] = exponentMatch;
    const digits = `${integerDigits}${fractionDigits}`;
    const point = integerDigits.length + Number(exponentText);
    text = point <= 0
      ? `${sign}0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? `${sign}${digits}${'0'.repeat(point - digits.length)}`
        : `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
  }
  const negative = text.startsWith('-');
  const [integerPart = '', fractionPart = ''] = (negative ? text.slice(1) : text).split('.');
  const integer = integerPart.replace(/^0+(?=\d)/, '') || '0';
  const fraction = fractionPart.replace(/0+$/, '');
  if (integer === '0' && fraction === '') return '0';
  return `${negative ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`;
};

/**
 * Returns the JSON number for a canonical decimal string only when its
 * serialization reproduces exactly the canonical decimal value; otherwise
 * null (the value must be rejected, never silently changed).
 */
export const toExactJsonNumber = (canonical: string): number | null => {
  const value = Number(canonical);
  if (!Number.isFinite(value)) return null;
  return normalizeDecimalString(String(value)) === normalizeDecimalString(canonical) ? value : null;
};
