/**
 * B7 Relevant Materials: numeric input and persistence (Numeric Input &
 * Persistence, P5A.2b).
 *
 * Pure TypeScript, no React and no I/O. The component injects the existing
 * RPC wrappers (create / update context / delete / save_b7_relevant_material_answer,
 * recalculate_b7_relevant_material_totals, save_b7_relevant_materials_table_na)
 * and the authoritative read-back.
 *
 * Relevant Materials has its own single-amount row contract (unlike Waste
 * Generated, which has two quantities per row):
 * - one logical row = one optional Material Name + ONE amount in ONE numeric
 *   branch (kg / t -> WeightOfMaterialUsed, m3 -> VolumeOfMaterialUsed);
 * - save_b7_relevant_material_answer writes the name AND the amount in one
 *   call: a NULL / empty p_name_text DELETES the name answer, so every amount,
 *   clear and unit write passes the latest CONFIRMED name (never a draft);
 * - a unit change relabels the confirmed amount (no conversion) through the
 *   same atomic RPC, which also deletes the incompatible branch;
 * - totals are authoritative server-side (recalculate_b7_relevant_material_totals);
 *   nothing here calculates a replacement total.
 *
 * Reused unchanged from the Waste helper (same semantics): the non-negative
 * exact amount resolver, unit normalization / branch routing, the table N/A
 * result application and toggle runner, row deletion and the delete /
 * placeholder rules.
 */
import {
  B7_ANSWER_STATE_BLOCKED_MESSAGE,
  B7_SELECT_UNIT_MESSAGE,
  b7BranchOfUnit,
  b7ExactValue,
  b7WasteRowDeletable,
  normalizeB7Unit,
  resolveB7AmountCommit,
} from './b7WasteNumeric';
import type { B7Branch, B7Quantity, B7Unit } from './b7WasteNumeric';
import { normalizeDecimalString } from '../exactNumericTransport';
import { NUMERIC_INPUT_PRECISION_MESSAGE } from '../numericAnswerCommit';

// --- Messages ---------------------------------------------------------------

export const B7_MATERIAL_AMOUNT_SAVE_FAILED_MESSAGE = 'The amount could not be saved. Try again.';
export const B7_MATERIAL_NAME_SAVE_FAILED_MESSAGE = 'The material name could not be saved. Try again.';
export const B7_MATERIAL_NAME_DUPLICATE_MESSAGE = 'This material name is already used in another row.';
export const B7_MATERIAL_NAME_PARTIAL_MESSAGE =
  'The material name could not be saved completely. The previously saved name is kept; try again.';
export const B7_MATERIAL_UNIT_PENDING_MESSAGE = 'Save or correct the amount in this row before changing the unit.';
export const B7_MATERIAL_UNIT_CLEAR_MESSAGE = 'Clear the amount in this row before removing the unit.';
export const B7_MATERIAL_UNIT_CHANGE_FAILED_MESSAGE = 'The unit could not be changed. Try again.';
export const B7_MATERIAL_ROW_AMBIGUOUS_MESSAGE =
  'This row has saved amounts for both mass and volume, so it cannot be interpreted safely. Review the row or delete it.';
export const B7_MATERIAL_ROW_UNCONFIRMED_MESSAGE =
  'The saved values of this row could not be confirmed. Retry, or refresh the page before making further changes.';
export const B7_MATERIAL_OMIT_NEEDS_ROW_MESSAGE = 'Enter a material name or amount before marking this row as Omitted.';
export const B7_MATERIAL_OMIT_NOT_ALLOWED_MESSAGE = 'Omitted is not available for this row.';
export const B7_MATERIAL_OMIT_FAILED_MESSAGE = 'The Omitted state could not be changed. Try again.';
export const B7_MATERIAL_ROW_DELETE_FAILED_MESSAGE = 'The row could not be deleted. Try again.';
export const B7_MATERIAL_TABLE_NA_FAILED_MESSAGE = 'Not applicable could not be changed. Try again.';
export const B7_MATERIAL_SYNC_FAILED_MESSAGE =
  'Saved. The material totals or progress could not be refreshed.';
export const B7_MATERIAL_LOAD_FAILED_MESSAGE = 'The materials of this report could not be loaded.';
export const B7_MATERIAL_NAME_UNSAVED_MESSAGE =
  'This material name is not saved. Press Enter or leave the field to save it.';

// --- Amount resolver (B7 policy, unchanged) ----------------------------------

/** Shared parser + non-negative policy + exact transport (the Waste resolver). */
export const resolveB7MaterialAmountCommit = resolveB7AmountCommit;

const sameAmount = (a: B7Quantity | null, b: B7Quantity | null) => (
  a === null || b === null
    ? a === b
    : a.unit === b.unit && normalizeDecimalString(a.text) === normalizeDecimalString(b.text)
);

