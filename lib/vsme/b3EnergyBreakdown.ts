/**
 * B3 Energy breakdown: numeric input and persistence (Numeric Input &
 * Persistence, P4A.1).
 *
 * Pure TypeScript, no React and no I/O. The component injects persistence
 * (saveAnswer / clearAnswer) and the authoritative read-back.
 *
 * - Accepted state: one EnergyCell per editable breakdown input plus the
 *   TotalEnergyConsumption aggregate, built from PERSISTED answers only
 *   (drafts never enter it). Stored values are resolved with the existing
 *   trusted-hydration rule (resolveNumericAnswerCommit with the stored text as
 *   its own accepted text), so a legitimately stored exponent form such as
 *   "1e-7" stays valid; a stored member text that cannot be resolved is kept
 *   visible as 'unresolved' and is never treated as zero.
 * - Formulas (unchanged): a row with a renewable and / or non-renewable value
 *   is in detail mode and its total is their sum (a missing member counts as
 *   nothing); otherwise an entered row total is used; the aggregate is the sum
 *   of the row totals that exist. Additions are exact decimal additions.
 * - planEnergyCommit(): one validated input -> the ordered writes, built from
 *   the accepted state at execution time. Every numeric target is checked
 *   against the exact transport contract BEFORE the first write.
 * - runEnergyCommitOperation() / runEnergyRecoveryOperation(): execute a plan
 *   write by write, stop at the first failed write, read back after a partial
 *   failure, and describe the explicit recovery for an incomplete operation.
 *
 * Storage contract (unchanged): member inputs are text-backed (value_text, the
 * canonical decimal), row totals and TotalEnergyConsumption are numeric
 * (value_numeric). Members and row totals keep their delete-row clear; the
 * aggregate is cleared through the safe numeric path (value_numeric NULL,
 * answer row and metadata kept).
 */
import { NUMERIC_SYNC_FAILED_MESSAGE, resolveNumericAnswerCommit } from '../numericAnswerCommit';
import type { NumericSaveOutcome } from '../numericAnswerCommit';
import { normalizeDecimalString, toExactJsonNumber } from '../exactNumericTransport';
import { formatLosslessNumericInputDisplay } from '../formatNumericDisplay';

export type EnergyRowKey = 'electricity_purchased' | 'self_generated_electricity' | 'fuels';
export type EnergyField = 'renewable' | 'nonRenewable' | 'total';
export type EnergyCellKey = `${EnergyRowKey}.${EnergyField}`;
export type EnergyTargetKey = EnergyCellKey | 'aggregate';

export const ENERGY_ROW_KEYS: readonly EnergyRowKey[] = ['electricity_purchased', 'self_generated_electricity', 'fuels'];
export const ENERGY_FIELDS: readonly EnergyField[] = ['renewable', 'nonRenewable', 'total'];

export const TOTAL_ENERGY_DATAPOINT = 'TotalEnergyConsumption';
export const ENERGY_DATAPOINTS: Record<EnergyRowKey, Record<EnergyField, string>> = {
  electricity_purchased: {
    renewable: 'EnergyConsumptionFromElectricity_RenewableEnergyMember',
    nonRenewable: 'EnergyConsumptionFromElectricity_NonRenewableEnergyMember',
    total: 'EnergyConsumptionFromElectricity',
  },
  self_generated_electricity: {
    renewable: 'EnergyConsumptionFromSelfGeneratedElectricity_RenewableEnergyMember',
    nonRenewable: 'EnergyConsumptionFromSelfGeneratedElectricity_NonRenewableEnergyMember',
    total: 'EnergyConsumptionFromSelfGeneratedElectricity',
  },
  fuels: {
    renewable: 'EnergyConsumptionFromFuels_RenewableEnergyMember',
    nonRenewable: 'EnergyConsumptionFromFuels_NonRenewableEnergyMember',
    total: 'EnergyConsumptionFromFuels',
  },
};

export const energyCellKey = (rowKey: EnergyRowKey, field: EnergyField): EnergyCellKey => `${rowKey}.${field}`;

