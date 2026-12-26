"use client";

import { useRef, useState } from "react";
import { createPortal } from "react-dom";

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
  /**
   * Phase 5E.2B: renders the label and switch as `display: contents` so
   * they become two direct cells of the parent's own `[label | switch]`
   * grid, instead of this component's own self-contained inline-flex box
   * -- this is what lets several stacked toggles with different-width
   * labels (e.g. "Not applicable" vs "Omit") share one right-aligned
   * switch column. Only AnswerStateActions sets this; every other call
   * site renders NaToggle standalone (not stacked against a sibling with a
   * different-width label) and keeps the original self-contained layout
   * unchanged, so none of those existing placements shift.
   */
  gridLayout?: boolean;
};

/**
 * N/A toggle. When allowed = false, renders the same control inert and
 * shows a tooltip on hover/focus instead of hiding it. Layout/size is
 * identical between the enabled and disabled variants.
 */
export function NaToggle({ allowed, checked, onChange, disabled, disabledTitle, gridLayout = false }: NaToggleProps) {
  const [showTip, setShowTip] = useState(false);
  const [tipPosition, setTipPosition] = useState<{ top: number; left: number } | null>(null);
  // In gridLayout mode the ref lives on the switch wrapper rather than the
  // <label> -- the label is `display: contents` there (no box of its own,
  // so getBoundingClientRect() on it would return a degenerate rect), while
  // the switch wrapper is still a real, correctly-positioned box either way.
  const labelRef = useRef<HTMLLabelElement | null>(null);
  const switchRef = useRef<HTMLDivElement | null>(null);
  const policyDisabled = !allowed;
  const isVisuallyDisabled = policyDisabled || disabled === true;

  const openTip = () => {
    const rect = (gridLayout ? switchRef.current : labelRef.current)?.getBoundingClientRect();
    if (rect) {
      setTipPosition({ top: rect.bottom + 4, left: rect.left });
    }
    setShowTip(true);
  };
  const closeTip = () => setShowTip(false);

  const tooltip = policyDisabled && showTip && tipPosition
    ? createPortal(
        <div
          id="na-toggle-disabled-tip"
          role="tooltip"
          style={{ position: "fixed", top: tipPosition.top, left: tipPosition.left }}
          className="z-50 w-max max-w-[220px] rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] leading-snug text-white shadow-lg"
        >
          {NA_TOOLTIP_TEXT}
        </div>,
        document.body,
      )
    : null;

  const switchNode = (
    <>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          if (policyDisabled) return;
          onChange(e.target.checked);
        }}
        onClick={policyDisabled ? (e) => e.preventDefault() : undefined}
        onFocus={policyDisabled ? openTip : undefined}
        onBlur={policyDisabled ? closeTip : undefined}
        disabled={!policyDisabled && disabled === true}
        title={!policyDisabled && disabled === true ? disabledTitle : undefined}
        aria-disabled={policyDisabled || undefined}
        aria-describedby={policyDisabled ? "na-toggle-disabled-tip" : undefined}
        className="sr-only peer"
      />
      <div
        className={[
          "h-6 w-10 xl:h-5 xl:w-9 rounded-full border transition-colors duration-150",
          checked ? "border-[#1D6340] bg-[#1D6340]" : "border-[#86908A] bg-white",
          isVisuallyDisabled ? "opacity-50" : "",
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#1D6F86]",
        ].join(" ")}
      />
      <div
        className={[
          "absolute left-[3px] top-[3px] h-4 w-4 xl:h-3.5 xl:w-3.5 rounded-full shadow transition-transform duration-150",
          checked ? "translate-x-[18px] xl:translate-x-[16px] bg-white" : "bg-[#566059]",
          isVisuallyDisabled ? "opacity-50" : "",
        ].join(" ")}
      />
    </>
  );

  if (gridLayout) {
    return (
      <label className="contents" onMouseEnter={policyDisabled ? openTip : undefined} onMouseLeave={policyDisabled ? closeTip : undefined}>
        <span
          className={[
            "justify-self-end whitespace-nowrap text-right text-[13px] leading-[18px] transition-colors select-none",
            checked ? "font-medium text-[#19201C]" : "font-normal text-[#566059]",
            isVisuallyDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
          ].join(" ")}
        >
          Not applicable
        </span>
        <div ref={switchRef} className={["relative z-0 justify-self-end xl:min-h-[24px]", isVisuallyDisabled ? "cursor-not-allowed" : "cursor-pointer"].join(" ")}>
          {switchNode}
        </div>
        {tooltip}
      </label>
    );
  }

  return (
    <label
      ref={labelRef}
      className={[
        "relative z-0 inline-flex items-center gap-2.5 shrink-0 whitespace-nowrap select-none xl:min-h-[24px]",
        isVisuallyDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
      ].join(" ")}
      onMouseEnter={policyDisabled ? openTip : undefined}
      onMouseLeave={policyDisabled ? closeTip : undefined}
    >
      <span className={["text-[13px] leading-[18px] transition-colors", checked ? "font-medium text-[#19201C]" : "font-normal text-[#566059]"].join(" ")}>Not applicable</span>
      <div className="relative">
        {switchNode}
      </div>
      {tooltip}
    </label>
  );
}

