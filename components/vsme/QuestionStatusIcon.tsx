"use client";

export type QuestionStatus = "answered" | "missing" | "na" | "omitted";

/**
 * Minimal shape this resolver needs -- deliberately a subset of the
 * VsmeSectionClient.tsx `LocalAnswer` type (value_text, value_numeric as a
 * STRING, value_date, value_boolean, na, omitted_sensitive) rather than a
 * new type, so any existing local answer object can be passed in directly
 * with no conversion.
 */
export type QuestionStatusAnswer = {
  value_text?: string | null;
  value_numeric?: string | null;
  value_date?: string | null;
  value_boolean?: boolean | null;
  na?: boolean | null;
  omitted_sensitive?: boolean | null;
} | null | undefined;

const STATUS_LABELS: Record<QuestionStatus, string> = {
  answered: "Answered",
  missing: "Missing",
  na: "Not applicable",
  omitted: "Omitted",
};

/**
 * Phase 6B.1: mirrors the authoritative precedence and "answered" definition
 * already implemented server-side in get_vsme_ctas_for_report_v2's
 * answer_states CTE (verified by reading that SQL directly in the Phase
 * 6B.0 audit) -- Omitted > N/A > Answered > Missing, with empty/whitespace
 * text never counting as answered and numeric 0 / boolean false always
 * counting as answered. This does not compute completion totals, does not
 * decide render/completion scope, and is not a second completion engine --
 * it only labels a single already-fetched answer object for a purely
 * presentational icon. Ordinary questions only: callers must not use this
 * for B4/B7/B8-Country-style special-cased completion items (see the Phase
 * 6B.0 audit) -- none of those are in scope for this B1 pilot.
 */
export function getQuestionStatus(answer: QuestionStatusAnswer): QuestionStatus {
  if (answer?.omitted_sensitive === true) return "omitted";
  if (answer?.na === true) return "na";

  const hasTypedValue =
    (typeof answer?.value_text === "string" && answer.value_text.trim() !== "") ||
    (typeof answer?.value_numeric === "string" && answer.value_numeric.trim() !== "") ||
    (typeof answer?.value_date === "string" && answer.value_date.trim() !== "") ||
    answer?.value_boolean != null;

  return hasTypedValue ? "answered" : "missing";
}

export type QuestionStatusIconProps = {
  status: QuestionStatus;
  className?: string;
  /** Rendered width/height in px. Defaults to the established 18px question-card size. */
  size?: number;
};

/**
 * Pure presentation -- ~18px circle by default, one of four fixed visual
 * variants. Informational only (role="img"), never a tab stop of its own:
 * the question card/row it sits in is already focusable, and `title` gives
 * a native hover/keyboard-accessible tooltip without a new dependency or an
 * extra tab stop per icon.
 *
 * `size` only changes the rendered width/height; the viewBox stays
 * "0 0 18 18" so every internal shape (circle radius, stroke widths) scales
 * uniformly with it -- no separate small-size artwork to keep in sync.
 */
export function QuestionStatusIcon({ status, className, size = 18 }: QuestionStatusIconProps) {
  const label = STATUS_LABELS[status];

  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      style={{ width: size, height: size, minWidth: size }}
      className={["inline-flex shrink-0 items-center justify-center rounded-full leading-none", className ?? ""].join(" ")}
    >
      {/*
        Phase 6B.1A fix: every variant previously drew its outer circle at
        r=9 inside an 18x18 viewBox -- i.e. the circle's (or, for "missing",
        the stroke's outer edge's) boundary landed exactly on the viewBox
        edge with zero margin, which reads as clipped/compressed at this
        size. All four variants now share r=8 (the "missing" ring's stroke
        is centered so its outer edge also lands on r=8), giving a uniform
        1px margin on every side within the same 18x18 footprint -- the
        icon did not get bigger, the drawn circle got a hair smaller.
      */}
      {status === "answered" ? (
        <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="#1D6340" />
          <path d="M5.6 9.2l2.1 2.0L12.3 6.7" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
      ) : status === "na" ? (
        <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="#86908A" />
          <rect x="5.8" y="8.3" width="6.4" height="1.4" rx="0.7" fill="#FFFFFF" />
        </svg>
      ) : status === "omitted" ? (
        <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r="8" fill="#86908A" />
          {/* Shackle drawn with a quadratic curve (bulges toward its own
              control point, which is unambiguous, unlike an arc
              sweep-flag) so it reliably arches upward and away from the
              body instead of risking an inverted/compressed loop. */}
          <path d="M7.5 8.6V6.6Q9 4.6 10.5 6.6V8.6" stroke="#FFFFFF" strokeWidth="1.2" fill="none" strokeLinecap="round" />
          <rect x="6.4" y="8.6" width="5.2" height="3.8" rx="0.8" fill="#FFFFFF" />
        </svg>
      ) : (
        // missing
        <svg width={size} height={size} viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r="7.25" fill="none" stroke="#566059" strokeWidth="1.5" />
        </svg>
      )}
    </span>
  );
}
