/**
 * CTA.3: client-side consumption of the authoritative per-question
 * completion states published by get_vsme_ctas_for_report_v2 (CTA.2,
 * `sections[].completion_answer_states`).
 *
 * This is NOT a completion engine: it never derives a state from answer
 * values. It only
 * - validates the projection received from the RPC (normalize*),
 * - tracks which projection is current and safe for the viewed report
 *   (reduceCtaCompletionProjection, driven by refreshCta's request
 *   lifecycle), and
 * - resolves one question's published state (resolve*).
 *
 * Every uncertainty (no map, unknown key, malformed entry, unresolved
 * question, an unresolved or failed refresh, another report) resolves to
 * `null` -- "no icon" -- and never to a default Missing state.
 */

export type CtaCompletionAnswerState = 'answered' | 'missing' | 'na' | 'omitted';

/** question_uuid (lower case) -> authoritative state. Null prototype, frozen. */
export type CtaCompletionAnswerStates = Readonly<Record<string, CtaCompletionAnswerState>>;

const VALID_STATES: ReadonlySet<string> = new Set(['answered', 'missing', 'na', 'omitted']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const normalizeQuestionKey = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return UUID_PATTERN.test(key) ? key : null;
};

/**
 * Validates one section's `completion_answer_states`. A value that is not a
 * plain JSON object yields `undefined` (no projection for the section).
 * Inside a valid object every malformed entry (non-UUID key, unknown or
 * non-string state) is dropped on its own, so it produces no icon. Keys that
 * normalize to the same UUID (case / padding variants) are ambiguous: that
 * question is excluded whatever the validity of either value.
 */
export const normalizeCtaCompletionAnswerStates = (raw: unknown): CtaCompletionAnswerStates | undefined => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  // Duplicates are detected on the normalized key BEFORE any state validation.
  const occurrences = new Map<string, number>();
  for (const [rawKey] of entries) {
    const key = normalizeQuestionKey(rawKey);
    if (key) occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
  }
  const states: Record<string, CtaCompletionAnswerState> = Object.create(null);
  for (const [rawKey, rawState] of entries) {
    const key = normalizeQuestionKey(rawKey);
    if (!key || occurrences.get(key) !== 1) continue;
    if (typeof rawState !== 'string' || !VALID_STATES.has(rawState)) continue;
    states[key] = rawState as CtaCompletionAnswerState;
  }
  return Object.freeze(states);
};

/** section_code (upper case) -> its validated states; sections without a valid map are absent. */
export type CtaCompletionSections = Readonly<Record<string, CtaCompletionAnswerStates>>;

export const ctaCompletionSectionsFrom = (
  sections: ReadonlyArray<{ section_code?: unknown; completion_answer_states?: CtaCompletionAnswerStates }>,
): CtaCompletionSections => {
  const codeOf = (section: { section_code?: unknown }) => String(section?.section_code ?? '').trim().toUpperCase();
  // A section code occurring more than once is ambiguous, whatever the
  // validity of either occurrence's map: no projection for that section.
  const occurrences = new Map<string, number>();
  for (const section of sections) {
    const code = codeOf(section);
    if (code) occurrences.set(code, (occurrences.get(code) ?? 0) + 1);
  }
  const result: Record<string, CtaCompletionAnswerStates> = Object.create(null);
  for (const section of sections) {
    const code = codeOf(section);
    if (!code || occurrences.get(code) !== 1) continue;
    if (section.completion_answer_states) result[code] = section.completion_answer_states;
  }
  return Object.freeze(result);
};

/**
 * B8 Phase 3B.2: section_code -> exact synthetic item keys a section may
 * publish in `synthetic_completion_answer_states` (get_vsme_ctas_for_report_v2,
 * Phase 3B.1). Synthetic items carry no question id; every other key is
 * unsupported and dropped.
 */
const SUPPORTED_SYNTHETIC_KEYS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  B8: new Set(['b8_country']),
});

/** synthetic key -> authoritative state. Null prototype, frozen. */
export type CtaSyntheticCompletionAnswerStates = Readonly<Record<string, CtaCompletionAnswerState>>;

/**
 * Validates one section's `synthetic_completion_answer_states`, separately
 * from (and never affecting) its question-level map. A value that is not a
 * plain JSON object yields `undefined`; inside a valid object only the exact
 * supported keys of that section with a valid state are kept.
 */
export const normalizeCtaSyntheticCompletionAnswerStates = (
  sectionCode: unknown,
  raw: unknown,
): CtaSyntheticCompletionAnswerStates | undefined => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const supported = SUPPORTED_SYNTHETIC_KEYS[String(sectionCode ?? '').trim().toUpperCase()];
  const states: Record<string, CtaCompletionAnswerState> = Object.create(null);
  for (const [key, rawState] of Object.entries(raw as Record<string, unknown>)) {
    if (!supported || !supported.has(key)) continue;
    if (typeof rawState !== 'string' || !VALID_STATES.has(rawState)) continue;
    states[key] = rawState as CtaCompletionAnswerState;
  }
  return Object.freeze(states);
};

