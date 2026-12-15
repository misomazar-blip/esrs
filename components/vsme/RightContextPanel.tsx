"use client";

import { useLayoutEffect, useRef, useState } from "react";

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

// Composer auto-grow: matches the textarea's own typography (13/18, see its
// className) -- 18px line-height x 7 visible lines + the existing py-1.5
// (6px top + 6px bottom = 12px) vertical padding. `scrollHeight` already
// includes that padding regardless of box-sizing, so this is compared
// directly against it with no separate padding math at measurement time.
const COMPOSER_LINE_HEIGHT_PX = 18;
const COMPOSER_MAX_VISIBLE_LINES = 7;
const COMPOSER_VERTICAL_PADDING_PX = 12;
const COMPOSER_MAX_HEIGHT_PX = COMPOSER_LINE_HEIGHT_PX * COMPOSER_MAX_VISIBLE_LINES + COMPOSER_VERTICAL_PADDING_PX;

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

// Guidance panel visual refinement: icons reused verbatim (paths/strokes)
// from the approved handoff's assets/*.svg, inlined rather than imported so
// the panel has no new static-file dependency. All decorative (aria-hidden).
function BookIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#1D6F86" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d="M2 3.2c2.2-.6 4.2-.3 6 1v9c-1.8-1.3-3.8-1.6-6-1z" />
      <path d="M14 3.2c-2.2-.6-4.2-.3-6 1v9c1.8-1.3 3.8-1.6 6-1z" />
    </svg>
  );
}

function SparkIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="#1D6F86" aria-hidden="true" className="shrink-0">
      <path d="M6.5 1.5l1.2 3.3a2 2 0 0 0 1.2 1.2l3.3 1.2-3.3 1.2a2 2 0 0 0-1.2 1.2l-1.2 3.3-1.2-3.3a2 2 0 0 0-1.2-1.2L1 7.2l3.1-1.2a2 2 0 0 0 1.2-1.2z" />
      <path d="M12.5 9.8l.5 1.4a1 1 0 0 0 .6.6l1.4.5-1.4.5a1 1 0 0 0-.6.6l-.5 1.4-.5-1.4a1 1 0 0 0-.6-.6l-1.4-.5 1.4-.5a1 1 0 0 0 .6-.6z" opacity=".75" />
    </svg>
  );
}

// Disabled-state send arrow -- the button never becomes enabled in this
// phase (AI submission is a later, separately approved task), so this is
// the only variant used; stroke matches the handoff's `send-disabled-icon`
// token (#A9B0BA) rather than the enabled-state white.
function SendArrowIconDisabled() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="#A9B0BA" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 11.5v-9M3.2 6.2L7 2.5l3.8 3.7" />
    </svg>
  );
}

function GuidanceHeading() {
  // Real heading element; uppercase is CSS-only -- the DOM text stays
  // "Guidance", matching the handoff's accessibility requirement.
  return (
    <h2 className="flex items-center gap-1.5 text-[13px] font-semibold uppercase leading-[18px] tracking-[0.04em] text-[#1D6F86]">
      <BookIcon />
      Guidance
    </h2>
  );
}

function GuidanceBody({ question }: { question: RightContextQuestion }) {
  const paragraphs = question.detailedGuidanceText ? splitIntoParagraphs(question.detailedGuidanceText) : [];

  return (
    <div>
      <h3 className="mt-2 text-[14px] font-semibold leading-5 text-[#141915]">{question.title}</h3>
      {paragraphs.length > 0 ? (
        <div className="mt-1 space-y-2 text-[13px] leading-5 text-[#3F4A44]">
          {paragraphs.map((paragraph, index) => (
            // Intra-paragraph single newlines (if any) still render as line
            // breaks via whitespace-pre-line -- plain CSS, no extra parsing.
            <p key={index} className="whitespace-pre-line">{paragraph}</p>
          ))}
        </div>
      ) : (
        <div className="mt-1 text-[13px] italic leading-5 text-[#99A1AF]">Detailed guidance for this question is not available yet.</div>
      )}
    </div>
  );
}

function SuggestedQuestionChips({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      {SUGGESTED_PROMPTS.map((prompt) => (
        <button
          key={prompt}
          type="button"
          onClick={() => onPick(prompt)}
          className="inline-flex min-h-[30px] max-w-full items-center whitespace-normal break-words rounded-lg border border-[#D1D5DB] bg-white px-2.5 py-1 text-left text-[13px] leading-[18px] text-[#3F4A44] transition-colors hover:border-[#BCD8E0] hover:bg-[#EFF6F8] hover:text-[#141915] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-[#1D6F86]/20 focus-visible:border-[#1D6F86] active:border-[#1D6F86] active:bg-[#E1EEF2] active:text-[#141915]"
        >
          {prompt}
        </button>
      ))}
    </div>
  );
}

