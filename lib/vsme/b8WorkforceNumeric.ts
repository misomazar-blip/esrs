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

/**
 * Gender: rejected only when the B1 total and all three fields are Answered
 * with numbers and Male + Female + Other exceeds the total (existing
 * condition). `fields` hold the committed value for the committing field and
 * the latest ACCEPTED values for the other two.
 *
 * Phase 2A.1: the sum and the comparison are exact decimal arithmetic
 * (lib/exactDecimalArithmetic), as PostgreSQL NUMERIC computes them -- so
 * 0.1 + 0.2 + 0 against a total of 0.3 is accepted, while any genuinely
 * larger sum, however small the difference, is rejected. A value that is not
 * an exact decimal (non-finite) is never grounds for rejection, as before.
 * This single rule is shared by the commit guard, saveAnswer and the
 * card-level message.
 */
export const validateB8GenderCommit = (input: {
  totalState: B8AnswerState;
  total: number | string | null;
  fields: ReadonlyArray<{ state: B8AnswerState; value: number | string | null }>;
}): string | null => {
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
  return compareExactDecimals(addExactDecimals(values), total) > 0 ? B8_GENDER_EXCEEDS_TOTAL_MESSAGE : null;
};

/** Outcome of one existing B8 recalculation RPC call. */
export type B8RecalcOutcome = 'ok' | 'invalid' | 'failed';

/**
 * recalculate_b8_non_reported_gender_employees returns
 * { state: 'invalid', validation_error } WITHOUT writing when the gender sum
 * exceeds the B1 total; the derived value is then not recalculated.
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
