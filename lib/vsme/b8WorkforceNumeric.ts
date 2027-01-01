/**
 * B8 Workforce -- Contract type & Gender numeric integration (Phase 2A).
 *
 * Pure TypeScript, no React and no I/O. Used by the B8 renderer in
 * VsmeSectionClient.tsx for the four editable datapoints that are migrated to
 * the shared numeric contract (docs/04_answer_contract.md, Section 1A):
 *
 *   NumberOfPermanentContractEmployees
 *   NumberOfMaleEmployees, NumberOfFemaleEmployees, NumberOfOtherGenderEmployees
 *
 * Temporary contract and Not reported stay authoritative server-derived
 * datapoints (recalculate_b8_temporary_contract_employees /
 * recalculate_b8_non_reported_gender_employees); nothing here calculates them.
 *
 * - B8_WORKFORCE_NUMERIC_POLICY: the approved input policy (non-negative
 *   decimals, zero and fractions valid, no integer restriction, no maximum),
 *   passed explicitly to the shared resolver -- shared defaults are unchanged.
 * - B8_GENDER_NUMERIC_CHAIN_ID: the one ordering key shared by Male, Female
 *   and Other (numeric commits and their answer-state actions), because all
 *   three feed the same derived Not reported value.
 * - resolveB8AcceptedNumeric / validate*: the existing business rules,
 *   evaluated against ACCEPTED values only (never another field's draft); an
 *   explicitly cleared accepted value never falls back to a stale snapshot.
 * - classifyB8GenderRecalcResponse / isB8DerivedSyncComplete: outcome of the
 *   existing recalculation + authoritative refresh, so a successful write
 *   whose follow-up failed is reported as "saved, not synchronized".
 */

import { addExactDecimals, compareExactDecimals, toExactDecimalText } from '../exactDecimalArithmetic';

export const B8_WORKFORCE_NUMERIC_POLICY = { allowNegative: false } as const;

/** Ordering key of the Gender chain (per report; see NumericCommitCoordinator). */
export const B8_GENDER_NUMERIC_CHAIN_ID = 'b8-gender-breakdown';

export const B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT = 'NUMBEROFPERMANENTCONTRACTEMPLOYEES';
export const B8_GENDER_BREAKDOWN_DATAPOINTS: ReadonlySet<string> = new Set([
  'NUMBEROFMALEEMPLOYEES',
  'NUMBEROFFEMALEEMPLOYEES',
  'NUMBEROFOTHERGENDEREMPLOYEES',
]);

/** Existing validation messages (unchanged wording). */
export const B8_PERMANENT_EXCEEDS_TOTAL_MESSAGE = 'The number of permanent employees cannot be higher than your total workforce.';
export const B8_GENDER_EXCEEDS_TOTAL_MESSAGE = 'The gender breakdown cannot be higher than your total workforce.';

export type B8AnswerState = 'answered' | 'na' | 'omitted' | 'missing';

/** True for a normalized datapoint id / code of one of the four migrated fields. */
export const isB8WorkforceNumericDatapoint = (normalizedId: string): boolean => (
  normalizedId === B8_PERMANENT_CONTRACT_EMPLOYEES_DATAPOINT || B8_GENDER_BREAKDOWN_DATAPOINTS.has(normalizedId)
);

/**
 * Ordering key for a question's numeric commits and answer-state actions:
 * the shared Gender chain for Male / Female / Other, otherwise the question
 * itself (the existing per-question chain).
 */
export const b8NumericChainKeyFor = (questionId: string, normalizedIds: ReadonlyArray<string>): string => (
  normalizedIds.some((id) => B8_GENDER_BREAKDOWN_DATAPOINTS.has(id)) ? B8_GENDER_NUMERIC_CHAIN_ID : questionId
);

const parseFiniteOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (text === '') return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * Accepted numeric value of a question: a local answer that owns
 * `value_numeric` is authoritative (also when empty -- an explicitly cleared
 * field is null, never the question snapshot); otherwise the snapshot.
 */
export const resolveB8AcceptedNumeric = (
  localAnswer: Record<string, unknown> | null | undefined,
  snapshotValue: unknown,
): number | null => {
  if (localAnswer && Object.prototype.hasOwnProperty.call(localAnswer, 'value_numeric')) {
    return parseFiniteOrNull(localAnswer.value_numeric);
  }
  return parseFiniteOrNull(snapshotValue);
};

/**
 * Permanent contract: rejected only when the committed value exceeds an
 * Answered B1 total (existing condition). A Missing, N/A or Omitted B1 total,
 * or an explicit clear (null), is never validated here.
 */
