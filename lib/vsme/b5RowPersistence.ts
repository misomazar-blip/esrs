/**
 * B5 Biodiversity-Sensitive Sites: repeatable-row persistence coordination
 * (P2B.0B / P2B.0C). Pure TypeScript, no React and no I/O, so it can be
 * tested deterministically.
 *
 * - A logical B5 row is identified by a stable key (its client draft id, or
 *   its persisted instance id for hydrated rows) that survives the transition
 *   from a local draft id to a persisted repeatable_instance_id.
 * - B5RowCoordinator serializes the writes of one logical row (independent
 *   rows run in parallel) and creates at most one repeatable instance per row.
 * - Each write carries its OWN action value (captured when the user acted)
 *   plus the row's ACCEPTED state for every other field. The accepted state
 *   changes only after a write succeeds, so an earlier queued write can never
 *   persist a later edit whose own write subsequently fails.
 * - A delete runs in the row's queue: edits queued before it are persisted
 *   first; edits queued after it run only if the delete failed.
 *
 * Persistence itself (RPCs, direct N/A / Omit metadata writes) stays in the
 * caller and uses only the existing approved B5 contracts.
 */

import { parseNumericInput } from '../parseNumericInput';
import { toExactJsonNumber } from '../exactNumericTransport';

export type B5Relation = 'in' | 'near' | null;

/** Accepted (successfully persisted) state of a logical B5 row. */
export type B5PersistedRow = {
  /** Persisted repeatable_instance_id, or null while the row is a draft. */
  instanceId: string | null;
  linkedSiteInstanceId: string | null;
  relationChoice: B5Relation;
  /** Persisted Area value (null: no Area value). */
  area: number | null;
};

export type B5RowAction =
  | { kind: 'site'; linkedSiteInstanceId: string | null }
  | { kind: 'relation'; relationChoice: B5Relation }
  | { kind: 'area'; areaText: string; hydratedAreaText?: string }
  | { kind: 'omit'; isOmitted: boolean }
  | { kind: 'na'; isNa: boolean };

/** Minimal row shape needed to derive identity and seed the accepted state. */
export type B5RowLike = {
  id: string;
  clientKey?: string;
  linkedSiteInstanceId: string | null;
  relationChoice: B5Relation;
  area: string | null;
  isNa?: boolean;
  isOmitted?: boolean;
  /**
   * Area text exactly as hydrated from the persisted value
   * (String(value_numeric), possibly exponent notation such as "1e-7").
   * Authoritative seed of the accepted Area; never an unsaved draft.
   */
  hydratedAreaText?: string;
};

/**
 * The field a row action (or deletion) concerns. Errors, rollbacks and
 * "newer draft" checks are tracked per row and per field.
 */
export type B5RowField = 'site' | 'relation' | 'area' | 'omit' | 'na' | 'delete' | 'sync';

/** Error channels per row; 'sync' carries post-persistence refresh failures. */
export const B5_ROW_FIELDS: readonly B5RowField[] = ['site', 'relation', 'area', 'omit', 'na', 'delete', 'sync'];

/** Shown when data was saved but the follow-up refresh failed. */
export const B5_SYNC_FAILED_MESSAGE = 'Saved, but the latest progress could not be refreshed. Refresh the page to update it.';

export const b5FieldOfAction = (action: B5RowAction): B5RowField => action.kind;

/** Accepted (successfully persisted) answer-state flags of a row. */
export type B5PersistedFlags = { isNa: boolean; isOmitted: boolean };

/**
 * Row answer-state flags exactly as B5 hydration interprets them: a row is
 * N/A (Omitted) when ANY of its B5 answer rows carries the flag.
 */
export const interpretB5RowFlags = (answers: Array<{ value_jsonb?: unknown }>): B5PersistedFlags => {
  const metadata = answers.map((answer) => (
    answer?.value_jsonb && typeof answer.value_jsonb === 'object' ? answer.value_jsonb as Record<string, unknown> : {}
  ));
  return {
    isNa: metadata.some((jsonb) => Boolean(jsonb.na)),
    isOmitted: metadata.some((jsonb) => Boolean(jsonb.omitted_sensitive)),
  };
};

/** Shown when a failed Omit / N/A write could not be reconciled. */
export const B5_UNCONFIRMED_STATE_MESSAGE = 'The saved state could not be confirmed. Retry, or refresh the page to see the current state.';

