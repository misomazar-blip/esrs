/**
 * W1: B7 Waste Generated confidentiality and recovery (presentation and
 * orchestration only).
 *
 * Approved product rule: an Omitted raw Waste input protects all three
 * derived totals of its Mass or Volume branch; the other branch stays
 * independent. Table-level N/A semantics are unchanged.
 *
 * W2.1 (deployed): recalculate_b7_waste_totals persists the six derived values
 * and their Omitted flags in one statement, and save_b7_waste_row_omitted
 * changes one row branch and recomputes in the same transaction; the browser
 * never writes derived Omitted metadata. A client may still not learn the
 * outcome of an attempted write, and history may predate W2.1, so the
 * presentation keeps failing closed:
 * - a branch is protected by a persisted raw Omitted input of that branch
 *   (any stored answer, not only the row's displayed unit) OR a persisted
 *   derived Omitted answer of that branch;
 * - while an operation is pending, or synchronization / the raw answer state
 *   is unresolved, totals show the existing placeholder (never a stale value)
 *   without inventing a persisted Omitted state or a completion class.
 *
 * No database access here; nothing is persisted or classified.
 */
import { b7BranchOfUnit, normalizeB7Unit } from './b7WasteNumeric';
import type { B7Branch, B7Unit } from './b7WasteNumeric';

export const B7_WASTE_RECOVERY_MESSAGE =
  'The Omitted state or the waste totals could not be confirmed. The totals stay hidden until they are synchronized.';
export const B7_WASTE_SYNC_RETRY_MESSAGE = 'Saved. The waste totals or progress could not be refreshed.';
export const B7_WASTE_OMIT_REFUSED_MESSAGE = 'The Omitted state could not be changed. Reload the page and try again.';
export const B7_WASTE_TABLE_NA_FAILED_MESSAGE = 'Not applicable could not be changed. Try again.';
export const B7_WASTE_ROW_UNCONFIRMED_MESSAGE =
  'The Omitted state of this row could not be confirmed. Its values stay hidden until it is synchronized.';

/**
 * A stored omitted_sensitive flag: JSON true or the supported string "true"
 * -- exactly what the server-side filter `value_jsonb->>omitted_sensitive = 'true'`
 * (export, Retry read, server recompute) matches.
 */
export const isB7OmittedFlag = (value: unknown): boolean => value === true || value === 'true';

/** Persisted raw Omitted inputs of one row, per branch (from ALL stored raw answers). */
export type B7WasteOmittedBranches = { mass: boolean; volume: boolean };

export const NO_OMITTED_BRANCHES: B7WasteOmittedBranches = Object.freeze({ mass: false, volume: false });

/** The branch of every stored raw answer comes from its datapoint (as in the recompute), never from a unit. */
export const b7WasteOmittedBranches = (
  answers: ReadonlyArray<{ branch: B7Branch; isOmitted: boolean }>,
): B7WasteOmittedBranches => ({
  mass: answers.some((answer) => answer.branch === 'mass' && answer.isOmitted === true),
  volume: answers.some((answer) => answer.branch === 'volume' && answer.isOmitted === true),
});

/**
 * The branch whose persisted Omitted state is unconfirmed after a partial /
 * unknown Omit or unomit outcome (save_b7_waste_row_omitted writes the answers
 * of the row's current branch only); 'unknown' when the row had no branch.
 */
export type B7WasteUnconfirmed = B7Branch | 'unknown';

export const b7WasteUnconfirmedBranch = (unit: unknown): B7WasteUnconfirmed => b7BranchOfUnit(unit) ?? 'unknown';

/**
 * After a CONFIRMED Omit / unomit write of the branch of `toggledUnit`: the
 * marker is released only when that write rewrote exactly the unconfirmed
 * branch. A write of another branch (or without a branch) confirms nothing
 * about it; only an authoritative raw-state read (Retry / fresh load) can.
 */
