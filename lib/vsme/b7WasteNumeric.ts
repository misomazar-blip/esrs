/**
 * B7 Waste Generated: numeric input and persistence (Numeric Input &
 * Persistence, P5A.1).
 *
 * Pure TypeScript, no React and no I/O. The component injects the existing
 * RPC wrappers (save_b7_waste_diverted_answer / save_b7_waste_disposal_answer,
 * recalculate_b7_waste_totals) and the authoritative read-back.
 *
 * - resolveB7AmountCommit(): the shared parser (comma / dot decimals, space
 *   grouping) with B7's existing non-negative policy and the exact JSON-number
 *   transport; an untouched hydrated serialization (e.g. "1e-7") is trusted.
 * - Accepted row state: the quantities CONFIRMED as persisted (hydration,
 *   successful writes, read-back), each with its own persisted unit. Drafts
 *   never enter it.
 * - Unit semantics (unchanged): kg / t -> Mass, m3 -> Volume; changing the
 *   unit relabels the quantity (no conversion). Server-side normalization in
 *   recalculate_b7_waste_totals stays authoritative.
 * - A unit change persists only ACCEPTED quantities with the new unit, in
 *   order, and is refused while a quantity draft is unresolved. A partial
 *   failure is reconciled by read-back; a row whose saved quantities carry
 *   different units is surfaced ('mixed') and repaired explicitly.
 */
import { parseNumericInput } from '../parseNumericInput';
import { normalizeDecimalString, toExactJsonNumber } from '../exactNumericTransport';
import { NUMERIC_INPUT_INVALID_MESSAGE, NUMERIC_INPUT_PRECISION_MESSAGE } from '../numericAnswerCommit';
import { addExactDecimals } from './b3EnergyBreakdown';

// --- Messages ---------------------------------------------------------------

export const B7_NEGATIVE_MESSAGE = 'Enter 0 or a positive number.';
export const B7_SELECT_UNIT_MESSAGE = 'Select a unit first.';
export const B7_QUANTITY_SAVE_FAILED_MESSAGE = 'The quantity could not be saved. Try again.';
export const B7_UNIT_PENDING_MESSAGE = 'Save or correct the quantities in this row before changing the unit.';
export const B7_UNIT_CLEAR_MESSAGE = 'Clear the quantities in this row before removing the unit.';
export const B7_UNIT_CHANGE_FAILED_MESSAGE = 'The unit could not be changed. Try again.';
export const B7_UNIT_MIXED_MESSAGE =
  'The saved quantities in this row use different units. Select the unit that applies to both quantities.';
export const B7_UNIT_PARTIAL_MESSAGE =
  'The unit change was only partly saved: the quantities in this row now use different units.';
export const B7_UNIT_UNCONFIRMED_MESSAGE =
  'The saved quantities of this row could not be confirmed. Retry, or refresh the page before making further changes.';
export const B7_ROW_AMBIGUOUS_MESSAGE =
  'This row has saved quantities in both Mass and Volume for the same column, so they cannot be interpreted safely. Review the row or delete it.';
export const B7_UNIT_CONFLICT_MESSAGE = 'The saved quantities of this row have changed. Review the row and try again.';
export const B7_ANSWER_STATE_BLOCKED_MESSAGE =
  'This row is marked Not applicable or Omitted. The change was not saved.';
export const B7_ROW_DELETE_FAILED_MESSAGE = 'The row could not be deleted. Try again.';
export const B7_WASTE_SYNC_FAILED_MESSAGE =
  'Saved. The waste totals or progress could not be refreshed; reload the page to update them.';

// --- Numeric resolver -------------------------------------------------------

export type B7AmountCommit =
  | { kind: 'empty' }
  | { kind: 'value'; canonical: string; value: number }
  | { kind: 'invalid'; message: string };

/**
 * Resolves a B7 quantity draft. `acceptedText` is the field's ACCEPTED
 * (persisted) text, never a draft: when the untouched text equals it and it
 * is a genuine JavaScript number serialization, it is trusted as is.
 */
export const resolveB7AmountCommit = (rawText: unknown, acceptedText?: string | null): B7AmountCommit => {
  const raw = String(rawText ?? '');
  const parsed = parseNumericInput(raw, { allowNegative: false });
  if (parsed.kind === 'empty') return { kind: 'empty' };
  if (parsed.kind === 'valid') {
    const value = toExactJsonNumber(parsed.canonical);
    return value === null
      ? { kind: 'invalid', message: NUMERIC_INPUT_PRECISION_MESSAGE }
      : { kind: 'value', canonical: parsed.canonical, value };
  }
  const accepted = String(acceptedText ?? '').trim();
  if (accepted && raw.trim() === accepted) {
    const value = Number(accepted);
    if (Number.isFinite(value) && value >= 0 && String(value) === accepted) {
      return { kind: 'value', canonical: accepted, value };
    }
  }
  if (parsed.reason === 'negative_not_allowed') return { kind: 'invalid', message: B7_NEGATIVE_MESSAGE };
  return { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE };
};