/**
 * All outstanding field errors of the given rows, in field order, from an
 * error lookup keyed `b5:<rowKey>:<field>`. Used for a row's error line and,
 * while the table is N/A and rows are hidden, for the card-level line.
 */
export const b5ErrorTextFor = (
  rowKeys: string[],
  lookup: (errorKey: string) => string | null | undefined,
): string => rowKeys
  .flatMap((key) => B5_ROW_FIELDS.map((field) => lookup(`b5:${key}:${field}`)))
  .filter((message): message is string => typeof message === 'string' && message.length > 0)
  .filter((message, index, all) => all.indexOf(message) === index)
  .join(' ');

const B5_INSTANCE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Same UUID test the B5 renderers already use to recognise persisted rows. */
export const isB5InstanceUuid = (value: string): boolean => B5_INSTANCE_UUID_RE.test(String(value ?? '').trim());

/** Stable logical identity of a B5 row. */
export const b5RowKey = (row: { id: string; clientKey?: string }): string => row.clientKey ?? row.id;

/** Field-level Area feedback (same wording as B4 Amount). */
export const B5_AREA_INVALID_MESSAGE = 'Enter a valid number, for example 1 234,56.';
export const B5_AREA_PRECISION_MESSAGE = 'This number has more digits than can be saved exactly.';

export type B5AreaCommit =
  | { kind: 'empty' }
  | { kind: 'value'; value: number }
  | { kind: 'invalid'; message: string };

/**
 * Resolves an Area draft with the shared numeric-input contract (comma or
 * dot decimals, space grouping; existing permissive negative policy) and the
 * exact JSON-number transport. An untouched hydrated value (which may be in
 * exponent notation) is trusted persisted data, not re-validated as input.
 */
export const resolveB5AreaCommit = (text: string, hydratedAreaText?: string): B5AreaCommit => {
  const raw = String(text ?? '');
  const parsed = parseNumericInput(raw, { allowNegative: true });
  if (parsed.kind === 'empty') return { kind: 'empty' };
  if (parsed.kind === 'valid') {
    const value = toExactJsonNumber(parsed.canonical);
    return value === null ? { kind: 'invalid', message: B5_AREA_PRECISION_MESSAGE } : { kind: 'value', value };
  }
  if (hydratedAreaText !== undefined && raw === hydratedAreaText) {
    const value = Number(raw);
    if (Number.isFinite(value)) return { kind: 'value', value };
  }
  return { kind: 'invalid', message: B5_AREA_INVALID_MESSAGE };
};

/** Accepted Area from authoritative (hydrated, persisted) text only. */
const trustedAreaValue = (text: string | null | undefined): number | null => {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const commit = resolveB5AreaCommit(raw, raw);
  return commit.kind === 'value' ? commit.value : null;
};

/**
 * Seeds the accepted state before the row's first action. A draft has
 * nothing persisted. For a persisted row the Area comes from its HYDRATED
 * text, never from the current (possibly unsaved) Area draft; Site and
 * Relation drafts are committed immediately and reverted on failure, so the
 * row snapshot carries their accepted values.
 */
export const seedB5PersistedRow = (row: B5RowLike): B5PersistedRow => {
  if (!isB5InstanceUuid(row.id)) {
    return { instanceId: null, linkedSiteInstanceId: null, relationChoice: null, area: null };
  }
  return {
    instanceId: row.id,
    linkedSiteInstanceId: row.linkedSiteInstanceId ?? null,
    relationChoice: row.relationChoice ?? null,
    // Rows without hydrated text (none are produced by B5 hydration) keep the
    // previous behaviour of reading the row's Area text.
    area: trustedAreaValue(row.hydratedAreaText !== undefined ? row.hydratedAreaText : row.area),
  };
};

/** Maps the existing saveB5Row(row, updates) call shapes to an action. */
export const b5ActionFromUpdates = (updates: {
  linkedSiteInstanceId?: string | null;
  relationChoice?: B5Relation;
  area?: string | null;
  isOmitted?: boolean;
  isNa?: boolean;
}): B5RowAction | null => {
  if (updates.isNa !== undefined) return { kind: 'na', isNa: updates.isNa === true };
  if (updates.isOmitted !== undefined) return { kind: 'omit', isOmitted: updates.isOmitted === true };
  if (updates.linkedSiteInstanceId !== undefined) return { kind: 'site', linkedSiteInstanceId: updates.linkedSiteInstanceId ?? null };
  if (updates.relationChoice !== undefined) return { kind: 'relation', relationChoice: updates.relationChoice ?? null };
  if (updates.area !== undefined) return { kind: 'area', areaText: String(updates.area ?? '') };
  return null;
};

