"use client";

import type { ReactNode } from "react";
import { NaToggle, OmitToggle } from "@/components/vsme/AnswerStateControls";
import { QuestionStatusIcon, type QuestionStatus } from "@/components/vsme/QuestionStatusIcon";

/**
 * B3 visual redesign, Phase 2 -- desktop (xl) presentation of the eight
 * derived GHG datapoints as two groups (Scope 1 + 2, Scope 1 + 2 + 3), each
 * with a Location-based and a Market-based sub-card holding that method's
 * Total emissions and Emissions intensity.
 *
 * Purely presentational. Everything this component shows is computed by the
 * caller from the existing authoritative sources (getB3DerivedPresentation,
 * the persisted-answer models, getAnswerStatePolicy, the existing message
 * constants/classes and the existing toggle callbacks). It never resolves
 * policy, never computes or formats a replacement derived value and never
 * persists anything.
 */

export type B3DerivedMetricView = {
  /** The metric's own question id (identity of the datapoint). */
  questionId: string;
  /** Short visual label ("Total emissions" / "Emissions intensity"). */
  label: string;
  /** Full question wording, used as the accessible name. */
  accessibleLabel: string;
  /** Status icon, or null to reserve the icon slot without an icon (sync). */
  status: QuestionStatus | null;
  /** Formatted value or the existing em dash; null leaves the value area empty (N/A / Omitted). */
  valueText: string | null;
  /** True for the em dash (not computable / synchronizing). */
  valueMuted: boolean;
  /** Short unit shown beside the value (totals only); wraps below the value when space is short. */
  inlineUnit: string | null;
  /** Full-width lines below the value/control row (unit row, formula, existing messages). */
  belowLines: Array<{ text: string; className: string }>;
  allowNa: boolean;
  allowOmit: boolean;
  isNa: boolean;
  isOmitted: boolean;
  /** Existing non-policy disable reason for N/A (Omitted). */
  naDisabled: boolean;
  onToggleNa: (next: boolean) => void;
  onToggleOmit: () => void;
  /** The existing Omit-while-N/A confirmation popover, or null. Anchored below the value row. */
  confirmPopover: ReactNode;
};

export type B3DerivedSubCardView = {
  method: "location" | "market";
  heading: string;
  total: B3DerivedMetricView | null;
  intensity: B3DerivedMetricView | null;
};

export type B3DerivedGroupView = {
  key: string;
  title: string;
  subCards: B3DerivedSubCardView[];
};

function CalculatorIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-[#566059]">
      <rect width="16" height="20" x="4" y="2" rx="2" />
      <line x1="8" x2="16" y1="6" y2="6" />
      <line x1="16" x2="16" y1="14" y2="18" />
      <path d="M16 10h.01" />
      <path d="M12 10h.01" />
      <path d="M8 10h.01" />
      <path d="M12 14h.01" />
      <path d="M8 14h.01" />
      <path d="M12 18h.01" />
      <path d="M8 18h.01" />
    </svg>
  );
}

/** Inert, invisible stand-in with the exact footprint of one label+switch row (policy-hidden control). */
function ReservedToggleSlot({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden="true" className="invisible justify-self-end whitespace-nowrap text-[13px] leading-[18px]">{label}</span>
      <span aria-hidden="true" className="invisible h-5 w-9 xl:min-h-[24px]" />
    </>
  );
}

/**
 * N/A above Omit, using the existing toggles in the same two-column
 * (label | switch) grid AnswerStateActions uses, so dimensions, colours,
 * tooltip and disabled semantics are identical. Unlike AnswerStateActions,
 * a policy-disallowed N/A is shown as the existing policy-disabled NaToggle
 * (inert, aria-disabled, existing tooltip) so N/A and Omit are always
 * visible together. Its onChange is a no-op, so a policy-disallowed N/A can
 * never be persisted from here.
 */
