/**
 * W1: B7 Waste Generated confidentiality and recovery (presentation and
 * orchestration only).
 *
 * Approved product rule: an Omitted raw Waste input protects all three
 * derived totals of its Mass or Volume branch; the other branch stays
 * independent. Table-level N/A semantics are unchanged.
 *
 * The deployed recalculate_b7_waste_totals strips na / omitted_sensitive from
 * the six derived answers and sums only non-Omitted raw inputs; the client
 * derived-state writer (syncB7DerivedTotalsOmittedState) restores the derived
 * Omitted flags afterwards (until W2 moves that responsibility server-side).
 * Between those steps -- and after any failure -- a stored total may be an
 * unprotected partial sum, so the presentation fails closed:
 * - a branch is protected by a persisted raw Omitted input of that branch
 *   (any stored answer, not only the row's displayed unit) OR a persisted
 *   derived Omitted answer of that branch;
 * - while an operation is pending, or synchronization / the raw answer state
 *   is unresolved, totals show the existing placeholder (never a stale value)
 *   without inventing a persisted Omitted state or a completion class.
 *
 * No database access here; nothing is persisted or classified.
 */
import { b7BranchOfUnit } from './b7WasteNumeric';
import type { B7Branch } from './b7WasteNumeric';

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
 * (export, Retry read, derived-state writer) matches.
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
 * unknown Omit or unomit outcome (persistB7RowOmitted writes the answers of
 * the row's current branch only); 'unknown' when the row had no branch.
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

/** A confirmed Omit / unomit of the row's current branch (persistB7RowOmitted writes that branch only). */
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

/**
 * W1d: save_b7_waste_generated_table_na(false) runs recalculate_b7_waste_totals
 * itself (which strips the derived Omitted flags), so N/A removal is only
 * permitted with a complete catalogue; activation never recomputes.
 */
export const b7WasteTableNaPersistAllowed = (nextNa: boolean, catalogue: B7WasteCatalogue | null): boolean => (
  nextNa || catalogue !== null
);

// --- Row Omit / unomit persistence (W1d; separate writes until W2) -----------

export type B7WasteRowOmitIo = {
  /** Existing raw answers of the row for the branch questions; throws on failure (nothing written yet). */
  readExisting: (questionIds: string[]) => Promise<Array<{ id?: unknown; question_id?: unknown; value_jsonb?: unknown }>>;
  /** Throws on failure (the persisted state may then be partial). */
  update: (answerId: string, valueJsonb: Record<string, unknown>) => Promise<void>;
  /** Throws on failure (the persisted state may then be partial). */
  insert: (questionId: string, valueJsonb: Record<string, unknown>) => Promise<void>;
};

export type B7WasteRowOmitRefusal = 'catalogue' | 'instance' | 'branch' | 'policy' | 'read';

export type B7WasteRowOmitWriteResult =
  /** Every raw answer of the row's branch carries the requested state. */
  | { kind: 'persisted' }
  /** Nothing was written: the previously persisted state stands. */
  | { kind: 'refused'; reason: B7WasteRowOmitRefusal };

/**
 * The raw part of a row Omit / unomit (formerly persistB7RowOmitted in the
 * client), with every refusal explicit -- never a silent success:
 * - an incomplete / ambiguous catalogue (a missing raw question of the
 *   branch could keep an Omitted answer while its sibling is cleared);
 * - no repeatable instance, or no branch (unit) to write;
 * - Omit refused by the answer-state policy of a branch question;
 * - a failed read before any write.
 * A failing write throws: the outcome is then unconfirmed (possibly partial).
 */
export const persistB7WasteRowOmit = async (
  input: {
    catalogue: B7WasteCatalogue | null;
    instanceId: string | null | undefined;
    unit: unknown;
    nextOmitted: boolean;
    allowsOmit: (questionId: string) => boolean;
  },
  io: B7WasteRowOmitIo,
): Promise<B7WasteRowOmitWriteResult> => {
  if (!input.catalogue) return { kind: 'refused', reason: 'catalogue' };
  if (!String(input.instanceId ?? '').trim()) return { kind: 'refused', reason: 'instance' };
  const branch = b7BranchOfUnit(input.unit);
  if (!branch) return { kind: 'refused', reason: 'branch' };
  const questionIds = branch === 'mass' ? input.catalogue.massRawIds : input.catalogue.volumeRawIds;
  if (input.nextOmitted && !questionIds.every((questionId) => input.allowsOmit(questionId))) {
    return { kind: 'refused', reason: 'policy' };
  }
  let existingRows: Array<{ id?: unknown; question_id?: unknown; value_jsonb?: unknown }>;
  try {
    existingRows = await io.readExisting(questionIds);
    if (!Array.isArray(existingRows)) return { kind: 'refused', reason: 'read' };
  } catch {
    return { kind: 'refused', reason: 'read' };
  }
  const existingByQuestionId = new Map<string, { id?: unknown; question_id?: unknown; value_jsonb?: unknown }>();
  for (const existing of existingRows) {
    const questionId = String(existing?.question_id ?? '').trim();
    if (questionId) existingByQuestionId.set(questionId, existing);
  }
  for (const questionId of questionIds) {
    const existing = existingByQuestionId.get(questionId);
    const existingId = String(existing?.id ?? '').trim();
    const existingJson = existing && existing.value_jsonb && typeof existing.value_jsonb === 'object' && !Array.isArray(existing.value_jsonb)
      ? existing.value_jsonb as Record<string, unknown>
      : {};
    const nextJson: Record<string, unknown> = { ...existingJson };
    if (input.nextOmitted) {
      nextJson.omitted_sensitive = true;
      delete nextJson.na;
    } else {
      delete nextJson.omitted_sensitive;
    }
    if (existingId) {
      await io.update(existingId, nextJson);
      continue;
    }
    if (input.nextOmitted) await io.insert(questionId, nextJson);
  }
  return { kind: 'persisted' };
};

/** The query-builder subset the row Omit adapter uses (structurally the Supabase client). */
type B7WasteQueryResult = { data: unknown; error: unknown };
export type B7WasteRowOmitClient = {
  from: (table: 'disclosure_answer') => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => {
          in: (column: string, values: string[]) => PromiseLike<B7WasteQueryResult>;
        };
      };
    };
    update: (values: Record<string, unknown>) => { eq: (column: string, value: string) => PromiseLike<B7WasteQueryResult> };
    insert: (values: Record<string, unknown>) => PromiseLike<B7WasteQueryResult>;
  };
};