/** upsert_b5_repeatable_row parameters other than p_report_id / instance id. */
export type B5UpsertParams = {
  p_linked_site_repeatable_instance_id?: string | null;
  p_area_numeric?: number | null;
  p_relation_choice?: 'in' | 'near' | 'clear' | null;
  p_set_omitted?: boolean;
  p_clear_row?: boolean;
  p_clear_area?: boolean;
};

export type B5SavePlan =
  | { kind: 'skip'; reason: 'untouched_draft' | 'unchanged' }
  /** Validation failure: nothing may be created or written. */
  | { kind: 'invalid'; field: 'area'; message: string }
  /** set_b5_site_link (explicit NULL unlinks). */
  | { kind: 'site'; linkedSiteInstanceId: string | null; accepted: Partial<B5PersistedRow> }
  /** upsert_b5_repeatable_row. */
  | { kind: 'upsert'; params: B5UpsertParams; accepted: Partial<B5PersistedRow> };

/**
 * Builds the action-specific write from the action's own value and the
 * row's ACCEPTED state (never another action's unconfirmed value).
 * `accepted` is applied to the accepted state only after the write succeeds.
 */
export const planB5RowSave = (
  action: B5RowAction,
  persisted: B5PersistedRow,
  options: { omitAllowed: boolean },
): B5SavePlan => {
  const site = persisted.linkedSiteInstanceId ?? null;

  if (action.kind === 'site') {
    // Unlinking a row that was never persisted needs no instance at all.
    if (!persisted.instanceId && action.linkedSiteInstanceId === null) {
      return { kind: 'skip', reason: 'untouched_draft' };
    }
    // Standalone Site linkage: no Area / Relation resend, never a row clear.
    return {
      kind: 'site',
      linkedSiteInstanceId: action.linkedSiteInstanceId,
      accepted: { linkedSiteInstanceId: action.linkedSiteInstanceId },
    };
  }

  if (action.kind === 'omit') {
    return {
      kind: 'upsert',
      params: {
        p_linked_site_repeatable_instance_id: site,
        p_area_numeric: null,
        p_relation_choice: null,
        p_set_omitted: action.isOmitted && options.omitAllowed,
        p_clear_row: false,
      },
      accepted: {},
    };
  }

  if (action.kind === 'na') {
    return {
      kind: 'upsert',
      params: {
        p_linked_site_repeatable_instance_id: site,
        p_area_numeric: null,
        p_relation_choice: null,
        p_set_omitted: false,
        p_clear_row: false,
      },
      accepted: {},
    };
  }

  const fullClear: B5SavePlan = {
    kind: 'upsert',
    params: {
      p_linked_site_repeatable_instance_id: null,
      p_area_numeric: null,
      p_relation_choice: 'clear',
      p_set_omitted: false,
      p_clear_row: true,
    },
    accepted: { linkedSiteInstanceId: null, relationChoice: null, area: null },
  };

  if (action.kind === 'relation') {
    const relation = action.relationChoice ?? null;
    // Existing genuine full-row clear when the row becomes entirely empty.
    if (!site && !relation && persisted.area === null) {
      return persisted.instanceId ? fullClear : { kind: 'skip', reason: 'untouched_draft' };
    }
    return {
      kind: 'upsert',
      params: {
        p_linked_site_repeatable_instance_id: site,
        p_area_numeric: null,
        p_relation_choice: relation ?? 'clear',
        p_set_omitted: false,
        p_clear_row: false,
      },
      accepted: { relationChoice: relation },
    };
  }

  // Area (committed on blur)
  const commit = resolveB5AreaCommit(action.areaText, action.hydratedAreaText);
  if (commit.kind === 'invalid') return { kind: 'invalid', field: 'area', message: commit.message };
  if (commit.kind === 'empty') {
    if (!persisted.instanceId) return { kind: 'skip', reason: 'untouched_draft' };
    // Already empty: nothing to write (untouched field).
    if (persisted.area === null) return { kind: 'skip', reason: 'unchanged' };
    if (!site && !persisted.relationChoice) return fullClear;
    // Standalone Area-only clear: no other parameter may accompany it.
    return { kind: 'upsert', params: { p_clear_area: true }, accepted: { area: null } };
  }
  const area = commit.value;
  // Same value as already accepted: nothing to write (untouched field).
  if (persisted.instanceId && persisted.area !== null && Object.is(persisted.area, area)) {
    return { kind: 'skip', reason: 'unchanged' };
  }
  return {
    kind: 'upsert',
    params: {
      p_linked_site_repeatable_instance_id: site,
      p_area_numeric: area,
      p_relation_choice: null,
      p_set_omitted: false,
      p_clear_row: false,
    },
    accepted: { area },
  };
};

