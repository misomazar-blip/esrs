import { parseNumericInput } from './parseNumericInput';

export function formatNumericDisplay(value: unknown, fallback = '—'): string {
  if (value === null || value === undefined) return fallback;

  const numeric = typeof value === 'number'
    ? value
    : Number(String(value).trim().replace(/\s+/g, '').replace(',', '.'));

  if (!Number.isFinite(numeric)) return fallback;

  const normalized = Object.is(numeric, -0) ? 0 : numeric;
  const rounded = Math.round((normalized + Number.EPSILON) * 100) / 100;

  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
    useGrouping: true,
  }).replace(/,/g, ' ');
}

export function formatNumericInputDisplay(value: unknown): string {
  if (value === null || value === undefined) return '';

  const raw = String(value).trim();
  if (raw === '') return '';

  return formatNumericDisplay(raw, raw);
}

/**
 * Lossless blurred display of an EDITABLE numeric field (FormattedNumberInput
 * with losslessDisplay). Temporary migration mechanism: used only by fields
 * whose persistence already goes through the shared numeric parser, so the
 * display can never differ from the saved value; it becomes the default once
 * every numeric persistence path is migrated.
 *
 * Unlike formatNumericDisplay above (which rounds to two decimals for general
 * and calculated outputs and stays unchanged): input accepted by the shared
 * parser is shown as its canonical decimal with space-grouped thousands,
 * every significant fractional digit kept and insignificant trailing zeros
 * dropped, without rounding or any conversion through a JavaScript number.
 * Anything the parser rejects -- malformed drafts, or persisted values
 * hydrated in exponent notation such as "1e-7" -- is returned exactly as
 * given, so it never looks like a different valid number.
 * Display only: drafts and persisted values are never modified.
 */
export function formatLosslessNumericInputDisplay(value: unknown): string {
  if (value === null || value === undefined) return '';

  const raw = String(value);
  if (raw.trim() === '') return '';

  const parsed = parseNumericInput(raw, { allowNegative: true });
  if (parsed.kind !== 'valid') return raw;

  const negative = parsed.canonical.startsWith('-');
  const [integerDigits, fractionDigits = ''] = (negative ? parsed.canonical.slice(1) : parsed.canonical).split('.');
  const groupedInteger = integerDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  // Display only: insignificant trailing fractional zeros are dropped (and the
  // separator with them); every significant digit is kept, no rounding.
  const significantFraction = fractionDigits.replace(/0+$/, '');
  return `${negative ? '-' : ''}${groupedInteger}${significantFraction ? `.${significantFraction}` : ''}`;
}