/** Every target, in a stable order (members and row totals, then the aggregate). */
export const ENERGY_TARGET_KEYS: readonly EnergyTargetKey[] = [
  ...ENERGY_ROW_KEYS.flatMap((rowKey) => ENERGY_FIELDS.map((field) => energyCellKey(rowKey, field))),
  'aggregate',
];

export const energyDatapointFor = (target: EnergyTargetKey): string => {
  if (target === 'aggregate') return TOTAL_ENERGY_DATAPOINT;
  const [rowKey, field] = target.split('.') as [EnergyRowKey, EnergyField];
  return ENERGY_DATAPOINTS[rowKey][field];
};

const isMemberField = (field: EnergyField) => field === 'renewable' || field === 'nonRenewable';
const isMemberTarget = (target: EnergyTargetKey) => target !== 'aggregate' && isMemberField(target.split('.')[1] as EnergyField);

// --- Messages ---------------------------------------------------------------

export const ENERGY_NOT_SAVED_MESSAGE = 'This value could not be saved. Try again.';
export const ENERGY_MANUAL_MODE_MESSAGE = 'To edit detailed breakdown values, clear the total value first.';
export const ENERGY_BREAKDOWN_PRESENT_MESSAGE = 'To enter a total value manually, clear the breakdown values first.';
export const ENERGY_ROW_TOTAL_MODE_MESSAGE = 'Clear the row total to enter the detailed breakdown.';
export const ENERGY_UNRESOLVED_BLOCK_MESSAGE = 'A saved breakdown value could not be read as a number. Correct or clear it first.';
export const ENERGY_UNRESOLVED_VALUE_MESSAGE = 'This saved value could not be read as a number. Correct or clear it.';
export const ENERGY_TOTAL_PRECISION_MESSAGE = 'The resulting total has more digits than can be saved exactly.';
export const ENERGY_INCOMPLETE_MESSAGE =
  'Some energy values could not be saved. The table shows the values that are currently saved. Retry to finish saving.';
export const ENERGY_UNCONFIRMED_MESSAGE =
  'The saved energy values could not be confirmed. Retry, or refresh the page before making further changes.';
export const ENERGY_CONFLICT_MESSAGE =
  'The incomplete save could not be finished because the saved values have changed. Review the values below.';
export const ENERGY_INCONSISTENT_MESSAGE = 'The saved totals do not match the saved breakdown values.';

// --- Cells and exact arithmetic --------------------------------------------

export type EnergyCell =
  | { kind: 'empty' }
  | { kind: 'value'; canonical: string }
  /** A stored value that cannot be resolved as an exact number; kept as stored. */
  | { kind: 'unresolved'; raw: string };

export type EnergyComputed = { kind: 'none' } | { kind: 'value'; canonical: string } | { kind: 'unresolved' };

const EMPTY: EnergyCell = { kind: 'empty' };

/** A persisted value -> accepted cell (never re-validated as user input). */
export const resolveStoredEnergyValue = (raw: unknown): EnergyCell => {
  const text = raw === null || raw === undefined ? '' : String(raw);
  const resolution = resolveNumericAnswerCommit(text, text);
  if (resolution.kind === 'empty') return EMPTY;
  if (resolution.kind === 'value') return { kind: 'value', canonical: resolution.canonical };
  return { kind: 'unresolved', raw: text };
};

const splitDecimal = (canonical: string) => {
  const normalized = normalizeDecimalString(canonical);
  const negative = normalized.startsWith('-');
  const [integerDigits, fractionDigits = ''] = (negative ? normalized.slice(1) : normalized).split('.');
  return { negative, integerDigits, fractionDigits };
};

/**
 * Exact sum of canonical decimals (plain or exponent form). No conversion
 * through a JavaScript number, no rounding. Returns a normalized decimal.
 */
export const addExactDecimals = (values: readonly string[]): string => {
  const parts = values.map(splitDecimal);
  const scale = parts.reduce((max, part) => Math.max(max, part.fractionDigits.length), 0);
  let sum = BigInt(0);
  for (const part of parts) {
    const digits = BigInt(`${part.integerDigits}${part.fractionDigits.padEnd(scale, '0')}`);
    sum += part.negative ? -digits : digits;
  }
  const negative = sum < BigInt(0);
  const digits = (negative ? -sum : sum).toString().padStart(scale + 1, '0');
  const integerDigits = digits.slice(0, digits.length - scale);
  const fractionDigits = scale > 0 ? digits.slice(digits.length - scale) : '';
  return normalizeDecimalString(`${negative ? '-' : ''}${integerDigits}${fractionDigits ? `.${fractionDigits}` : ''}`);
};