export const b7WasteUnconfirmedAfterConfirmedToggle = (
  current: B7WasteUnconfirmed | false | undefined,
  toggledUnit: unknown,
): B7WasteUnconfirmed | false => {
  if (!current) return false;
  const branch = b7BranchOfUnit(toggledUnit);
  return branch !== null && branch === current ? false : current;
};

export type B7WasteProtectionRow = {
  isOmitted?: boolean;
  unit?: string | null;
  unitIssue?: unknown;
  omittedBranches?: B7WasteOmittedBranches;
};

/**
 * Whether the persisted / local raw state of the rows protects `branch`:
 * a stored Omitted raw answer of that branch; or a row shown as Omitted whose
 * branch is that branch -- or cannot be determined (no unit, or a mixed /
 * ambiguous unit issue) while its stored answers identify no Omitted branch,
 * which protects both branches.
 */
export const b7WasteRowsProtectBranch = (rows: ReadonlyArray<B7WasteProtectionRow>, branch: B7Branch): boolean => (
  rows.some((row) => {
    if (row.omittedBranches?.[branch] === true) return true;
    if (row.isOmitted !== true) return false;
    const rowBranch = row.unitIssue ? null : b7BranchOfUnit(row.unit);
    if (rowBranch !== null) return rowBranch === branch;
    // Unknown branch: the stored answers decide when they identify one.
    return !(row.omittedBranches?.mass === true || row.omittedBranches?.volume === true);
  })
);

export type B7WasteTotalPresentation = 'omitted' | 'concealed' | 'value';

/**
 * The presentation of the three totals of one branch:
 * - 'omitted': protected (branch Omitted message);
 * - 'concealed': the placeholder -- rows / answers not loaded for this
 *   report, an operation queued or running, or synchronization / the raw
 *   answer state unresolved;
 * - 'value': the stored value (or the em dash for an empty / N/A total).
 * Derived flags are only trusted once loaded for this report (`ready`).
 */
export const b7WasteTotalPresentation = (input: {
  branch: B7Branch;
  rows: ReadonlyArray<B7WasteProtectionRow>;
  derivedOmitted: boolean;
  ready: boolean;
  pending: boolean;
  unsynchronized: boolean;
}): B7WasteTotalPresentation => {
  if ((input.ready && input.derivedOmitted) || b7WasteRowsProtectBranch(input.rows, input.branch)) return 'omitted';
  if (!input.ready || input.pending || input.unsynchronized) return 'concealed';
  return 'value';
};

/**
 * Local row flags after an authoritative raw-state read (Retry
 * reconciliation); the confirmed state replaces an unconfirmed outcome.
 */
export const b7WasteRowOmittedPatch = (
  row: Pick<B7WasteProtectionRow, 'unit' | 'unitIssue'>,
  branches: B7WasteOmittedBranches,
): { isOmitted: boolean; omittedBranches: B7WasteOmittedBranches; omitUnconfirmed: false } => {
  const rowBranch = row.unitIssue ? null : b7BranchOfUnit(row.unit);
  return {
    isOmitted: rowBranch ? branches[rowBranch] : branches.mass || branches.volume,
    omittedBranches: { mass: branches.mass, volume: branches.volume },
    omitUnconfirmed: false,
  };
};

/** A confirmed table N/A activation replaces every raw Omitted state with N/A (save_b7_waste_generated_table_na). */
export const b7WasteOmittedBranchesAfterTableNa = <T extends B7WasteProtectionRow>(row: T, persistedNa: boolean): T => (
  persistedNa ? { ...row, omittedBranches: { mass: false, volume: false } } : row
);

/** A confirmed Omit / unomit of the row's current branch (save_b7_waste_row_omitted writes that branch only). */
export const b7WasteOmittedBranchesAfterToggle = (
  row: Pick<B7WasteProtectionRow, 'unit' | 'omittedBranches'>,
  nextOmitted: boolean,
): B7WasteOmittedBranches => {
  const current = row.omittedBranches ?? NO_OMITTED_BRANCHES;
  const branch = b7BranchOfUnit(row.unit);
  if (!branch) return { mass: current.mass, volume: current.volume };
  return { ...current, [branch]: nextOmitted };
};