const ANSWER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPlainObject = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);
/** Answer-state flags of the existing contract: boolean, or the supported legacy strings. */
const isAnswerStateFlag = (value: unknown) => typeof value === 'boolean' || value === 'true' || value === 'false';

/**
 * W1f: the whole raw-answer read of one row (columns id, question_id,
 * value_jsonb) against the disclosure_answer contract -- every record an
 * object with a uuid id, a question_id among the requested raw questions and
 * a NOT NULL object value_jsonb whose na / omitted_sensitive (when present)
 * are boolean or the supported strings "true" / "false"; ids and question ids
 * unique (one answer per question and row). Any violation rejects the
 * complete read; records are returned unchanged (unknown keys kept).
 */
const validateB7WasteRowOmitRead = (
  data: unknown,
  questionIds: readonly string[],
): Array<{ id: string; question_id: string; value_jsonb: Record<string, unknown> }> => {
  if (!Array.isArray(data)) throw new Error('B7 Waste raw answer read returned no array');
  const requested = new Set(questionIds);
  const seenIds = new Set<string>();
  const seenQuestions = new Set<string>();
  for (const record of data) {
    if (!isPlainObject(record)) throw new Error('B7 Waste raw answer read: invalid record');
    const { id, question_id: questionId, value_jsonb: metadata } = record;
    if (typeof id !== 'string' || !ANSWER_ID_PATTERN.test(id)) throw new Error('B7 Waste raw answer read: invalid answer id');
    if (typeof questionId !== 'string' || !requested.has(questionId)) throw new Error('B7 Waste raw answer read: unexpected question id');
    if (!isPlainObject(metadata)) throw new Error('B7 Waste raw answer read: invalid metadata');
    for (const key of ['na', 'omitted_sensitive']) {
      if (key in metadata && !isAnswerStateFlag(metadata[key])) throw new Error(`B7 Waste raw answer read: invalid ${key}`);
    }
    const idKey = id.toLowerCase();
    if (seenIds.has(idKey) || seenQuestions.has(questionId)) throw new Error('B7 Waste raw answer read: ambiguous answer identity');
    seenIds.add(idKey);
    seenQuestions.add(questionId);
  }
  return data as Array<{ id: string; question_id: string; value_jsonb: Record<string, unknown> }>;
};

/**
 * The database boundary of a row Omit / unomit (report- and row-scoped).
 * W1e / W1f: only a successful array of valid, unambiguous answer records is a
 * read -- anything else throws, which persistB7WasteRowOmit turns into a
 * pre-write refusal (never a read that "confirms" an unomit without writes or
 * lets an Omit insert over records it could not interpret).
 */
