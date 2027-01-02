/**
 * B8 Country of employment -- Number of employees numeric input and
 * persistence (Phase 2B.1).
 *
 * Pure TypeScript, no React and no I/O. The B8 renderer in
 * VsmeSectionClient.tsx injects the existing RPC wrappers
 * (create_b8_country_employment_instance, upsert_b8_country_employment_row,
 * delete_b8_country_employment_instance_if_orphaned,
 * delete_b8_country_employment_instance, set_b8_country_employment_table_state),
 * the authoritative read-back and the CTA / omitted-summary refreshes.
 *
 * - Numeric policy: the shared resolver (parseNumericInput, exact JSON-number
 *   transport, trusted persisted values) with the non-negative policy, plus a
 *   Country-only storage check on the canonical decimal string: the existing
 *   disclosure_answer.value_numeric NUMERIC(20,4) holds at most 16 integer
 *   and 4 significant fractional digits (insignificant trailing zeros are
 *   fine). Nothing is rounded; no floating-point or epsilon comparison.
 * - Accepted rows hold persisted / confirmed values only. Every operation
 *   (employee commit, country change, delete) is evaluated against the
 *   latest ACCEPTED row when it runs: upsert_b8_country_employment_row writes
 *   the country AND the employee count, so the counterpart field always comes
 *   from the accepted row, never from a draft.
 * - The existing lifecycle contracts are kept: lazy instance creation, the
 *   surviving instance UUID / NULL response, compensating orphan cleanup with
 *   its retained / deleted / not_found outcomes and the read-back
 *   reconciliation when the cleanup outcome is unknown.
 * - Persistence and synchronization (CTA refresh, omitted summary) are
 *   reported separately: a failed refresh is "saved, not synchronized".
 * - The allocation summary uses exact decimal arithmetic on accepted rows
 *   with both a country and an employee count.
 */
import { addExactDecimals, compareExactDecimals, toExactDecimalText } from '../exactDecimalArithmetic';
import { normalizeDecimalString, toExactJsonNumber } from '../exactNumericTransport';
import { formatLosslessNumericInputDisplay } from '../formatNumericDisplay';
import { NUMERIC_INPUT_PRECISION_MESSAGE, resolveNumericAnswerCommit } from '../numericAnswerCommit';
import type { NumericAnswerCommit, NumericSaveOutcome } from '../numericAnswerCommit';
import { operationCountKey, operationCountsAfter } from './ctaCompletionProjection';
import type { OperationCounts } from './ctaCompletionProjection';

// --- Policy and messages ------------------------------------------------------

/** One ordered chain per report for every Country table mutation. */
export const B8_COUNTRY_CHAIN_ID = 'b8-country-table';

/** Non-negative decimals; zero and fractions are valid (shared defaults unchanged). */
export const B8_COUNTRY_EMPLOYEES_POLICY = { allowNegative: false } as const;

/** disclosure_answer.value_numeric NUMERIC(20,4). */
export const B8_COUNTRY_EMPLOYEES_MAX_FRACTION_DIGITS = 4;
export const B8_COUNTRY_EMPLOYEES_MAX_INTEGER_DIGITS = 16;

export const B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE = 'Enter a number with at most 4 decimal places.';
export const B8_COUNTRY_EMPLOYEES_CAPACITY_MESSAGE = 'This number is too large to be saved.';
/** Existing wording (duplicate check, "Select a country first." hint, save / delete fallbacks). */
export const B8_COUNTRY_DUPLICATE_MESSAGE = 'This country is already added.';
export const B8_COUNTRY_SELECT_FIRST_MESSAGE = 'Select a country first.';
export const B8_COUNTRY_ROW_SAVE_FAILED_MESSAGE = 'Failed to save country allocation row.';
export const B8_COUNTRY_ROW_DELETE_FAILED_MESSAGE = 'Failed to delete row.';
export const B8_COUNTRY_TABLE_STATE_FAILED_MESSAGE = 'Failed to update table state.';
export const B8_COUNTRY_TABLE_LOCKED_MESSAGE =
  'Not saved: this table is marked as Not applicable or Omitted.';
