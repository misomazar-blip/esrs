"use client";

import LookupSearchSelect, { type LookupOption } from "@/components/LookupSearchSelect";

type WasteTypeSearchSelectProps = {
  id: string;
  valueCode: string;
  onChangeCode: (nextCode: string) => void;
  onChangeSelection?: (selection: { code: string; label: string } | null) => void;
  fallbackOptions?: string[];
  excludedCodes?: string[];
  disabled?: boolean;
  placeholder?: string;
  inputStyle?: React.CSSProperties;
};

function parseWasteTypeFallbackOption(rawValue: string): LookupOption | null {
  const rawText = String(rawValue ?? "").trim();
  if (!rawText) return null;

  const match = rawText.match(/^\s*([A-Za-z0-9_.-]+)\s*[—-]\s*(.+?)\s*$/);
  const code = String(match?.[1] ?? rawText).trim().toUpperCase();
  const label = String(match?.[2] ?? rawText).trim() || code;
  const displayValue = label;
  const searchText = `${code} ${label} ${displayValue}`.toLowerCase();

  return { code, label, displayValue, searchText };
}

function buildFallbackOptions(
  fallbackOptions: string[] = [],
  excludedCodes: string[] = [],
  currentValueCode: string = "",
): LookupOption[] {
  const seenCodes = new Set<string>();
  const normalizedCurrentCode = String(currentValueCode ?? "").trim().toUpperCase();
  const excluded = new Set(
    excludedCodes
      .map((code) => String(code ?? "").trim().toUpperCase())
      .filter((code) => code.length > 0 && code !== normalizedCurrentCode),
  );

  return fallbackOptions
    .map(parseWasteTypeFallbackOption)
    .filter((option): option is LookupOption => Boolean(option))
    .filter((option) => !excluded.has(option.code))
    .filter((option) => {
      if (seenCodes.has(option.code)) return false;
      seenCodes.add(option.code);
      return true;
    });
}

function formatWasteTypeDisplayValue(code: string, label: string): string {
  const normalizedCode = String(code ?? "").trim();
  const normalizedLabel = String(label ?? "").trim();

  if (!normalizedLabel) return normalizedCode;

  const segments = normalizedLabel
    .split(/\s+[—-]\s+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  // Lookup-backed labels carry the code as their first segment
  // ("02 01 01 - Non-Hazardous - Sludges ..." with code "02 01 01"). Drop that
  // leading code segment so the code is appended only once below; labels that
  // do not start with their own code are formatted as before.
  const codeKey = normalizedCode.replace(/\s+/g, "").toUpperCase();
  if (segments.length >= 2 && codeKey && segments[0].replace(/\s+/g, "").toUpperCase() === codeKey) {
    segments.shift();
    if (segments.length === 1) return `${segments[0]} · ${normalizedCode}`;
  }

  if (segments.length >= 2) {
    const hazardStatus = segments[0];
    const description = segments.slice(1).join(" - ");
    if (description) {
      return `${hazardStatus} · ${description} · ${normalizedCode}`;
    }
  }

  return `${normalizedLabel} · ${normalizedCode}`;
}

export default function WasteTypeSearchSelect({
  id,
  valueCode,
  onChangeCode,
  onChangeSelection,
  fallbackOptions,
  excludedCodes,
  disabled = false,
  placeholder = "Search waste type",
  inputStyle,
}: WasteTypeSearchSelectProps) {
  const normalizedCurrentCode = String(valueCode ?? "").trim().toUpperCase();
  const excluded = new Set(
    (excludedCodes ?? [])
      .map((code) => String(code ?? "").trim().toUpperCase())
      .filter((code) => code.length > 0 && code !== normalizedCurrentCode),
  );

  return (
    <LookupSearchSelect
      id={id}
      valueCode={valueCode}
      onChangeCode={onChangeCode}
      onChangeOption={(option) => {
        if (!onChangeSelection) return;
        if (!option) {
          onChangeSelection(null);
          return;
        }

        onChangeSelection({ code: option.code, label: option.label });
      }}
      sourceCode="waste_type"
      versionCode="EFRAG_VSME_2025"
      locale="en"
      buildFallbackOptions={() => buildFallbackOptions(fallbackOptions, excludedCodes, valueCode)}
      filterOption={(option) => {
        const code = String(option?.code ?? "").trim().toUpperCase();
        return code.length > 0 && !excluded.has(code);
      }}
      disabled={disabled}
      placeholder={placeholder}
      inputStyle={inputStyle}
      entityLabel="waste type"
      emptyMatchText="No matching waste types found"
      unavailableText="Waste type lookup is temporarily unavailable. Showing the current B7 waste type list instead."
      loadingText="Loading waste types..."
      helperText="Start typing to search by waste code or waste label."
      formatDisplayValue={formatWasteTypeDisplayValue}
      optionTextStyle={{
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
      preserveCurrentValueOnBlur
    />
  );
}