// --- Confirmed row state -----------------------------------------------------

export type B7MaterialRowIssue =
  /** Saved amounts in both branches (inconsistent history): no safe interpretation. */
  | 'ambiguous'
  /** The persisted state could not be read back after an uncertain write. */
  | 'unconfirmed';

/**
 * The CONFIRMED (persisted) state of a row as it is when an operation RUNS.
 * Drafts never enter it.
 */
export type B7MaterialRowState = {
  instanceId: string | null;
  /** Confirmed Material Name: the stored NameOfMaterialUsed answer only ('' when there is none). */
  name: string;
  /**
   * The instance carries a meaningful context label but no stored name
   * answer (a partially persisted name, or legacy data). The label is only
   * ever offered as an UNSAVED draft; confirming it (even unchanged) runs the
   * normal name commit.
   */
  hasUnsavedLabel?: boolean;
  /** Selected unit (persisted with the amount; local only while there is no amount). */
  unit: B7Unit | '';
  /** Confirmed amount with its persisted unit. */
  amount: B7Quantity | null;
  issue: B7MaterialRowIssue | null;
  isNa?: boolean;
  isOmitted?: boolean;
  /** Confirmed table-level N/A (or an unconfirmed table state, which blocks the same way). */
  tableNa?: boolean;
};

export const b7MaterialRowIssueMessage = (issue: B7MaterialRowIssue): string => (
  issue === 'ambiguous' ? B7_MATERIAL_ROW_AMBIGUOUS_MESSAGE : B7_MATERIAL_ROW_UNCONFIRMED_MESSAGE
);

/** tableNa OR row N/A OR row Omitted: no name, amount or unit writes. */
export const b7MaterialAnswerStateBlocks = (row: Pick<B7MaterialRowState, 'isNa' | 'isOmitted' | 'tableNa'>): boolean => (
  row.tableNa === true || row.isNa === true || row.isOmitted === true
);

/** The refusal message for an amount / unit write, or null when it may run. */
export const b7MaterialAmountWriteRefusal = (row: B7MaterialRowState): string | null => {
  if (b7MaterialAnswerStateBlocks(row)) return B7_ANSWER_STATE_BLOCKED_MESSAGE;
  if (row.issue) return b7MaterialRowIssueMessage(row.issue);
  return null;
};

/**
 * p_name_text for an amount / clear / unit write: the latest CONFIRMED,
 * answer-backed name. Null only when no name answer exists (a NULL then
 * deletes nothing). A draft or an unsaved recovered label is never
 * materialized as an answer by such a write.
 */
export const b7MaterialNameParam = (row: Pick<B7MaterialRowState, 'name'>): string | null => {
  const name = String(row.name ?? '').trim();
  return name || null;
};

// --- Hydration / read-back interpretation -----------------------------------

/**
 * Generated / internal repeatable context labels and axis identifiers, never
 * factual names: "Material 3" (the client's generated label), "material_3"
 * and "material_<uuid>" (generated axis identifiers).
 */
export const isGeneratedB7MaterialLabel = (label: unknown): boolean => {
  const text = String(label ?? '').trim();
  return text === ''
    || /^Material \d+$/.test(text)
    || /^material_(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(text);
};

/**
 * The persisted numeric value as text WITHOUT a lossy Number() round trip:
 * a string (exact numeric text) is kept as is; a JSON number keeps its own
 * shortest serialization. Null for no value.
 */
export const b7PersistedNumericText = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : String(value).trim();
  return text === '' ? null : text;
};

/** One persisted raw answer of a Materials row (hydration or read-back). */
export type B7MaterialPersistedAnswer = {
  kind: 'name' | B7Branch;
  valueText?: string | null;
  valueNumeric?: unknown;
  unit?: string | null;
  isNa?: boolean;
  isOmitted?: boolean;
  updatedAt?: string | null;
};

export type B7MaterialPersistedRow = {
  /** The stored NameOfMaterialUsed answer ('' when there is none). */
  name: string;
  /** A meaningful context label without a stored name answer (never a confirmed name). */
  unsavedLabel: string | null;
  unit: B7Unit | '';
  amount: B7Quantity | null;
  issue: 'ambiguous' | null;
  isNa: boolean;
  isOmitted: boolean;
};

const timestamp = (value: unknown) => Date.parse(String(value ?? ''));
const byMostRecent = (a: B7MaterialPersistedAnswer, b: B7MaterialPersistedAnswer) => {
  const aTs = timestamp(a.updatedAt);
  const bTs = timestamp(b.updatedAt);
  if (Number.isFinite(aTs) && Number.isFinite(bTs)) return bTs - aTs;
  return Number.isFinite(aTs) ? -1 : Number.isFinite(bTs) ? 1 : 0;
};