const sameValue = (a: EnergyCell, b: EnergyCell): boolean => {
  if (a.kind === 'empty' && b.kind === 'empty') return true;
  if (a.kind === 'value' && b.kind === 'value') return normalizeDecimalString(a.canonical) === normalizeDecimalString(b.canonical);
  return false;
};

/** Lossless blurred display of a calculated or accepted value; '—' otherwise. */
export const formatEnergyValue = (value: EnergyComputed | EnergyCell): string => (
  value.kind === 'value' ? formatLosslessNumericInputDisplay(normalizeDecimalString(value.canonical)) : '—'
);

/** Underlying editable text of an accepted cell (normalized; unresolved text kept as stored). */
export const energyCellInputText = (cell: EnergyCell): string => {
  if (cell.kind === 'value') return normalizeDecimalString(cell.canonical);
  if (cell.kind === 'unresolved') return cell.raw;
  return '';
};

// --- Accepted state and formulas -------------------------------------------

export type EnergyRowState = Record<EnergyField, EnergyCell>;
export type EnergyState = {
  rows: Record<EnergyRowKey, EnergyRowState>;
  aggregate: EnergyCell;
  /** TotalEnergyConsumption is marked N/A (manual mode then does not apply). */
  aggregateNa: boolean;
};

export type StoredEnergyAnswer = { value_text?: unknown; value_numeric?: unknown; na?: boolean };

/**
 * Builds the accepted state from persisted answers. Members read value_text
 * (their current storage), row totals and the aggregate read value_numeric.
 */
export const buildEnergyState = (read: (target: EnergyTargetKey) => StoredEnergyAnswer | undefined): EnergyState => {
  const rows = {} as Record<EnergyRowKey, EnergyRowState>;
  for (const rowKey of ENERGY_ROW_KEYS) {
    const row = {} as EnergyRowState;
    for (const field of ENERGY_FIELDS) {
      const answer = read(energyCellKey(rowKey, field));
      row[field] = resolveStoredEnergyValue(isMemberField(field) ? answer?.value_text : answer?.value_numeric);
    }
    rows[rowKey] = row;
  }
  const aggregateAnswer = read('aggregate');
  return {
    rows,
    aggregate: resolveStoredEnergyValue(aggregateAnswer?.value_numeric),
    aggregateNa: aggregateAnswer?.na === true,
  };
};

const sumComputed = (cells: readonly EnergyCell[]): EnergyComputed => {
  const present = cells.filter((cell) => cell.kind !== 'empty');
  if (present.length === 0) return { kind: 'none' };
  if (present.some((cell) => cell.kind === 'unresolved')) return { kind: 'unresolved' };
  return { kind: 'value', canonical: addExactDecimals(present.map((cell) => (cell as { canonical: string }).canonical)) };
};

export const isRowDetailMode = (row: EnergyRowState): boolean => row.renewable.kind !== 'empty' || row.nonRenewable.kind !== 'empty';

/** Existing row formula: members (detail mode) win over an entered row total. */
export const computeRowTotal = (row: EnergyRowState): EnergyComputed => {
  if (isRowDetailMode(row)) return sumComputed([row.renewable, row.nonRenewable]);
  if (row.total.kind === 'value') return { kind: 'value', canonical: normalizeDecimalString(row.total.canonical) };
  if (row.total.kind === 'unresolved') return { kind: 'unresolved' };
  return { kind: 'none' };
};

const computedToCell = (computed: EnergyComputed, raw = ''): EnergyCell => {
  if (computed.kind === 'value') return { kind: 'value', canonical: computed.canonical };
  if (computed.kind === 'unresolved') return { kind: 'unresolved', raw };
  return EMPTY;
};

export const computeGrandTotal = (state: EnergyState): EnergyComputed => (
  sumComputed(ENERGY_ROW_KEYS.map((rowKey) => computedToCell(computeRowTotal(state.rows[rowKey]))))
);