// --- Catalogue (W1c) ---------------------------------------------------------

/** The Waste datapoints a reconciliation needs, as normalized by the caller. */
export type B7WasteCatalogueSpec = {
  massRaw: readonly string[];
  volumeRaw: readonly string[];
  massDerived: readonly string[];
  volumeDerived: readonly string[];
};

/** Question ids of a complete, unambiguous Waste catalogue (one question per required datapoint). */
export type B7WasteCatalogue = {
  massRawIds: string[];
  volumeRawIds: string[];
  massDerivedIds: string[];
  volumeDerivedIds: string[];
};

/**
 * W1c: a partial catalogue is not proof that no Omitted input exists. Every
 * required datapoint (two Mass raw, two Volume raw, six derived) must resolve
 * to exactly one question id; a missing or ambiguous mapping returns null and
 * callers must not reconcile, recompute or treat a read as authoritative.
 */
export const resolveB7WasteCatalogue = (
  entries: ReadonlyArray<{ questionId: string; datapointId: string }>,
  spec: B7WasteCatalogueSpec,
): B7WasteCatalogue | null => {
  const idsByDatapoint = new Map<string, Set<string>>();
  for (const { questionId, datapointId } of entries) {
    const id = String(questionId ?? '').trim();
    const key = String(datapointId ?? '').trim();
    if (!id || !key) continue;
    const ids = idsByDatapoint.get(key) ?? new Set<string>();
    ids.add(id);
    idsByDatapoint.set(key, ids);
  }
  const resolve = (datapoints: readonly string[]): string[] | null => {
    const out: string[] = [];
    for (const datapoint of datapoints) {
      const ids = idsByDatapoint.get(datapoint);
      if (!ids || ids.size !== 1) return null;
      out.push([...ids][0]);
    }
    return out;
  };
  const massRawIds = resolve(spec.massRaw);
  const volumeRawIds = resolve(spec.volumeRaw);
  const massDerivedIds = resolve(spec.massDerived);
  const volumeDerivedIds = resolve(spec.volumeDerived);
  if (!massRawIds || !volumeRawIds || !massDerivedIds || !volumeDerivedIds) return null;
  // One question can never serve two required datapoints.
  const all = [...massRawIds, ...volumeRawIds, ...massDerivedIds, ...volumeDerivedIds];
  if (new Set(all).size !== all.length) return null;
  return { massRawIds, volumeRawIds, massDerivedIds, volumeDerivedIds };
};

// --- Row Omit / unomit persistence (W2.2: one atomic RPC) -------------------

export type B7WasteRowOmitRefusal = 'catalogue' | 'instance' | 'branch' | 'policy';

/** One save_b7_waste_row_omitted request; the caller adds its report id. */
export type B7WasteRowOmitRequest = { instanceId: string; unit: B7Unit; setOmitted: boolean };

export type B7WasteRowOmitPlan =
  /** Refused before any request: nothing is written, the confirmed state stands. */
  | { kind: 'refused'; reason: B7WasteRowOmitRefusal }
  | { kind: 'request'; request: B7WasteRowOmitRequest };

/**
 * The client guards of a row Omit / unomit, before any optimistic change,
 * table N/A removal or request (the RPC validates all of them again):
 * - a complete, unambiguous catalogue (the UI policy guard needs the raw
 *   questions of the branch);
 * - a repeatable instance and a unit with a branch (kg / t Mass, m3 Volume);
 * - Omit permitted by the answer-state policy of both raw questions of the
 *   branch (unomit never consults it).
 */