/** A Country mutation was saved but progress or the omitted summary could not be refreshed. */
export const B8_COUNTRY_SYNC_FAILED_MESSAGE =
  'Saved. Progress or the list of omitted disclosures could not be refreshed; reload the page to update them.';

// --- Numeric resolution ---------------------------------------------------------

/**
 * Storage check of a canonical (or trusted persisted) decimal against
 * NUMERIC(20,4): null when it fits exactly, otherwise the message. Evaluated
 * on the normalized decimal string (trailing fractional zeros are not
 * significant), never through a JavaScript number.
 */
export const checkB8CountryEmployeesStorage = (canonical: string): string | null => {
  const normalized = normalizeDecimalString(canonical.trim());
  const unsigned = normalized.startsWith('-') ? normalized.slice(1) : normalized;
  const [integerDigits = '0', fractionDigits = ''] = unsigned.split('.');
  if (fractionDigits.length > B8_COUNTRY_EMPLOYEES_MAX_FRACTION_DIGITS) return B8_COUNTRY_EMPLOYEES_SCALE_MESSAGE;
  if (integerDigits.length > B8_COUNTRY_EMPLOYEES_MAX_INTEGER_DIGITS) return B8_COUNTRY_EMPLOYEES_CAPACITY_MESSAGE;
  return null;
};

/**
 * Commit resolution of a Number of employees draft: the shared resolver with
 * the Country policy (non-negative, exact transport, trusted untouched
 * accepted text), then the local storage check. Used by blur and Enter alike.
 */
export const resolveB8CountryEmployeesCommit = (rawText: unknown, acceptedText?: string | null): NumericAnswerCommit => {
  const resolution = resolveNumericAnswerCommit(rawText, acceptedText, B8_COUNTRY_EMPLOYEES_POLICY);
  if (resolution.kind !== 'value') return resolution;
  const storageMessage = checkB8CountryEmployeesStorage(resolution.canonical);
  return storageMessage ? { kind: 'invalid', message: storageMessage } : resolution;
};

/** Exact equality of two accepted / canonical employee texts ('' = no value). */
export const sameB8CountryEmployees = (a: string, b: string): boolean => {
  const left = String(a ?? '').trim();
  const right = String(b ?? '').trim();
  if (left === '' || right === '') return left === right;
  const leftExact = toExactDecimalText(left);
  const rightExact = toExactDecimalText(right);
  if (leftExact === null || rightExact === null) return left === right;
  return compareExactDecimals(leftExact, rightExact) === 0;
};

/**
 * RPC parameter of an accepted / canonical employee text: null clears, a JSON
 * number that reproduces the decimal exactly, or undefined when it cannot be
 * transported exactly (the write must be refused).
 */
export const b8CountryEmployeesParam = (text: string): number | null | undefined => {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return null;
  const exact = toExactDecimalText(trimmed);
  if (exact === null) return undefined;
  return toExactJsonNumber(normalizeDecimalString(exact)) ?? undefined;
};

/** Accepted text stored after a confirmed write (normalized decimal; '' = none). */
const acceptedEmployeesText = (text: string): string => {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return '';
  const exact = toExactDecimalText(trimmed);
  return exact === null ? trimmed : normalizeDecimalString(exact);
};

const normalizeCountryCode = (code: unknown): string => String(code ?? '').trim().toUpperCase();

// --- Accepted rows --------------------------------------------------------------

/**
 * One accepted Country row. `id` is the stable UI identity (never the
 * database id, never reused); `instanceId` the persisted instance or null.
 * `employees` is the accepted text ('' = no persisted employee count).
 */
export type B8CountryAcceptedRow = {
  id: string;
  instanceId: string | null;
  countryCode: string;
  employees: string;
};