export type OmitToggleProps = {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Non-policy disable reason (parity with NaToggle's `disabled`). */
  disabled?: boolean;
  disabledTitle?: string;
  /** Phase 5E.2B: see NaToggleProps.gridLayout -- same meaning here. */
  gridLayout?: boolean;
};

/**
 * Direct Omit toggle -- visually the same switch family as NaToggle (same
 * size/color, blue when active), deliberately not red: Omit is an answer
 * state, not a destructive action. Unlike NaToggle there is no policy-
 * disabled/tooltip variant here -- AnswerStateActions simply does not
 * render this component at all when allowOmit is false (Phase 3: policy-
 * disallowed actions are omitted, not shown inert).
 */
export function OmitToggle({ checked, onChange, disabled, disabledTitle, gridLayout = false }: OmitToggleProps) {
  const switchNode = (
    <>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => {
          if (disabled) return;
          onChange(e.target.checked);
        }}
        disabled={disabled}
        title={disabled ? disabledTitle : undefined}
        className="sr-only peer"
      />
      <div
        className={[
          "h-6 w-10 xl:h-5 xl:w-9 rounded-full border transition-colors duration-150",
          checked ? "border-[#1D6340] bg-[#1D6340]" : "border-[#86908A] bg-white",
          disabled ? "opacity-50" : "",
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#1D6F86]",
        ].join(" ")}
      />
      <div
        className={[
          "absolute left-[3px] top-[3px] h-4 w-4 xl:h-3.5 xl:w-3.5 rounded-full shadow transition-transform duration-150",
          checked ? "translate-x-[18px] xl:translate-x-[16px] bg-white" : "bg-[#566059]",
          disabled ? "opacity-50" : "",
        ].join(" ")}
      />
    </>
  );

  if (gridLayout) {
    return (
      <label className="contents">
        <span
          className={[
            "justify-self-end whitespace-nowrap text-right text-[13px] leading-[18px] transition-colors select-none",
            checked ? "font-medium text-[#19201C]" : "font-normal text-[#566059]",
            disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
          ].join(" ")}
        >
          Omit
        </span>
        <div className={["relative justify-self-end xl:min-h-[24px]", disabled ? "cursor-not-allowed" : "cursor-pointer"].join(" ")}>
          {switchNode}
        </div>
      </label>
    );
  }

  return (
    <label
      className={[
        "relative inline-flex items-center gap-2.5 shrink-0 whitespace-nowrap select-none xl:min-h-[24px]",
        disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
      ].join(" ")}
    >
      <span className={["text-[13px] leading-[18px] transition-colors", checked ? "font-medium text-[#19201C]" : "font-normal text-[#566059]"].join(" ")}>Omit</span>
      <div className="relative">
        {switchNode}
      </div>
    </label>
  );
}

