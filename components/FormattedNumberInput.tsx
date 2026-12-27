"use client";

import type { FocusEvent, InputHTMLAttributes } from "react";
import { useState } from "react";
import { formatLosslessNumericInputDisplay, formatNumericInputDisplay } from "@/lib/formatNumericDisplay";

type FormattedNumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value"> & {
  value: string | number | null | undefined;
  /**
   * Opt-in: pass false to show the raw value while blurred (for example an
   * invalid draft that must not look like a valid number). Defaults to true,
   * the existing behaviour.
   */
  formatWhenBlurred?: boolean;
  /**
   * Opt-in, temporary migration flag: use the lossless blurred formatter
   * (no rounding). Only for fields whose persistence already uses the shared
   * numeric parser. Defaults to false, the existing formatter.
   */
  losslessDisplay?: boolean;
};

export default function FormattedNumberInput({
  value,
  onFocus,
  onBlur,
  inputMode,
  formatWhenBlurred = true,
  losslessDisplay = false,
  ...rest
}: FormattedNumberInputProps) {
  const [focused, setFocused] = useState(false);
  const rawValue = value === null || value === undefined ? "" : String(value);
  const formatBlurred = losslessDisplay ? formatLosslessNumericInputDisplay : formatNumericInputDisplay;
  const displayValue = focused || !formatWhenBlurred ? rawValue : formatBlurred(rawValue);

  return (
    <input
      type="text"
      inputMode={inputMode ?? "decimal"}
      value={displayValue}
      onFocus={(e: FocusEvent<HTMLInputElement>) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onBlur={(e: FocusEvent<HTMLInputElement>) => {
        setFocused(false);
        onBlur?.(e);
      }}
      {...rest}
    />
  );
}
