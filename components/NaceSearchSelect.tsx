"use client";

import LookupSearchSelect from "@/components/LookupSearchSelect";

type NaceSearchSelectProps = {
  id: string;
  valueCode: string;
  onChangeCode: (nextCode: string) => void;
  disabled?: boolean;
  inputStyle?: React.CSSProperties;
};

export default function NaceSearchSelect({
  id,
  valueCode,
  onChangeCode,
  disabled = false,
  inputStyle,
}: NaceSearchSelectProps) {
  return (
    <LookupSearchSelect
      id={id}
      valueCode={valueCode}
      onChangeCode={onChangeCode}
      sourceCode="nace"
      versionCode="NACE_REV2_2025"
      locale="en"
      disabled={disabled}
      placeholder="Search NACE code"
      inputStyle={inputStyle}
      entityLabel="NACE code"
      emptyMatchText="No matching NACE codes found"
      unavailableText="NACE code search is temporarily unavailable."
      loadingText="Loading NACE codes..."
      helperText="Start typing to search by NACE code or activity name."
      allowedLevels={[4]}
      preserveCurrentValueOnBlur
      chevronColor="#6b7280"
      clearable
    />
  );
}
