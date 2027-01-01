/**
 * Shared numeric answer commits for the flat saveAnswer() flow
 * (Numeric Input & Persistence, P3A.1).
 *
 * Pure TypeScript, no React and no I/O:
 * - resolveNumericAnswerCommit(): user text -> empty / exact canonical
 *   decimal / invalid with a message. Reuses parseNumericInput() and
 *   toExactJsonNumber() unchanged; keeps the existing flat-answer policy
 *   (negatives allowed, no integer restriction).
 * - isRefusedNonFiniteNumericValue(): the data-loss guard used by EVERY
 *   saveAnswer() caller: a non-empty numeric value whose Number() is NaN or
 *   +/-Infinity must never be sent (JSON would turn it into null).
 * - NumericCommitCoordinator: ONE ordered chain per report/question shared
 *   by migrated numeric commits and the N/A / Omit actions of the same
 *   question, plus draft-generation tracking. B3 recompute sources are
 *   admitted directly (synchronously) so the existing report-keyed B3
 *   mutation queue keeps sole ownership of their ordering.
 * - reportScopedUpdate(): runs a UI update only while the operation's report
 *   is still the active one.
 */
import { parseNumericInput } from './parseNumericInput';
import { toExactJsonNumber } from './exactNumericTransport';

export const NUMERIC_INPUT_INVALID_MESSAGE = 'Enter a valid number, for example 1 234,56.';
export const NUMERIC_INPUT_PRECISION_MESSAGE = 'This number has more digits than can be saved exactly.';
/** Opt-in non-negative policy (allowNegative: false): a negative value. */
export const NUMERIC_INPUT_NEGATIVE_MESSAGE = 'Enter 0 or a positive number.';
/** Legacy (non-migrated) callers: the guard's field error. */
export const NUMERIC_NON_FINITE_MESSAGE = 'Enter a valid number.';
/** Persisted, but a dependent refresh failed afterwards. */
export const NUMERIC_SYNC_FAILED_MESSAGE =
  'Saved. Related values or progress could not be refreshed; reload the page to update them.';

export type NumericAnswerCommit =
  | { kind: 'empty' }
  | { kind: 'value'; canonical: string; value: number }
  | { kind: 'invalid'; message: string };

/**
 * Opt-in commit policy. Omitted (every existing caller): the existing
 * flat-answer policy -- negatives allowed, no integer restriction.
 */
export type NumericCommitPolicy = {
  /** Defaults to true. false: a negative value is invalid (NUMERIC_INPUT_NEGATIVE_MESSAGE). */
  allowNegative?: boolean;
};

/**
 * Resolves user text for commit. `acceptedText` is the field's ACCEPTED
 * (persisted) value as text, never a draft: when the untouched text equals
 * it and it is a genuine JavaScript number serialization (for example
 * "1e-7"), it is trusted without re-parsing as user input -- also under a
 * stricter opt-in policy, so a historical value is never rewritten or
 * cleared merely because it predates that policy.
 */
export const resolveNumericAnswerCommit = (
  rawText: unknown,
  acceptedText?: string | null,
  policy?: NumericCommitPolicy,
): NumericAnswerCommit => {
  const raw = String(rawText ?? '');
  const allowNegative = policy?.allowNegative !== false;
  const parsed = parseNumericInput(raw, { allowNegative });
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
    if (Number.isFinite(value) && String(value) === accepted) {
      return { kind: 'value', canonical: accepted, value };
    }
  }
  if (!allowNegative && parsed.reason === 'negative_not_allowed') {
    return { kind: 'invalid', message: NUMERIC_INPUT_NEGATIVE_MESSAGE };
  }
  return { kind: 'invalid', message: NUMERIC_INPUT_INVALID_MESSAGE };
};

export const isNumericAnswerType = (answerType: unknown): boolean => {
  const t = String(answerType ?? '').toLowerCase();
  return t === 'number' || t === 'integer' || t === 'numeric';
};

/**
 * True when saveAnswer() must refuse the write: a numeric answer type, a
 * non-empty value (same emptiness rule as saveAnswer) and Number(value) not
 * finite. Everything else keeps its existing legacy behaviour.
 */
export const isRefusedNonFiniteNumericValue = (answerType: unknown, value: unknown): boolean => {
  if (!isNumericAnswerType(answerType)) return false;
  if (value === undefined || value === null) return false;
  if (typeof value === 'string' && value.trim() === '') return false;
  return !Number.isFinite(Number(value));
};

/**
 * Outcome of one saveAnswer() run for a migrated numeric commit. The
 * database write and the later synchronization are reported separately.
 */
export type NumericSaveOutcome =
  | { status: 'saved' }
  /** The database write succeeded; a dependent refresh failed afterwards. */
  | { status: 'saved_sync_failed' }
  /** The database write failed or was refused; nothing was persisted. */
  | { status: 'not_saved' }
  /** Not executed: the commit's report is no longer the active report. */
  | { status: 'skipped' };