/** Presentation-only column total (sum of that member column over all rows). */
export const computeColumnTotal = (state: EnergyState, field: 'renewable' | 'nonRenewable'): EnergyComputed => (
  sumComputed(ENERGY_ROW_KEYS.map((rowKey) => state.rows[rowKey][field]))
);

export const isBreakdownEmpty = (state: EnergyState): boolean => (
  ENERGY_ROW_KEYS.every((rowKey) => ENERGY_FIELDS.every((field) => state.rows[rowKey][field].kind === 'empty'))
);

/** Accepted manual mode: a persisted manual total (zero included), no breakdown, not N/A. */
export const isManualModeAccepted = (state: EnergyState): boolean => (
  isBreakdownEmpty(state) && state.aggregate.kind !== 'empty' && !state.aggregateNa
);

export const energyHasUnresolved = (state: EnergyState): boolean => (
  ENERGY_ROW_KEYS.some((rowKey) => ENERGY_FIELDS.some((field) => state.rows[rowKey][field].kind === 'unresolved'))
);

// --- UI modes (input locks) -------------------------------------------------

export type EnergyDrafts = Partial<Record<EnergyTargetKey, string>>;

export type EnergyUiModes = {
  rows: Record<EnergyRowKey, { detail: boolean; totalMode: boolean }>;
  /** "Computed from energy breakdown". */
  detailDriven: boolean;
  /** "Manual total entry" with a value: the breakdown inputs are disabled. */
  totalOnly: boolean;
};

/**
 * Input locks. Like the migrated manual total (P3A), locks react to non-empty
 * drafts so the two modes stay mutually exclusive while typing; nothing is
 * cleared, persisted or calculated from a draft. Without a draft, the accepted
 * state decides -- so a persisted manual total (zero included) restores manual
 * mode after hydration.
 */
export const deriveEnergyUiModes = (state: EnergyState, drafts: EnergyDrafts): EnergyUiModes => {
  const occupied = (target: EnergyTargetKey, cell: EnergyCell) => {
    const draft = drafts[target];
    return draft !== undefined ? draft.trim() !== '' : cell.kind !== 'empty';
  };
  const rows = {} as EnergyUiModes['rows'];
  for (const rowKey of ENERGY_ROW_KEYS) {
    const row = state.rows[rowKey];
    const detail = occupied(energyCellKey(rowKey, 'renewable'), row.renewable)
      || occupied(energyCellKey(rowKey, 'nonRenewable'), row.nonRenewable);
    rows[rowKey] = { detail, totalMode: !detail && occupied(energyCellKey(rowKey, 'total'), row.total) };
  }
  const detailDriven = ENERGY_ROW_KEYS.some((rowKey) => rows[rowKey].detail || rows[rowKey].totalMode);
  const aggregateDraft = drafts.aggregate;
  const manualOccupied = !state.aggregateNa && (
    aggregateDraft !== undefined ? aggregateDraft.trim() !== '' : isManualModeAccepted(state)
  );
  return { rows, detailDriven, totalOnly: !detailDriven && manualOccupied };
};

// --- Planning -----------------------------------------------------------------

/** One persistence step: canonical decimal, or '' to clear. */
export type EnergyWrite = { target: EnergyTargetKey; value: string };

/**
 * How a write is persisted (existing storage contract):
 * - member value -> saveAnswer as text (value_text)
 * - row total value -> saveAnswer as number (value_numeric)
 * - member / row total clear -> clearAnswer (existing delete-row clear)
 * - aggregate value or clear -> saveAnswer as number; '' keeps the row and its
 *   metadata (value_numeric NULL)
 */
export type EnergyWriteMethod = 'save_text' | 'save_numeric' | 'clear_row';
export const energyWriteMethod = (write: EnergyWrite): EnergyWriteMethod => {
  if (write.target === 'aggregate') return 'save_numeric';
  if (write.value === '') return 'clear_row';
  return isMemberTarget(write.target) ? 'save_text' : 'save_numeric';
};

export type EnergyRejectReason = 'manual_mode' | 'row_total_mode' | 'unresolved' | 'precision' | 'unconfirmed';

