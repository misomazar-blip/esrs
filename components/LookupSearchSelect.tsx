"use client";

import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export type LookupOption = {
  code: string;
  label: string;
  level?: number | null;
  displayValue: string;
  searchText: string;
};

type DropdownPosition = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
};

export type LookupSearchSelectProps = {
  id: string;
  valueCode: string;
  onChangeCode: (nextCode: string) => void;
  onChangeOption?: (nextOption: LookupOption | null) => void;
  sourceCode: string;
  versionCode: string;
  locale?: string;
  options?: LookupOption[];
  buildFallbackOptions?: () => LookupOption[];
  disabled?: boolean;
  placeholder?: string;
  inputStyle?: React.CSSProperties;
  entityLabel?: string;
  emptyMatchText?: string;
  unavailableText?: string;
  loadingText?: string;
  helperText?: string;
  allowedLevels?: number[];
  filterOption?: (option: LookupOption) => boolean;
  optionTextStyle?: React.CSSProperties;
  preserveCurrentValueOnBlur?: boolean;
  chevronColor?: string;
  clearable?: boolean;
  formatDisplayValue?: (code: string, label: string) => string;
};

const DROPDOWN_SAFE_HEADER_OFFSET_PX = 72;
const DROPDOWN_HEADER_MARGIN_PX = 8;
const DROPDOWN_DEFAULT_MAX_HEIGHT_PX = 300;

function toLookupOption(rawCode: string, rawLabel: string, rawLevel?: number | null): LookupOption {
  const code = String(rawCode ?? "").trim().toUpperCase();
  const label = String(rawLabel ?? "").trim() || code;
  const level = typeof rawLevel === "number" ? rawLevel : null;
  const displayValue = `${code} — ${label}`;
  const searchText = `${code} ${label} ${displayValue}`.toLowerCase();
  return { code, label, level, displayValue, searchText };
}

function normalizeOptions(input: LookupOption[]): LookupOption[] {
  return input
    .map((option) => toLookupOption(option.code, option.label, option.level))
    .filter((option) => option.code.length > 0);
}

function filterByAllowedLevels(options: LookupOption[], allowedLevels?: number[]): LookupOption[] {
  if (!Array.isArray(allowedLevels) || allowedLevels.length === 0) return options;
  const allowed = new Set(allowedLevels);
  return options.filter((option) => typeof option.level === "number" && allowed.has(option.level));
}

function resolveInputToCode(options: LookupOption[], rawInput: string): string {
  const normalized = String(rawInput ?? "").trim();
  if (!normalized) return "";

  const byCode = options.find((item) => item.code === normalized.toUpperCase());
  if (byCode) return byCode.code;

  const lowered = normalized.toLowerCase();
  const byDisplayValue = options.find((item) => item.displayValue.toLowerCase() === lowered);
  if (byDisplayValue) return byDisplayValue.code;

  const byLabel = options.find((item) => item.label.toLowerCase() === lowered);
  if (byLabel) return byLabel.code;

  return "";
}