/**
 * Per-report coordinator for B5 row persistence.
 */
export class B5RowCoordinator {
  readonly reportId: string;

  private readonly rows = new Map<string, B5PersistedRow>();
  private readonly flags = new Map<string, B5PersistedFlags>();
  private readonly draftGenerations = new Map<string, number>();
  private readonly resolvedInstanceIds = new Map<string, string>();
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly pendingCounts = new Map<string, number>();
  private readonly creations = new Map<string, Promise<string>>();
  private readonly deletedKeys = new Set<string>();
  private readonly pendingDeletes = new Set<string>();

  constructor(reportId: string) {
    this.reportId = reportId;
  }

  /** Returns the accepted state, seeding it once from the given row snapshot. */
  ensureRow(key: string, row: B5RowLike): B5PersistedRow {
    let state = this.rows.get(key);
    if (!state) {
      state = seedB5PersistedRow(row);
      this.rows.set(key, state);
      const persisted = isB5InstanceUuid(row.id);
      this.flags.set(key, {
        isNa: persisted && row.isNa === true,
        isOmitted: persisted && row.isOmitted === true,
      });
    }
    const resolved = this.resolvedInstanceIds.get(key);
    if (resolved && state.instanceId !== resolved) {
      state = { ...state, instanceId: resolved };
      this.rows.set(key, state);
    }
    return state;
  }

  persistedRow(key: string): B5PersistedRow | undefined {
    return this.rows.get(key);
  }

  /** Applies the outcome of a SUCCESSFUL write to the accepted state. */
  accept(key: string, patch: Partial<B5PersistedRow>): void {
    const state = this.rows.get(key);
    if (state) this.rows.set(key, { ...state, ...patch });
  }

  persistedFlags(key: string): B5PersistedFlags {
    return this.flags.get(key) ?? { isNa: false, isOmitted: false };
  }

  /** Applies a SUCCESSFUL N/A / Omit outcome to the accepted flags. */
  acceptFlags(key: string, patch: Partial<B5PersistedFlags>): void {
    this.flags.set(key, { ...this.persistedFlags(key), ...patch });
  }

  /** Registers a new user edit of a field (in event order). */
  nextDraft(key: string, field: B5RowField): number {
    const draftKey = `${key}\u0000${field}`;
    const next = (this.draftGenerations.get(draftKey) ?? 0) + 1;
    this.draftGenerations.set(draftKey, next);
    return next;
  }

  /** True when no newer edit of the field was made after `generation`. */
  isLatestDraft(key: string, field: B5RowField, generation: number): boolean {
    return (this.draftGenerations.get(`${key}\u0000${field}`) ?? 0) === generation;
  }

  resolvedInstanceId(key: string): string | null {
    return this.resolvedInstanceIds.get(key) ?? this.rows.get(key)?.instanceId ?? null;
  }

  hasPending(key: string): boolean {
    return (this.pendingCounts.get(key) ?? 0) > 0;
  }