export type B8CountryRowValues = { countryCode: string; employees: string };
export type B8CountryRowPatch = Partial<Omit<B8CountryAcceptedRow, 'id'>>;

/** The only local placeholder: nothing persisted, accepted or requested. */
export const isB8CountryRowEmpty = (row: B8CountryAcceptedRow): boolean => (
  !row.instanceId && normalizeCountryCode(row.countryCode) === '' && String(row.employees ?? '').trim() === ''
);

/**
 * Phase 3A: availability of a row's Number of employees input (accepted
 * values only, never a draft). With an accepted or requested country: as
 * before. Without one, only while an accepted employee count exists (zero
 * included), so a countryless partial row can still be cleared; a new
 * non-empty count without a country stays refused by the commit itself.
 * Table state and deletion conditions are applied by the caller.
 */
export const isB8CountryEmployeesInputAvailable = (
  row: B8CountryAcceptedRow,
  pendingCountryCode?: string | null,
): boolean => (
  normalizeCountryCode(row.countryCode) !== ''
  || normalizeCountryCode(pendingCountryCode) !== ''
  || String(row.employees ?? '').trim() !== ''
);

/**
 * Phase 3B.3: visibility of a row's Delete control. With several rows, as
 * before (always). With a single row, whenever it holds anything: a persisted
 * instance or accepted country / employee count (zero included), a pending
 * country request or a non-empty employee draft. Only the single completely
 * empty local placeholder has no Delete control.
 */
export const isB8CountryRowDeletable = (input: {
  rowCount: number;
  row: B8CountryAcceptedRow;
  pendingCountryCode?: string | null;
  employeesDraft?: string | null;
}): boolean => (
  input.rowCount > 1
  || !isB8CountryRowEmpty(input.row)
  || normalizeCountryCode(input.pendingCountryCode) !== ''
  || String(input.employeesDraft ?? '').trim() !== ''
);

/** Rows after a confirmed deletion; an emptied table keeps one fresh placeholder. */
export const b8CountryRowsAfterDelete = (
  rows: readonly B8CountryAcceptedRow[],
  rowId: string,
  makePlaceholder: () => B8CountryAcceptedRow,
): B8CountryAcceptedRow[] => {
  const next = rows.filter((row) => row.id !== rowId);
  return next.length > 0 ? next : [makePlaceholder()];
};

/** Country codes of the OTHER rows (accepted, plus pending requests when given). */
export const b8CountryCodesInOtherRows = (
  rows: readonly B8CountryAcceptedRow[],
  rowId: string,
  pendingCodeByRowId: Readonly<Record<string, string>> = {},
): Set<string> => {
  const codes = new Set<string>();
  for (const row of rows) {
    if (row.id === rowId) continue;
    const accepted = normalizeCountryCode(row.countryCode);
    if (accepted) codes.add(accepted);
    const pending = normalizeCountryCode(pendingCodeByRowId[row.id]);
    if (pending) codes.add(pending);
  }
  return codes;
};

// --- Persistence ----------------------------------------------------------------

export type B8CountryRowIo = {
  /** create_b8_country_employment_instance; throws on an RPC error. */
  create: () => Promise<string | null>;
  /** upsert_b8_country_employment_row; the surviving instance id or null; throws on an RPC error. */
  upsert: (instanceId: string, countryCode: string | null, employees: number | null) => Promise<string | null>;
  /** delete_b8_country_employment_instance_if_orphaned; throws on an RPC error. */
  deleteIfOrphaned: (instanceId: string) => Promise<string>;
  /** Authoritative read-back of one instance; throws when it cannot be read. */
  readBack: (instanceId: string) => Promise<B8CountryRowValues | 'gone'>;
  /** CTA refresh; false (or a rejection) = not synchronized. */
  refresh: () => Promise<boolean>;
};

