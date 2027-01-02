/**
 * B8 Employee Turnover Rate -- helper-input numeric migration and persistence
 * (Phase 2C).
 *
 * Pure TypeScript, no React and no I/O. VsmeSectionClient.tsx injects the
 * existing flat persistence (persistFlatDisclosureAnswer), a targeted read of
 * the persisted EmployeeTurnoverRate answer and the CTA refresh.
 *
 * Hybrid derived-datapoint contract (unchanged): the ONLY official datapoint
 * is EmployeeTurnoverRate. value_numeric holds the official percentage;
 * value_jsonb.inputs.{beginning,end,left} hold the three helper inputs.
 * Average employees is display-only. Provenance: source = 'system' and
 * derived = true while all three inputs are present, removed otherwise;
 * na / omitted_sensitive never survive a helper-input commit; every other
 * value_jsonb key is kept.
 *
 * - Helper inputs: the shared resolver (parseNumericInput, exact JSON-number
 *   transport, trusted persisted values) with the existing non-negative B8
 *   policy. No maximum, integer rule or fixed scale (JSONB numbers).
 * - One commit changes ONE input: the next inputs object is built from the
 *   latest PERSISTED inputs read when the queued operation runs, never from
 *   the other fields' drafts. A commit is refused while the persisted
 *   disclosure is N/A or Omitted (it never silently clears that state).
 * - One calculation (calculateB8Turnover) for the renderers and persistence:
 *   average = (beginning + end) / 2, turnover = left / average * 100, no cap,
 *   no new rounding; NaN / Infinity never reach persistence.
 * - Write and synchronization (authoritative read-back, CTA refresh) are
 *   reported separately.
 * - The workforce consistency check compares exact decimals.
 */
import { addExactDecimals, compareExactDecimals, toExactDecimalText } from '../exactDecimalArithmetic';
import { normalizeDecimalString, toExactJsonNumber } from '../exactNumericTransport';
import { NUMERIC_INPUT_PRECISION_MESSAGE, resolveNumericAnswerCommit } from '../numericAnswerCommit';
import type { NumericAnswerCommit, NumericSaveOutcome } from '../numericAnswerCommit';
import { B8_WORKFORCE_NUMERIC_POLICY } from './b8WorkforceNumeric';
import { operationCountKey, operationCountsAfter } from './ctaCompletionProjection';
import type { OperationCounts } from './ctaCompletionProjection';

export const B8_TURNOVER_FIELDS = ['beginning', 'end', 'left'] as const;
export type B8TurnoverField = typeof B8_TURNOVER_FIELDS[number];
/** Accepted helper-input texts ('' = no persisted value). */
export type B8TurnoverInputs = Record<B8TurnoverField, string>;

/** The existing non-negative B8 numeric policy (shared defaults unchanged). */
export const B8_TURNOVER_NUMERIC_POLICY = B8_WORKFORCE_NUMERIC_POLICY;

export const B8_TURNOVER_LOCKED_MESSAGE =
  'Not saved: Employee turnover rate is marked as Not applicable or Omitted.';
export const B8_TURNOVER_CALCULATION_FAILED_MESSAGE =
  'The turnover rate cannot be calculated from these values. The previously saved answer is kept.';
export const B8_TURNOVER_SAVE_FAILED_MESSAGE = 'Failed to save turnover rate.';

/** Draft identity of one helper input, scoped to the real question (the key adds the report). */
export const b8TurnoverDraftId = (questionId: string, field: B8TurnoverField): string => `${questionId}::b8-turnover:${field}`;

// --- Inputs -----------------------------------------------------------------------

const acceptedTextOf = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = String(value).trim();
  if (text === '') return '';
  const parsed = Number(text);
  return Number.isFinite(parsed) ? String(parsed) : '';
};

/** Accepted helper inputs of a persisted value_jsonb (the existing hydration rule). */
export const b8TurnoverAcceptedInputs = (valueJsonb: unknown): B8TurnoverInputs => {
  const inputs = (valueJsonb && typeof valueJsonb === 'object'
    ? (valueJsonb as Record<string, unknown>).inputs
    : undefined) as Record<string, unknown> | undefined;
  const source = inputs && typeof inputs === 'object' ? inputs : {};
  return {
    beginning: acceptedTextOf(source.beginning),
    end: acceptedTextOf(source.end),
    left: acceptedTextOf(source.left),
  };
};