/** section_code (upper case) -> its validated synthetic states; sections without a valid map are absent. */
export type CtaSyntheticCompletionSections = Readonly<Record<string, CtaSyntheticCompletionAnswerStates>>;

/** Same duplicate-section rejection as ctaCompletionSectionsFrom. */
export const ctaSyntheticCompletionSectionsFrom = (
  sections: ReadonlyArray<{ section_code?: unknown; synthetic_completion_answer_states?: CtaSyntheticCompletionAnswerStates }>,
): CtaSyntheticCompletionSections => {
  const codeOf = (section: { section_code?: unknown }) => String(section?.section_code ?? '').trim().toUpperCase();
  const occurrences = new Map<string, number>();
  for (const section of sections) {
    const code = codeOf(section);
    if (code) occurrences.set(code, (occurrences.get(code) ?? 0) + 1);
  }
  const result: Record<string, CtaSyntheticCompletionAnswerStates> = Object.create(null);
  for (const section of sections) {
    const code = codeOf(section);
    if (!code || occurrences.get(code) !== 1) continue;
    if (section.synthetic_completion_answer_states) result[code] = section.synthetic_completion_answer_states;
  }
  return Object.freeze(result);
};

const NO_SYNTHETIC_SECTIONS: CtaSyntheticCompletionSections = Object.freeze(Object.create(null));

/**
 * The projection the icons may consume, for the report it was published
 * for. `pendingSeq` is the newest admitted, unresolved refreshCta request of
 * that report; `settledSeq` the newest request that published or failed;
 * `failed` marks that the newest settled request failed.
 */
export type CtaCompletionProjectionState = {
  reportId: string | null;
  sections: CtaCompletionSections | null;
  /** Phase 3B.2: synthetic states, published atomically with `sections`. */
  syntheticSections: CtaSyntheticCompletionSections | null;
  pendingSeq: number | null;
  settledSeq: number | null;
  failed: boolean;
};

export const initialCtaCompletionProjection = (reportId: string | null = null): CtaCompletionProjectionState => ({
  reportId,
  sections: null,
  syntheticSections: null,
  pendingSeq: null,
  settledSeq: null,
  failed: false,
});

export type CtaCompletionProjectionEvent =
  /** The viewed report changed: nothing published for another report survives. */
  | { type: 'reset'; reportId: string | null }
  /** refreshCta admitted request `seq` for the viewed report. */
  | { type: 'admit'; reportId: string; seq: number }
  /**
   * Request `seq` succeeded and its snapshot was applied for the viewed
   * report. Accepted only when `seq` is the pending request admitted in
   * the current view (CTA.3a).
   */
  | {
    type: 'publish';
    reportId: string;
    seq: number;
    sections: CtaCompletionSections;
    /** Phase 3B.2: omitted (older RPC / caller) -> no synthetic state. */
    syntheticSections?: CtaSyntheticCompletionSections;
  }
  /** Request `seq` failed (RPC error or thrown); same acceptance rule as publish. */
  | { type: 'fail'; reportId: string; seq: number };

export const reduceCtaCompletionProjection = (
  state: CtaCompletionProjectionState,
  event: CtaCompletionProjectionEvent,
): CtaCompletionProjectionState => {
  if (event.type === 'reset') {
    return state.reportId === event.reportId ? state : initialCtaCompletionProjection(event.reportId);
  }
  const newest = Math.max(state.pendingSeq ?? -Infinity, state.settledSeq ?? -Infinity);
  if (event.type === 'admit') {
    if (state.reportId !== event.reportId) {
      return { ...initialCtaCompletionProjection(event.reportId), pendingSeq: event.seq };
    }
    if (event.seq <= newest) return state;
    return { ...state, pendingSeq: event.seq };
  }
  // publish / fail (CTA.3a): only the exact request admitted in the current
  // view and still pending. A reset clears pendingSeq, so a response of a
  // request admitted before the view changed -- even for the same report
  // after returning to it -- or of a request never admitted in this view
  // (started while another report was viewed) is never accepted; neither is
  // a superseded or an already settled request.
  if (state.reportId !== event.reportId) return state;
  if (state.pendingSeq === null || event.seq !== state.pendingSeq) return state;
  if (event.type === 'publish') {
    return {
      reportId: state.reportId,
      sections: event.sections,
      syntheticSections: event.syntheticSections ?? NO_SYNTHETIC_SECTIONS,
      pendingSeq: null,
      settledSeq: event.seq,
      failed: false,
    };
  }
  return { ...state, pendingSeq: null, settledSeq: event.seq, failed: true };
};

/**
 * The published state of one question, or `null` while the projection is not
 * current and safe for `reportId` (another report, nothing published, a
 * refresh in flight, the newest refresh failed) or when the section / key is
 * absent.
 */
