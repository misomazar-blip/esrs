"use client";

import type { FocusEvent, InputHTMLAttributes, KeyboardEvent } from "react";
import { useState } from "react";
import { formatLosslessNumericInputDisplay, formatNumericInputDisplay } from "@/lib/formatNumericDisplay";
import { createNumericKeyDownHandler } from "@/lib/numericEnterKey";
import type { NumericEnterConfirm } from "@/lib/numericEnterKey";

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
  /**
   * Opt-in Enter confirmation (P4B), for migrated numeric fields only. Called
   * with the current raw text on a plain Enter: return 'commit' to leave the
   * field through the normal blur (onBlur stays the only commit path), or
   * 'invalid' after showing the field's existing validation feedback -- focus
   * then stays. Omitted: Enter behaves exactly as before.
   */
  enterConfirm?: NumericEnterConfirm;
};

export default function FormattedNumberInput({
  value,
  onFocus,
  onBlur,
  onKeyDown,
  inputMode,
  formatWhenBlurred = true,
  losslessDisplay = false,
  enterConfirm,
  ...rest
}: FormattedNumberInputProps) {
  const [focused, setFocused] = useState(false);
  const rawValue = value === null || value === undefined ? "" : String(value);
  const formatBlurred = losslessDisplay ? formatLosslessNumericInputDisplay : formatNumericInputDisplay;
  const displayValue = focused || !formatWhenBlurred ? rawValue : formatBlurred(rawValue);
  const handleKeyDown = createNumericKeyDownHandler<KeyboardEvent<HTMLInputElement>>(onKeyDown, enterConfirm);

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
      onKeyDown={handleKeyDown}
      {...rest}
    />
  );
}