/**
 * A unit-less stored answer is read as the server reads it:
 * recalculate_b7_relevant_material_totals treats every non-kg mass value as
 * tonnes, and a Volume value is m3.
 */
const unitOfAnswer = (answer: B7MaterialPersistedAnswer): B7Unit => (
  normalizeB7Unit(answer.unit) || (answer.kind === 'volume' ? 'm3' : 't')
);

/**
 * Interprets one row's persisted answers without guessing and without
 * modifying anything:
 * - Name: the stored NameOfMaterialUsed answer is the sole confirmed name.
 *   With no name answer, a generated label ("Material 1", "material_<uuid>")
 *   is ignored (an intentionally cleared name stays empty); a meaningful label
 *   is reported as `unsavedLabel` -- recoverable as a draft, never confirmed.
 * - Amount: at most one VALUED numeric answer is consistent. Several valued
 *   answers (both branches) or a unit that contradicts its branch is
 *   'ambiguous': nothing is presented as the amount and every amount / unit
 *   write is refused, so the stored data is preserved.
 * - Without a valued answer the unit follows the most recent value-less
 *   answer (a flag-only Omitted answer keeps its branch).
 * - Omitted: the flag of the row's own branch answer (any numeric answer for
 *   an ambiguous row). N/A: every answer of the row carries na (unchanged).
 */
export const interpretB7MaterialRow = (
  label: unknown,
  answers: readonly B7MaterialPersistedAnswer[],
): B7MaterialPersistedRow => {
  const nameAnswer = answers.find((answer) => answer.kind === 'name');
  const nameText = String(nameAnswer?.valueText ?? '').trim();
  const labelText = String(label ?? '').trim();
  const name = {
    name: nameText,
    unsavedLabel: !nameText && !isGeneratedB7MaterialLabel(labelText) ? labelText : null,
  };

  const numeric = answers.filter((answer) => answer.kind !== 'name');
  const isNa = answers.length > 0 && answers.every((answer) => answer.isNa === true);
  const valued = numeric.filter((answer) => b7PersistedNumericText(answer.valueNumeric) !== null);
  const ambiguous = () => ({
    ...name, unit: '' as const, amount: null, issue: 'ambiguous' as const, isNa,
    isOmitted: numeric.some((answer) => answer.isOmitted === true),
  });

  if (valued.length > 1) return ambiguous();
  if (valued.length === 1) {
    const answer = valued[0];
    const unit = unitOfAnswer(answer);
    const text = b7PersistedNumericText(answer.valueNumeric) as string;
    if (b7BranchOfUnit(unit) !== answer.kind || resolveB7AmountCommit(text, text).kind !== 'value') return ambiguous();
    return { ...name, unit, amount: { text, unit }, issue: null, isNa, isOmitted: answer.isOmitted === true };
  }
  const latest = [...numeric].sort(byMostRecent)[0];
  return {
    ...name,
    unit: latest ? unitOfAnswer(latest) : '',
    amount: null,
    issue: null,
    isNa,
    isOmitted: latest?.isOmitted === true,
  };
};

// --- Amount commit and unit change -------------------------------------------

export type B7MaterialAmountIo = {
  /** Existing instance creation (only for a row without instance). */
  ensureInstance: () => Promise<string | null>;
  /** save_b7_relevant_material_answer with the confirmed name, the value and its unit. */
  save: (instanceId: string, write: { name: string | null; value: number; unit: B7Unit }) => Promise<boolean>;
  /** save_b7_relevant_material_answer(p_clear_numeric) with the confirmed name. */
  clear: (instanceId: string, name: string | null) => Promise<boolean>;
  /** Authoritative read-back of the row; null when it cannot be read. */
  readBack: (instanceId: string) => Promise<B7MaterialPersistedRow | null>;
  /** Server recompute + authoritative refresh + progress refresh (true = all succeeded). */
  recompute: () => Promise<boolean>;
};

export type B7MaterialWriteResult =
  /** The row no longer exists (deleted earlier in the chain). */
  | { kind: 'skipped' }
  | { kind: 'refused'; message: string }
  /** Nothing to persist (same confirmed value, or an untouched empty field). */
  | { kind: 'unchanged' }
  /** Not persisted; `confirmed` is the authoritative read-back when available. */
  | { kind: 'not_saved'; instanceId: string | null; confirmed: B7MaterialPersistedRow | null }
  /** The write failed and the persisted state could not be read back. */
  | { kind: 'unconfirmed'; instanceId: string; syncFailed: boolean }
  | { kind: 'saved'; instanceId: string; amount: B7Quantity | null; syncFailed: boolean };

const settle = async (step: () => Promise<boolean>): Promise<boolean> => {
  try {
    return await step();
  } catch {
    return false;
  }
};