/** The JSON number for an accepted / canonical quantity text, or null if not exact. */
export const b7ExactValue = (text: string): number | null => toExactJsonNumber(text);

// --- Units and accepted rows ------------------------------------------------

export type B7Unit = 'kg' | 't' | 'm3';
export type B7WasteField = 'diverted' | 'disposal';
export type B7Branch = 'mass' | 'volume';
export const B7_WASTE_FIELDS: readonly B7WasteField[] = ['diverted', 'disposal'];

export const normalizeB7Unit = (unit: unknown): B7Unit | '' => {
  const normalized = String(unit ?? '').trim().toLowerCase();
  return normalized === 'kg' || normalized === 't' || normalized === 'm3' ? normalized : '';
};

export const b7BranchOfUnit = (unit: unknown): B7Branch | null => {
  const normalized = normalizeB7Unit(unit);
  if (normalized === 'm3') return 'volume';
  if (normalized === 'kg' || normalized === 't') return 'mass';
  return null;
};

/** A quantity confirmed as persisted, with its own persisted unit. */
export type B7Quantity = { text: string; unit: B7Unit };

export type B7RowIssue =
  /** Saved quantities carry different units (partial unit change or history). */
  | { kind: 'mixed'; targetUnit: B7Unit | null }
  /** Several saved branches for one column: no safe interpretation. */
  | { kind: 'ambiguous' }
  /** The persisted state could not be read back: row writes are blocked. */
  | { kind: 'unconfirmed'; targetUnit: B7Unit | null };

export type B7WasteRowState = {
  instanceId: string | null;
  /** The row's selected unit; '' when none, or when the saved units differ. */
  unit: B7Unit | '';
  diverted: B7Quantity | null;
  disposal: B7Quantity | null;
  issue: B7RowIssue | null;
  /**
   * Accepted answer state as it is when an operation RUNS: row N/A, row Omit,
   * and the confirmed table-level N/A of the Waste Generated table (which a
   * row without answers does not carry itself). Quantity and unit writes are
   * refused while any is set.
   */
  isNa?: boolean;
  isOmitted?: boolean;
  tableNa?: boolean;
};

/** tableIsNa OR rowIsNa OR rowIsOmitted: no quantity / unit writes. */
export const b7RowAnswerStateBlocksWrites = (row: Pick<B7WasteRowState, 'isNa' | 'isOmitted' | 'tableNa'>): boolean => (
  row.tableNa === true || row.isNa === true || row.isOmitted === true
);

// --- Table-level N/A (accepted model: the derived totals' na flags) ----------

/**
 * Confirmed table-level N/A: every derived Waste total carries na in the
 * accepted answers (the existing model; set / cleared together by
 * save_b7_waste_generated_table_na). Missing derived questions never count
 * as N/A here; callers treat an unconfirmed state as blocking separately.
 */
export const b7WasteTableNaActive = (
  answers: Readonly<Record<string, { na?: boolean } | undefined>>,
  derivedQuestionIds: readonly string[],
  expectedCount: number,
): boolean => (
  derivedQuestionIds.length === expectedCount
  && derivedQuestionIds.every((questionId) => answers[questionId]?.na === true)
);

/**
 * Applies the result of a SUCCESSFUL table N/A persistence to the accepted
 * answers at once, independent of any later refresh (which may fail). Never
 * called for a pending or failed request, so the previous confirmed state stays.
 * Mirrors save_b7_waste_generated_table_na: activation sets na and removes
 * omitted_sensitive (N/A replaces Omitted); removal only removes na. Every
 * other key is kept.
 */
export const applyB7TableNaResult = <T extends { na?: boolean; omitted_sensitive?: boolean }>(
  answers: Readonly<Record<string, T>>,
  derivedQuestionIds: readonly string[],
  persistedNa: boolean,
): Record<string, T> => {
  const next: Record<string, T> = { ...answers };
  for (const questionId of derivedQuestionIds) {
    const current = (answers[questionId] ?? {}) as T;
    next[questionId] = {
      ...current,
      na: persistedNa,
      ...(persistedNa && 'omitted_sensitive' in current ? { omitted_sensitive: false } : {}),
    } as T;
  }
  return next;
};