function SwitchStack({ metric }: { metric: B3DerivedMetricView }) {
  return (
    <div className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-2.5 gap-y-2">
      {metric.allowNa ? (
        <NaToggle allowed checked={metric.isNa} disabled={metric.naDisabled} onChange={metric.onToggleNa} gridLayout />
      ) : (
        <NaToggle allowed={false} checked={metric.isNa} onChange={() => {}} gridLayout />
      )}
      {metric.allowOmit ? (
        <OmitToggle checked={metric.isOmitted} onChange={() => metric.onToggleOmit()} gridLayout />
      ) : (
        <ReservedToggleSlot label="Omit" />
      )}
    </div>
  );
}

/**
 * One metric = three rows of the parent sub-card's subgrid (header, value
 * row, below block), so the same rows of neighbouring sub-cards share their
 * heights and the switch stacks line up.
 */
/**
 * Guidance (Phase 3B): each of the metric's three real row elements carries
 * the metric's own question id as data-question-id -- the existing
 * convention the workspace uses for the Guidance alignment target (the
 * first match, i.e. the header row) and for background-click protection --
 * and activates it on click or keyboard focus through the caller's existing
 * setActiveQuestionId. No new tab stops: only the existing switches are
 * focusable.
 */
// Explicit subgrid rows for each metric (header, value row, below block).
// Every sub-card child is explicitly placed so the optional active overlay
// (also explicitly placed, spanning the same three rows) can overlap them
// without disturbing auto-placement.
const METRIC_ROWS = {
  total: { header: "row-start-2", value: "row-start-3", below: "row-start-4", overlay: "row-start-2 row-span-3" },
  intensity: { header: "row-start-6", value: "row-start-7", below: "row-start-8", overlay: "row-start-6 row-span-3" },
} as const;

function MetricRows({
  metric,
  slot,
  isActive,
  onActivateQuestion,
}: {
  metric: B3DerivedMetricView | null;
  slot: keyof typeof METRIC_ROWS;
  isActive: boolean;
  onActivateQuestion: (questionId: string) => void;
}) {
  const rows = METRIC_ROWS[slot];
  if (!metric) {
    return (
      <>
        <div aria-hidden="true" className={`col-start-1 ${rows.header}`} />
        <div aria-hidden="true" className={`col-start-1 ${rows.value}`} />
        <div aria-hidden="true" className={`col-start-1 ${rows.below}`} />
      </>
    );
  }
  const activate = () => onActivateQuestion(metric.questionId);
  return (
    <>
      <div
        data-question-id={metric.questionId}
        onClick={activate}
        onFocusCapture={activate}
        className={`col-start-1 ${rows.header} grid grid-cols-[16px_minmax(0,1fr)] items-start gap-x-2`}
      >
        <span className="flex h-5 w-4 items-center">
          {metric.status ? <QuestionStatusIcon status={metric.status} size={16} /> : null}
        </span>
        <span className="text-sm font-medium leading-5 text-[#19201C]">
          <span aria-hidden="true">{metric.label}</span>
          <span className="sr-only">{metric.accessibleLabel}</span>
        </span>
      </div>
      {/* Value row: the value takes the free width and is vertically centred
          on the switch stack. flex-basis 0 + the value's min-content width
          means the stack only wraps below (right-aligned) when the
          unsplittable number itself does not fit beside it; the short unit
          wraps under the number first. */}
      <div
        role="group"
        aria-label={metric.accessibleLabel}
        className={`col-start-1 ${rows.value} relative mt-1 ml-6 flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2`}
        data-question-id={metric.questionId}
        onClick={activate}
        onFocusCapture={activate}
      >
        {/* min-h-14 = the N/A + Omit stack (2 x 24px + 8px gap), so the row
            keeps the same height in every answer state. */}
        <div className="flex min-h-[22px] flex-[1_1_0%] flex-wrap items-baseline gap-x-1">
          {metric.valueText !== null ? (
            <span className={["whitespace-nowrap text-[16px] font-semibold leading-[22px] tabular-nums", metric.valueMuted ? "text-slate-400" : "text-[#19201C]"].join(" ")}>
              {metric.valueText}
            </span>
          ) : null}
          {/* Same visibility as the existing total cards: the unit accompanies
              the value or the em dash, and is absent when N/A / Omitted. */}
          {metric.valueText !== null && metric.inlineUnit ? (
            <span className="whitespace-nowrap text-xs text-gray-500">{metric.inlineUnit}</span>
          ) : null}
        </div>
        <div className="ml-auto">
          <SwitchStack metric={metric} />
        </div>
        {metric.confirmPopover}
      </div>
      <div className={`col-start-1 ${rows.below} ml-6 mt-0.5`} data-question-id={metric.questionId} onClick={activate} onFocusCapture={activate}>
        {metric.belowLines.map((line, i) => (
          <div key={i} className={line.className}>{line.text}</div>
        ))}
      </div>
      {/* Active highlight for this metric only (existing active colours).
          Rendered only while active; explicitly placed over the metric's
          own three rows with negative margins (6px around), border only,
          pointer-events-none and no content, so it contributes nothing to
          track sizing -- selection never changes heights or alignment. */}
      {isActive ? (
        <div
          aria-hidden="true"
          className={`pointer-events-none col-start-1 ${rows.overlay} -mx-1.5 -my-1.5 rounded-md border border-[#1D6340] shadow-[0_0_0_3px_#E3F0E8]`}
        />
      ) : null}
    </>
  );
}