export const energyRejectMessage = (reason: EnergyRejectReason): string => {
  switch (reason) {
    case 'manual_mode': return ENERGY_MANUAL_MODE_MESSAGE;
    case 'row_total_mode': return ENERGY_ROW_TOTAL_MODE_MESSAGE;
    case 'unresolved': return ENERGY_UNRESOLVED_BLOCK_MESSAGE;
    case 'precision': return ENERGY_TOTAL_PRECISION_MESSAGE;
    case 'unconfirmed': return ENERGY_UNCONFIRMED_MESSAGE;
  }
};

export type EnergyPlan =
  | { kind: 'plan'; writes: EnergyWrite[]; next: EnergyState }
  | { kind: 'rejected'; reason: EnergyRejectReason };

const cellToWriteValue = (cell: EnergyCell): string => (cell.kind === 'value' ? cell.canonical : '');

const withRow = (state: EnergyState, rowKey: EnergyRowKey, row: EnergyRowState): EnergyState => ({
  ...state,
  rows: { ...state.rows, [rowKey]: row },
});

/**
 * Builds writes for the targets whose planned cell differs from the accepted
 * one, in the given order, after validating every numeric target exactly.
 */
const finishPlan = (before: EnergyState, next: EnergyState, order: readonly EnergyTargetKey[]): EnergyPlan => {
  const cellOf = (state: EnergyState, target: EnergyTargetKey): EnergyCell => {
    if (target === 'aggregate') return state.aggregate;
    const [rowKey, field] = target.split('.') as [EnergyRowKey, EnergyField];
    return state.rows[rowKey][field];
  };
  const writes: EnergyWrite[] = [];
  for (const target of order) {
    const planned = cellOf(next, target);
    if (planned.kind === 'unresolved') return { kind: 'rejected', reason: 'unresolved' };
    if (sameValue(planned, cellOf(before, target))) continue;
    const value = cellToWriteValue(planned);
    if (value !== '' && toExactJsonNumber(value) === null) return { kind: 'rejected', reason: 'precision' };
    writes.push({ target, value });
  }
  const aggregateWritten = writes.some((write) => write.target === 'aggregate');
  return { kind: 'plan', writes, next: aggregateWritten ? { ...next, aggregateNa: false } : next };
};

/** Aggregate after a breakdown change (existing rules). */
const plannedAggregate = (before: EnergyState, next: EnergyState): EnergyCell | 'unresolved' => {
  if (isBreakdownEmpty(next)) {
    // The breakdown became empty: the computed aggregate is cleared (existing
    // behaviour). An already empty breakdown never touches a manual total.
    return isBreakdownEmpty(before) ? before.aggregate : EMPTY;
  }
  const grand = computeGrandTotal(next);
  if (grand.kind === 'unresolved') return 'unresolved';
  return computedToCell(grand);
};

/**
 * Plans one validated commit of a breakdown input from the accepted state at
 * execution time. `candidate` is the canonical decimal, or '' to clear.
 */
export const planEnergyCommit = (
  state: EnergyState,
  rowKey: EnergyRowKey,
  field: EnergyField,
  candidate: string,
): EnergyPlan => {
  const candidateCell: EnergyCell = candidate === '' ? EMPTY : { kind: 'value', canonical: candidate };
  if (candidate !== '' && isManualModeAccepted(state)) return { kind: 'rejected', reason: 'manual_mode' };

  const row = state.rows[rowKey];
  let nextRow: EnergyRowState;
  let order: EnergyTargetKey[];
  if (isMemberField(field)) {
    const wasDetail = isRowDetailMode(row);
    if (candidate !== '' && !wasDetail && row.total.kind !== 'empty') return { kind: 'rejected', reason: 'row_total_mode' };
    const members = { ...row, [field]: candidateCell };
    if (isRowDetailMode(members)) {
      const rowTotal = computeRowTotal(members);
      if (rowTotal.kind === 'unresolved') return { kind: 'rejected', reason: 'unresolved' };
      nextRow = { ...members, total: computedToCell(rowTotal) };
    } else {
      // The detail row was cleared: its row total is cleared too (existing).
      nextRow = wasDetail ? { ...members, total: EMPTY } : members;
    }
    const other: EnergyField = field === 'renewable' ? 'nonRenewable' : 'renewable';
    order = [energyCellKey(rowKey, field), energyCellKey(rowKey, other), energyCellKey(rowKey, 'total')];
  } else {
    if (candidate !== '') {
      // A row total replaces the member breakdown of this row (existing).
      nextRow = { renewable: EMPTY, nonRenewable: EMPTY, total: candidateCell };
    } else {
      const rowTotal = computeRowTotal({ ...row, total: EMPTY });
      if (rowTotal.kind === 'unresolved') return { kind: 'rejected', reason: 'unresolved' };
      nextRow = { ...row, total: computedToCell(rowTotal) };
    }
    order = [energyCellKey(rowKey, 'total'), energyCellKey(rowKey, 'renewable'), energyCellKey(rowKey, 'nonRenewable')];
  }

  const next = withRow(state, rowKey, nextRow);
  const aggregate = plannedAggregate(state, next);
  if (aggregate === 'unresolved') return { kind: 'rejected', reason: 'unresolved' };
  return finishPlan(state, { ...next, aggregate }, [...order, 'aggregate']);
};