/**
 * A Waste row's local answer-state flags after a SUCCESSFUL table N/A
 * persistence (same RPC contract): activation marks the row N/A and removes
 * its Omitted state; removal clears N/A and does not restore a removed Omit.
 */
export const b7RowAfterTableNa = <T extends { isNa?: boolean; isOmitted?: boolean }>(row: T, persistedNa: boolean): T => (
  persistedNa ? { ...row, isNa: true, isOmitted: false } : { ...row, isNa: false }
);

export type B7TableNaToggleIo = {
  /** save_b7_waste_generated_table_na: true only for a confirmed success. */
  persist: (nextNa: boolean) => Promise<boolean>;
  /** Applies the confirmed result to the accepted state (report-scoped by the caller). */
  applyConfirmed: (nextNa: boolean) => void;
  /** Authoritative refresh of the derived answers. */
  refreshDerived: () => Promise<boolean>;
  refreshProgress: () => Promise<boolean>;
};

export type B7TableNaToggleResult =
  /** Not persisted: the accepted state is unchanged. */
  | { kind: 'failed' }
  /** Persisted and applied; syncFailed when a later refresh failed. */
  | { kind: 'saved'; syncFailed: boolean };

/**
 * Table N/A toggle. The RPC is atomic (all six derived answers exist and are
 * N/A after activation) and itself runs the server recompute on removal
 * (derived values and Omitted flags), so the client never recomputes or
 * writes derived metadata here -- neither on activation nor on removal.
 * Persistence success is separate from the refresh after it.
 */
export const runB7TableNaToggle = async (nextNa: boolean, io: B7TableNaToggleIo): Promise<B7TableNaToggleResult> => {
  let persisted = false;
  try {
    persisted = await io.persist(nextNa);
  } catch {
    persisted = false;
  }
  if (!persisted) return { kind: 'failed' };
  io.applyConfirmed(nextNa);
  const settle = async (step: () => Promise<boolean>) => {
    try {
      return await step();
    } catch {
      return false;
    }
  };
  const refreshed = await settle(io.refreshDerived);
  const progress = await settle(io.refreshProgress);
  return { kind: 'saved', syncFailed: !(refreshed && progress) };
};

/** Add row is refused under the same confirmed table N/A condition. */
export const b7AddRowBlocked = (tableNa: boolean): boolean => b7RowAnswerStateBlocksWrites({ tableNa });

export const b7RowIssueMessage = (issue: B7RowIssue, partial = false): string => {
  if (issue.kind === 'ambiguous') return B7_ROW_AMBIGUOUS_MESSAGE;
  if (issue.kind === 'unconfirmed') return B7_UNIT_UNCONFIRMED_MESSAGE;
  return partial ? B7_UNIT_PARTIAL_MESSAGE : B7_UNIT_MIXED_MESSAGE;
};

/** One persisted raw answer of a Waste row (from hydration or read-back). */
export type B7RawAnswer = {
  field: B7WasteField;
  branch: B7Branch;
  valueNumeric: number | string | null | undefined;
  unit: string | null | undefined;
  updatedAt?: string | null;
};

export type B7RowInterpretation = {
  unit: B7Unit | '';
  diverted: B7Quantity | null;
  disposal: B7Quantity | null;
  issue: 'mixed' | 'ambiguous' | null;
};

const hasValue = (value: unknown) => value !== null && value !== undefined && String(value).trim() !== '';
const unitOfAnswer = (answer: B7RawAnswer): B7Unit => normalizeB7Unit(answer.unit) || (answer.branch === 'volume' ? 'm3' : 'kg');

/**
 * Interprets the persisted raw answers of one row without guessing:
 * - more than one valued answer for a column, or a unit that contradicts its
 *   branch -> 'ambiguous' (nothing is presented as a value);
 * - valued quantities with different units -> 'mixed' (no shared unit);
 * - otherwise the shared unit. Without any quantity the unit follows the most
 *   recent answer (existing hydration behaviour for value-less answers).
 */