/**
 * One atomic amount write (value, clear or unit relabel). A failed RPC is an
 * uncertain outcome: the row is read back and the result is classified from
 * what is persisted. The recompute runs whenever raw data may have changed;
 * its failure is reported separately (syncFailed), never as a failed write.
 */
const persistAmount = async (
  instanceId: string,
  target: B7Quantity | null,
  name: string | null,
  io: B7MaterialAmountIo,
): Promise<B7MaterialWriteResult> => {
  let ok = false;
  try {
    if (target) {
      const value = b7ExactValue(target.text);
      ok = value !== null && await io.save(instanceId, { name, value, unit: target.unit });
    } else {
      ok = await io.clear(instanceId, name);
    }
  } catch {
    ok = false;
  }
  if (ok) return { kind: 'saved', instanceId, amount: target, syncFailed: !(await settle(io.recompute)) };
  let confirmed: B7MaterialPersistedRow | null = null;
  try {
    confirmed = await io.readBack(instanceId);
  } catch {
    confirmed = null;
  }
  if (!confirmed) return { kind: 'unconfirmed', instanceId, syncFailed: !(await settle(io.recompute)) };
  if (confirmed.issue === null && sameAmount(confirmed.amount, target)) {
    // The write landed despite the error.
    return { kind: 'saved', instanceId, amount: target, syncFailed: !(await settle(io.recompute)) };
  }
  return { kind: 'not_saved', instanceId, confirmed };
};

/**
 * One amount commit, planned from the row's CONFIRMED state when it RUNS.
 * `candidate` is the validated canonical text, or '' to clear.
 */
export const runB7MaterialAmountCommit = async (
  row: B7MaterialRowState | null,
  candidate: string,
  io: B7MaterialAmountIo,
): Promise<B7MaterialWriteResult> => {
  if (!row) return { kind: 'skipped' };
  const refusal = b7MaterialAmountWriteRefusal(row);
  if (refusal) return { kind: 'refused', message: refusal };
  const accepted = row.amount;
  const name = b7MaterialNameParam(row);

  if (candidate === '') {
    // An empty untouched field never creates an instance or writes. Clearing
    // removes only the amount (both branches); the name is passed through.
    if (!accepted || !row.instanceId) return { kind: 'unchanged' };
    return persistAmount(row.instanceId, null, name, io);
  }

  const unit = row.unit;
  if (!unit) return { kind: 'refused', message: B7_SELECT_UNIT_MESSAGE };
  const value = b7ExactValue(candidate);
  if (value === null || value < 0) return { kind: 'refused', message: NUMERIC_INPUT_PRECISION_MESSAGE };
  const next: B7Quantity = { text: candidate, unit };
  if (sameAmount(accepted, next)) return { kind: 'unchanged' };

  let instanceId = row.instanceId;
  if (!instanceId) {
    try {
      instanceId = await io.ensureInstance();
    } catch {
      instanceId = null;
    }
  }
  if (!instanceId) return { kind: 'not_saved', instanceId: null, confirmed: null };
  return persistAmount(instanceId, next, name, io);
};

export type B7MaterialUnitPlan =
  | { kind: 'refused'; message: string }
  | { kind: 'unchanged' }
  /** No confirmed amount: only the (unpersisted) selected unit changes. */
  | { kind: 'local'; unit: B7Unit | '' }
  /** Relabel the confirmed amount (no conversion) through the atomic RPC. */
  | { kind: 'write'; target: B7Quantity };

/**
 * Plans a unit change from the CONFIRMED row at execution time. An
 * unresolved amount draft (invalid, failed, or not yet committed) is never
 * persisted indirectly: the change is refused.
 */
export const planB7MaterialUnitChange = (
  row: B7MaterialRowState,
  nextUnitRaw: unknown,
  amountDraftPending: boolean,
): B7MaterialUnitPlan => {
  const refusal = b7MaterialAmountWriteRefusal(row);
  if (refusal) return { kind: 'refused', message: refusal };
  if (amountDraftPending) return { kind: 'refused', message: B7_MATERIAL_UNIT_PENDING_MESSAGE };
  const nextUnit = normalizeB7Unit(nextUnitRaw);
  if (!nextUnit) {
    // Numeric zero is a confirmed amount too.
    if (row.amount) return { kind: 'refused', message: B7_MATERIAL_UNIT_CLEAR_MESSAGE };
    return row.unit === '' ? { kind: 'unchanged' } : { kind: 'local', unit: '' };
  }
  if (!row.amount) return row.unit === nextUnit ? { kind: 'unchanged' } : { kind: 'local', unit: nextUnit };
  if (row.amount.unit === nextUnit) return row.unit === nextUnit ? { kind: 'unchanged' } : { kind: 'local', unit: nextUnit };
  if (!row.instanceId) return { kind: 'refused', message: B7_MATERIAL_ROW_UNCONFIRMED_MESSAGE };
  if (b7ExactValue(row.amount.text) === null) return { kind: 'refused', message: NUMERIC_INPUT_PRECISION_MESSAGE };
  return { kind: 'write', target: { text: row.amount.text, unit: nextUnit } };
};