  /**
   * Runs `task` after every previously enqueued task of the same row has
   * settled (success or failure). Failures propagate to this caller only and
   * never block later tasks.
   */
  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    this.pendingCounts.set(key, (this.pendingCounts.get(key) ?? 0) + 1);
    const run = previous.then(() => task(), () => task());
    const settled = run.then(() => undefined, () => undefined).then(() => {
      const remaining = (this.pendingCounts.get(key) ?? 1) - 1;
      if (remaining <= 0) {
        this.pendingCounts.delete(key);
        if (this.tails.get(key) === settled) this.tails.delete(key);
      } else {
        this.pendingCounts.set(key, remaining);
      }
    });
    this.tails.set(key, settled);
    return run;
  }

  /**
   * Returns the row's persisted instance id, creating it at most once.
   * Concurrent callers share the in-flight creation; a failed creation is
   * not cached, so a later call retries.
   */
  ensureInstance(key: string, create: () => Promise<string>): Promise<string> {
    const known = this.resolvedInstanceId(key);
    if (known) return Promise.resolve(known);
    const inFlight = this.creations.get(key);
    if (inFlight) return inFlight;
    const creation = (async () => {
      const id = String(await create()).trim();
      if (!id) throw new Error('Failed to create B5 instance id');
      this.resolvedInstanceIds.set(key, id);
      const state = this.rows.get(key);
      if (state) this.rows.set(key, { ...state, instanceId: id });
      return id;
    })();
    this.creations.set(key, creation);
    const clear = () => {
      if (this.creations.get(key) === creation) this.creations.delete(key);
    };
    creation.then(clear, clear);
    return creation;
  }

  /** The row is gone (deleted, or a draft removed client-side). */
  markDeleted(key: string): void {
    this.deletedKeys.add(key);
  }

  clearDeleted(key: string): void {
    this.deletedKeys.delete(key);
  }

  isDeleted(key: string): boolean {
    return this.deletedKeys.has(key);
  }

  isDeletePending(key: string): boolean {
    return this.pendingDeletes.has(key);
  }

  markDeletePending(key: string): void {
    this.pendingDeletes.add(key);
  }

  clearDeletePending(key: string): void {
    this.pendingDeletes.delete(key);
  }

  /**
   * After a fresh hydration: forget the accepted state of rows without
   * pending work so they reseed from the hydrated UI rows. Resolved instance
   * ids, pending chains and deletion markers are kept.
   */
  forgetIdleRows(): void {
    for (const key of [...this.rows.keys()]) {
      if (!this.hasPending(key)) {
        this.rows.delete(key);
        this.flags.delete(key);
      }
    }
  }
}

/** Persistence I/O injected by the caller (approved B5 RPCs and writes). */
export type B5RowIo = {
  /** create_b5_site_instance; resolves the new instance id, throws on error. */
  createInstance: (linkedSiteInstanceId: string | null) => Promise<string>;
  /** upsert_b5_repeatable_row with the given params; throws on error. */
  upsert: (instanceId: string, params: B5UpsertParams) => Promise<void>;
  /** set_b5_site_link (NULL unlinks); throws on error. */
  setSiteLink: (instanceId: string, linkedSiteInstanceId: string | null) => Promise<void>;
  /** delete_b5_site_instance; throws on error. */
  deleteInstance: (instanceId: string) => Promise<void>;
  /** Existing Omit metadata persistence; throws on error. */
  persistOmitted?: (instanceId: string, next: boolean, linkedSiteInstanceId: string | null) => Promise<void>;
  /** Existing N/A metadata persistence; throws on error. */
  persistNa?: (instanceId: string, next: boolean, linkedSiteInstanceId: string | null) => Promise<void>;
  /**
   * Scoped read-back of one instance's B5 answer metadata (read-only), used
   * to reconcile after a potentially partial Omit / N/A failure.
   */
  readBackFlags?: (instanceId: string) => Promise<B5PersistedFlags>;
};

/** UI notifications (the caller ignores them once its report changed). */
export type B5RowCallbacks = {
  onSaving?: (key: string, field: B5RowField) => void;
  onInstanceResolved?: (key: string, instanceId: string) => void;
  /** The field's write succeeded: clear only that field's error. */
  onSaved?: (key: string, field: B5RowField) => void | Promise<void>;
  /** The field's write failed: show the error for that field only. */
  onError?: (key: string, error: unknown, field: B5RowField) => void;
  /**
   * The field needed no write (its draft equals the accepted value): clear
   * that field's error only, without a refresh.
   */
  onFieldResolved?: (key: string, field: B5RowField) => void;
  /**
   * After a failed Site / Relation / Omit / N/A write with no newer edit of
   * that field: restore the UI to the last accepted value. Never called for
   * Area (the unsaved draft stays visible with its error).
   */
  onRevert?: (key: string, field: B5RowField, acceptedValue: string | boolean | null) => void;
  /**
   * After a potentially partial Omit / N/A failure the database was read back
   * and the accepted flags reconciled: refresh authoritative CTA / summary.
   */
  onReconciled?: (key: string, field: B5RowField) => void | Promise<void>;
  /** The read-back failed too: the persisted state is unknown. */
  onUncertain?: (key: string, field: B5RowField, error: unknown) => void;
  onRemoved?: (key: string) => void;
  /**
   * A post-persistence UI / refresh callback (e.g. CTA or omitted-summary
   * refresh) threw. The database result stands; this is reported separately
   * and never turns a successful write or deletion into a failure.
   */
  onSyncError?: (key: string, field: B5RowField, error: unknown) => void;
};