export default function LookupSearchSelect({
  id,
  valueCode,
  onChangeCode,
  onChangeOption,
  sourceCode,
  versionCode,
  locale = "en",
  options,
  buildFallbackOptions,
  disabled = false,
  placeholder,
  inputStyle,
  entityLabel = "item",
  emptyMatchText = "No matches found",
  unavailableText,
  loadingText,
  helperText,
  allowedLevels,
  filterOption,
  optionTextStyle,
  preserveCurrentValueOnBlur = false,
  chevronColor = "#9ca3af",
  clearable = false,
  formatDisplayValue,
}: LookupSearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [typedSinceOpen, setTypedSinceOpen] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [dropdownPos, setDropdownPos] = useState<DropdownPosition | null>(null);
  const [lookupOptions, setLookupOptions] = useState<LookupOption[]>([]);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupUnavailable, setLookupUnavailable] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestIdRef = useRef(0);
  const lookupCacheRef = useRef<Record<string, LookupOption[]>>({});
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resolvedCurrentOption, setResolvedCurrentOption] = useState<LookupOption | null>(null);

  const fallbackOptions = useMemo(() => {
    if (Array.isArray(options) && options.length > 0) {
      return normalizeOptions(options).map((option) => ({
        ...option,
        displayValue: formatDisplayValue ? formatDisplayValue(option.code, option.label) : option.displayValue,
      }));
    }
    if (buildFallbackOptions) {
      return normalizeOptions(buildFallbackOptions()).map((option) => ({
        ...option,
        displayValue: formatDisplayValue ? formatDisplayValue(option.code, option.label) : option.displayValue,
      }));
    }
    return [];
  }, [buildFallbackOptions, formatDisplayValue, options]);

  const effectiveOptions = lookupOptions.length > 0 ? lookupOptions : fallbackOptions;
  const selectableOptions = useMemo(() => {
    const levelFiltered = filterByAllowedLevels(effectiveOptions, allowedLevels);
    if (!filterOption) return levelFiltered;
    return levelFiltered.filter((option) => filterOption(option));
  }, [allowedLevels, effectiveOptions, filterOption]);

  const getDisplayValueFromCode = (rawCode: string): string => {
    const normalizedCode = String(rawCode ?? "").trim().toUpperCase();
    if (!normalizedCode) return "";

    const found =
      effectiveOptions.find((option) => option.code === normalizedCode) ??
      fallbackOptions.find((option) => option.code === normalizedCode) ??
      (resolvedCurrentOption?.code === normalizedCode ? resolvedCurrentOption : null);

    if (!found) return normalizedCode;
    return formatDisplayValue ? formatDisplayValue(found.code, found.label) : `${found.code} — ${found.label}`;
  };

  const fetchLookupOptions = async (rawSearchText: string) => {
    const normalizedSearchText = String(rawSearchText ?? "").trim();
    const cacheKey = normalizedSearchText.toLowerCase();

    if (lookupCacheRef.current[cacheKey]) {
      setLookupOptions(lookupCacheRef.current[cacheKey]);
      return;
    }

    setLookupLoading(true);
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.rpc("search_lookup_options", {
        p_source_code: sourceCode,
        p_query: normalizedSearchText.length > 0 ? normalizedSearchText : null,
        p_version_code: versionCode,
        p_language_code: locale,
        p_limit: 20,
      });

      if (error) throw error;

      const nextOptions = normalizeOptions(
        ((data ?? []) as any[]).map((item) => ({
          code: String(item?.option_code ?? ""),
          label: String(item?.label ?? ""),
          level: typeof item?.level === "number" ? item.level : null,
          displayValue: "",
          searchText: "",
        })),
      ).map((option) => ({
        ...option,
        displayValue: formatDisplayValue ? formatDisplayValue(option.code, option.label) : option.displayValue,
      }));

      if (requestId === requestIdRef.current) {
        setLookupUnavailable(false);
        lookupCacheRef.current[cacheKey] = nextOptions;
        setLookupOptions(nextOptions);
      }
    } catch (error) {
      if (requestId === requestIdRef.current) {
        console.error("Lookup search failed", { sourceCode, versionCode, error });
        setLookupUnavailable(true);
        setLookupOptions([]);
      }
    } finally {
      if (requestId === requestIdRef.current) {
        setLookupLoading(false);
      }
    }
  };

  const normalizedCode = String(valueCode ?? "").trim().toUpperCase();
  const displayValue = normalizedCode ? getDisplayValueFromCode(normalizedCode) : "";

  useEffect(() => {
    if (!open && !typedSinceOpen) {
      setInputValue(displayValue);
      return;
    }
    if (!open && typedSinceOpen) {
      setTypedSinceOpen(false);
      setInputValue(displayValue);
    }
  }, [displayValue, open, typedSinceOpen]);

  useEffect(() => {
    if (!open) {
      setDropdownPos(null);
      return;
    }

    const updatePosition = () => {
      const el = inputRef.current;
      if (!el) {
        setDropdownPos(null);
        return;
      }

      const rect = el.getBoundingClientRect();
      const top = rect.bottom + window.scrollY + 4;
      const viewportTop = rect.bottom + 4;
      const stickyBoundaryViewportY = DROPDOWN_SAFE_HEADER_OFFSET_PX + DROPDOWN_HEADER_MARGIN_PX;
      const isInputVisibleNearHeader = rect.bottom > 0 && rect.top < stickyBoundaryViewportY;
      const effectiveViewportTop = isInputVisibleNearHeader
        ? Math.max(viewportTop, stickyBoundaryViewportY)
        : viewportTop;
      const availableHeight = Math.max(0, window.innerHeight - effectiveViewportTop - DROPDOWN_HEADER_MARGIN_PX);

      setDropdownPos({
        top,
        left: rect.left + window.scrollX,
        width: rect.width,
        maxHeight: Math.min(DROPDOWN_DEFAULT_MAX_HEIGHT_PX, availableHeight),
      });
    };

    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);

    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const query = typedSinceOpen ? String(inputValue ?? "").trim() : "";
    void fetchLookupOptions(query);
  }, [displayValue, open, typedSinceOpen]);

  useEffect(() => {
    if (!open || !typedSinceOpen) return;
    const query = String(inputValue ?? "").trim();
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      void fetchLookupOptions(query);
    }, 220);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [inputValue, open, typedSinceOpen]);

  useEffect(() => {
    if (lookupCacheRef.current[""]) return;
    void fetchLookupOptions("");
  }, [locale, sourceCode, versionCode]);

  // When the current value code is not present in any loaded batch, fetch its label
  // by exact code so the closed input can show "<code> · <label>" immediately.
  useEffect(() => {
    if (!normalizedCode) {
      setResolvedCurrentOption(null);
      return;
    }
    // Already resolved for this exact code — nothing to do.
    if (resolvedCurrentOption?.code === normalizedCode) return;
    // Check whether the option is already present in a loaded batch.
    const inBatch =
      effectiveOptions.find((o) => o.code === normalizedCode) ??
      fallbackOptions.find((o) => o.code === normalizedCode);
    if (inBatch) {
      setResolvedCurrentOption(inBatch);
      return;
    }
    // Not found — do a targeted lookup for this specific code.
    void (async () => {
      try {
        const supabase = createSupabaseBrowserClient();
        const { data } = await supabase.rpc("search_lookup_options", {
          p_source_code: sourceCode,
          p_query: normalizedCode,
          p_version_code: versionCode,
          p_language_code: locale,
          p_limit: 5,
        });
        const match = ((data as any[]) ?? []).find(
          (item) => String(item?.option_code ?? "").trim().toUpperCase() === normalizedCode,
        );
        if (match) {
          setResolvedCurrentOption(
            toLookupOption(
              String(match.option_code ?? ""),
              String(match.label ?? ""),
              typeof match.level === "number" ? match.level : null,
            ),
          );
        }
      } catch {
        // best-effort; bare code is shown if the label fetch fails
      }
    })();
  }, [normalizedCode, sourceCode, versionCode, locale]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const query = String(inputValue ?? "").trim().toLowerCase();
    if (!typedSinceOpen) return selectableOptions;
    return selectableOptions.filter((option) => (
      option.code.toLowerCase().includes(query)
      || option.label.toLowerCase().includes(query)
      || option.displayValue.toLowerCase().includes(query)
      || option.searchText.includes(query)
    ));
  }, [inputValue, selectableOptions, typedSinceOpen]);

  const helperCopy = helperText ?? `Start typing to search by ${entityLabel} code or ${entityLabel} name.`;
  const loadingCopy = loadingText ?? `Loading ${entityLabel}s...`;
  const placeholderCopy = placeholder ?? `Search ${entityLabel} name or code`;
  const showClearButton = clearable && !disabled && String(inputValue ?? "").trim().length > 0;

  const emitSelection = (nextCode: string) => {
    if (!onChangeOption) return;

    const normalizedNextCode = String(nextCode ?? "").trim().toUpperCase();
    if (!normalizedNextCode) {
      onChangeOption(null);
      return;
    }

    const selectedOption = selectableOptions.find((option) => option.code === normalizedNextCode)
      ?? effectiveOptions.find((option) => option.code === normalizedNextCode)
      ?? fallbackOptions.find((option) => option.code === normalizedNextCode)
      ?? null;

    onChangeOption(selectedOption);
  };

  return (
    <div style={{ position: "relative" }}>
      <input
        id={id}
        ref={inputRef}
        type="text"
        value={inputValue}
        onChange={(e) => {
          setInputValue(e.target.value);
          setTypedSinceOpen(true);
          setOpen(true);
        }}
        onFocus={(e) => {
          setTypedSinceOpen(false);
          setOpen(true);
          e.currentTarget.select();
        }}
        onBlur={(e) => {
          const normalizedInput = String(e.target.value ?? "").trim();
          if (normalizedInput.length === 0) {
            setInputValue("");
            setTypedSinceOpen(false);
            window.setTimeout(() => setOpen(false), 80);
            onChangeCode("");
            emitSelection("");
            return;
          }

          const resolvedCode = resolveInputToCode(selectableOptions, normalizedInput);
          const nextCode = resolvedCode || (preserveCurrentValueOnBlur ? normalizedCode : "");
          setInputValue(nextCode ? getDisplayValueFromCode(nextCode) : "");
          setTypedSinceOpen(false);
          window.setTimeout(() => setOpen(false), 80);
          onChangeCode(nextCode);
          emitSelection(nextCode);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setTypedSinceOpen(false);
            setInputValue(displayValue);
            setOpen(false);
          }
        }}
        aria-expanded={open}
        aria-controls={`${id}-dropdown`}
        autoComplete="off"
        placeholder={placeholderCopy}
        disabled={disabled}
        style={{ ...inputStyle, paddingRight: showClearButton ? "3.5rem" : "2rem" }}
      />

      {showClearButton ? (
        <button
          type="button"
          aria-label={`Clear ${entityLabel} selection`}
          onMouseDown={(e) => {
            e.preventDefault();
            setInputValue("");
            setTypedSinceOpen(false);
            setOpen(false);
            onChangeCode("");
            emitSelection("");
            inputRef.current?.focus();
          }}
          style={{
            position: "absolute",
            right: "2rem",
            top: "50%",
            transform: "translateY(-50%)",
            background: "transparent",
            border: "none",
            color: "#9ca3af",
            cursor: "pointer",
            padding: 0,
            lineHeight: 1,
            fontSize: "14px",
          }}
        >
          ×
        </button>
      ) : null}

      <button
        type="button"
        aria-label={`Open ${entityLabel} options`}
        onMouseDown={(e) => {
          e.preventDefault();
          setTypedSinceOpen(false);
          setOpen(true);
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
        style={{
          position: "absolute",
          right: "0.75rem",
          top: "50%",
          transform: "translateY(-50%)",
          background: "transparent",
          border: "none",
          color: chevronColor,
          cursor: disabled ? "not-allowed" : "pointer",
          padding: 0,
        }}
        disabled={disabled}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {lookupUnavailable && unavailableText ? (
        <div style={{ marginTop: "0.25rem", fontSize: "11px", color: "#b45309" }}>
          {unavailableText}
        </div>
      ) : null}

      {open && !disabled && dropdownPos ? createPortal(
        <div
          id={`${id}-dropdown`}
          role="listbox"
          style={{
            position: "absolute",
            zIndex: 120,
            overflowY: "auto",
            border: "1px solid #e5e7eb",
            borderRadius: "0.375rem",
            backgroundColor: "#ffffff",
            boxShadow: "0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -4px rgba(0,0,0,0.1)",
            top: `${dropdownPos.top}px`,
            left: `${dropdownPos.left}px`,
            width: `${dropdownPos.width}px`,
            maxHeight: `${dropdownPos.maxHeight}px`,
          }}
        >
          {!typedSinceOpen ? (
            <div style={{ borderBottom: "1px solid #f3f4f6", padding: "0.25rem 0.625rem", fontSize: "11px", color: "#6b7280" }}>
              {lookupUnavailable && unavailableText
                ? unavailableText
                : lookupLoading
                  ? loadingCopy
                  : helperCopy}
            </div>
          ) : null}
          {filtered.length > 0 ? filtered.map((option) => (
            <button
              key={`${id}-${option.code}`}
              type="button"
              role="option"
              onMouseDown={(e) => {
                e.preventDefault();
                setTypedSinceOpen(false);
                setInputValue(option.displayValue);
                onChangeCode(option.code);
                onChangeOption?.(option);
                setOpen(false);
              }}
              style={{
                width: "100%",
                padding: "0.375rem 0.625rem",
                textAlign: "left",
                fontSize: "12px",
                color: "#111827",
                backgroundColor: "transparent",
                border: "none",
                cursor: "pointer",
                ...optionTextStyle,
              }}
            >
              {option.displayValue}
            </button>
          )) : (
            <div style={{ padding: "0.375rem 0.625rem", fontSize: "12px", color: "#6b7280" }}>{emptyMatchText}</div>
          )}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}