/** Executes a planned relabel: one atomic write, then one recompute. */
export const runB7MaterialUnitChange = (
  row: B7MaterialRowState,
  plan: Extract<B7MaterialUnitPlan, { kind: 'write' }>,
  io: B7MaterialAmountIo,
): Promise<B7MaterialWriteResult> => persistAmount(row.instanceId as string, plan.target, b7MaterialNameParam(row), io);

// --- Material Name commit ----------------------------------------------------

export type B7MaterialContextResult = 'ok' | 'duplicate' | 'failed';

export type B7MaterialNameIo = {
  /** Instance creation with a generated (unique) axis, no label. */
  ensureInstance: () => Promise<string | null>;
  /** update_b7_relevant_material_row_context (duplicate validation of the axis). */
  updateContext: (instanceId: string, name: string) => Promise<B7MaterialContextResult>;
  /** save_b7_relevant_material_answer, name only (numeric untouched); null deletes the name answer. */
  saveName: (instanceId: string, name: string | null) => Promise<boolean>;
  readBack: (instanceId: string) => Promise<B7MaterialPersistedRow | null>;
};

export type B7MaterialNameResult =
  | { kind: 'skipped' }
  | { kind: 'refused'; message: string; instanceId: string | null }
  | { kind: 'unchanged' }
  | { kind: 'not_saved'; instanceId: string | null }
  /** The context changed but the name answer did not: the read-back (stored) name is confirmed. */
  | { kind: 'partial'; instanceId: string; confirmed: B7MaterialPersistedRow }
  | { kind: 'unconfirmed'; instanceId: string }
  | { kind: 'saved'; instanceId: string; name: string };

/**
 * One Material Name commit (blur / Enter), planned from the CONFIRMED row
 * when it runs. The context update (axis duplicate validation) runs first,
 * then the name-only answer save. Never touches the amount. An untouched or
 * cleared empty placeholder never creates an instance.
 */
export const runB7MaterialNameCommit = async (
  row: B7MaterialRowState | null,
  rawText: string,
  io: B7MaterialNameIo,
): Promise<B7MaterialNameResult> => {
  if (!row) return { kind: 'skipped' };
  if (b7MaterialAnswerStateBlocks(row)) return { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE, instanceId: row.instanceId };
  const name = String(rawText ?? '').trim();
  if (row.issue !== 'unconfirmed' && row.hasUnsavedLabel !== true && name === String(row.name ?? '').trim()) return { kind: 'unchanged' };
  if (!row.instanceId && name === '') return { kind: 'unchanged' };

  let instanceId = row.instanceId;
  if (!instanceId) {
    try {
      instanceId = await io.ensureInstance();
    } catch {
      instanceId = null;
    }
  }
  if (!instanceId) return { kind: 'not_saved', instanceId: null };

  let context: B7MaterialContextResult = 'failed';
  try {
    context = await io.updateContext(instanceId, name);
  } catch {
    context = 'failed';
  }
  if (context === 'duplicate') return { kind: 'refused', message: B7_MATERIAL_NAME_DUPLICATE_MESSAGE, instanceId };
  if (context === 'failed') return { kind: 'not_saved', instanceId };

  let saved = false;
  try {
    saved = await io.saveName(instanceId, name || null);
  } catch {
    saved = false;
  }
  if (saved) return { kind: 'saved', instanceId, name };

  let confirmed: B7MaterialPersistedRow | null = null;
  try {
    confirmed = await io.readBack(instanceId);
  } catch {
    confirmed = null;
  }
  if (!confirmed) return { kind: 'unconfirmed', instanceId };
  const landed = confirmed.name === name;
  return landed ? { kind: 'saved', instanceId, name } : { kind: 'partial', instanceId, confirmed };
};

// --- Row Omitted ---------------------------------------------------------------

export type B7MaterialOmitIo = {
  /** Existing branch-specific flag write (flag-only insert keeps the selected unit). */
  persist: (instanceId: string, branch: B7Branch, unit: B7Unit, nextOmitted: boolean) => Promise<boolean>;
  /**
   * P5A.2d: called once every guard has passed and immediately BEFORE the
   * first persistence call, with the branch this operation actually writes
   * (resolved from the confirmed row when the queued operation runs).
   */
  beforePersist?: (branch: B7Branch) => void;
  readBack: (instanceId: string) => Promise<B7MaterialPersistedRow | null>;
  recompute: () => Promise<boolean>;
};