export const interpretB7WasteAnswers = (answers: readonly B7RawAnswer[]): B7RowInterpretation => {
  const quantities: Record<B7WasteField, B7Quantity | null> = { diverted: null, disposal: null };
  for (const field of B7_WASTE_FIELDS) {
    const valued = answers.filter((answer) => answer.field === field && hasValue(answer.valueNumeric));
    if (valued.length > 1) return { unit: '', diverted: null, disposal: null, issue: 'ambiguous' };
    if (valued.length === 1) {
      const answer = valued[0];
      const unit = unitOfAnswer(answer);
      const text = String(answer.valueNumeric).trim();
      if (b7BranchOfUnit(unit) !== answer.branch || resolveB7AmountCommit(text, text).kind !== 'value') {
        return { unit: '', diverted: null, disposal: null, issue: 'ambiguous' };
      }
      quantities[field] = { text, unit };
    }
  }
  const { diverted, disposal } = quantities;
  if (diverted && disposal && diverted.unit !== disposal.unit) return { unit: '', diverted, disposal, issue: 'mixed' };
  const quantityUnit = diverted?.unit ?? disposal?.unit;
  if (quantityUnit) return { unit: quantityUnit, diverted, disposal, issue: null };
  const latest = [...answers].sort((a, b) => {
    const aTs = Date.parse(String(a.updatedAt ?? ''));
    const bTs = Date.parse(String(b.updatedAt ?? ''));
    if (Number.isFinite(aTs) && Number.isFinite(bTs)) return bTs - aTs;
    return Number.isFinite(aTs) ? -1 : Number.isFinite(bTs) ? 1 : 0;
  })[0];
  return { unit: latest ? unitOfAnswer(latest) : '', diverted: null, disposal: null, issue: null };
};

const sameQuantity = (a: B7Quantity | null, b: B7Quantity | null) => (
  a === null || b === null
    ? a === b
    : a.unit === b.unit && normalizeDecimalString(a.text) === normalizeDecimalString(b.text)
);

/** Presentation-only row total: exact sum of ACCEPTED quantities; null when none or not interpretable. */
export const b7AcceptedRowTotal = (row: Pick<B7WasteRowState, 'diverted' | 'disposal' | 'issue'>): string | null => {
  if (row.issue) return null;
  const texts = [row.diverted, row.disposal].filter((q): q is B7Quantity => q !== null).map((q) => q.text);
  return texts.length > 0 ? addExactDecimals(texts) : null;
};

// --- Field commit -------------------------------------------------------------

export type B7FieldCommitIo = {
  /** Existing instance-creation path (only called for a row without instance). */
  ensureInstance: () => Promise<string | null>;
  save: (instanceId: string, field: B7WasteField, value: number, unit: B7Unit) => Promise<boolean>;
  /** Existing per-field clear (deletes both branches of this field only). */
  clear: (instanceId: string, field: B7WasteField) => Promise<boolean>;
  /** Server recompute + authoritative refresh + progress refresh. */
  recompute: () => Promise<boolean>;
};

export type B7FieldCommitResult =
  /** The row no longer exists (deleted earlier in the chain). */
  | { kind: 'skipped' }
  | { kind: 'refused'; message: string }
  /** Nothing to persist (same accepted value, or an untouched empty draft). */
  | { kind: 'unchanged' }
  | { kind: 'not_saved'; instanceId: string | null }
  | { kind: 'saved'; instanceId: string | null; accepted: B7Quantity | null; syncFailed: boolean };

/**
 * One quantity commit, planned from the row's accepted state when it RUNS.
 * `candidate` is the validated canonical text, or '' to clear.
 */
export const runB7FieldCommit = async (
  row: B7WasteRowState | null,
  field: B7WasteField,
  candidate: string,
  io: B7FieldCommitIo,
): Promise<B7FieldCommitResult> => {
  if (!row) return { kind: 'skipped' };
  // Execution-time answer-state guard: an earlier operation on the chain may
  // have made the row N/A or Omitted after this commit was requested.
  if (b7RowAnswerStateBlocksWrites(row)) return { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE };
  if (row.issue) return { kind: 'refused', message: b7RowIssueMessage(row.issue) };
  const accepted = row[field];

  if (candidate === '') {
    // An empty untouched field never creates an instance or writes.
    if (!accepted || !row.instanceId) return { kind: 'unchanged' };
    if (!(await io.clear(row.instanceId, field))) return { kind: 'not_saved', instanceId: row.instanceId };
    return { kind: 'saved', instanceId: row.instanceId, accepted: null, syncFailed: !(await io.recompute()) };
  }

  const unit = row.unit;
  if (!unit) return { kind: 'refused', message: B7_SELECT_UNIT_MESSAGE };
  const value = b7ExactValue(candidate);
  if (value === null || value < 0) return { kind: 'refused', message: NUMERIC_INPUT_PRECISION_MESSAGE };
  const next: B7Quantity = { text: candidate, unit };
  if (sameQuantity(accepted, next)) return { kind: 'unchanged' };

  const instanceId = row.instanceId ?? await io.ensureInstance();
  if (!instanceId) return { kind: 'not_saved', instanceId: null };
  if (!(await io.save(instanceId, field, value, unit))) return { kind: 'not_saved', instanceId };
  return { kind: 'saved', instanceId, accepted: next, syncFailed: !(await io.recompute()) };
};

