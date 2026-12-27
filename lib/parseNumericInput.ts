/**
 * Shared numeric-input parser (Numeric Input & Persistence, Phase P1).
 *
 * Pure, dependency-free parsing of a user-typed numeric string at COMMIT time
 * (for example on blur or save) -- not while the user is still typing.
 * It does not format for display and it does not persist anything.
 *
 * Contract:
 * - User-facing decimal separator: comma; dot is also accepted.
 * - User-facing thousands separator: space. Accepted grouping characters:
 *   U+0020 space, U+00A0 no-break space, U+202F narrow no-break space and
 *   U+2009 thin space -- one character between correctly sized groups.
 * - A single comma or dot is ALWAYS the decimal separator, never a
 *   thousands separator ("1,234" and "1.234" both mean 1.234).
 * - Canonical output: optional "-", integer digits without grouping or
 *   redundant leading zeros, then "." and the fractional digits exactly as
 *   typed. No rounding, no precision reduction and no conversion through a
 *   JavaScript number.
 *
 * Grammar (after trimming surrounding whitespace):
 *
 *   input      := sign? body
 *   sign       := "-" | U+2212 minus sign  (one, leading; only if allowNegative)
 *   body       := integer fraction? | fraction      (fraction alone: ",5")
 *   integer    := digit+                   (ungrouped)
 *               | lead (space digit{3})+   (grouped)
 *   lead       := [1-9] digit{0,2}
 *   fraction   := ("," | ".") digit+
 *   space      := U+0020 | U+00A0 | U+202F | U+2009
 *
 * Empty and whitespace-only input is reported as "empty", never as zero and
 * never as invalid. Negative zero ("-0", "−0", "-0,0") is zero and is
 * accepted regardless of the negative-value policy.
 *
 * Future persistence integrations (not wired up in P1):
 * - The parser returns the canonical decimal string only; it imposes no
 *   significant-digit limit and performs no JavaScript Number conversion.
 *   Conversion and representability are assessed per existing persistence
 *   path during integration (sending `canonical` as a string lets
 *   PostgreSQL parse numeric values exactly).
 * - This grammar validates USER-ENTERED input. Values already persisted
 *   (which may serialize in scientific notation, e.g. "1e-7") are a
 *   separate concern for those integrations and must not be re-validated
 *   with this parser as if typed by a user.
 * - Datapoint-specific rules (ranges, maximums, allowed scale) belong to the
 *   caller or the authoritative DB/RPC layer and are applied AFTER parsing,
 *   on the canonical value. This module only knows the generic
 *   `allowNegative` and `integer` options.
 * - Invalid input must not be persisted and must not clear a previously
 *   saved value; callers keep the draft and show feedback.
 */

/** Grouping characters accepted between thousands groups. */
const GROUP_SPACE_CLASS = '[ \\u00A0\\u202F\\u2009]';
const GROUP_SPACE_RE = new RegExp(GROUP_SPACE_CLASS);
const GROUPED_INTEGER_RE = new RegExp(`^[1-9]\\d{0,2}(?:${GROUP_SPACE_CLASS}\\d{3})+$`);
/** Characters that may appear in a body once the optional sign is removed. */
const ALLOWED_BODY_CHARS_RE = new RegExp(`^[0-9.,${GROUP_SPACE_CLASS.slice(1, -1)}]*$`);
const SCIENTIFIC_RE = /^[0-9.,]*\d[0-9.,]*[eE][+-]?\d*$/;
const HEXADECIMAL_RE = /^0[xX]/;

export type NumericInputOptions = {
  /** Accept negative values. Defaults to false; decided by the caller. */
  allowNegative?: boolean;
  /** Require an integer value. "3,0" is accepted (canonical "3"). */
  integer?: boolean;
};

export type NumericInputInvalidReason =
  /** A character outside digits, ",", "." and the grouping spaces after the
   *  optional leading sign -- including a repeated or misplaced sign. */
  | 'invalid_character'
  /** Exponent notation such as "1e3". */
  | 'scientific_notation'
  /** Hexadecimal notation such as "0x10". */
  | 'hexadecimal'
  /** Both "," and "." present, e.g. "1,234.56" or "1.234,56". */
  | 'mixed_decimal_separators'
  /** More than one decimal separator, e.g. "1.2.3" or "1,2,3". */
  | 'multiple_decimal_separators'
  /** Grouping spaces in the wrong place, e.g. "12 34", "1 2 3", "1 234 5". */
  | 'invalid_grouping'
  /** An unfinished token at commit time: "-", ",", ".", "3,", "-,". */
  | 'incomplete'
  /** A negative value where the caller does not permit one. */
  | 'negative_not_allowed'
  /** A non-zero fractional part where an integer is required. */
  | 'not_integer';