export type EnergyRecalculation =
  | { kind: 'consistent' }
  | { kind: 'blocked' }
  | { kind: 'rejected'; reason: EnergyRejectReason }
  | { kind: 'plan'; writes: EnergyWrite[]; next: EnergyState };

/**
 * Persisted totals that do not match the persisted breakdown (an incomplete
 * earlier operation, or legacy values). Recomputes detail-mode row totals and
 * the aggregate from the confirmed contributors. Blocked while any
 * contributor cannot be resolved -- an aggregate is never overwritten with a
 * potentially incomplete sum. A manual total (empty breakdown) is never touched.
 */
export const planEnergyRecalculation = (state: EnergyState): EnergyRecalculation => {
  if (energyHasUnresolved(state) || computeGrandTotal(state).kind === 'unresolved') return { kind: 'blocked' };
  let next = state;
  for (const rowKey of ENERGY_ROW_KEYS) {
    const row = next.rows[rowKey];
    if (!isRowDetailMode(row)) continue;
    next = withRow(next, rowKey, { ...row, total: computedToCell(computeRowTotal(row)) });
  }
  if (!isBreakdownEmpty(next)) next = { ...next, aggregate: computedToCell(computeGrandTotal(next)) };
  const plan = finishPlan(state, next, ENERGY_TARGET_KEYS);
  if (plan.kind === 'rejected') return plan;
  return plan.writes.length === 0 ? { kind: 'consistent' } : plan;
};

// --- Execution, partial failures and recovery ------------------------------

export type EnergyExecution =
  | { kind: 'saved'; syncFailed: boolean }
  /** The first write failed or was refused: nothing was persisted. */
  | { kind: 'not_saved' }
  /** Earlier writes were persisted, a later one failed: the rest was not attempted. */
  | { kind: 'partial'; completed: number };

/** Sequential, non-transactional execution; stops at the first failed write. */
export const executeEnergyWrites = async (
  writes: readonly EnergyWrite[],
  write: (step: EnergyWrite) => Promise<NumericSaveOutcome>,
): Promise<EnergyExecution> => {
  let syncFailed = false;
  for (let index = 0; index < writes.length; index += 1) {
    let outcome: NumericSaveOutcome;
    try {
      outcome = await write(writes[index]);
    } catch {
      outcome = { status: 'not_saved' };
    }
    if (outcome.status === 'saved' || outcome.status === 'saved_sync_failed') {
      if (outcome.status === 'saved_sync_failed') syncFailed = true;
      continue;
    }
    return index === 0 ? { kind: 'not_saved' } : { kind: 'partial', completed: index };
  }
  return { kind: 'saved', syncFailed };
};

/** How an incomplete operation is finished, from confirmed persisted state. */
export type EnergyRecovery =
  | {
    kind: 'retry';
    rowKey: EnergyRowKey;
    field: EnergyField;
    candidate: string;
    /**
     * The affected row's accepted values before the incomplete operation and
     * as planned by it (P4A.2). Retry is refused when any of them now holds a
     * persisted value that is neither -- a newer member value or row-mode
     * decision is never overwritten. The aggregate is not compared: Retry
     * always recalculates it from the confirmed rows.
     */
    rowBefore: EnergyRowState;
    rowPlanned: EnergyRowState;
  }
  | { kind: 'recalculate' };

