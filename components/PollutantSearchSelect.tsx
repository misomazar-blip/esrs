"use client";

import LookupSearchSelect, { type LookupOption } from "@/components/LookupSearchSelect";

type PollutantSearchSelectProps = {
  id: string;
  valueCode: string;
  onChangeCode: (nextCode: string) => void;
  fallbackOptions?: string[];
  disabled?: boolean;
  placeholder?: string;
  inputStyle?: React.CSSProperties;
};

function parsePollutantFallbackOption(rawValue: string): LookupOption | null {
  const rawText = String(rawValue ?? "").trim();
  if (!rawText) return null;

  const match = rawText.match(/^\s*([A-Za-z0-9_.-]+)\s*[—-]\s*(.+?)\s*$/);
  const code = String(match?.[1] ?? rawText).trim().toUpperCase();
  const label = String(match?.[2] ?? rawText).trim() || code;
  const displayValue = `${code} — ${label}`;
  const searchText = `${code} ${label} ${displayValue}`.toLowerCase();

  return { code, label, displayValue, searchText };
}

function buildFallbackOptions(fallbackOptions: string[] = []): LookupOption[] {
  const seenCodes = new Set<string>();

  return fallbackOptions
    .map(parsePollutantFallbackOption)
    .filter((option): option is LookupOption => Boolean(option))
    .filter((option) => {
      if (seenCodes.has(option.code)) return false;
      seenCodes.add(option.code);
      return true;
    });
}

function formatPollutantDisplayValue(code: string, label: string): string {
  const normalizedCode = String(code ?? "").trim().toUpperCase();
  const normalizedLabel = String(label ?? "").trim();
  if (!normalizedLabel) return normalizedCode;
  if (normalizedLabel === normalizedCode) return normalizedCode;
  return normalizedLabel;
}

export default function PollutantSearchSelect({
  id,
  valueCode,
  onChangeCode,
  fallbackOptions,
  disabled = false,
  placeholder = "Search pollutant code",
  inputStyle,
}: PollutantSearchSelectProps) {
  return (
    <LookupSearchSelect
      id={id}
      valueCode={valueCode}
      onChangeCode={onChangeCode}
      sourceCode="pollutant"
      versionCode="EFRAG_VSME_2025"
      locale="en"
      buildFallbackOptions={() => buildFallbackOptions(fallbackOptions)}
      disabled={disabled}
      placeholder={placeholder}
      inputStyle={inputStyle}
      entityLabel="pollutant"
      emptyMatchText="No matching pollutants found"
      unavailableText="Pollutant search is temporarily unavailable. Showing the current pollutant list instead."
      loadingText="Loading pollutants..."
      helperText="Start typing to search by pollutant code or label."
      formatDisplayValue={formatPollutantDisplayValue}
      preserveCurrentValueOnBlur
    />
  );
}