// --- Unit change --------------------------------------------------------------

export type B7UnitWrite = { field: B7WasteField; text: string; value: number };

export type B7UnitChangePlan =
  | { kind: 'refused'; message: string }
  /** No persisted quantity is affected: only the selected unit changes. */
  | { kind: 'local'; unit: B7Unit | '' }
  | { kind: 'writes'; unit: B7Unit; writes: B7UnitWrite[] };

/**
 * Plans a unit change from the ACCEPTED quantities at execution time.
 * `pendingFields` are columns whose draft is still unresolved (an invalid
 * draft, a failed save, or an edit not yet committed): never persisted
 * indirectly, so the change is refused.
 */
export const planB7UnitChange = (
  row: B7WasteRowState,
  nextUnitRaw: unknown,
  pendingFields: readonly B7WasteField[],
): B7UnitChangePlan => {
  if (b7RowAnswerStateBlocksWrites(row)) return { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE };
  if (row.issue?.kind === 'ambiguous') return { kind: 'refused', message: B7_ROW_AMBIGUOUS_MESSAGE };
  if (row.issue?.kind === 'unconfirmed') return { kind: 'refused', message: B7_UNIT_UNCONFIRMED_MESSAGE };
  if (pendingFields.length > 0) return { kind: 'refused', message: B7_UNIT_PENDING_MESSAGE };
  const nextUnit = normalizeB7Unit(nextUnitRaw);
  const quantities = B7_WASTE_FIELDS.filter((field) => row[field] !== null);
  if (!nextUnit) {
    // Numeric zero is an existing quantity.
    return quantities.length > 0 ? { kind: 'refused', message: B7_UNIT_CLEAR_MESSAGE } : { kind: 'local', unit: '' };
  }
  const writes: B7UnitWrite[] = [];
  for (const field of quantities) {
    const quantity = row[field] as B7Quantity;
    if (quantity.unit === nextUnit) continue;
    const value = b7ExactValue(quantity.text);
    if (value === null) return { kind: 'refused', message: NUMERIC_INPUT_PRECISION_MESSAGE };
    writes.push({ field, text: quantity.text, value });
  }
  return writes.length === 0 ? { kind: 'local', unit: nextUnit } : { kind: 'writes', unit: nextUnit, writes };
};

export type B7UnitChangeIo = {
  save: (field: B7WasteField, value: number, unit: B7Unit) => Promise<boolean>;
  /** Authoritative read-back of the row's raw answers; null when it fails. */
  readBack: () => Promise<B7RowInterpretation | null>;
  recompute: () => Promise<boolean>;
};

export type B7UnitChangeResult =
  | { kind: 'saved'; unit: B7Unit; syncFailed: boolean }
  /** The first write failed: nothing was changed. */
  | { kind: 'not_saved' }
  /** A later write failed after an earlier one succeeded. */
  | { kind: 'partial'; confirmed: B7RowInterpretation | null; syncFailed: boolean };

/**
 * Executes the planned writes in order (non-transactional), with ONE
 * recompute / refresh at the end. Stops at the first failure; after a partial
 * failure the row is read back and the derived totals are still recomputed
 * (persisted raw data changed).
 */
export const runB7UnitChange = async (
  plan: Extract<B7UnitChangePlan, { kind: 'writes' }>,
  io: B7UnitChangeIo,
): Promise<B7UnitChangeResult> => {
  for (let index = 0; index < plan.writes.length; index += 1) {
    let ok = false;
    try {
      ok = await io.save(plan.writes[index].field, plan.writes[index].value, plan.unit);
    } catch {
      ok = false;
    }
    if (ok) continue;
    if (index === 0) return { kind: 'not_saved' };
    let confirmed: B7RowInterpretation | null = null;
    try {
      confirmed = await io.readBack();
    } catch {
      confirmed = null;
    }
    return { kind: 'partial', confirmed, syncFailed: !(await io.recompute()) };
  }
  return { kind: 'saved', unit: plan.unit, syncFailed: !(await io.recompute()) };
};

export type B7UnitRepairResult =
  /** Refused before any read or write: the row is N/A or Omitted. */
  | { kind: 'blocked'; message: string }
  | { kind: 'unconfirmed' }
  | { kind: 'conflict'; confirmed: B7RowInterpretation }
  | { kind: 'refused'; message: string; confirmed: B7RowInterpretation }
  /** Read back and reconciled; nothing to write (consistent, or no target unit). */
  | { kind: 'confirmed'; confirmed: B7RowInterpretation }
  | { kind: 'changed'; confirmed: B7RowInterpretation; result: B7UnitChangeResult };