export type NumericInputEmpty = { kind: 'empty' };

export type NumericInputValid = {
  kind: 'valid';
  /** "-"? digits ("." digits)? -- dot decimal, no grouping, no rounding. */
  canonical: string;
  isNegative: boolean;
  isZero: boolean;
};

export type NumericInputInvalid = {
  kind: 'invalid';
  reason: NumericInputInvalidReason;
};

export type NumericInputResult = NumericInputEmpty | NumericInputValid | NumericInputInvalid;

const invalid = (reason: NumericInputInvalidReason): NumericInputInvalid => ({ kind: 'invalid', reason });

/**
 * Parse a user-typed numeric string at commit time.
 * Never throws; never returns a number. See the module comment for the
 * accepted grammar.
 */
export function parseNumericInput(
  raw: string | null | undefined,
  options: NumericInputOptions = {},
): NumericInputResult {
  if (raw === null || raw === undefined) return { kind: 'empty' };

  // String.prototype.trim removes all Unicode white space, including the
  // approved grouping spaces, at either end.
  const trimmed = String(raw).trim();
  if (trimmed === '') return { kind: 'empty' };

  // One leading sign: ASCII hyphen-minus or U+2212 MINUS SIGN. A second or
  // misplaced sign stays in the body and is rejected as invalid_character.
  let negative = false;
  let body = trimmed;
  if (body.startsWith('-') || body.startsWith('−')) {
    negative = true;
    body = body.slice(1);
  }

  if (body === '' || body === ',' || body === '.') return invalid('incomplete');

  if (!ALLOWED_BODY_CHARS_RE.test(body)) {
    if (HEXADECIMAL_RE.test(body)) return invalid('hexadecimal');
    if (SCIENTIFIC_RE.test(body)) return invalid('scientific_notation');
    return invalid('invalid_character');
  }

  const commaCount = body.split(',').length - 1;
  const dotCount = body.split('.').length - 1;
  if (commaCount > 0 && dotCount > 0) return invalid('mixed_decimal_separators');
  if (commaCount + dotCount > 1) return invalid('multiple_decimal_separators');

  const separatorIndex = commaCount === 1 ? body.indexOf(',') : body.indexOf('.');
  const integerPart = separatorIndex === -1 ? body : body.slice(0, separatorIndex);
  const fractionPart = separatorIndex === -1 ? '' : body.slice(separatorIndex + 1);

  if (separatorIndex !== -1 && fractionPart === '') return invalid('incomplete');
  if (!/^\d*$/.test(fractionPart)) return invalid('invalid_grouping');

  let integerDigits: string;
  if (integerPart === '') {
    // Leading fractional shorthand: ",5" / ".5" (a fraction is guaranteed here).
    integerDigits = '0';
  } else if (GROUP_SPACE_RE.test(integerPart)) {
    if (!GROUPED_INTEGER_RE.test(integerPart)) return invalid('invalid_grouping');
    integerDigits = integerPart.replace(new RegExp(GROUP_SPACE_CLASS, 'g'), '');
  } else {
    integerDigits = integerPart;
  }

  integerDigits = integerDigits.replace(/^0+(?=\d)/, '');

  const isZero = /^0+$/.test(integerDigits) && /^0*$/.test(fractionPart);
  if (isZero) negative = false;

  if (negative && options.allowNegative !== true) return invalid('negative_not_allowed');

  let fractionDigits = fractionPart;
  if (options.integer === true) {
    if (/[1-9]/.test(fractionDigits)) return invalid('not_integer');
    fractionDigits = '';
  }

  // The canonical sign is always the ASCII hyphen-minus.
  const canonical = `${negative ? '-' : ''}${integerDigits}${fractionDigits ? `.${fractionDigits}` : ''}`;
  return { kind: 'valid', canonical, isNegative: negative, isZero };
}