export type EnergyOperationResult =
  | { kind: 'skipped' }
  | { kind: 'rejected'; reason: EnergyRejectReason }
  /** Retry only: the committed input changed since the incomplete operation. */
  | { kind: 'conflict' }
  | { kind: 'saved'; syncFailed: boolean }
  | { kind: 'not_saved' }
  /** Recovery only: the read-back before planning failed; nothing was written. */
  | { kind: 'unconfirmed' }
  | {
    kind: 'partial';
    /** Authoritative state read back after the failure; null when unconfirmed. */
    confirmed: EnergyState | null;
    /** The commit's report was still active (read-back and UI only then). */
    reportActive: boolean;
    recovery: EnergyRecovery;
  };

export type EnergyOperationIo = {
  /** Persists one step for the operation's own report. */
  write: (step: EnergyWrite) => Promise<NumericSaveOutcome>;
  /** Authoritative read-back of the Energy answers; null when it fails. */
  readBack: () => Promise<EnergyState | null>;
  isReportActive: () => boolean;
};

const safeReadBack = async (io: EnergyOperationIo): Promise<EnergyState | null> => {
  try {
    return await io.readBack();
  } catch {
    return null;
  }
};

const executePlan = async (
  writes: readonly EnergyWrite[],
  io: EnergyOperationIo,
  recovery: EnergyRecovery,
): Promise<EnergyOperationResult> => {
  const execution = await executeEnergyWrites(writes, io.write);
  if (execution.kind !== 'partial') return execution;
  // Never claim the whole operation, never pretend earlier writes were undone:
  // reconcile with what is actually persisted (only for the active report).
  const reportActive = io.isReportActive();
  const confirmed = reportActive ? await safeReadBack(io) : null;
  return { kind: 'partial', confirmed, reportActive, recovery };
};

/**
 * One breakdown commit. The plan is built from `getState()` when the operation
 * RUNS (the latest accepted state), plus the commit's own validated candidate.
 * `isBlocked` refuses every write while the saved state is unconfirmed.
 */
export const runEnergyCommitOperation = async (
  request: {
    getState: () => EnergyState;
    rowKey: EnergyRowKey;
    field: EnergyField;
    candidate: string;
    isBlocked: () => boolean;
  },
  io: EnergyOperationIo,
): Promise<EnergyOperationResult> => {
  if (!io.isReportActive()) return { kind: 'skipped' };
  if (request.isBlocked()) return { kind: 'rejected', reason: 'unconfirmed' };
  const state = request.getState();
  const plan = planEnergyCommit(state, request.rowKey, request.field, request.candidate);
  if (plan.kind === 'rejected') return plan;
  return executePlan(plan.writes, io, {
    kind: 'retry',
    rowKey: request.rowKey,
    field: request.field,
    candidate: request.candidate,
    rowBefore: state.rows[request.rowKey],
    rowPlanned: plan.next.rows[request.rowKey],
  });
};

/**
 * Explicit recovery of an incomplete operation (or of totals that do not match
 * the persisted breakdown). Always starts from an authoritative read-back;
 * `afterReadBack` lets the caller apply it before any write; when it reports
 * `false` (the read-back could not be synchronized), nothing is written and
 * the state stays unconfirmed. A retry is refused before any write when a
 * value of the affected row no longer holds its previous or planned
 * value (a newer edit wins).
 */