/**
 * Explicit repair of a 'mixed' or 'unconfirmed' row (also the unit selection
 * on such a row). Always starts from an authoritative read-back and relabels
 * only CONFIRMED quantities. When the row was 'mixed', confirmed quantities
 * that differ from the accepted ones are a conflict (a newer change wins).
 */
export const runB7UnitRepair = async (
  row: B7WasteRowState,
  targetUnit: B7Unit | null,
  io: B7UnitChangeIo,
): Promise<B7UnitRepairResult> => {
  if (b7RowAnswerStateBlocksWrites(row)) return { kind: 'blocked', message: B7_ANSWER_STATE_BLOCKED_MESSAGE };
  let confirmed: B7RowInterpretation | null = null;
  try {
    confirmed = await io.readBack();
  } catch {
    confirmed = null;
  }
  if (!confirmed) return { kind: 'unconfirmed' };
  if (row.issue?.kind === 'mixed'
    && (!sameQuantity(row.diverted, confirmed.diverted) || !sameQuantity(row.disposal, confirmed.disposal))) {
    return { kind: 'conflict', confirmed };
  }
  if (confirmed.issue === 'ambiguous' || !targetUnit) return { kind: 'confirmed', confirmed };
  const plan = planB7UnitChange(
    { instanceId: row.instanceId, unit: confirmed.unit, diverted: confirmed.diverted, disposal: confirmed.disposal, issue: null },
    targetUnit,
    [],
  );
  if (plan.kind === 'refused') return { kind: 'refused', message: plan.message, confirmed };
  if (plan.kind === 'local') return { kind: 'confirmed', confirmed: { ...confirmed, unit: targetUnit, issue: null } };
  return { kind: 'changed', confirmed, result: await runB7UnitChange(plan, io) };
};

// --- Row deletion -------------------------------------------------------------------

/**
 * Delete row visibility: always with several rows (existing behaviour); for a
 * single row only when it is a persisted repeatable instance -- the empty,
 * unpersisted placeholder of an empty table never offers it.
 */
export const b7WasteRowDeletable = (rowCount: number, persisted: boolean): boolean => rowCount > 1 || persisted;

export type B7RowDeleteResult =
  /** An unpersisted row: removed locally, no RPC. */
  | { kind: 'local' }
  /** Persisted instance deleted; syncFailed when the recompute / refresh afterwards failed. */
  | { kind: 'deleted'; syncFailed: boolean }
  /** The delete RPC failed: the row and its stored values stay. */
  | { kind: 'failed' };

export const runB7RowDelete = async (
  instanceId: string | null,
  io: { deleteInstance: (instanceId: string) => Promise<boolean>; recompute: () => Promise<boolean> },
): Promise<B7RowDeleteResult> => {
  if (!instanceId) return { kind: 'local' };
  let deleted = false;
  try {
    deleted = await io.deleteInstance(instanceId);
  } catch {
    deleted = false;
  }
  if (!deleted) return { kind: 'failed' };
  let recomputed = false;
  try {
    recomputed = await io.recompute();
  } catch {
    recomputed = false;
  }
  return { kind: 'deleted', syncFailed: !recomputed };
};

// --- Waste Type (W3) ------------------------------------------------------------------

export const B7_WASTE_TYPE_SAVE_FAILED_MESSAGE = 'The type of waste could not be saved. Try again.';
export const B7_WASTE_TYPE_DUPLICATE_MESSAGE = 'This type of waste is already used in another row.';
export const B7_WASTE_TYPE_CHANGED_MESSAGE = 'The type of waste of this row was changed meanwhile. The saved type is shown.';
export const B7_WASTE_TYPE_UNCONFIRMED_MESSAGE =
  'The type of waste of this row could not be confirmed. Reload the page before making further changes.';

/**
 * A Waste Type as persisted on the repeatable instance (implemented contract:
 * axis_identifier = canonical lookup code, label = lookup label). Code and
 * label always travel together.
 */
export type B7WasteTypeContext = { code: string; label: string };

const isInternalWasteIdentifier = (value: string) => /^waste_/i.test(value);

/**
 * The accepted Waste Type of a persisted instance context, exactly as the
 * row hydration interprets it: a generated internal identifier (waste_...)
 * is no Waste Type.
 */
