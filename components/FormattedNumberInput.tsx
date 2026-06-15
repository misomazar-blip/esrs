"use client";

import type { FocusEvent, InputHTMLAttributes } from "react";
import { useState } from "react";
import { formatNumericInputDisplay } from "@/lib/formatNumericDisplay";

type FormattedNumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value"> & {
  value: string | number | null | undefined;
};

export default function FormattedNumberInput({
  value,
  onFocus,
  onBlur,
  inputMode,
  ...rest
}: FormattedNumberInputProps) {
  const [focused, setFocused] = useState(false);
  const rawValue = value === null || value === undefined ? "" : String(value);
  const displayValue = focused ? rawValue : formatNumericInputDisplay(rawValue);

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