export type B7MaterialOmitResult =
  | { kind: 'skipped' }
  | { kind: 'refused'; message: string }
  | { kind: 'unchanged' }
  | { kind: 'not_saved'; confirmed: B7MaterialPersistedRow | null }
  | { kind: 'unconfirmed'; branch: B7Branch; syncFailed: boolean }
  | { kind: 'saved'; isOmitted: boolean; branch: B7Branch; syncFailed: boolean };

/**
 * Row Omit / unomit on the row's own branch, from the CONFIRMED row when it
 * runs. Requires a persisted instance (an untouched placeholder never becomes
 * a phantom row) and a known branch; the stored amount (also 0, also none)
 * is kept. Refused through a confirmed table / row N/A.
 */
export const runB7MaterialOmitToggle = async (
  row: B7MaterialRowState | null,
  nextOmitted: boolean,
  allowOmit: boolean,
  io: B7MaterialOmitIo,
): Promise<B7MaterialOmitResult> => {
  if (!row) return { kind: 'skipped' };
  if (row.tableNa === true || row.isNa === true) return { kind: 'refused', message: B7_ANSWER_STATE_BLOCKED_MESSAGE };
  if (row.issue) return { kind: 'refused', message: b7MaterialRowIssueMessage(row.issue) };
  if ((row.isOmitted === true) === nextOmitted) return { kind: 'unchanged' };
  if (!row.instanceId) return { kind: 'refused', message: B7_MATERIAL_OMIT_NEEDS_ROW_MESSAGE };
  const unit = row.amount?.unit ?? row.unit;
  const branch = b7BranchOfUnit(unit);
  if (!unit || !branch) return { kind: 'refused', message: B7_SELECT_UNIT_MESSAGE };
  if (nextOmitted && !allowOmit) return { kind: 'refused', message: B7_MATERIAL_OMIT_NOT_ALLOWED_MESSAGE };

  io.beforePersist?.(branch);
  let ok = false;
  try {
    ok = await io.persist(row.instanceId, branch, unit, nextOmitted);
  } catch {
    ok = false;
  }
  if (!ok) {
    let confirmed: B7MaterialPersistedRow | null = null;
    try {
      confirmed = await io.readBack(row.instanceId);
    } catch {
      confirmed = null;
    }
    if (!confirmed) return { kind: 'unconfirmed', branch, syncFailed: !(await settle(io.recompute)) };
    if (confirmed.isOmitted !== nextOmitted) return { kind: 'not_saved', confirmed };
  }
  return { kind: 'saved', isOmitted: nextOmitted, branch, syncFailed: !(await settle(io.recompute)) };
};

// --- Table N/A ----------------------------------------------------------------

export type B7MaterialTableNaDecision =
  | { kind: 'refused'; message: string }
  | { kind: 'unchanged' }
  | { kind: 'run' };

/**
 * Execution-time admission of a table N/A toggle: the table state must be
 * known for the operation's report; N/A stays unavailable while a row is
 * Omitted (existing UX rule) and requires the answer-state policy.
 */
export const decideB7MaterialTableNa = (input: {
  stateKnown: boolean;
  currentNa: boolean;
  nextNa: boolean;
  hasOmittedRow: boolean;
  allowNa: boolean;
}): B7MaterialTableNaDecision => {
  if (!input.stateKnown) return { kind: 'refused', message: B7_MATERIAL_ROW_UNCONFIRMED_MESSAGE };
  if (input.currentNa === input.nextNa) return { kind: 'unchanged' };
  if (input.nextNa && (input.hasOmittedRow || !input.allowNa)) return { kind: 'refused', message: B7_MATERIAL_TABLE_NA_FAILED_MESSAGE };
  return { kind: 'run' };
};

// --- Derived totals presentation (confidentiality) ---------------------------

export type B7MaterialTotalPresentation = 'omitted' | 'na' | 'concealed' | 'value';

/**
 * How one derived total (Mass or Volume, independently) may be presented.
 * Persisted derived omitted_sensitive alone is sufficient to conceal; a
 * confirmed Omitted row of the branch conceals too (stale derived flag after
 * a failed recompute / refresh). While a relevant mutation or authoritative
 * reconciliation is pending, or the rows of this report are not loaded yet,
 * the value is concealed without asserting any answer state. Never computes
 * a replacement value.
 */
