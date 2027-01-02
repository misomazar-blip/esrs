/**
 * B8 Phase 3A -- authoritative status icons of seven official B8 datapoints.
 *
 * Pure TypeScript, no React and no I/O. NOT a completion engine: the icon
 * state always comes from the CTA completion_answer_states projection
 * (resolveCtaCompletionAnswerState, lib/vsme/ctaCompletionProjection.ts).
 * Everything here can only SUPPRESS an icon:
 * - an unresolved, malformed or ambiguous question identity;
 * - an absent / unsafe published state (resolve* already returns null for
 *   another report, a pending or failed CTA refresh, an absent entry);
 * - a pending operation or a saved-but-not-synchronized outcome of the
 *   icon's dependency group (Permanent -> Temporary; Male / Female / Other
 *   -> Not reported; turnover helper inputs -> EmployeeTurnoverRate);
 * - a disagreement between the published state and the accepted
 *   presentation (state and whether a value is displayed).
 * A draft never reaches any input of this module.
 *
 * Country (one synthetic CTA completion item, not exposed in
 * completion_answer_states) has no icon in this phase.
 */
import type { CtaCompletionAnswerState } from './ctaCompletionProjection';

/**
 * Dependency group: operations of any member can change every member's state.
 * 'country' (Phase 3B.2) is the Country table: every Country mutation
 * (employee commits, country changes, instance creation / cleanup, row
 * deletion, table-level N/A / Omit) -- it has no question-level datapoint.
 */
export type B8StatusIconGroup = 'contract' | 'gender' | 'turnover' | 'country';

/** The seven icon datapoints (normalized ids) and their dependency groups. */
export const B8_STATUS_ICON_DATAPOINTS: Readonly<Record<string, B8StatusIconGroup>> = Object.freeze({
  NUMBEROFPERMANENTCONTRACTEMPLOYEES: 'contract',
  NUMBEROFTEMPORARYCONTRACTEMPLOYEES: 'contract',
  NUMBEROFMALEEMPLOYEES: 'gender',
  NUMBEROFFEMALEEMPLOYEES: 'gender',
  NUMBEROFOTHERGENDEREMPLOYEES: 'gender',
  NUMBEROFNONREPORTEDGENDEREMPLOYEES: 'gender',
  EMPLOYEETURNOVERRATE: 'turnover',
});

/** Presentation-only operation-count chain id of a group (report-keyed counts). */
export const b8StatusIconChainId = (group: B8StatusIconGroup): string => `b8-status-icons:${group}`;

/** The group of a question from its normalized datapoint id / code, or null (no icon). */
export const b8StatusIconGroupFor = (normalizedIds: ReadonlyArray<string>): B8StatusIconGroup | null => {
  for (const id of normalizedIds) {
    if (Object.prototype.hasOwnProperty.call(B8_STATUS_ICON_DATAPOINTS, id)) return B8_STATUS_ICON_DATAPOINTS[id];
  }
  return null;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The canonical question id of a datapoint from every catalogue id matching
 * it: exactly one distinct valid UUID, otherwise null (missing, malformed or
 * ambiguous identity -- no icon).
 */
export const b8CanonicalQuestionId = (candidateIds: ReadonlyArray<unknown>): string | null => {
  const ids = new Set<string>();
  for (const candidate of candidateIds) {
    if (typeof candidate !== 'string') return null;
    const id = candidate.trim().toLowerCase();
    if (!UUID_PATTERN.test(id)) return null;
    ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
};

/** What the B8 card currently presents for the datapoint (accepted values only). */
export type B8AcceptedPresentation = {
  state: CtaCompletionAnswerState;
  /** A numeric value is displayed (zero included). */
  valueShown: boolean;
};

/**
 * The icon: the published state, or null. `suppressed` covers a pending
 * operation or an unsynchronized outcome of the icon's group. The accepted
 * presentation is a consistency guard only: it never supplies a state.
 */
export const b8StatusIcon = (input: {
  authoritative: CtaCompletionAnswerState | null;
  accepted: B8AcceptedPresentation | null;
  suppressed: boolean;
}): CtaCompletionAnswerState | null => {
  const { authoritative, accepted } = input;
  if (input.suppressed || authoritative === null || accepted === null) return null;
  if (accepted.state !== authoritative) return null;
  if (authoritative === 'answered' && !accepted.valueShown) return null;
  if (authoritative === 'missing' && accepted.valueShown) return null;
  return authoritative;
};

// --- Phase 3B.2: the Country table icon --------------------------------------------

/** What the Country card currently shows: the table, or the table-level N/A / Omitted message. */
export type B8CountryTablePresentation = 'table' | 'na' | 'omitted';

/**
 * The Country heading icon: the published synthetic state ('b8_country'), or
 * null. `suppressed` covers a pending Country operation, incomplete / failed
 * hydration and unsynchronized outcomes. The presentation is a consistency
 * guard only: an N/A / Omitted state must match the message shown; with the
 * ordinary table shown, the published Answered / Missing is used as is (the
 * complete-row rule is never re-derived here).
 */
export const b8CountryStatusIcon = (input: {
  authoritative: CtaCompletionAnswerState | null;
  presentation: B8CountryTablePresentation;
  suppressed: boolean;
}): CtaCompletionAnswerState | null => {
  const { authoritative, presentation } = input;
  if (input.suppressed || authoritative === null) return null;
  if (authoritative === 'na') return presentation === 'na' ? authoritative : null;
  if (authoritative === 'omitted') return presentation === 'omitted' ? authoritative : null;
  return presentation === 'table' ? authoritative : null;
};