export const runEnergyRecoveryOperation = async (
  recovery: EnergyRecovery,
  io: EnergyOperationIo & { afterReadBack?: (confirmed: EnergyState) => Promise<boolean | void> },
): Promise<EnergyOperationResult> => {
  if (!io.isReportActive()) return { kind: 'skipped' };
  const confirmed = await safeReadBack(io);
  if (!confirmed) return { kind: 'unconfirmed' };
  if (io.afterReadBack && (await io.afterReadBack(confirmed)) === false) return { kind: 'unconfirmed' };
  if (!io.isReportActive()) return { kind: 'skipped' };

  if (recovery.kind === 'recalculate') {
    const plan = planEnergyRecalculation(confirmed);
    if (plan.kind === 'consistent') return { kind: 'saved', syncFailed: false };
    if (plan.kind === 'blocked') return { kind: 'rejected', reason: 'unresolved' };
    if (plan.kind === 'rejected') return plan;
    return executePlan(plan.writes, io, recovery);
  }

  const confirmedRow = confirmed.rows[recovery.rowKey];
  const rowChanged = ENERGY_FIELDS.some((field) => (
    !sameValue(confirmedRow[field], recovery.rowBefore[field]) && !sameValue(confirmedRow[field], recovery.rowPlanned[field])
  ));
  if (rowChanged) return { kind: 'conflict' };
  const plan = planEnergyCommit(confirmed, recovery.rowKey, recovery.field, recovery.candidate);
  if (plan.kind === 'rejected') return plan;
  return executePlan(plan.writes, io, recovery);
};

// --- Outcome mapping and feedback -------------------------------------------

/**
 * NumericSaveOutcome reported to the coordinator for a breakdown commit (it
 * decides whether the field's draft is cleared). After a partial failure the
 * committed input itself is persisted -- its write ran first (or it already
 * held the value) -- so its draft is settled; the card shows the rest.
 */
export const energyCommitOutcome = (result: EnergyOperationResult): NumericSaveOutcome => {
  switch (result.kind) {
    case 'skipped': return { status: 'skipped' };
    case 'saved': return result.syncFailed ? { status: 'saved_sync_failed' } : { status: 'saved' };
    case 'partial': return { status: 'saved_sync_failed' };
    default: return { status: 'not_saved' };
  }
};

export type EnergyIssue =
  | { kind: 'incomplete'; recovery: EnergyRecovery }
  | { kind: 'unconfirmed'; recovery: EnergyRecovery }
  | { kind: 'conflict' };

export const energyIssueMessage = (issue: EnergyIssue): string => {
  if (issue.kind === 'incomplete') return ENERGY_INCOMPLETE_MESSAGE;
  if (issue.kind === 'unconfirmed') return ENERGY_UNCONFIRMED_MESSAGE;
  return ENERGY_CONFLICT_MESSAGE;
};

export type EnergyFeedback = {
  /** Field-level feedback for the committed input (commits only). */
  field: { kind: 'invalid' | 'sync'; message: string } | null;
  /** Card-level issue: a new value, null to clear it, or 'keep'. */
  issue: EnergyIssue | null | 'keep';
};

const issueAfterPartial = (result: Extract<EnergyOperationResult, { kind: 'partial' }>): EnergyIssue => (
  result.confirmed ? { kind: 'incomplete', recovery: result.recovery } : { kind: 'unconfirmed', recovery: result.recovery }
);

export const planEnergyCommitFeedback = (result: EnergyOperationResult): EnergyFeedback => {
  switch (result.kind) {
    case 'rejected': return { field: { kind: 'invalid', message: energyRejectMessage(result.reason) }, issue: 'keep' };
    case 'not_saved': return { field: { kind: 'invalid', message: ENERGY_NOT_SAVED_MESSAGE }, issue: 'keep' };
    case 'saved': return { field: result.syncFailed ? { kind: 'sync', message: NUMERIC_SYNC_FAILED_MESSAGE } : null, issue: 'keep' };
    case 'partial': return { field: null, issue: result.reportActive ? issueAfterPartial(result) : 'keep' };
    default: return { field: null, issue: 'keep' };
  }
};

export const planEnergyRecoveryFeedback = (result: EnergyOperationResult, recovery: EnergyRecovery): EnergyIssue | null | 'keep' => {
  switch (result.kind) {
    case 'saved': return null;
    case 'unconfirmed': return { kind: 'unconfirmed', recovery };
    // The read-back succeeded, then the first write failed: confirmed, incomplete.
    case 'not_saved': return { kind: 'incomplete', recovery };
    case 'partial': return result.reportActive ? issueAfterPartial(result) : 'keep';
    case 'conflict':
    case 'rejected': return { kind: 'conflict' };
    default: return 'keep';
  }
};