/**
 * Runs a UI / refresh callback without letting it affect persistence: a
 * throwing callback is reported through onSyncError (itself guarded).
 */
const notify = async (
  callbacks: B5RowCallbacks,
  key: string,
  field: B5RowField,
  run: () => unknown,
): Promise<void> => {
  try {
    await run();
  } catch (error) {
    try {
      callbacks.onSyncError?.(key, field, error);
    } catch {
      // Feedback must never break persistence ordering.
    }
  }
};

/** Last accepted value of a revertible field. */
const acceptedValueOf = (
  coordinator: B5RowCoordinator,
  key: string,
  field: B5RowField,
): string | boolean | null | undefined => {
  const row = coordinator.persistedRow(key);
  const flags = coordinator.persistedFlags(key);
  switch (field) {
    case 'site': return row?.linkedSiteInstanceId ?? null;
    case 'relation': return row?.relationChoice ?? null;
    case 'omit': return flags.isOmitted;
    case 'na': return flags.isNa;
    default: return undefined;
  }
};

/**
 * Queues an action for the row and persists it in order. Resolves true when
 * nothing needed persisting or the write succeeded; false when the row was
 * deleted or the write failed (reported through onError).
 */
export const runB5RowActionCore = (
  coordinator: B5RowCoordinator,
  row: B5RowLike,
  action: B5RowAction,
  options: { omitAllowed: boolean },
  io: B5RowIo,
  callbacks: B5RowCallbacks = {},
): Promise<boolean> => {
  const key = b5RowKey(row);
  // Area actions carry the row's hydrated text (trusted persisted value).
  if (action.kind === 'area' && action.hydratedAreaText === undefined && row.hydratedAreaText !== undefined) {
    action = { ...action, hydratedAreaText: row.hydratedAreaText };
  }
  // Rejected only once a delete has completed; while a delete is pending the
  // edit is queued behind it and runs if that delete fails.
  if (coordinator.isDeleted(key) && !coordinator.isDeletePending(key)) return Promise.resolve(false);
  coordinator.ensureRow(key, row);
  const field = b5FieldOfAction(action);
  const generation = coordinator.nextDraft(key, field);

  // Every queued write, including each Area edit, is persisted in order;
  // nothing is coalesced, so no write reports success without its own RPC.
  return coordinator.enqueue(key, async () => {
    // Deleted by a delete that ran before this write: the row is gone.
    if (coordinator.isDeleted(key)) return false;
    const persisted = coordinator.persistedRow(key);
    if (!persisted) return false;
    const plan = planB5RowSave(action, persisted, options);
    if (plan.kind === 'invalid') {
      // Validation failure: no instance, no write; the draft stays visible.
      await notify(callbacks, key, field, () => callbacks.onError?.(key, new Error(plan.message), field));
      return false;
    }
    if (plan.kind === 'skip') {
      // Nothing to persist and the field is consistent: an unchanged value,
      // or an empty Area on a never-persisted draft. Resolve that field's
      // error only (no instance, no RPC, no saved state, no refresh).
      if (plan.reason === 'unchanged' || (field === 'area' && plan.reason === 'untouched_draft')) {
        await notify(callbacks, key, field, () => callbacks.onFieldResolved?.(key, field));
      }
      return true;
    }

    await notify(callbacks, key, field, () => callbacks.onSaving?.(key, field));
    // Instance of a write that may have partly reached the database.
    let writtenInstanceId: string | null = null;
    // Database writes only: a failure here is a real persistence failure.
    try {
      const creationSite = plan.kind === 'site' ? plan.linkedSiteInstanceId : persisted.linkedSiteInstanceId;
      const instanceId = await coordinator.ensureInstance(key, () => io.createInstance(creationSite));
      writtenInstanceId = instanceId;
      await notify(callbacks, key, field, () => callbacks.onInstanceResolved?.(key, instanceId));
      if (plan.kind === 'site') {
        await io.setSiteLink(instanceId, plan.linkedSiteInstanceId);
      } else {
        await io.upsert(instanceId, plan.params);
      }
      coordinator.accept(key, plan.accepted);
      const acceptedSite = coordinator.persistedRow(key)?.linkedSiteInstanceId ?? null;
      if (action.kind === 'omit' && io.persistOmitted) {
        await io.persistOmitted(instanceId, action.isOmitted, acceptedSite);
        coordinator.acceptFlags(key, { isOmitted: action.isOmitted, ...(action.isOmitted ? { isNa: false } : {}) });
      }
      if (action.kind === 'na' && io.persistNa) {
        await io.persistNa(instanceId, action.isNa, acceptedSite);
        coordinator.acceptFlags(key, { isNa: action.isNa, ...(action.isNa ? { isOmitted: false } : {}) });
      }
    } catch (error) {
      await notify(callbacks, key, field, () => callbacks.onError?.(key, error, field));
      // Omit / N/A span several writes (upsert + metadata writes): after a
      // failure the database may hold a partial result. Read it back and
      // reconcile BEFORE any later queued write of this row runs.
      if ((field === 'omit' || field === 'na') && writtenInstanceId && io.readBackFlags) {
        try {
          coordinator.acceptFlags(key, await io.readBackFlags(writtenInstanceId));
        } catch (readError) {
          // State unknown: never claim it was restored; no rollback.
          await notify(callbacks, key, field, () => callbacks.onUncertain?.(key, field, readError));
          return false;
        }
        // A failed CTA / summary refresh is reported, not treated as a write failure.
        await notify(callbacks, key, field, () => callbacks.onReconciled?.(key, field));
      }
      // Restore the last accepted value unless the user has edited this
      // field again since (a failed write never overwrites a newer draft).
      const accepted = acceptedValueOf(coordinator, key, field);
      if (accepted !== undefined && coordinator.isLatestDraft(key, field, generation)) {
        await notify(callbacks, key, field, () => callbacks.onRevert?.(key, field, accepted));
      }
      return false;
    }
    // The database accepted the write (accepted state already updated). UI
    // synchronization and refresh failures cannot roll that back.
    await notify(callbacks, key, field, () => callbacks.onSaved?.(key, field));
    return true;
  });
};

