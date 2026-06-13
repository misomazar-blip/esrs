export type CountryOption = {
  code: string;
  label: string;
  displayValue: string;
  searchText: string;
};

export const EFRAG_COUNTRY_AXIS_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AN', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX',
  'AZ', 'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR',
  'BS', 'BT', 'BU', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL',
  'CM', 'CN', 'CO', 'CR', 'CS', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO',
  'DZ', 'EC', 'EE', 'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB',
  'GD', 'GE', 'GF', 'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW',
  'GY', 'HK', 'HM', 'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS',
  'IT', 'JE', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ',
  'LA', 'LB', 'LC', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF',
  'MG', 'MH', 'MK', 'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX',
  'MY', 'MZ', 'NA', 'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NT', 'NU', 'NZ', 'OM',
  'PA', 'PE', 'PF', 'PG', 'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE',
  'RO', 'RS', 'RU', 'RW', 'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM',
  'SN', 'SO', 'SR', 'SS', 'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK',
  'TL', 'TM', 'TN', 'TO', 'TP', 'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ',
  'VA', 'VC', 'VE', 'VG', 'VI', 'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'YU', 'ZA', 'ZM', 'ZR', 'ZW',
] as const;

export function buildCountryOptions(locale: string = 'en'): CountryOption[] {
  const formatter = typeof Intl !== 'undefined' && (Intl as any).DisplayNames
    ? new Intl.DisplayNames([locale], { type: 'region' })
    : null;

  return EFRAG_COUNTRY_AXIS_CODES.map((code) => {
    const label = String(formatter?.of(code) ?? code);
    const displayValue = `${label} (${code})`;
    const searchText = `${code} ${label} ${displayValue}`.toLowerCase();
    return { code, label, displayValue, searchText };
  });
}

export function getCountryLabelFromCode(options: CountryOption[], code: string): string {
  const normalized = String(code ?? '').trim().toUpperCase();
  if (!normalized) return '';
  const option = options.find((item) => item.code === normalized);
  return option ? option.label : normalized;
}

export function resolveCountryInputToCode(options: CountryOption[], rawInput: string): string {
  const normalized = String(rawInput ?? '').trim();
  if (!normalized) return '';

  const upper = normalized.toUpperCase();
  const byCode = options.find((item) => item.code === upper);
  if (byCode) return byCode.code;

  const byDisplayValue = options.find((item) => item.displayValue.toLowerCase() === normalized.toLowerCase());
  if (byDisplayValue) return byDisplayValue.code;

  const byName = options.find((item) => item.label.toLowerCase() === normalized.toLowerCase());
  if (byName) return byName.code;

  const parenthesizedCode = normalized.match(/\(([a-zA-Z]{2})\)\s*$/);
  if (parenthesizedCode) {
    const extractedCode = parenthesizedCode[1].toUpperCase();
    const byExtractedCode = options.find((item) => item.code === extractedCode);
    if (byExtractedCode) return byExtractedCode.code;
  }

  return '';
}