/** Commit resolution of one helper-input draft (blur and Enter alike). */
export const resolveB8TurnoverInputCommit = (rawText: unknown, acceptedText?: string | null): NumericAnswerCommit => (
  resolveNumericAnswerCommit(rawText, acceptedText, B8_TURNOVER_NUMERIC_POLICY)
);

/** Exact equality of two accepted / canonical input texts ('' = no value). */
export const sameB8TurnoverValue = (a: string, b: string): boolean => {
  const left = String(a ?? '').trim();
  const right = String(b ?? '').trim();
  if (left === '' || right === '') return left === right;
  const leftExact = toExactDecimalText(left);
  const rightExact = toExactDecimalText(right);
  if (leftExact === null || rightExact === null) return left === right;
  return compareExactDecimals(leftExact, rightExact) === 0;
};

/** JSON number of an accepted / canonical text reproducing it exactly, or undefined. */
const exactJsonNumber = (text: string): number | undefined => {
  const exact = toExactDecimalText(text);
  if (exact === null) return undefined;
  return toExactJsonNumber(normalizeDecimalString(exact)) ?? undefined;
};

// --- Calculation ------------------------------------------------------------------

export type B8TurnoverCalculation = {
  hasAllInputs: boolean;
  /** (beginning + end) / 2, display-only; null when not calculable. */
  average: number | null;
  /** left / average * 100; null when not calculable (missing input, average <= 0). */
  rate: number | null;
  /** All inputs present, average <= 0: no turnover rate (the existing hint). */
  averageNonPositive: boolean;
  /** All inputs present and average > 0, but the result is not a finite number. */
  rateNotFinite: boolean;
};

const numberOrNull = (text: string): number | null => {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
};

/** The one turnover calculation (existing formula; no cap, no new rounding). */
export const calculateB8Turnover = (inputs: B8TurnoverInputs): B8TurnoverCalculation => {
  const beginning = numberOrNull(inputs.beginning);
  const end = numberOrNull(inputs.end);
  const left = numberOrNull(inputs.left);
  if (beginning === null || end === null || left === null) {
    return { hasAllInputs: false, average: null, rate: null, averageNonPositive: false, rateNotFinite: false };
  }
  const average = (beginning + end) / 2;
  if (!Number.isFinite(average)) {
    return { hasAllInputs: true, average: null, rate: null, averageNonPositive: false, rateNotFinite: true };
  }
  if (average <= 0) {
    return { hasAllInputs: true, average, rate: null, averageNonPositive: true, rateNotFinite: false };
  }
  const rate = (left / average) * 100;
  return Number.isFinite(rate)
    ? { hasAllInputs: true, average, rate, averageNonPositive: false, rateNotFinite: false }
    : { hasAllInputs: true, average, rate: null, averageNonPositive: false, rateNotFinite: true };
};

// --- Persistence ------------------------------------------------------------------

export type B8TurnoverPersisted = { valueNumeric: number | null; valueJsonb: Record<string, unknown> | null };

export type B8TurnoverWritePlan =
  | { kind: 'locked' }
  | { kind: 'unchanged' }
  | { kind: 'invalid'; message: string }
  | { kind: 'write'; valueNumeric: number | null; valueJsonb: Record<string, unknown>; hasAllInputs: boolean };

/**
 * The next persisted answer for one helper-input commit, from the latest
 * persisted value_jsonb (unrelated keys kept): only `field` changes.
 */