export type B8CountryWriteResult =
  /** The row no longer exists (deleted, or another report's row): nothing sent. */
  | { kind: 'skipped' }
  /** The accepted row already has these values: nothing sent. */
  | { kind: 'unchanged' }
  /** Refused before any RPC (table state, duplicate, missing country, transport). */
  | { kind: 'refused'; message: string }
  /** No persisted instance and nothing to persist: accepted locally only. */
  | { kind: 'local'; patch: B8CountryRowPatch }
  | { kind: 'saved'; patch: B8CountryRowPatch; syncFailed: boolean }
  /**
   * The write failed; `patch` is the authoritative instance / row state when
   * known. `recovery` (Phase 3B.4, presentation only) marks a compensating
   * recovery that left the persisted outcome unresolved or changed persisted
   * data without a CTA refresh; absent for every known outcome.
   */
  | { kind: 'not_saved'; message: string; patch: B8CountryRowPatch | null; recovery?: B8CountryRecoveryOutcome };

/**
 * Phase 3B.4: recovery outcome of a failed write of a row created by that
 * write. 'unresolved': cleanup and read-back both failed (persisted state
 * unknown). 'unsynchronized': the instance holds data (read back, or
 * retained by the cleanup) that no CTA refresh has confirmed.
 */
export type B8CountryRecoveryOutcome = 'unresolved' | 'unsynchronized';

const errorMessageOf = (error: unknown, fallback: string): string => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message : fallback;
};

const refreshed = async (refresh: () => Promise<boolean>): Promise<boolean> => {
  try {
    return (await refresh()) === true;
  } catch {
    return false;
  }
};

/**
 * One upsert of a row's full values (country AND employees), evaluated
 * against the latest accepted row. Lazily creates the instance; on a failed
 * upsert after this call created it, runs the existing compensating cleanup.
 */
export const runB8CountryRowWrite = async (input: {
  row: B8CountryAcceptedRow | null;
  next: B8CountryRowValues;
  tableLocked: boolean;
  rows: readonly B8CountryAcceptedRow[];
  io: B8CountryRowIo;
}): Promise<B8CountryWriteResult> => {
  const { row, next, io } = input;
  if (!row) return { kind: 'skipped' };
  if (input.tableLocked) return { kind: 'refused', message: B8_COUNTRY_TABLE_LOCKED_MESSAGE };

  const countryCode = normalizeCountryCode(next.countryCode);
  if (countryCode && b8CountryCodesInOtherRows(input.rows, row.id).has(countryCode)) {
    return { kind: 'refused', message: B8_COUNTRY_DUPLICATE_MESSAGE };
  }
  if (countryCode === normalizeCountryCode(row.countryCode) && sameB8CountryEmployees(next.employees, row.employees)) {
    return { kind: 'unchanged' };
  }
  const employees = b8CountryEmployeesParam(next.employees);
  if (employees === undefined) return { kind: 'refused', message: NUMERIC_INPUT_PRECISION_MESSAGE };
  if (!row.instanceId && !countryCode && employees === null) {
    return { kind: 'local', patch: { countryCode: '', employees: '' } };
  }

  // This call is responsible for the instance only when the row started
  // unpersisted (the chain runs one operation at a time).
  const createdByThisCall = !row.instanceId;
  let instanceId = row.instanceId;
  try {
    if (!instanceId) {
      instanceId = await io.create();
      if (!instanceId) throw new Error('Failed to create B8 country instance.');
    }
    const survivingId = await io.upsert(instanceId, countryCode || null, employees);
    const patch: B8CountryRowPatch = {
      instanceId: survivingId ? String(survivingId) : null,
      countryCode,
      employees: employees === null ? '' : acceptedEmployeesText(next.employees),
    };
    return { kind: 'saved', patch, syncFailed: !(await refreshed(io.refresh)) };
  } catch (error) {
    const message = errorMessageOf(error, B8_COUNTRY_ROW_SAVE_FAILED_MESSAGE);
    if (!createdByThisCall || !instanceId) return { kind: 'not_saved', message, patch: null };
    const rollbackInstanceId = instanceId;
    let outcome: string;
    try {
      outcome = await io.deleteIfOrphaned(rollbackInstanceId);
    } catch {
      // Unknown cleanup outcome: never guess -- reconcile from the database.
      try {
        const truth = await io.readBack(rollbackInstanceId);
        if (truth === 'gone') return { kind: 'not_saved', message, patch: { instanceId: null, countryCode: '', employees: '' } };
        // Persisted data exists (e.g. the upsert committed although it reported
        // a failure) and no CTA refresh confirmed it.
        return {
          kind: 'not_saved',
          message,
          patch: { instanceId: rollbackInstanceId, countryCode: normalizeCountryCode(truth.countryCode), employees: truth.employees },
          recovery: 'unsynchronized',
        };
      } catch {
        // Best effort: keep the known id, leave the accepted values untouched.
        return { kind: 'not_saved', message, patch: { instanceId: rollbackInstanceId }, recovery: 'unresolved' };
      }
    }
    // 'retained': real data of another writer -- keep the id (no CTA refresh
    // confirmed it); otherwise ('deleted' / 'not_found') the id is dead and
    // nothing was persisted.
    return outcome === 'retained'
      ? { kind: 'not_saved', message, patch: { instanceId: rollbackInstanceId }, recovery: 'unsynchronized' }
      : { kind: 'not_saved', message, patch: { instanceId: null } };
  }
};

