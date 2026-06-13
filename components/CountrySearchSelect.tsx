"use client";

import LookupSearchSelect from "@/components/LookupSearchSelect";
import { CountryOption, buildCountryOptions } from "@/lib/countryOptions";

type CountrySearchSelectProps = {
  id: string;
  valueCode: string;
  options?: CountryOption[];
  onChangeCode: (nextCode: string) => void;
  disabled?: boolean;
  placeholder?: string;
  inputStyle?: React.CSSProperties;
};

export default function CountrySearchSelect({
  id,
  valueCode,
  options,
  onChangeCode,
  disabled = false,
  placeholder = "Search country name or code",
  inputStyle,
}: CountrySearchSelectProps) {
  return (
    <LookupSearchSelect
      id={id}
      valueCode={valueCode}
      onChangeCode={onChangeCode}
      sourceCode="country"
      versionCode="ISO_3166_1_ALPHA2_CURRENT"
      locale="en"
      options={options}
      buildFallbackOptions={() => buildCountryOptions("en")}
      disabled={disabled}
      placeholder={placeholder}
      inputStyle={inputStyle}
      entityLabel="country"
      emptyMatchText="No matching countries found"
      unavailableText="Country search is temporarily unavailable. Showing the full country list instead."
      loadingText="Loading countries..."
      helperText="Start typing to search by country code or country name."
    />
  );
}