export type NumericCommitResult = NumericSaveOutcome & {
  /** No newer draft edit happened for this report/question since the commit. */
  latest: boolean;
  /** The commit's report was still the active report when it settled. */
  reportActive: boolean;
};

export type NumericCommitRequest = {
  reportId: string;
  questionId: string;
  rawText: string;
  /** Accepted (persisted) value as text, for the trusted-hydrated rule. */
  acceptedText?: string | null;
  /**
   * B3 recompute source: the write starts synchronously, unchained, so the
   * existing B3 mutation queue admits it in user order.
   */
  directAdmission: boolean;
  /**
   * Optional shared ordering key (P4A.1): the operation is queued on the
   * chain of report/`chainQuestionId` instead of report/`questionId`, so
   * several fields that write a common aggregate (B3 Energy breakdown inputs
   * and TotalEnergyConsumption, with its N/A / Omit actions) run strictly in
   * request order. Draft generations ("latest") stay per `questionId`.
   * Ignored with directAdmission.
   */
  chainQuestionId?: string;
  /** Optional commit policy (Phase 2A B8); omitted: the existing default. */
  policy?: NumericCommitPolicy;
  isReportActive: (reportId: string) => boolean;
  /** Runs the existing save with the canonical value ('' clears). */
  write: (canonical: string) => Promise<NumericSaveOutcome>;
};

export type NumericCommitStart = {
  resolution: NumericAnswerCommit;
  /** Null for invalid input: nothing is persisted, recomputed or refreshed. */
  done: Promise<NumericCommitResult> | null;
};

export type NumericCommitSettlement = {
  clearDraft: boolean;
  feedback: 'none' | 'sync' | 'keep';
};

/**
 * What the caller does once a commit settles. Nothing at all when the
 * commit's report is no longer active (report B is never touched by report
 * A's commit). A draft is cleared only after a successful write and only
 * when no newer edit happened; a failed write keeps the draft (the accepted
 * value is unchanged). A synchronization failure after a successful write
 * is still a successful write.
 */
export const planNumericCommitSettlement = (result: NumericCommitResult): NumericCommitSettlement => {
  if (!result.reportActive || result.status === 'skipped' || !result.latest) return { clearDraft: false, feedback: 'keep' };
  if (result.status === 'saved') return { clearDraft: true, feedback: 'none' };
  if (result.status === 'saved_sync_failed') return { clearDraft: true, feedback: 'sync' };
  return { clearDraft: false, feedback: 'keep' };
};

/**
 * Report-scoped UI updates for an operation admitted for `reportId`: the
 * returned function runs an update only while that report is still active.
 * Without a report id (legacy callers) every update runs, as before.
 */
export const reportScopedUpdate = (
  reportId: string | undefined,
  getActiveReportId: () => string | null,
) => (update: () => void): void => {
  if (reportId === undefined || getActiveReportId() === reportId) update();
};

const commitKey = (reportId: string, questionId: string) => `${reportId}::${questionId}`;

export type NumericCommitCoordinatorOptions = {
  /**
   * Awaited before an operation that had to wait for an earlier one of the
   * same report/question, so it observes the accepted state that operation
   * produced (the component passes a forced-render barrier).
   */
  beforeQueuedOperation?: () => Promise<void>;
};

/** Rejection of an operation that had not started when the chain was closed. */
export class NumericCommitChainClosedError extends Error {
  constructor() {
    super('Numeric commit chain closed');
    this.name = 'NumericCommitChainClosedError';
  }
}

export class NumericCommitCoordinator {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly generations = new Map<string, number>();
  private readonly migratedFields = new Set<string>();
  private readonly beforeQueuedOperation?: () => Promise<void>;
  private closed = false;
  /**
   * Lifecycle generation: incremented by every close(). Each queued
   * operation is stamped with the generation it was admitted in and can
   * only ever start in that same generation.
   */
  private lifecycle = 0;
  /** Cancel handles of admitted operations that have not started yet. */
  private readonly notStarted = new Set<() => void>();

  constructor(options: NumericCommitCoordinatorOptions = {}) {
    this.beforeQueuedOperation = options.beforeQueuedOperation;
  }

  /**
   * Records that this report/question is rendered through a P3A.1 migrated
   * numeric path. Only such fields share the ordered chain with N/A / Omit;
   * every other field keeps its existing (legacy) toggle behaviour.
   */
  registerMigratedField(reportId: string, questionId: string): void {
    this.migratedFields.add(commitKey(reportId, questionId));
  }

  isMigratedField(reportId: string, questionId: string): boolean {
    return this.migratedFields.has(commitKey(reportId, questionId));
  }