/**
 * Deletes a logical row. An unpersisted draft with nothing in flight is
 * removed client-side. Otherwise the delete is queued: edits accepted before
 * it are persisted first (no edit is silently dropped), the final instance
 * is deleted, and edits queued after it run only if the delete failed. A
 * failed delete keeps the row and is reported through onError.
 */
export const runB5RowDeleteCore = (
  coordinator: B5RowCoordinator,
  row: B5RowLike,
  io: Pick<B5RowIo, 'deleteInstance'>,
  callbacks: B5RowCallbacks = {},
): Promise<boolean> => {
  const key = b5RowKey(row);
  if (coordinator.isDeleted(key) || coordinator.isDeletePending(key)) return Promise.resolve(false);
  if (!coordinator.hasPending(key) && !coordinator.resolvedInstanceId(key) && !isB5InstanceUuid(row.id)) {
    coordinator.markDeleted(key);
    return notify(callbacks, key, 'delete', () => callbacks.onRemoved?.(key)).then(() => true);
  }
  coordinator.markDeletePending(key);
  return coordinator.enqueue(key, async () => {
    // From here on, edits queued after this delete wait for its outcome.
    coordinator.markDeleted(key);
    const instanceId = coordinator.resolvedInstanceId(key) ?? (isB5InstanceUuid(row.id) ? row.id : null);
    if (instanceId) {
      // Database deletion only: the marker is cleared ONLY if it fails.
      try {
        await io.deleteInstance(instanceId);
      } catch (error) {
        coordinator.clearDeleted(key);
        coordinator.clearDeletePending(key);
        await notify(callbacks, key, 'delete', () => callbacks.onError?.(key, error, 'delete'));
        return false;
      }
    }
    // Deleted (or never persisted): the marker stays, so queued edits are
    // dropped even if a UI / refresh callback below throws.
    coordinator.clearDeletePending(key);
    await notify(callbacks, key, 'delete', () => callbacks.onRemoved?.(key));
    if (instanceId) await notify(callbacks, key, 'delete', () => callbacks.onSaved?.(key, 'delete'));
    return true;
  });
};