export const planB7WasteRowOmit = (input: {
  catalogue: B7WasteCatalogue | null;
  instanceId: string | null | undefined;
  unit: unknown;
  nextOmitted: boolean;
  allowsOmit: (questionId: string) => boolean;
}): B7WasteRowOmitPlan => {
  if (!input.catalogue) return { kind: 'refused', reason: 'catalogue' };
  const instanceId = String(input.instanceId ?? '').trim();
  if (!instanceId) return { kind: 'refused', reason: 'instance' };
  const unit = normalizeB7Unit(input.unit);
  const branch = b7BranchOfUnit(unit);
  if (!unit || !branch) return { kind: 'refused', reason: 'branch' };
  const questionIds = branch === 'mass' ? input.catalogue.massRawIds : input.catalogue.volumeRawIds;
  if (input.nextOmitted && !questionIds.every((questionId) => input.allowsOmit(questionId))) {
    return { kind: 'refused', reason: 'policy' };
  }
  return { kind: 'request', request: { instanceId, unit, setOmitted: input.nextOmitted } };
};

/**
 * Confirmed persistence of save_b7_waste_row_omitted: exactly `data === true`
 * without error. Anything else (an error, false, null, a malformed payload)
 * is no confirmation: once the request was attempted, the transaction may
 * have committed without the client receiving the outcome.
 */
export const b7WasteRowOmitConfirmed = (result: unknown): boolean => {
  if (result === null || typeof result !== 'object') return false;
  const { data, error } = result as { data?: unknown; error?: unknown };
  return (error === null || error === undefined) && data === true;
};

// --- Report-keyed markers (W1c) ----------------------------------------------

/** Per-report markers (e.g. Waste recovery): one report never clears another's. */
export type B7WasteReportMarkers = Readonly<Record<string, true>>;

export const b7WasteMarkerFor = (markers: B7WasteReportMarkers, reportId: string | null | undefined): boolean => (
  !!reportId && Object.prototype.hasOwnProperty.call(markers, reportId)
);

export const b7WasteMarkersWith = (markers: B7WasteReportMarkers, reportId: string, on: boolean): B7WasteReportMarkers => {
  if (b7WasteMarkerFor(markers, reportId) === on) return markers;
  const next: Record<string, true> = { ...markers };
  if (on) next[reportId] = true;
  else delete next[reportId];
  return next;
};

// --- Raw state read (Retry) -------------------------------------------------

/** Row cap of the server-filtered read; reaching it means the state cannot be confirmed. */
export const B7_WASTE_RAW_STATE_READ_LIMIT = 1000;

/**
 * Interprets the server-filtered read of Omitted raw Waste answers
 * (`value_jsonb->>omitted_sensitive = 'true'`, report-scoped). Returns null
 * -- unconfirmed -- for a failed read, an unexpected payload, a result at the
 * row cap, or an answer of an unknown raw question; otherwise the Omitted
 * branches per repeatable instance (instances absent have none).
 */
export const interpretB7WasteRawOmittedRead = (
  result: { data: unknown; error: unknown },
  branchByQuestionId: ReadonlyMap<string, B7Branch>,
): Map<string, B7WasteOmittedBranches> | null => {
  if (result.error || !Array.isArray(result.data)) return null;
  if (result.data.length >= B7_WASTE_RAW_STATE_READ_LIMIT) return null;
  const byInstance = new Map<string, B7WasteOmittedBranches>();
  for (const row of result.data as Array<{ repeatable_instance_id?: unknown; question_id?: unknown }>) {
    const instanceId = String(row?.repeatable_instance_id ?? '').trim();
    const branch = branchByQuestionId.get(String(row?.question_id ?? '').trim());
    if (!instanceId || !branch) return null;
    const current = byInstance.get(instanceId) ?? { mass: false, volume: false };
    byInstance.set(instanceId, { ...current, [branch]: true });
  }
  return byInstance;
};

// --- Orchestration ----------------------------------------------------------