/**
 * Phase 3B.4 (presentation only): rows whose last write left an unresolved or
 * unsynchronized recovery, keyed `reportId::rowId` (UI row ids are never
 * reused). A marker is set only for a row still present in the active view
 * (a stale settlement after navigation is ignored) and cleared only by that
 * row's own confirmed, synchronized write or its confirmed deletion; every
 * other outcome -- also of other rows -- leaves it. Navigation resets all
 * markers (the report is then rehydrated from the database).
 */
export type B8CountryRecoveryMarkers = Readonly<Record<string, true>>;

export const b8CountryRecoveryKey = (reportId: string, rowId: string): string => `${reportId}::${rowId}`;

export const b8CountryRecoveryMarkersAfterWrite = (input: {
  markers: B8CountryRecoveryMarkers;
  reportId: string;
  rowId: string;
  rowPresent: boolean;
  result: B8CountryWriteResult;
}): B8CountryRecoveryMarkers => {
  const key = b8CountryRecoveryKey(input.reportId, input.rowId);
  const { result } = input;
  if (result.kind === 'not_saved' && result.recovery) {
    if (!input.rowPresent || input.markers[key]) return input.markers;
    return { ...input.markers, [key]: true };
  }
  if (result.kind === 'saved' && !result.syncFailed && input.markers[key]) {
    const next = { ...input.markers };
    delete next[key];
    return next;
  }
  return input.markers;
};

export const b8CountryRecoveryMarkersAfterDelete = (input: {
  markers: B8CountryRecoveryMarkers;
  reportId: string;
  rowId: string;
  result: B8CountryDeleteResult;
}): B8CountryRecoveryMarkers => {
  const key = b8CountryRecoveryKey(input.reportId, input.rowId);
  if (input.result.kind !== 'deleted' || !input.markers[key]) return input.markers;
  const next = { ...input.markers };
  delete next[key];
  return next;
};

/** True while any CURRENT row of the report carries a recovery marker. */
export const hasB8CountryRecoveryMarker = (
  markers: B8CountryRecoveryMarkers,
  reportId: string | null | undefined,
  rows: readonly B8CountryAcceptedRow[],
): boolean => Boolean(reportId) && rows.some((row) => markers[b8CountryRecoveryKey(String(reportId), row.id)] === true);