export const planB8TurnoverWrite = (
  persistedJsonb: Record<string, unknown> | null,
  field: B8TurnoverField,
  canonical: string,
): B8TurnoverWritePlan => {
  const base = { ...(persistedJsonb ?? {}) } as Record<string, unknown>;
  if (base.na === true || base.omitted_sensitive === true) return { kind: 'locked' };

  const accepted = b8TurnoverAcceptedInputs(base);
  if (sameB8TurnoverValue(accepted[field], canonical)) return { kind: 'unchanged' };
  const next: B8TurnoverInputs = { ...accepted, [field]: String(canonical ?? '').trim() };

  const nextInputs: Record<string, number> = {};
  for (const key of B8_TURNOVER_FIELDS) {
    if (next[key] === '') continue;
    const value = exactJsonNumber(next[key]);
    if (value === undefined) return { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE };
    nextInputs[key] = value;
  }

  const calculation = calculateB8Turnover(next);
  if (calculation.rateNotFinite) return { kind: 'invalid', message: B8_TURNOVER_CALCULATION_FAILED_MESSAGE };

  if (Object.keys(nextInputs).length > 0) base.inputs = nextInputs;
  else delete base.inputs;
  // Existing contract: a helper-input commit is the user answering this
  // disclosure directly; incomplete inputs carry no derived provenance.
  delete base.na;
  delete base.omitted_sensitive;
  if (calculation.hasAllInputs) {
    base.source = 'system';
    base.derived = true;
  } else {
    delete base.source;
    delete base.derived;
  }
  return { kind: 'write', valueNumeric: calculation.rate, valueJsonb: base, hasAllInputs: calculation.hasAllInputs };
};

export type B8TurnoverIo = {
  /** Targeted read of the persisted answer (null = no row); throws when it cannot be read. */
  read: () => Promise<B8TurnoverPersisted | null>;
  /** The existing flat persistence of value_numeric + value_jsonb together; throws on failure. */
  write: (valueNumeric: number | null, valueJsonb: Record<string, unknown>) => Promise<void>;
  /** CTA refresh; false (or a rejection) = not synchronized. */
  refresh: () => Promise<boolean>;
};

export type B8TurnoverCommitResult =
  | { kind: 'unchanged' }
  | { kind: 'refused'; message: string }
  | { kind: 'not_saved'; message: string }
  /**
   * Persisted. `confirmed` is the authoritative read-back (null when it
   * failed); `written` what was sent (its inputs are exact JSON numbers, its
   * client-calculated value is NOT authoritative).
   */
  | {
    kind: 'saved';
    confirmed: B8TurnoverPersisted | null;
    written: { valueNumeric: number | null; valueJsonb: Record<string, unknown> };
    hasAllInputs: boolean;
    syncFailed: boolean;
  };

const errorMessageOf = (error: unknown, fallback: string): string => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message : fallback;
};

/**
 * One helper-input commit, run when the queued operation starts: fresh read,
 * plan, one write of the official value and all inputs, authoritative
 * read-back and CTA refresh.
 */
export const runB8TurnoverCommit = async (input: {
  field: B8TurnoverField;
  canonical: string;
  io: B8TurnoverIo;
}): Promise<B8TurnoverCommitResult> => {
  const { io } = input;
  let persisted: B8TurnoverPersisted | null;
  try {
    persisted = await io.read();
  } catch (error) {
    return { kind: 'not_saved', message: errorMessageOf(error, B8_TURNOVER_SAVE_FAILED_MESSAGE) };
  }
  const plan = planB8TurnoverWrite(persisted?.valueJsonb ?? null, input.field, input.canonical);
  if (plan.kind === 'locked') return { kind: 'refused', message: B8_TURNOVER_LOCKED_MESSAGE };
  if (plan.kind === 'unchanged') return { kind: 'unchanged' };
  if (plan.kind === 'invalid') return { kind: 'refused', message: plan.message };
  try {
    await io.write(plan.valueNumeric, plan.valueJsonb);
  } catch (error) {
    return { kind: 'not_saved', message: errorMessageOf(error, B8_TURNOVER_SAVE_FAILED_MESSAGE) };
  }
  let confirmed: B8TurnoverPersisted | null = null;
  try {
    confirmed = await io.read();
  } catch {
    confirmed = null;
  }
  let refreshed = false;
  try {
    refreshed = (await io.refresh()) === true;
  } catch {
    refreshed = false;
  }
  return {
    kind: 'saved',
    confirmed,
    written: { valueNumeric: plan.valueNumeric, valueJsonb: plan.valueJsonb },
    hasAllInputs: plan.hasAllInputs,
    syncFailed: confirmed === null || !refreshed,
  };
};

