"use client";

import { useEffect, useMemo, useState } from "react";
import { formatNumericDisplay } from "@/lib/formatNumericDisplay";

type FormattedNumberInputProps = {
  value: string | number | null | undefined;
  onChangeRaw: (rawValue: string) => void;
  onCommitRaw?: (rawValue: string) => void;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
};

function normalizeEditableNumeric(value: string): string {
  const compact = value.replace(/\s+/g, "").replace(/,/g, ".");
  let out = "";
  let hasDot = false;

  for (let i = 0; i < compact.length; i += 1) {
    const ch = compact[i];

    if (ch >= "0" && ch <= "9") {
      out += ch;
      continue;
    }

    if (ch === ".") {
      if (!hasDot) {
        out += ch;
        hasDot = true;
      }
      continue;
    }

    if (ch === "-" && i === 0) {
      out += ch;
    }
  }

  return out;
}

function normalizeCommittedNumeric(value: string): string {
  const normalized = normalizeEditableNumeric(value).trim();
  if (normalized === "" || normalized === "-" || normalized === "." || normalized === "-.") {
    return "";
  }
  return normalized;
}

export default function FormattedNumberInput({
  value,
  onChangeRaw,
  onCommitRaw,
  className,
  placeholder,
  disabled,
}: FormattedNumberInputProps) {
  const externalRaw = useMemo(() => {
    if (value === null || value === undefined) return "";
    return String(value);
  }, [value]);

  const [isFocused, setIsFocused] = useState(false);
  const [draftRaw, setDraftRaw] = useState<string>(normalizeEditableNumeric(externalRaw));

  useEffect(() => {
    if (!isFocused) {
      setDraftRaw(normalizeEditableNumeric(externalRaw));
    }
  }, [externalRaw, isFocused]);

  const displayValue = useMemo(() => {
    if (isFocused) return draftRaw;
    const committed = normalizeCommittedNumeric(externalRaw);
    if (!committed) return "";
    return formatNumericDisplay(committed, "");
  }, [draftRaw, externalRaw, isFocused]);

  return (
    <input
      type="text"
      inputMode="decimal"
      value={displayValue}
      onFocus={() => {
        setIsFocused(true);
        setDraftRaw(normalizeEditableNumeric(externalRaw));
      }}
      onChange={(e) => {
        const next = normalizeEditableNumeric(e.target.value);
        setDraftRaw(next);
        onChangeRaw(next);
      }}
      onBlur={() => {
        setIsFocused(false);
        const committed = normalizeCommittedNumeric(draftRaw);
        setDraftRaw(committed);
        onChangeRaw(committed);
        onCommitRaw?.(committed);
      }}
      className={className}
      placeholder={placeholder}
      disabled={disabled}
    />
  );
}