/** Employee count commit: the latest accepted country is kept. */
export const runB8CountryEmployeesCommit = async (input: {
  row: B8CountryAcceptedRow | null;
  canonical: string;
  tableLocked: boolean;
  rows: readonly B8CountryAcceptedRow[];
  io: B8CountryRowIo;
}): Promise<B8CountryWriteResult> => {
  const { row, canonical } = input;
  if (row && !input.tableLocked && canonical.trim() !== '' && normalizeCountryCode(row.countryCode) === '') {
    return { kind: 'refused', message: B8_COUNTRY_SELECT_FIRST_MESSAGE };
  }
  return runB8CountryRowWrite({
    row,
    next: { countryCode: row?.countryCode ?? '', employees: canonical },
    tableLocked: input.tableLocked,
    rows: input.rows,
    io: input.io,
  });
};

/** Country change / clear: the latest ACCEPTED employee count is kept (never a draft). */
export const runB8CountryCountryChange = async (input: {
  row: B8CountryAcceptedRow | null;
  countryCode: string;
  tableLocked: boolean;
  rows: readonly B8CountryAcceptedRow[];
  io: B8CountryRowIo;
}): Promise<B8CountryWriteResult> => runB8CountryRowWrite({
  row: input.row,
  next: { countryCode: input.countryCode, employees: input.row?.employees ?? '' },
  tableLocked: input.tableLocked,
  rows: input.rows,
  io: input.io,
});

/** Numeric settlement outcome of an employee commit. */
export const b8CountryNumericSaveOutcome = (result: B8CountryWriteResult): NumericSaveOutcome => {
  switch (result.kind) {
    case 'saved':
      return { status: result.syncFailed ? 'saved_sync_failed' : 'saved' };
    case 'unchanged':
    case 'local':
      return { status: 'saved' };
    case 'skipped':
      return { status: 'skipped' };
    default:
      return { status: 'not_saved' };
  }
};

export type B8CountryDeleteResult =
  | { kind: 'skipped' }
  | { kind: 'refused'; message: string }
  | { kind: 'deleted'; persisted: boolean; syncFailed: boolean }
  | { kind: 'not_saved'; message: string };

/** Explicit Delete row (delete_b8_country_employment_instance), against the latest accepted row. */
export const runB8CountryRowDelete = async (input: {
  row: B8CountryAcceptedRow | null;
  tableLocked: boolean;
  io: { deleteInstance: (instanceId: string) => Promise<void>; refresh: () => Promise<boolean> };
}): Promise<B8CountryDeleteResult> => {
  const { row, io } = input;
  if (!row) return { kind: 'skipped' };
  if (input.tableLocked) return { kind: 'refused', message: B8_COUNTRY_TABLE_LOCKED_MESSAGE };
  if (!row.instanceId) return { kind: 'deleted', persisted: false, syncFailed: false };
  try {
    await io.deleteInstance(row.instanceId);
  } catch (error) {
    return { kind: 'not_saved', message: errorMessageOf(error, B8_COUNTRY_ROW_DELETE_FAILED_MESSAGE) };
  }
  return { kind: 'deleted', persisted: true, syncFailed: !(await refreshed(io.refresh)) };
};

export type B8CountryTableStateResult =
  | { kind: 'saved'; syncFailed: boolean }
  | { kind: 'not_saved'; message: string };

/**
 * Table-level N/A / Omit (set_b8_country_employment_table_state): the write
 * (which also applies the accepted state), then the existing CTA refresh and
 * omitted-summary synchronization, reported separately.
 */
export const runB8CountryTableState = async (io: {
  write: () => Promise<void>;
  refresh: () => Promise<boolean>;
  syncSummary: () => Promise<boolean>;
}): Promise<B8CountryTableStateResult> => {
  try {
    await io.write();
  } catch (error) {
    return { kind: 'not_saved', message: errorMessageOf(error, B8_COUNTRY_TABLE_STATE_FAILED_MESSAGE) };
  }
  const ctaRefreshed = await refreshed(io.refresh);
  const summarySynced = await refreshed(io.syncSummary);
  return { kind: 'saved', syncFailed: !(ctaRefreshed && summarySynced) };
};

// --- Table-level saving state (Phase 2B.2) ----------------------------------------