export const b7MaterialTotalPresentation = (input: {
  derivedOmitted: boolean;
  derivedNa: boolean;
  branchHasOmittedRow: boolean;
  pending: boolean;
  /** Rows AND section answers loaded for the current report / section (b7RepeatableTableReady). */
  ready: boolean;
}): B7MaterialTotalPresentation => {
  // Until ready, the derived answers in hand may belong to a previous report
  // (or are not loaded): they are neither shown nor read as an answer state.
  const derivedOmitted = input.ready && input.derivedOmitted;
  const derivedNa = input.ready && input.derivedNa;
  if (derivedOmitted || input.branchHasOmittedRow) return 'omitted';
  if (derivedNa) return 'na';
  if (input.pending || !input.ready) return 'concealed';
  return 'value';
};

/**
 * Whether a confirmed row protects the total of `branch`: an Omitted row of
 * that branch, or an Omitted row whose branch cannot be determined (both).
 */
export const b7MaterialRowProtectsBranch = (
  row: Pick<B7MaterialRowState, 'isOmitted' | 'unit' | 'amount' | 'issue'>,
  branch: B7Branch,
): boolean => {
  if (row.isOmitted !== true) return false;
  const rowBranch = row.issue ? null : b7BranchOfUnit(row.amount?.unit ?? row.unit);
  return rowBranch === null || rowBranch === branch;
};

/**
 * A pending-concealment token of one Omit / unomit request (P5A.2d lifecycle):
 * - requested: protects BOTH branches while queued (the row's branch can
 *   still change before the operation runs);
 * - running: narrowed to the branch actually written, before the first write;
 * - unconfirmed outcome: kept (not released by later refreshes) until the
 *   row's persisted state is confirmed again (read-back, hydration, deletion).
 */
export type B7MaterialConcealToken = {
  id: number;
  reportId: string;
  branch: B7Branch | 'both';
  rowId?: string;
  unconfirmed?: boolean;
};

export const b7MaterialOmitRequestToken = (id: number, reportId: string, rowId: string): B7MaterialConcealToken => (
  { id, reportId, rowId, branch: 'both' }
);

/** Narrows one token to the branch actually written; an unknown branch keeps both. */
export const b7MaterialTokenNarrowed = (
  tokens: readonly B7MaterialConcealToken[],
  id: number,
  branch: B7Branch | null,
): B7MaterialConcealToken[] => tokens.map((token) => (token.id === id ? { ...token, branch: branch ?? 'both' } : token));

/** Releases ONE token (its operation conclusively changed nothing). */
export const b7MaterialTokenReleased = (tokens: readonly B7MaterialConcealToken[], id: number): B7MaterialConcealToken[] => (
  tokens.filter((token) => token.id !== id)
);

/** Marks one token's outcome as unconfirmed (kept until the row is confirmed). */
export const b7MaterialTokenUnconfirmed = (tokens: readonly B7MaterialConcealToken[], id: number): B7MaterialConcealToken[] => (
  tokens.map((token) => (token.id === id ? { ...token, unconfirmed: true } : token))
);

/**
 * Releases the unconfirmed tokens of a report (one row, or every row) once
 * the persisted row state is confirmed authoritatively again.
 */
export const b7MaterialTokensAfterRowConfirmed = (
  tokens: readonly B7MaterialConcealToken[],
  reportId: string,
  rowId?: string,
): B7MaterialConcealToken[] => tokens.filter((token) => !(
  token.unconfirmed === true && token.reportId === reportId && (rowId === undefined || token.rowId === rowId)
));

export const b7MaterialBranchPending = (
  tokens: readonly B7MaterialConcealToken[],
  reportId: string | null | undefined,
  branch: B7Branch,
): boolean => tokens.some((token) => token.reportId === reportId && (token.branch === branch || token.branch === 'both'));

/**
 * P5A.2e/f: the row's deletion is CONFIRMED (the delete RPC succeeded), so its
 * unconfirmed Omit outcome can no longer be read back.
 * - `synchronized` (recompute + refresh succeeded): the row's unconfirmed
 *   tokens are released -- the refreshed derived answers are authoritative.
 * - otherwise: they become normal pending tokens with their ORIGINAL id and
 *   branch protection, released by the next successful synchronization that
 *   EXECUTES after the deletion (b7MaterialTokensAfterRefresh). The Materials
 *   chain is strictly serial, so every operation that runs later -- even if it
 *   was admitted before the deletion completed -- observes the post-deletion
 *   state, and every operation that ran earlier has already finished.
 * Tokens of other rows / reports and normal pending tokens are untouched.
 */
export const b7MaterialTokensAfterRowDeleted = (
  tokens: readonly B7MaterialConcealToken[],
  reportId: string,
  rowId: string,
  synchronized: boolean,
): B7MaterialConcealToken[] => tokens.flatMap((token) => {
  if (token.unconfirmed !== true || token.reportId !== reportId || token.rowId !== rowId) return [token];
  if (synchronized) return [];
  return [{ id: token.id, reportId: token.reportId, branch: token.branch, ...(token.rowId !== undefined ? { rowId: token.rowId } : {}) }];
});