export const resolveCtaCompletionAnswerState = (
  projection: CtaCompletionProjectionState,
  reportId: string | null | undefined,
  sectionCode: string,
  questionId: string | null | undefined,
): CtaCompletionAnswerState | null => {
  if (!reportId || projection.reportId !== reportId) return null;
  if (!projection.sections || projection.pendingSeq !== null || projection.failed) return null;
  const states = projection.sections[String(sectionCode ?? '').trim().toUpperCase()];
  const key = normalizeQuestionKey(questionId);
  if (!states || !key) return null;
  return Object.prototype.hasOwnProperty.call(states, key) ? states[key] : null;
};

/**
 * Phase 3B.2: the published state of one synthetic item (exact key), or
 * `null` under exactly the same conditions as resolveCtaCompletionAnswerState
 * (another report, nothing published, a refresh in flight, the newest refresh
 * failed) or when the section / key is absent.
 */
export const resolveCtaSyntheticCompletionAnswerState = (
  projection: CtaCompletionProjectionState,
  reportId: string | null | undefined,
  sectionCode: string,
  syntheticKey: string,
): CtaCompletionAnswerState | null => {
  if (!reportId || projection.reportId !== reportId) return null;
  if (!projection.sections || !projection.syntheticSections || projection.pendingSeq !== null || projection.failed) return null;
  const states = projection.syntheticSections[String(sectionCode ?? '').trim().toUpperCase()];
  if (!states || typeof syntheticKey !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(states, syntheticKey) ? states[syntheticKey] : null;
};

/**
 * What the summary currently shows for one derived total (the safe,
 * already-decided presentation; this helper never decides it):
 * - 'number': a numeric value is displayed;
 * - 'empty': the em dash is displayed for a total without an answer state;
 * - 'na': the em dash is displayed for a total marked Not applicable;
 * - 'hidden': the value is concealed, replaced by a message, not loaded or
 *   not synchronized -- no icon may be shown.
 */
export type DerivedTotalPresentation = 'number' | 'empty' | 'na' | 'hidden';

/** The em dash the B7 summaries display in place of a value. */
export const DERIVED_TOTAL_PLACEHOLDER = '—';

/**
 * Presentation of a total whose displayed text is already decided (B7 Waste
 * Generated): a displayed value is 'number'; an em dash is 'na' for a total
 * marked N/A, 'hidden' for a total marked Omitted (concealed), else 'empty'.
 */
export const derivedTotalPresentationFromDisplay = (input: {
  displayedText: string;
  na: boolean;
  omitted: boolean;
}): DerivedTotalPresentation => {
  if (input.displayedText !== DERIVED_TOTAL_PLACEHOLDER) return 'number';
  if (input.na) return 'na';
  return input.omitted ? 'hidden' : 'empty';
};

/**
 * Presentation of a total under an existing confidentiality decision (B7
 * Relevant Materials, b7MaterialTotalPresentation): only 'value' shows a
 * value or the em dash; 'na' is N/A; 'omitted' and 'concealed' are hidden.
 */
export const derivedTotalPresentationFromSafeState = (
  safe: 'value' | 'na' | 'omitted' | 'concealed',
  displayedText: string,
): DerivedTotalPresentation => {
  if (safe === 'value') return displayedText !== DERIVED_TOTAL_PLACEHOLDER ? 'number' : 'empty';
  return safe === 'na' ? 'na' : 'hidden';
};

/**
 * The status icon for a derived total: the authoritative state, shown only
 * when it agrees with the displayed presentation. A conflict (for example a
 * displayed number with a published Missing, or an em dash with a published
 * Answered) suppresses the icon instead of reclassifying either side.
 */
export const derivedTotalStatusIcon = (
  authoritative: CtaCompletionAnswerState | null,
  presentation: DerivedTotalPresentation,
): CtaCompletionAnswerState | null => {
  if (authoritative === null || presentation === 'hidden') return null;
  if (presentation === 'number') return authoritative === 'answered' ? authoritative : null;
  if (presentation === 'na') return authoritative === 'na' ? authoritative : null;
  return authoritative === 'missing' ? authoritative : null;
};

/**
 * Presentation-only count of admitted, unsettled operations per report and
 * chain (B7 icons stay suppressed while any of their table's operations is
 * queued or running). Never consulted by persistence.
 */
export type OperationCounts = Readonly<Record<string, number>>;

export const operationCountKey = (reportId: string, chainId: string): string => `${reportId}\u0000${chainId}`;

export const operationCountsAfter = (counts: OperationCounts, key: string, delta: 1 | -1): OperationCounts => {
  const next = Math.max(0, (counts[key] ?? 0) + delta);
  if (next === (counts[key] ?? 0)) return counts;
  const result: Record<string, number> = { ...counts };
  if (next === 0) delete result[key];
  else result[key] = next;
  return result;
};