export type AnswerStateActionsProps = {
  /** answer_state_policy.allow_na. Resolved by the caller via getAnswerStatePolicy -- this component never resolves policy itself. */
  allowNa?: boolean;
  /** answer_state_policy.allow_omit. */
  allowOmit?: boolean;
  isNa?: boolean;
  isOmitted?: boolean;
  onToggleNa?: (next: boolean) => void;
  /**
   * Caller keeps ownership of any sensitive-confirm branching (e.g. showing
   * a confirm step when isNa is true) -- called exactly as the existing
   * callbacks were (the `next` value is intentionally not passed through:
   * every existing callback already recomputes the next state from
   * `isOmitted` itself, so this preserves every current callback unchanged).
   */
  onToggleOmit?: () => void;
  /** Existing non-policy disable reason for the NA toggle (e.g. already Omitted). */
  naDisabled?: boolean;
  /** Existing non-policy disable reason for the Omit toggle. Not currently used by any call site (N/A-active does not disable Omit -- it triggers the confirm flow inside onToggleOmit instead). */
  omitDisabled?: boolean;
  /** Show/hide the NA toggle entirely (independent of policy). Default true. */
  showNa?: boolean;
  /**
   * Opt-in (default false): when N/A is disallowed by policy but the Omit
   * toggle is rendered, show the N/A toggle in NaToggle's existing
   * policy-disabled variant (inert, aria-disabled, existing tooltip)
   * instead of omitting it. Never overrides an explicit showNa={false}, and
   * never renders a lone disabled N/A when Omit is not shown.
   */
  showPolicyDisabledNa?: boolean;
  /**
   * Show/hide the Omit toggle entirely (independent of policy). Default true.
   * Named showMenu for backward compatibility with the 12 call sites
   * migrated in Phase 0A/0B, which already pass this prop to mean "the
   * Omit half of this pair" -- Phase 3 removed the dropdown-menu rendering
   * this prop used to gate, but kept the prop name so none of those call
   * sites needed to change.
   */
  showMenu?: boolean;
  /** @deprecated Vestigial from the Phase 0 dropdown-menu presentation. No longer rendered; kept only so existing call sites that still pass it continue to type-check unchanged. */
  isMenuOpen?: boolean;
  /** @deprecated See isMenuOpen. */
  onToggleMenuOpen?: () => void;
  /** @deprecated See isMenuOpen. */
  menuLabel?: string;
  /** Optional label override -- currently unused now that Omit is a direct toggle rather than a menu row, kept for future use. */
  omitLabels?: { mark: string; unmark: string };
};

/**
 * Phase 3 presentation: policy-gated, directly-visible answer-state
 * controls, stacked vertically -- "Not applicable" then "Omit" -- with NO
 * three-dot menu. A control is omitted entirely (not shown disabled) when
 * its policy disallows it; if neither is allowed, renders nothing (no
 * empty column). Policy resolution, persistence, and confirm-dialog
 * branching all remain exactly where they were in Phase 0 -- this
 * component only decides what to render, never how to persist.
 */
export function AnswerStateActions({
  allowNa = false,
  allowOmit = false,
  isNa = false,
  isOmitted = false,
  onToggleNa = () => {},
  onToggleOmit = () => {},
  naDisabled,
  omitDisabled,
  showNa = true,
  showMenu = true,
  showPolicyDisabledNa = false,
}: AnswerStateActionsProps) {
  const renderOmit = showMenu && allowOmit;
  const renderNa = showNa && (allowNa || (showPolicyDisabledNa && renderOmit));

  if (!renderNa && !renderOmit) return null;

  // Phase 5E.2B: a two-column grid (label | switch) instead of a flex
  // column of independently-sized label+switch pairs -- this is what makes
  // the "Not applicable" and "Omit" switches share exactly the same right
  // edge regardless of their very different label text widths. NaToggle/
  // OmitToggle render their label and switch as `display: contents`
  // children of this grid (see each component) rather than their own
  // inline-flex box.
  return (
    <div className="grid grid-cols-[auto_auto] items-center justify-start gap-x-2.5 gap-y-2">
      {renderNa ? (
        <NaToggle
          allowed={allowNa}
          checked={isNa}
          disabled={naDisabled}
          onChange={onToggleNa}
          gridLayout
        />
      ) : null}

      {renderOmit ? (
        <OmitToggle
          checked={isOmitted}
          disabled={omitDisabled}
          onChange={() => onToggleOmit()}
          gridLayout
        />
      ) : null}
    </div>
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