function SubCard({
  subCard,
  column,
  activeQuestionId,
  onActivateQuestion,
}: {
  subCard: B3DerivedSubCardView;
  column: 1 | 2;
  activeQuestionId: string | null;
  onActivateQuestion: (questionId: string) => void;
}) {
  // Metric-level active highlight (see MetricRows); the sub-card itself
  // stays neutral.
  const isTotalActive = activeQuestionId !== null && subCard.total?.questionId === activeQuestionId;
  const isIntensityActive = activeQuestionId !== null && subCard.intensity?.questionId === activeQuestionId;
  return (
    <section
      aria-label={subCard.heading}
      className={[
        "row-span-8 row-start-1 grid grid-rows-subgrid rounded-md border border-gray-200 bg-[#F3F5F7] px-3 py-2.5",
        column === 1 ? "col-start-1" : "col-start-2",
      ].join(" ")}
    >
      <div className="col-start-1 row-start-1 mb-2.5 border-b border-gray-200 pb-2 text-[15px] font-semibold leading-[22px] text-[#19201C]">{subCard.heading}</div>
      <MetricRows metric={subCard.total} slot="total" isActive={isTotalActive} onActivateQuestion={onActivateQuestion} />
      <div aria-hidden="true" className={["col-start-1 row-start-5", subCard.total && subCard.intensity ? "my-2.5 h-px bg-gray-200" : ""].filter(Boolean).join(" ")} />
      <MetricRows metric={subCard.intensity} slot="intensity" isActive={isIntensityActive} onActivateQuestion={onActivateQuestion} />
    </section>
  );
}

export function B3DerivedGroup({
  group,
  indicatorLabel,
  activeQuestionId,
  onActivateQuestion,
}: {
  group: B3DerivedGroupView;
  indicatorLabel: string;
  /** The workspace's existing active-question id (read only). */
  activeQuestionId: string | null;
  /** The workspace's existing setActiveQuestionId. */
  onActivateQuestion: (questionId: string) => void;
}) {
  if (group.subCards.length === 0) return null;
  return (
    <div>
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <div className="text-sm font-semibold text-[#19201C]">{group.title}</div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs text-slate-500">
          <CalculatorIcon />
          <span>{indicatorLabel}</span>
        </div>
      </div>
      <div className="grid grid-cols-2 grid-rows-[repeat(8,auto)] gap-x-3">
        {group.subCards.map((subCard) => (
          <SubCard
            key={subCard.method}
            subCard={subCard}
            column={subCard.method === "location" ? 1 : 2}
            activeQuestionId={activeQuestionId}
            onActivateQuestion={onActivateQuestion}
          />
        ))}
      </div>
    </div>
  );
}