export type B7WasteOmitIo = {
  /**
   * save_b7_waste_row_omitted for a planned request: both raw answers of the
   * branch and the six derived totals in one transaction. Resolves to the raw
   * RPC response; may throw.
   */
  persist: () => Promise<{ data: unknown; error: unknown }>;
  /** Derived refresh + CTA refresh (never a recompute: the RPC recomputed); true only when both succeeded. */
  refresh: () => Promise<boolean>;
  /** Omitted disclosure summary. */
  summarize: () => Promise<boolean>;
};

export type B7WasteOmitResult =
  /** No confirmed outcome (the transaction may still have committed): nothing is refreshed; recovery (Retry) required. */
  | { kind: 'unconfirmed' }
  /** Persisted; the subsequent refresh / summary outcomes are reported separately. */
  | { kind: 'saved'; syncFailed: boolean; summaryFailed: boolean };

/**
 * A planned row Omit / unomit (planB7WasteRowOmit refused nothing): ONE
 * atomic RPC, confirmed only by b7WasteRowOmitConfirmed; then the refresh and
 * the summary. Never retried or replayed here.
 */
export const runB7WasteOmitPersistence = async (io: B7WasteOmitIo): Promise<B7WasteOmitResult> => {
  let confirmed = false;
  try {
    confirmed = b7WasteRowOmitConfirmed(await io.persist());
  } catch {
    confirmed = false;
  }
  if (!confirmed) return { kind: 'unconfirmed' };
  let synchronized = false;
  try {
    synchronized = await io.refresh();
  } catch {
    synchronized = false;
  }
  let summarized = false;
  try {
    summarized = await io.summarize();
  } catch {
    summarized = false;
  }
  return { kind: 'saved', syncFailed: !synchronized, summaryFailed: !summarized };
};

export type B7WasteRetryIo = {
  /** Authoritative Omitted raw state of the report (metadata only); null = unconfirmed. */
  readRawState: () => Promise<Map<string, B7WasteOmittedBranches> | null>;
  applyRawState: (state: Map<string, B7WasteOmittedBranches>) => void;
  /** Confirmed (or unknown) table N/A when the Retry RUNS: never recompute through it. */
  tableNa: () => boolean;
  /** Server recompute (values and Omitted flags) + derived refresh + CTA refresh. */
  recomputeAndSynchronize: () => Promise<boolean>;
  /** derived refresh + CTA refresh only (table N/A). */
  refreshOnly: () => Promise<boolean>;
  summarize: () => Promise<boolean>;
};

export type B7WasteRetryResult = { rawConfirmed: boolean; synced: boolean; summarized: boolean };

/**
 * The report's failure markers after a Retry: the ordinary synchronization
 * error follows the synchronization outcome; recovery (totals concealed,
 * explicit Retry) stays until the raw state is confirmed AND the Omitted
 * summary is synchronized.
 */
export const b7WasteMarkersAfterRetry = (result: B7WasteRetryResult): { syncError: boolean; recovery: boolean } => ({
  syncError: !result.synced,
  recovery: !(result.rawConfirmed && result.summarized),
});

/**
 * Explicit Retry (on the Waste chain): never replays the original mutation.
 * Without a confirmed raw state nothing else runs (protection stays).
 */
export const runB7WasteRetry = async (io: B7WasteRetryIo): Promise<B7WasteRetryResult> => {
  let state: Map<string, B7WasteOmittedBranches> | null = null;
  try {
    state = await io.readRawState();
  } catch {
    state = null;
  }
  if (!state) return { rawConfirmed: false, synced: false, summarized: false };
  io.applyRawState(state);
  let synced = false;
  try {
    synced = io.tableNa() ? await io.refreshOnly() : await io.recomputeAndSynchronize();
  } catch {
    synced = false;
  }
  let summarized = false;
  try {
    summarized = await io.summarize();
  } catch {
    summarized = false;
  }
  return { rawConfirmed: true, synced, summarized };
};