/**
 * Tokens left after an operation admitted at `admissionSeq` completed a
 * SUCCESSFUL authoritative refresh: every token of that report created at or
 * before its admission belongs to an operation that has completed (one FIFO
 * chain per report), so the refreshed derived answers are authoritative for it.
 * Tokens of an unconfirmed outcome are kept (released only on confirmation).
 */
export const b7MaterialTokensAfterRefresh = (
  tokens: readonly B7MaterialConcealToken[],
  reportId: string,
  admissionSeq: number,
): B7MaterialConcealToken[] => tokens.filter((token) => (
  token.reportId !== reportId || token.id > admissionSeq || token.unconfirmed === true
));

// --- Readiness (B7 repeatable tables: Relevant Materials and Waste Generated) ---

/** The existing section-load marker (set with the section answers of one report / section). */
export type B7SectionReadyMarker = { reportId: string; sectionCode: string } | null;

/**
 * A B7 repeatable table is ready (editable, its table N/A state known, its
 * derived totals presentable) only when BOTH its repeatable rows were
 * hydrated successfully for the current report AND the section answers were
 * hydrated for the current report and section. Loading, failed hydration
 * and data of a previous report are all "not ready" -- never confirmed absence.
 */
export const b7RepeatableTableReady = (input: {
  reportId: string | null | undefined;
  sectionCode: string;
  hydratedFor: string | null;
  sectionReadyFor: B7SectionReadyMarker;
}): boolean => Boolean(input.reportId)
  && input.hydratedFor === input.reportId
  && input.sectionReadyFor?.reportId === input.reportId
  && input.sectionReadyFor?.sectionCode === input.sectionCode;

/**
 * The table N/A state published for queued operations: unknown
 * (reportId null -- every write is refused at execution time) until ready.
 */
export const b7PublishedTableNaState = (
  reportId: string | null | undefined,
  ready: boolean,
  na: boolean,
): { reportId: string | null; na: boolean } => ({ reportId: ready && reportId ? reportId : null, na: ready && na });

/** A hydration attempt (report + attempt sequence). */
export type B7HydrationAttempt = { reportId: string; seq: number };

/** A hydration response applies only to the latest attempt of the still-active report. */
export const b7HydrationAttemptCurrent = (
  attempt: B7HydrationAttempt,
  current: { reportId: string | null; seq: number },
): boolean => attempt.reportId === current.reportId && attempt.seq === current.seq;

// --- Omitted-disclosure summary synchronization outcome (P5A.2h) --------------

/**
 * The dependencies of the shared omitted-disclosure summary synchronization
 * (VsmeSectionClient syncOmittedSensitiveSummary). The summary calculation
 * and its persistence stay in the component (`persist`, unchanged).
 */
export type OmittedSummarySyncIo = {
  /** Summary question id from the loaded catalogue ('' when not loaded / not found). */
  catalogQuestionId: string;
  /** Fallback catalogue lookup (an exception propagates, as before). */
  lookupQuestionId: () => Promise<{ id: string | null; error: unknown }>;
  /**
   * Computes and persists the summary for the resolved question; throws on a
   * database failure (existing behaviour). Returns the view update to apply.
   */
  persist: (questionId: string) => Promise<() => void>;
  /** The view that started the synchronization is still shown. */
  isViewActive?: () => boolean;
};

/**
 * Explicit outcome of the summary synchronization: true only after the
 * summary was persisted; false when the summary question cannot be resolved
 * or the fallback lookup fails (previously a silent, success-looking return).
 * Persistence failures still throw. A persisted summary whose view is no
 * longer active is a success, without updating that view.
 */
export const runOmittedSummarySync = async (io: OmittedSummarySyncIo): Promise<boolean> => {
  let questionId = String(io.catalogQuestionId ?? '').trim();
  if (!questionId) {
    const { id, error } = await io.lookupQuestionId();
    if (error || !id) return false;
    questionId = String(id).trim();
  }
  if (!questionId) return false;
  const applyView = await io.persist(questionId);
  if (io.isViewActive && !io.isViewActive()) return true;
  applyView();
  return true;
};

// --- Rows -------------------------------------------------------------------

/** Same rule as Waste: several rows, or one persisted row, offer Delete. */
export const b7MaterialRowDeletable = b7WasteRowDeletable;

let b7MaterialPlaceholderSequence = 0;

/**
 * A fresh client-side identity for an empty, unpersisted Materials
 * placeholder row; never reused in this session (a deleted row's identity
 * never passes to its replacement).
 */
export const nextB7MaterialPlaceholderRowId = (): string => {
  b7MaterialPlaceholderSequence += 1;
  return `b7-material-placeholder-${Date.now().toString(36)}-${b7MaterialPlaceholderSequence}`;
};