export const b7WasteTypeContextOf = (axisIdentifier: unknown, label: unknown): B7WasteTypeContext => {
  const axis = String(axisIdentifier ?? '').trim();
  const text = String(label ?? '').trim();
  return {
    code: isInternalWasteIdentifier(axis) ? '' : axis,
    label: !isInternalWasteIdentifier(text) ? text : (!isInternalWasteIdentifier(axis) ? axis : ''),
  };
};

const wasteTypeCodeKey = (code: unknown) => String(code ?? '').trim().toUpperCase();

/** Same Waste Type: the canonical code decides (case-insensitive, as the RPC's duplicate rule). */
export const sameB7WasteTypeCode = (a: unknown, b: unknown): boolean => wasteTypeCodeKey(a) === wasteTypeCodeKey(b);

const sameB7WasteTypeContext = (a: B7WasteTypeContext, b: B7WasteTypeContext) => (
  sameB7WasteTypeCode(a.code, b.code) && String(a.label ?? '').trim() === String(b.label ?? '').trim()
);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type B7WasteContextUpdateOutcome = 'confirmed' | 'duplicate' | 'rejected' | 'ambiguous';

/**
 * update_b7_waste_row_context returns the updated instance UUID:
 * - confirmed: no error and exactly the requested instance's UUID;
 * - duplicate / rejected: a server error response (it carries an error code;
 *   the transaction did not commit) -- the duplicate-code validation or
 *   another refusal;
 * - ambiguous: anything else (an error without a code, i.e. no server
 *   answer; null, false, a malformed or another UUID).
 */
export const b7WasteContextUpdateOutcome = (result: unknown, instanceId: string): B7WasteContextUpdateOutcome => {
  if (result === null || typeof result !== 'object') return 'ambiguous';
  const { data, error } = result as { data?: unknown; error?: unknown };
  if (error !== null && error !== undefined) {
    const code = typeof error === 'object' ? String((error as { code?: unknown }).code ?? '').trim() : '';
    if (!code) return 'ambiguous';
    return /already exists/i.test(String((error as { message?: unknown }).message ?? '')) ? 'duplicate' : 'rejected';
  }
  return typeof data === 'string' && UUID_PATTERN.test(data) && data.toLowerCase() === String(instanceId).trim().toLowerCase()
    ? 'confirmed'
    : 'ambiguous';
};

/**
 * The authoritative read-back of ONE instance context (report-, instance-,
 * section- and group-scoped): exactly one record of the requested instance,
 * or null (failed, empty, ambiguous or foreign).
 */
export const interpretB7WasteRowContextRead = (
  result: { data: unknown; error: unknown },
  instanceId: string,
): B7WasteTypeContext | null => {
  if (result.error || !Array.isArray(result.data) || result.data.length !== 1) return null;
  const record = result.data[0] as { id?: unknown; axis_identifier?: unknown; label?: unknown } | null;
  if (!record || typeof record !== 'object') return null;
  if (String(record.id ?? '').trim().toLowerCase() !== String(instanceId).trim().toLowerCase()) return null;
  return b7WasteTypeContextOf(record.axis_identifier, record.label);
};

/** The accepted (confirmed) Waste Type and answer state of a row when the operation RUNS. */
export type B7WasteTypeRow = Pick<B7WasteRowState, 'instanceId' | 'isNa' | 'isOmitted' | 'tableNa'> & {
  accepted: B7WasteTypeContext;
  /**
   * An earlier Waste Type outcome of this row could not be confirmed: the
   * persisted context is unknown and `accepted` is not authoritative. Only an
   * authoritative row hydration (reload) clears it.
   */
  contextUnconfirmed?: boolean;
};

export type B7WasteTypeCommitIo = {
  /** Existing instance creation: a BLANK instance (generated internal axis identifier). */
  ensureInstance: () => Promise<string | null>;
  /** update_b7_waste_row_context: the raw RPC response; may throw. */
  update: (instanceId: string, selection: B7WasteTypeContext) => Promise<{ data: unknown; error: unknown }>;
  /** One authoritative read-back of the instance context; null = not confirmed. */
  readBack: (instanceId: string) => Promise<B7WasteTypeContext | null>;
  /** Existing server recompute + refresh path. */
  recompute: () => Promise<boolean>;
  isUuid: (value: string) => boolean;
};