  /**
   * Closes the chain (the owning view unmounts). Every admitted operation
   * that has not started -- queued behind a running one or waiting for the
   * render barrier -- is cancelled and settled IMMEDIATELY (rejected with
   * NumericCommitChainClosedError), even while an earlier operation of the
   * same field is still running. Cancelled operations can never execute
   * later. Running operations finish normally.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.lifecycle += 1;
    const cancels = [...this.notStarted];
    this.notStarted.clear();
    for (const cancel of cancels) cancel();
  }

  /**
   * Re-opens after close() (React may re-run a mount effect). Permits new
   * admissions only: operations cancelled by an earlier close stay
   * cancelled. A new operation still waits for an earlier operation of the
   * same field that is still running, so it never overtakes a database
   * write in flight.
   */
  reopen(): void {
    this.closed = false;
  }

  static key(reportId: string, questionId: string): string {
    return commitKey(reportId, questionId);
  }

  /** Records a draft edit; completions of earlier commits are then stale. */
  noteEdit(reportId: string, questionId: string): void {
    const k = commitKey(reportId, questionId);
    this.generations.set(k, (this.generations.get(k) ?? 0) + 1);
  }

  /**
   * Admits an operation (a numeric write, an N/A or Omit action) to the
   * ordered chain of one report/question and reserves its position at the
   * moment of the call. It starts synchronously when the chain is idle,
   * otherwise after every earlier operation has settled (success or
   * failure). Operations must not admit further operations for the same
   * report/question themselves; they never wait on the chain, so admission
   * cannot deadlock.
   */
  enqueue<T>(reportId: string, questionId: string, operation: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new NumericCommitChainClosedError());
    const k = commitKey(reportId, questionId);
    const previous = this.tails.get(k);

    if (!previous) {
      // Idle chain: the operation starts (and is running) right away.
      const result = operation();
      this.setTail(k, result.then(() => undefined, () => undefined));
      return result;
    }

    // Queued: its own result promise (settled at once by close()) is kept
    // separate from its ordering tail (settled only after the predecessor),
    // so a cancelled operation releases its caller immediately while later
    // operations still wait for the running write ahead of it.
    const admittedLifecycle = this.lifecycle;
    let state: 'queued' | 'started' | 'cancelled' = 'queued';
    let resolveResult!: (value: T) => void;
    let rejectResult!: (error: unknown) => void;
    const result = new Promise<T>((resolve, reject) => {
      resolveResult = resolve;
      rejectResult = reject;
    });
    let releaseCancelled!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      releaseCancelled = resolve;
    });
    const cancel = () => {
      if (state !== 'queued') return;
      state = 'cancelled';
      this.notStarted.delete(cancel);
      rejectResult(new NumericCommitChainClosedError());
      releaseCancelled();
    };
    this.notStarted.add(cancel);
    const mayStart = () => state === 'queued' && admittedLifecycle === this.lifecycle && !this.closed;

    const tail = previous.then(async () => {
      if (!mayStart()) {
        cancel();
        return;
      }
      if (this.beforeQueuedOperation) {
        try {
          // A barrier that can never complete (the view unmounted) is
          // abandoned as soon as this operation is cancelled.
          await Promise.race([this.beforeQueuedOperation(), cancelled]);
        } catch {
          // The barrier only improves state freshness; never block the chain.
        }
      }
      if (!mayStart()) {
        cancel();
        return;
      }
      state = 'started';
      this.notStarted.delete(cancel);
      try {
        resolveResult(await operation());
      } catch (error) {
        rejectResult(error);
      }
    });
    this.setTail(k, tail);
    return result;
  }

  private setTail(k: string, tail: Promise<void>): void {
    this.tails.set(k, tail);
    void tail.then(() => {
      if (this.tails.get(k) === tail) this.tails.delete(k);
    });
  }

  /** True while an operation of this report/question is running or queued. */
  isBusy(reportId: string, questionId: string): boolean {
    return this.tails.has(commitKey(reportId, questionId));
  }

  commit(request: NumericCommitRequest): NumericCommitStart {
    const resolution = resolveNumericAnswerCommit(request.rawText, request.acceptedText, request.policy);
    if (resolution.kind === 'invalid') return { resolution, done: null };

    const k = commitKey(request.reportId, request.questionId);
    const generation = this.generations.get(k) ?? 0;
    const canonical = resolution.kind === 'value' ? resolution.canonical : '';
    const run = async (): Promise<NumericSaveOutcome> => {
      if (!request.isReportActive(request.reportId)) return { status: 'skipped' };
      try {
        return await request.write(canonical);
      } catch {
        return { status: 'not_saved' };
      }
    };

    const outcome = request.directAdmission
      ? run()
      : this.enqueue(request.reportId, request.chainQuestionId ?? request.questionId, run)
        .catch((error: unknown): NumericSaveOutcome => {
          // `run` never rejects; only a closed chain does -- nothing was sent.
          if (error instanceof NumericCommitChainClosedError) return { status: 'skipped' };
          throw error;
        });

    const done = outcome.then((result) => ({
      ...result,
      latest: (this.generations.get(k) ?? 0) === generation,
      reportActive: request.isReportActive(request.reportId),
    }));
    return { resolution, done };
  }
}