export const validateB8PermanentCommit = (input: {
  permanent: number | null;
  totalState: B8AnswerState;
  total: number | null;
}): string | null => (
  input.permanent !== null
  && input.totalState === 'answered'
  && input.total !== null
  && input.permanent > input.total
    ? B8_PERMANENT_EXCEEDS_TOTAL_MESSAGE
    : null
);

type B8GenderBreakdownInput = {
  totalState: B8AnswerState;
  total: number | string | null;
  fields: ReadonlyArray<{ state: B8AnswerState; value: number | string | null }>;
};

/**
 * Exact decimal sum and B1 total of a Gender breakdown, or null when it is
 * not comparable: the B1 total or any of the three fields is not Answered
 * with an exact decimal (Missing, N/A, Omitted, cleared or non-finite).
 * Phase 2A.1: exact decimal arithmetic (lib/exactDecimalArithmetic), as
 * PostgreSQL NUMERIC computes it -- no floating-point sum, no epsilon.
 */
const comparableB8GenderBreakdown = (input: B8GenderBreakdownInput): { sum: string; total: string } | null => {
  if (input.totalState !== 'answered' || input.total === null) return null;
  if (input.fields.length === 0) return null;
  const total = toExactDecimalText(input.total);
  if (total === null) return null;
  const values: string[] = [];
  for (const field of input.fields) {
    if (field.state !== 'answered' || field.value === null) return null;
    const value = toExactDecimalText(field.value);
    if (value === null) return null;
    values.push(value);
  }
  return { sum: addExactDecimals(values), total };
};

/**
 * True when a comparable breakdown's Male + Female + Other exceeds the B1
 * total (however small the difference). The card-level warning uses it on
 * the ACCEPTED values, so it stays visible while an accepted breakdown is
 * still inconsistent -- also after an accepted incremental correction.
 */
export const isB8GenderBreakdownExcessive = (input: B8GenderBreakdownInput): boolean => {
  const breakdown = comparableB8GenderBreakdown(input);
  return breakdown !== null && compareExactDecimals(breakdown.sum, breakdown.total) > 0;
};

/**
 * Gender commit admission (one rule for the commit guard and saveAnswer).
 * `fields` hold the PROPOSED breakdown (the committed value for the committing
 * field, the latest ACCEPTED values for the other two); `previousFields` the
 * ACCEPTED breakdown before the commit. Both are evaluated against the same
 * current accepted B1 total.
 *
 * - A proposed breakdown that is not comparable, or does not exceed the
 *   total, is admitted (existing behaviour).
 * - An excessive proposed breakdown is rejected (existing message) unless the
 *   accepted breakdown is already excessive and the proposal STRICTLY reduces
 *   its sum (Phase 2A.2 incremental recovery, e.g. after B1 was reduced).
 *   Creating a new excess from a consistent or incomplete breakdown, keeping
 *   the same excess, or increasing it is still rejected.
 */
export const validateB8GenderCommit = (input: B8GenderBreakdownInput & {
  previousFields?: B8GenderBreakdownInput['fields'];
}): string | null => {
  const proposed = comparableB8GenderBreakdown(input);
  if (proposed === null || compareExactDecimals(proposed.sum, proposed.total) <= 0) return null;
  if (input.previousFields) {
    const previous = comparableB8GenderBreakdown({ ...input, fields: input.previousFields });
    if (
      previous !== null
      && compareExactDecimals(previous.sum, previous.total) > 0
      && compareExactDecimals(proposed.sum, previous.sum) < 0
    ) {
      return null;
    }
  }
  return B8_GENDER_EXCEEDS_TOTAL_MESSAGE;
};

/** Outcome of one existing B8 recalculation RPC call. */
export type B8RecalcOutcome = 'ok' | 'invalid' | 'failed';

/**
 * recalculate_b8_non_reported_gender_employees, as deployed before
 * fix_b8_non_reported_gender_missing_on_excess.sql, returns
 * { state: 'invalid', validation_error } WITHOUT writing when the gender sum
 * exceeds the B1 total; the derived value is then not recalculated ('invalid',
 * not synchronized). After that migration the same case persists Not reported
 * as Missing and returns { state: 'missing', validation_error }: a completed
 * synchronization ('ok').
 */
export const classifyB8GenderRecalcResponse = (data: unknown, error: unknown): B8RecalcOutcome => {
  if (error) return 'failed';
  const state = data && typeof data === 'object' ? (data as { state?: unknown }).state : undefined;
  return state === 'invalid' ? 'invalid' : 'ok';
};

/**
 * A derived value is synchronized only when its recalculation succeeded and
 * the authoritative refresh that follows it did not fail (`refreshed` is
 * null when no refresh was attempted).
 */
export const isB8DerivedSyncComplete = (recalc: B8RecalcOutcome, refreshed: boolean | null): boolean => (
  recalc === 'ok' && refreshed !== false
);
