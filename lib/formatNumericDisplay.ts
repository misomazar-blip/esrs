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
