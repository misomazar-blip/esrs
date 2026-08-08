"use client";

import { useState } from "react";

const NA_TOOLTIP_TEXT = "This question cannot be marked as N/A.";
const OMIT_DISALLOWED_TEXT = "This question cannot be omitted.";

export type NaToggleProps = {
  /** answer_state_policy.allow_na for the affected question(s). */
  allowed: boolean;
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Existing non-policy disable reason (e.g. already Omitted). Only applies when allowed = true. */
  disabled?: boolean;
  /** Native title shown for the `disabled` (non-policy) case only. */
  disabledTitle?: string;
};

/**
 * N/A toggle. When allowed = false, renders the same control inert and
 * shows a tooltip on hover/focus instead of hiding it. Layout/size is
 * identical between the enabled and disabled variants.
 */
export function NaToggle({ allowed, checked, onChange, disabled, disabledTitle }: NaToggleProps) {
  const [showTip, setShowTip] = useState(false);
  const policyDisabled = !allowed;
  const isVisuallyDisabled = policyDisabled || disabled === true;

  return (
    <label
      className={[
        "relative z-0 inline-flex items-center gap-2 shrink-0 whitespace-nowrap select-none",
        isVisuallyDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
      ].join(" ")}
      onMouseEnter={policyDisabled ? () => setShowTip(true) : undefined}
      onMouseLeave={policyDisabled ? () => setShowTip(false) : undefined}
    >
      <span className="text-xs font-normal text-gray-500">Not applicable</span>
      <div className="relative">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => {
            if (policyDisabled) return;
            onChange(e.target.checked);
          }}
          onClick={policyDisabled ? (e) => e.preventDefault() : undefined}
          onFocus={policyDisabled ? () => setShowTip(true) : undefined}
          onBlur={policyDisabled ? () => setShowTip(false) : undefined}
          disabled={!policyDisabled && disabled === true}
          title={!policyDisabled && disabled === true ? disabledTitle : undefined}
          aria-disabled={policyDisabled || undefined}
          aria-describedby={policyDisabled ? "na-toggle-disabled-tip" : undefined}
          className="sr-only peer"
        />
        <div
          className={[
            "h-4 w-8 rounded-full transition-colors",
            checked ? "bg-blue-600" : "bg-gray-300",
            isVisuallyDisabled ? "opacity-50" : "",
          ].join(" ")}
        />
        <div
          className={[
            "absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform",
            checked ? "translate-x-4" : "",
            isVisuallyDisabled ? "opacity-50" : "",
          ].join(" ")}
        />
      </div>
      {policyDisabled && showTip ? (
        <div
          id="na-toggle-disabled-tip"
          role="tooltip"
          className="absolute left-0 top-full z-50 mt-1 w-max max-w-[220px] rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] leading-snug text-white shadow-lg"
        >
          {NA_TOOLTIP_TEXT}
        </div>
      ) : null}
    </label>
  );
}

export type OmitMenuActionProps = {
  /** answer_state_policy.allow_omit for the affected question(s). */
  allowed: boolean;
  isOmitted: boolean;
  onToggle: () => void;
  /** Optional override for the enabled action labels. */
  labels?: { mark: string; unmark: string };
};

/**
 * Content of the question options ("...") dropdown for the Omit action.
 * The dropdown itself must always render regardless of `allowed` (the menu
 * is a general-purpose place for future question-level actions); only this
 * row changes between an interactive action and a non-interactive notice.
 */
export function OmitMenuAction({ allowed, isOmitted, onToggle, labels }: OmitMenuActionProps) {
  if (!allowed) {
    return (
      <div className="cursor-default select-none px-3 py-2 text-left text-xs text-gray-400">
        {OMIT_DISALLOWED_TEXT}
      </div>
    );
  }

  const markLabel = labels?.mark ?? "Mark as sensitive/confidential";
  const unmarkLabel = labels?.unmark ?? "Unmark as sensitive/confidential";

  return (
    <button
      type="button"
      onClick={onToggle}
      className="block w-full rounded px-3 py-2 text-left text-xs text-gray-700 hover:bg-gray-50"
    >
      {isOmitted ? unmarkLabel : markLabel}
    </button>
  );
}
