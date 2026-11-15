"use client";

import { useState } from "react";

export type RightContextQuestion = {
  /** Not rendered -- used only as a stable key to detect a genuine active-question change (see the composer-draft-clear effect below). */
  questionId: string;
  title: string;
  /**
   * Layer 2 (detailed_guidance_text) only. Never the Layer 1 inline
   * guidance_text shown on the question card itself -- that stays where it
   * is and is not duplicated here. Null/empty shows a distinct, visually
   * secondary "not available yet" fallback instead of silently repeating
   * the inline guidance.
   */
  detailedGuidanceText?: string | null;
};

export type RightContextPanelProps = {
  /** The currently active question's existing title/guidance_text, or null if nothing is active yet. Never fabricated -- only what the caller already has. */
  question: RightContextQuestion | null;
};

const SUGGESTED_PROMPTS = [
  "What does this question mean?",
  "What information do I need?",
  "How should I report this?",
];

/**
 * Phase 5E.3C: splits stored guidance text into its intentional paragraphs
 * (blank-line-separated), normalizing CRLF to LF and trimming surrounding
 * whitespace from each paragraph, without ever producing an empty one. A
 * single-paragraph string (no blank line anywhere) returns a one-item array,
 * so that case renders exactly as before. Pure string splitting -- no
 * Markdown, no HTML, no stored-content changes.
 */
function splitIntoParagraphs(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

function GuidanceSection({ question }: { question: RightContextQuestion | null }) {
  if (!question) {
    return (
      <div>
        <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Guidance</div>
        <div className="mt-2 text-xs text-gray-600">Select a question to see guidance.</div>
      </div>
    );
  }

  const paragraphs = question.detailedGuidanceText ? splitIntoParagraphs(question.detailedGuidanceText) : [];

  return (
    <div>
      {/* No technical code/datapoint label here by design -- the panel starts directly with the question title. */}
      <div className="text-sm font-semibold leading-snug text-gray-900">
        {question.title}
      </div>

      <div className="mt-3 text-xs font-semibold uppercase tracking-wide text-gray-500">Guidance</div>
      {paragraphs.length > 0 ? (
        <div className="mt-1.5 space-y-2 text-xs leading-5 text-gray-600">
          {paragraphs.map((paragraph, index) => (
            // Intra-paragraph single newlines (if any) still render as line
            // breaks via whitespace-pre-line -- plain CSS, no extra parsing.
            <p key={index} className="whitespace-pre-line">{paragraph}</p>
          ))}
        </div>
      ) : (
        <div className="mt-1.5 text-xs italic leading-5 text-gray-400">Detailed guidance for this question is not available yet.</div>
      )}
    </div>
  );
}

function SuggestedQuestionChips({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (prompt: string) => void;
}) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {SUGGESTED_PROMPTS.map((prompt) => (
        <button
          key={prompt}
          type="button"
          disabled={disabled}
          onClick={() => onPick(prompt)}
          className={[
            'rounded-full border px-2.5 py-1 text-[11px] transition-colors',
            disabled
              ? 'cursor-not-allowed border-gray-200 bg-gray-50 text-gray-400'
              : 'border-[#1D6F86]/20 bg-[#1D6F86]/[0.07] text-[#1D6F86] hover:bg-[#1D6F86]/[0.12]',
          ].join(' ')}
        >
          {prompt}
        </button>
      ))}
    </div>
  );
}

function QuestionComposer({
  disabled,
  value,
  onChange,
}: {
  disabled: boolean;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div className="mt-2 flex items-center gap-1.5">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        placeholder={disabled ? "Select a question first…" : "Ask about this question…"}
        rows={1}
        className="min-h-10 min-w-0 flex-1 resize-none rounded-full border border-gray-200 bg-white px-4 py-2.5 text-xs leading-snug text-gray-900 placeholder:text-gray-400 disabled:bg-gray-50 disabled:text-gray-400"
      />
      {/* Not functional yet -- real AI integration is a later phase. Always disabled; styled with a muted lagoon identity rather than full-strength color, so it does not imply a working send action. */}
      <button
        type="button"
        disabled
        title="Coming soon"
        className="inline-flex h-10 w-10 shrink-0 cursor-not-allowed items-center justify-center rounded-full border border-[#1D6F86]/20 bg-[#1D6F86]/[0.06] text-[#1D6F86]/40"
        aria-label="Send (coming soon)"
      >
        <span aria-hidden="true">↑</span>
      </button>
    </div>
  );
}

/**
 * Phase 4B: adds the "Ask about this question" UI foundation (suggested
 * prompts + composer) beside the existing Guidance section. Everything
 * here is local, presentational UI state -- no request is ever sent, no
 * answer is ever fabricated, and Send stays permanently disabled until a
 * real AI integration phase. No persistence, no backend calls.
 */
export function RightContextPanel({ question }: RightContextPanelProps) {
  const [draft, setDraft] = useState("");
  const hasActiveQuestion = question !== null;

  // Clear the draft when the active question genuinely changes (new
  // questionId), not merely when an unrelated re-render produces a new
  // `question` object for the same question. Adjusted during render
  // (React's recommended "reset state on prop change" pattern) rather
  // than in an effect, to avoid an extra cascading render.
  const currentQuestionId = question?.questionId ?? null;
  const [lastQuestionId, setLastQuestionId] = useState(currentQuestionId);
  if (currentQuestionId !== lastQuestionId) {
    setLastQuestionId(currentQuestionId);
    setDraft("");
  }

  return (
    <div className="text-sm">
      <GuidanceSection question={question} />

      <div className="my-4 border-t border-gray-100" />

      <div>
        <div className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#1D6F86]/10 text-[9px] font-bold text-[#1D6F86]"
          >
            ?
          </span>
          <span className="border-b border-dashed border-[#1D6F86]/30 pb-0.5 text-sm font-semibold text-[#1D6F86]">
            Ask about this question
          </span>
        </div>

        {!hasActiveQuestion ? (
          <div className="mt-2 text-xs text-gray-600">Select a question to ask about it.</div>
        ) : null}

        {hasActiveQuestion ? (
          <div className="mt-3 text-[11px] text-gray-500">Suggested questions</div>
        ) : null}

        <SuggestedQuestionChips
          disabled={!hasActiveQuestion}
          onPick={(prompt) => {
            if (!hasActiveQuestion) return;
            setDraft(prompt);
          }}
        />

        <QuestionComposer
          disabled={!hasActiveQuestion}
          value={draft}
          onChange={setDraft}
        />
      </div>
    </div>
  );
}