function QuestionComposer({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-grow: re-measured whenever the draft changes (typing, pasting,
  // deleting, a chip pick, or the question-switch reset to ""), so growth,
  // shrinkage and the one-line reset all go through this one place.
  // Resetting height to "auto" before reading scrollHeight is required --
  // otherwise scrollHeight would reflect the *previous* explicit height
  // instead of the content's real natural height, so it could never shrink.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(el.scrollHeight, COMPOSER_MAX_HEIGHT_PX);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > COMPOSER_MAX_HEIGHT_PX ? "auto" : "hidden";
  }, [value]);

  return (
    <div className="flex min-h-[36px] items-end gap-2 rounded-lg border border-[#D1D5DB] bg-white p-[3px] pl-3 transition-colors focus-within:border-[#1D6F86] focus-within:ring-[3px] focus-within:ring-[#1D6F86]/20 hover:border-[#9CA3AF]">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Ask about this question…"
        aria-label="Ask about this question"
        rows={1}
        // Shift+Enter / Enter both already insert a newline natively (plain
        // textarea, no keydown handler intercepting them, no surrounding
        // form to implicitly submit) -- multiline input needs no extra code.
        className="min-w-0 flex-1 resize-none border-0 bg-transparent py-1.5 text-[13px] leading-[18px] text-[#141915] placeholder:text-[#6A7282] focus:outline-none focus:ring-0"
        style={{ maxHeight: COMPOSER_MAX_HEIGHT_PX }}
      />
      {/* Not functional yet -- real AI integration is a later phase. Always
          disabled; the disabled-state colours from the handoff are used
          unconditionally (not just when the draft is empty), since this
          control never becomes enabled in this phase regardless of draft
          content. */}
      <button
        type="button"
        disabled
        title="Coming soon"
        aria-label="Send (coming soon)"
        className="inline-flex h-7 w-7 shrink-0 cursor-not-allowed items-center justify-center rounded-md bg-[#EEF0F2]"
      >
        <SendArrowIconDisabled />
      </button>
    </div>
  );
}

function EmptyGuidancePanel() {
  // Follow-up refinement: primary/secondary lines now reuse the exact
  // typography (size, weight, colour, line height) and spacing rhythm
  // (mt-2 / mt-1) of the selected-question title and guidance body in
  // GuidanceBody above -- same tokens, same gaps, no separate icon tile or
  // reserved space, so natural height still falls out of normal flow.
  return (
    <aside aria-label="Guidance" className="p-4">
      <GuidanceHeading />
      <p className="mt-2 text-[14px] font-semibold leading-5 text-[#141915]">Select a question to see guidance</p>
      <p className="mt-1 text-[13px] leading-5 text-[#3F4A44]">Explore detailed explanations or ask the AI assistant for help with your answer.</p>
    </aside>
  );
}

/**
 * Phase 4B: adds the "Ask about this question" UI foundation (suggested
 * prompts + composer) beside the existing Guidance section. Everything
 * here is local, presentational UI state -- no request is ever sent, no
 * answer is ever fabricated, and Send stays permanently disabled until a
 * real AI integration phase. No persistence, no backend calls.
 *
 * Guidance panel visual refinement: restyled per the approved Variant A
 * (teal) handoff and split into an independently scrolling region (heading
 * through chips) plus a non-scrolling footer (the composer), so the
 * composer stays reachable at the bottom regardless of guidance length.
 * The scroll region's max-height is owned entirely by the caller (applied
 * to the sticky wrapper this component is rendered inside, in
 * VsmeSectionClient.tsx) -- this component only needs to be a height:100%
 * flex column so that constraint reaches its own children; it never
 * measures the viewport itself.
 */
export function RightContextPanel({ question }: RightContextPanelProps) {
  const [draft, setDraft] = useState("");
  const scrollRegionRef = useRef<HTMLDivElement | null>(null);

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

  // Scroll position resets to the top whenever the active question changes
  // -- a layout effect (not inline during render) because it must run after
  // the new content has actually been committed to the DOM.
  useLayoutEffect(() => {
    scrollRegionRef.current?.scrollTo({ top: 0 });
  }, [currentQuestionId]);

  if (!question) {
    return <EmptyGuidancePanel />;
  }

  return (
    <aside aria-label="Guidance" className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRegionRef}
        tabIndex={0}
        role="region"
        aria-label="Guidance and assistant"
        // Hidden scrollbar (Firefox via inline style, WebKit/Blink via the
        // arbitrary variant, legacy Edge/IE via -ms-overflow-style) without
        // disabling scrolling -- overflow stays auto, so wheel, touchpad
        // and keyboard (arrow keys, Page Up/Down, Home/End, Space) all keep
        // working natively on this focusable scrollable region, and
        // `overflow-y-auto` (not `scroll`) means no internal scroll region
        // exists at all while content fits -- the browser only creates one
        // once content actually overflows. No `overscroll-behavior` is set
        // here (native default is `auto`), so scrolling that reaches this
        // region's own top/bottom edge natively chains to the page, in
        // either direction, the same way it would over any other content.
        style={{ scrollbarWidth: "none" }}
        className="min-h-0 flex-1 overflow-y-auto p-4 pb-0 [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1D6F86]"
      >
        <GuidanceHeading />
        <GuidanceBody question={question} />

        <div className="my-4 border-t border-[#E5E7EB]" />

        <div>
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold leading-[18px] text-[#1D6F86]">
            <SparkIcon />
            Ask about this question
          </h3>

          <SuggestedQuestionChips onPick={(prompt) => setDraft(prompt)} />
        </div>
      </div>

      <div className="shrink-0 px-4 pb-4 pt-2.5">
        <QuestionComposer value={draft} onChange={setDraft} />
      </div>
    </aside>
  );
}
