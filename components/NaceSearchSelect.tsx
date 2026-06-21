"use client";

import LookupSearchSelect from "@/components/LookupSearchSelect";

type NaceSearchSelectProps = {
  id: string;
  valueCode: string;
  onChangeCode: (nextCode: string) => void;
  onChangeSelection?: (selection: { code: string; label: string } | null) => void;
  excludedCodes?: string[];
  disabled?: boolean;
  inputStyle?: React.CSSProperties;
};

export default function NaceSearchSelect({
  id,
  valueCode,
  onChangeCode,
  onChangeSelection,
  excludedCodes,
  disabled = false,
  inputStyle,
}: NaceSearchSelectProps) {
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
      sourceCode="nace"
      versionCode="NACE_REV2_2025"
      locale="en"
      disabled={disabled}
      placeholder="Search NACE code"
      inputStyle={{ ...inputStyle, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      formatDisplayValue={(code, label) => `${code} · ${label.replace(/^[A-Z]\s*-\s*\d+\.\d+\s*/i, "").trim()}`}
      entityLabel="NACE code"
      emptyMatchText="No matching NACE codes found"
      unavailableText="NACE code search is temporarily unavailable."
      loadingText="Loading NACE codes..."
      helperText="Start typing to search by NACE code or activity name."
      allowedLevels={[4]}
      filterOption={(option) => {
        const code = String(option?.code ?? "").trim().toUpperCase();
        return code.length > 0 && !excluded.has(code);
      }}
      preserveCurrentValueOnBlur
      chevronColor="#6b7280"
    />
  );
}