export const createB7WasteRowOmitIo = (
  client: B7WasteRowOmitClient,
  scope: { reportId: string; instanceId: string },
): B7WasteRowOmitIo => ({
  readExisting: async (questionIds) => {
    const { data, error } = await client
      .from('disclosure_answer')
      .select('id, question_id, value_jsonb')
      .eq('report_id', scope.reportId)
      .eq('repeatable_instance_id', scope.instanceId)
      .in('question_id', questionIds);
    if (error) throw error;
    return validateB7WasteRowOmitRead(data, questionIds);
  },
  update: async (answerId, valueJsonb) => {
    const { error } = await client.from('disclosure_answer').update({ value_jsonb: valueJsonb }).eq('id', answerId);
    if (error) throw error;
  },
  insert: async (questionId, valueJsonb) => {
    const { error } = await client.from('disclosure_answer').insert({
      report_id: scope.reportId,
      question_id: questionId,
      repeatable_instance_id: scope.instanceId,
      value_jsonb: valueJsonb,
    });
    if (error) throw error;
  },
});

// --- Derived-state writer (existing responsibility, until W2) ---------------

export type B7WasteDerivedOmittedSyncIo = {
  catalogue: B7WasteCatalogue | null;
  /** Bounded existence check of Omitted raw inputs; null = the read failed. */
  branchHasOmittedInput: (rawQuestionIds: string[]) => Promise<boolean | null>;
  /** Stored derived answers; null = the read failed. */
  readDerived: (derivedQuestionIds: string[]) => Promise<Array<{ id?: unknown; question_id?: unknown; value_jsonb?: unknown }> | null>;
  updateDerived: (answerId: string, valueJsonb: Record<string, unknown>) => Promise<boolean>;
};

/**
 * The client derived-state writer (syncB7DerivedTotalsOmittedState) as a pure
 * decision: sets / removes the derived Omitted flags of each branch from the
 * authoritative raw state. Fails -- without ANY write -- for an incomplete or
 * ambiguous catalogue (W1c) or a failed read (W1).
 */
export const runB7WasteDerivedOmittedSync = async (io: B7WasteDerivedOmittedSyncIo): Promise<boolean> => {
  const catalogue = io.catalogue;
  if (!catalogue) return false;
  try {
    const massOmitted = await io.branchHasOmittedInput(catalogue.massRawIds);
    if (massOmitted === null) return false;
    const volumeOmitted = await io.branchHasOmittedInput(catalogue.volumeRawIds);
    if (volumeOmitted === null) return false;
    const branchByQuestionId = new Map<string, B7Branch>();
    for (const id of catalogue.massDerivedIds) branchByQuestionId.set(id, 'mass');
    for (const id of catalogue.volumeDerivedIds) branchByQuestionId.set(id, 'volume');
    const rows = await io.readDerived([...catalogue.massDerivedIds, ...catalogue.volumeDerivedIds]);
    if (!rows) return false;
    for (const row of rows) {
      const id = String(row?.id ?? '').trim();
      const branch = branchByQuestionId.get(String(row?.question_id ?? '').trim());
      if (!id || !branch) continue;
      const shouldOmit = branch === 'mass' ? massOmitted : volumeOmitted;
      const existing = row?.value_jsonb && typeof row.value_jsonb === 'object' && !Array.isArray(row.value_jsonb)
        ? row.value_jsonb as Record<string, unknown>
        : {};
      const next: Record<string, unknown> = { ...existing };
      if (shouldOmit) {
        next.omitted_sensitive = true;
        delete next.na;
      } else {
        delete next.omitted_sensitive;
      }
      if (JSON.stringify(existing) === JSON.stringify(next)) continue;
      if (!(await io.updateDerived(id, next))) return false;
    }
    return true;
  } catch {
    return false;
  }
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
   * persistB7WasteRowOmit: a refusal wrote nothing; several separate writes
   * otherwise -- a throw leaves the persisted state unknown (possibly partial).
   */
  persist: () => Promise<B7WasteRowOmitWriteResult>;
  /** recompute + derived-state writer + derived refresh + CTA refresh; true only when all succeeded. */
  synchronize: () => Promise<boolean>;
  /** Omitted disclosure summary. */
  summarize: () => Promise<boolean>;
};

export type B7WasteOmitResult =
  /** Nothing was written: the previous confirmed state and its protection stand; no synchronization. */
  | { kind: 'refused'; reason: B7WasteRowOmitRefusal }
  /** The persisted raw answer state is unknown: nothing is synchronized; recovery (Retry) required. */
  | { kind: 'unconfirmed' }
  /** Persisted; the subsequent synchronization / summary outcomes are reported separately. */
  | { kind: 'saved'; syncFailed: boolean; summaryFailed: boolean };

export const runB7WasteOmitPersistence = async (io: B7WasteOmitIo): Promise<B7WasteOmitResult> => {
  let written: B7WasteRowOmitWriteResult;
  try {
    written = await io.persist();
  } catch {
    return { kind: 'unconfirmed' };
  }
  if (!written || written.kind !== 'persisted') {
    return { kind: 'refused', reason: written && written.kind === 'refused' ? written.reason : 'read' };
  }
  let synchronized = false;
  try {
    synchronized = await io.synchronize();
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
  /** recompute + derived-state writer + derived refresh + CTA refresh. */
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