export type B7WasteTypeCommitResult =
  /** The row no longer exists (deleted earlier in the chain): nothing is created. */
  | { kind: 'skipped' }
  | { kind: 'refused'; message: string }
  /** The accepted Waste Type already is the selection: no mutation, no recompute. */
  | { kind: 'unchanged' }
  /** No confirmed instance: nothing was saved. */
  | { kind: 'not_created' }
  | { kind: 'saved'; instanceId: string; accepted: B7WasteTypeContext; syncFailed: boolean }
  /** Not saved: the previous accepted Waste Type stands. */
  | { kind: 'rejected'; instanceId: string; message: string }
  /** The read-back found another persisted context: it is projected. */
  | { kind: 'changed'; instanceId: string; confirmed: B7WasteTypeContext; syncFailed: boolean }
  /** The persisted context could not be confirmed. */
  | { kind: 'unconfirmed'; instanceId: string };

/**
 * One Waste Type selection, planned from the CONFIRMED row when it runs. A
 * new row gets a blank instance first (existing creation path); the Waste
 * Type itself is always written by update_b7_waste_row_context (duplicate
 * validation). Nothing is ever replayed: an ambiguous update gets at most ONE
 * read-back; a confirmed context gets exactly ONE recompute.
 */
export const runB7WasteTypeCommit = async (
  row: B7WasteTypeRow | null,
  selection: B7WasteTypeContext,
  io: B7WasteTypeCommitIo,
): Promise<B7WasteTypeCommitResult> => {
  if (!row) return { kind: 'skipped' };
  // Never compared with a non-authoritative accepted context (an "unchanged"
  // could hide a different persisted type): refused before anything else.
  if (row.contextUnconfirmed === true) return { kind: 'refused', message: B7_WASTE_TYPE_UNCONFIRMED_MESSAGE };
  if (b7RowAnswerStateBlocksWrites(row)) return { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE };
  const requested: B7WasteTypeContext = { code: String(selection.code ?? '').trim(), label: String(selection.label ?? '').trim() };
  if (!requested.code || !requested.label) return { kind: 'unchanged' };
  if (row.instanceId && sameB7WasteTypeCode(row.accepted.code, requested.code)) return { kind: 'unchanged' };

  let instanceId = row.instanceId;
  if (!instanceId) {
    try {
      instanceId = await io.ensureInstance();
    } catch {
      instanceId = null;
    }
  }
  if (!instanceId || !io.isUuid(instanceId)) return { kind: 'not_created' };

  /** true when the recompute / refresh after a confirmed context failed. */
  const recomputeFailed = async () => {
    try {
      return !(await io.recompute());
    } catch {
      return true;
    }
  };

  let outcome: B7WasteContextUpdateOutcome = 'ambiguous';
  try {
    outcome = b7WasteContextUpdateOutcome(await io.update(instanceId, requested), instanceId);
  } catch {
    outcome = 'ambiguous';
  }
  if (outcome === 'confirmed') return { kind: 'saved', instanceId, accepted: requested, syncFailed: await recomputeFailed() };
  if (outcome === 'duplicate') return { kind: 'rejected', instanceId, message: B7_WASTE_TYPE_DUPLICATE_MESSAGE };
  if (outcome === 'rejected') return { kind: 'rejected', instanceId, message: B7_WASTE_TYPE_SAVE_FAILED_MESSAGE };

  let confirmed: B7WasteTypeContext | null = null;
  try {
    confirmed = await io.readBack(instanceId);
  } catch {
    confirmed = null;
  }
  if (!confirmed) return { kind: 'unconfirmed', instanceId };
  if (sameB7WasteTypeContext(confirmed, requested)) return { kind: 'saved', instanceId, accepted: requested, syncFailed: await recomputeFailed() };
  if (sameB7WasteTypeContext(confirmed, row.accepted)) return { kind: 'rejected', instanceId, message: B7_WASTE_TYPE_SAVE_FAILED_MESSAGE };
  return { kind: 'changed', instanceId, confirmed, syncFailed: await recomputeFailed() };
};

let b7WastePlaceholderSequence = 0;

/**
 * A fresh client-side identity for an empty, unpersisted Waste placeholder
 * row. Never reused in this session, so a deleted row's identity can never
 * pass to its replacement (queued operations for the deleted row then find no
 * row and are skipped). The identity is kept when the draft becomes persisted.
 */
export const nextB7WastePlaceholderRowId = (): string => {
  b7WastePlaceholderSequence += 1;
  return `b7-waste-placeholder-${Date.now().toString(36)}-${b7WastePlaceholderSequence}`;
};

/** Rows after a confirmed delete: never zero rows -- the last one becomes an empty placeholder. */
export const b7RowsAfterDelete = <T extends { rowId: string }>(rows: readonly T[], rowId: string, placeholder: () => T): T[] => {
  const remaining = rows.filter((candidate) => candidate.rowId !== rowId);
  return remaining.length > 0 ? remaining : [placeholder()];
};