/** Numeric settlement outcome of a helper-input commit. */
export const b8TurnoverNumericSaveOutcome = (result: B8TurnoverCommitResult): NumericSaveOutcome => {
  if (result.kind === 'saved') return { status: result.syncFailed ? 'saved_sync_failed' : 'saved' };
  if (result.kind === 'unchanged') return { status: 'saved' };
  return { status: 'not_saved' };
};

// --- Workforce consistency ---------------------------------------------------------

export type B8TurnoverConsistency =
  | { visible: false }
  | { visible: true; state: 'undetermined'; comparable: null }
  | { visible: true; state: 'match' | 'mismatch'; comparable: string };

/** Exact half of a decimal (x / 2 = 5x / 10); terminates for every decimal. */
export const exactHalfDecimal = (value: string): string => {
  const five = addExactDecimals([value, value, value, value, value]);
  const negative = five.startsWith('-');
  const unsigned = negative ? five.slice(1) : five;
  const [integerDigits, fractionDigits = ''] = unsigned.split('.');
  const integerPart = integerDigits.length > 1 ? integerDigits.slice(0, -1) : '0';
  const fractionPart = `${integerDigits.slice(-1)}${fractionDigits}`;
  return normalizeDecimalString(`${negative ? '-' : ''}${integerPart}.${fractionPart}`);
};

/**
 * Informational check of the ACCEPTED helper inputs against the B1 employee
 * count (existing prerequisites: a B1 count and all three inputs). AOP:
 * beginning + end against twice the B1 count (exact, no division); EOP: end
 * against the B1 count; an unresolved method stays undetermined.
 */
export const b8TurnoverConsistency = (input: {
  method: 'average' | 'end' | null;
  b1Total: number | string | null;
  inputs: B8TurnoverInputs;
}): B8TurnoverConsistency => {
  if (input.b1Total === null) return { visible: false };
  if (!calculateB8Turnover(input.inputs).hasAllInputs) return { visible: false };
  if (input.method !== 'average' && input.method !== 'end') return { visible: true, state: 'undetermined', comparable: null };
  const total = toExactDecimalText(input.b1Total);
  const beginning = toExactDecimalText(input.inputs.beginning);
  const end = toExactDecimalText(input.inputs.end);
  if (total === null || beginning === null || end === null) return { visible: false };
  if (input.method === 'end') {
    return { visible: true, state: compareExactDecimals(end, total) === 0 ? 'match' : 'mismatch', comparable: normalizeDecimalString(end) };
  }
  const sum = addExactDecimals([beginning, end]);
  const twiceTotal = addExactDecimals([total, total]);
  return {
    visible: true,
    state: compareExactDecimals(sum, twiceTotal) === 0 ? 'match' : 'mismatch',
    comparable: exactHalfDecimal(sum),
  };
};

// --- Report-scoped saving state (Phase 2C.1) ------------------------------------------

/**
 * Saving indicator of EmployeeTurnoverRate, scoped by report AND question
 * (the existing report-keyed operation counts): every operation that writes
 * the answer (helper-input commits and clears, Omit on / off including the
 * N/A -> Omit confirmation) adds one while it runs and releases exactly once
 * when it settles -- unconditionally, also after navigation -- so report B
 * never sees report A's saving state, report A never keeps a stale one, and
 * an older operation never clears a newer one.
 */
export const beginB8TurnoverSaving = (
  update: (next: (prev: OperationCounts) => OperationCounts) => void,
  reportId: string,
  questionId: string,
): (() => void) => {
  const key = operationCountKey(reportId, questionId);
  update((prev) => operationCountsAfter(prev, key, 1));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    update((prev) => operationCountsAfter(prev, key, -1));
  };
};

/** True while an operation of this report's EmployeeTurnoverRate is saving. */
export const isB8TurnoverSaving = (counts: OperationCounts, reportId: string | null | undefined, questionId: string): boolean => (
  Boolean(reportId) && (counts[operationCountKey(String(reportId), questionId)] ?? 0) > 0
);