/**
 * Saving state of a table-level N/A / Omit action, scoped by the originating
 * report and the Country table (B8_COUNTRY_CHAIN_ID) with the existing
 * report-keyed operation counts. Begun when the action is requested (before
 * it is queued) and released exactly once when it settles -- also when its
 * report is no longer active, the queued operation is skipped or the chain
 * closes -- so another report never inherits it, the originating report
 * never keeps a stale one, and an older action never clears a newer one.
 */
export const beginB8CountryTableSaving = (
  update: (next: (prev: OperationCounts) => OperationCounts) => void,
  reportId: string,
): (() => void) => {
  const key = operationCountKey(reportId, B8_COUNTRY_CHAIN_ID);
  update((prev) => operationCountsAfter(prev, key, 1));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    update((prev) => operationCountsAfter(prev, key, -1));
  };
};

/** True while a table-level N/A / Omit action of this report is queued or running. */
export const isB8CountryTableSaving = (counts: OperationCounts, reportId: string | null | undefined): boolean => (
  Boolean(reportId) && (counts[operationCountKey(String(reportId), B8_COUNTRY_CHAIN_ID)] ?? 0) > 0
);

// --- Allocation summary -----------------------------------------------------------

export type B8CountryAllocationState = 'match' | 'under' | 'over' | 'missing';

export type B8CountryAllocation = {
  state: B8CountryAllocationState;
  /** Exact sum of the contributing accepted rows. */
  allocated: string;
  /** Exact B1 total, or null when unavailable. */
  total: string | null;
  /** Exact absolute difference between the B1 total and the allocated sum. */
  difference: string | null;
};

const negateExact = (value: string): string => (value.startsWith('-') ? value.slice(1) : `-${value}`);

/**
 * Only accepted rows with both a country and an employee count contribute
 * (zero counts). Drafts never reach accepted rows; a countryless partial row
 * stays persisted but is excluded here.
 */
export const computeB8CountryAllocation = (
  rows: readonly B8CountryAcceptedRow[],
  total: number | string | null,
): B8CountryAllocation => {
  const values: string[] = [];
  for (const row of rows) {
    if (normalizeCountryCode(row.countryCode) === '') continue;
    const text = String(row.employees ?? '').trim();
    if (text === '') continue;
    const exact = toExactDecimalText(text);
    if (exact !== null) values.push(exact);
  }
  const allocated = addExactDecimals(values);
  const totalText = total === null ? null : toExactDecimalText(total);
  if (totalText === null) return { state: 'missing', allocated, total: null, difference: null };
  const totalNormalized = normalizeDecimalString(totalText);
  const delta = addExactDecimals([totalNormalized, negateExact(allocated)]);
  const comparison = compareExactDecimals(totalNormalized, allocated);
  return {
    state: comparison === 0 ? 'match' : comparison > 0 ? 'under' : 'over',
    allocated,
    total: totalNormalized,
    difference: delta.startsWith('-') ? delta.slice(1) : delta,
  };
};

/** Lossless display of an exact summary value (no rounding). */
export const formatB8CountryExactValue = (value: string | null): string => (
  value === null ? '—' : formatLosslessNumericInputDisplay(value)
);

/** The existing summary messages, from the exact allocation. */
export const b8CountryAllocationMessage = (allocation: B8CountryAllocation): string => {
  if (allocation.state === 'match') return 'Country allocation matches the total number of employees reported in Section B1.';
  if (allocation.state === 'under') {
    return allocation.difference === '1'
      ? '1 employee still needs to be allocated.'
      : `${formatB8CountryExactValue(allocation.difference)} employees still need to be allocated.`;
  }
  if (allocation.state === 'over') {
    return `Country allocation exceeds the total number of employees in Section B1 by ${formatB8CountryExactValue(allocation.difference)} employees.`;
  }
  return 'Employee count in Section B1 is missing. Complete B1 to validate the country allocation.';
};
