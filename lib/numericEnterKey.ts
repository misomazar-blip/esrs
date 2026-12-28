/**
 * Shared Enter-key confirmation for migrated numeric inputs
 * (Numeric Input & Persistence, P4B).
 *
 * Pure TypeScript, no React and no I/O. FormattedNumberInput uses it only when
 * a caller opts in with `enterConfirm`; without it the caller's own onKeyDown
 * (or none) is passed through unchanged.
 *
 * Enter is only another way to confirm an edit -- never a second persistence
 * path:
 * - The field's `enterConfirm(rawText)` resolves the CURRENT raw input text
 *   with that field's own commit resolver (trusted hydrated values, exact
 *   transport, empty / zero, negative policy all unchanged).
 * - 'commit' (valid, empty or unchanged): the input is blurred for real; the
 *   existing onBlur handler stays the only commit admission, and the blurred
 *   display formatting applies as on any blur.
 * - 'invalid': `enterConfirm` has already shown the field's existing
 *   validation feedback (its own commit handler, which writes nothing for
 *   invalid input); focus stays in the input, nothing is blurred or faked.
 *
 * Safeguards: a handled Enter never submits a form (preventDefault); key
 * repeat is ignored; IME composition, modified Enter, disabled and read-only
 * inputs, and keys other than Enter are left completely alone; a caller's
 * onKeyDown runs first and its preventDefault wins.
 */

/** 'commit' leaves the field via blur; 'invalid' keeps focus (feedback already shown). */
export type NumericEnterDecision = 'commit' | 'invalid';
export type NumericEnterConfirm = (rawText: string) => NumericEnterDecision;

/** The subset of a React keyboard event this module reads. */
export type NumericKeyEventLike = {
  key: string;
  repeat: boolean;
  keyCode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  nativeEvent: { isComposing?: boolean };
  currentTarget: { value: string; disabled: boolean; readOnly: boolean; blur: () => void };
  preventDefault: () => void;
  isDefaultPrevented: () => boolean;
};

export type NumericEnterKeyResult =
  /** Not a handled Enter: default behaviour untouched. */
  | 'ignored'
  /** Auto-repeat of a held Enter: swallowed, nothing committed again. */
  | 'repeat'
  /** Valid / empty / unchanged: the input was blurred (onBlur commits). */
  | 'commit'
  /** Invalid: feedback shown by the field, focus kept. */
  | 'invalid';

/** IME composition (keyCode 229 covers browsers that do not set isComposing). */
const isComposing = (event: NumericKeyEventLike) => event.nativeEvent?.isComposing === true || event.keyCode === 229;

export const handleNumericEnterKey = (
  event: NumericKeyEventLike,
  confirm: NumericEnterConfirm,
): NumericEnterKeyResult => {
  if (event.key !== 'Enter' || event.isDefaultPrevented()) return 'ignored';
  if (isComposing(event)) return 'ignored';
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return 'ignored';
  const input = event.currentTarget;
  if (input.disabled || input.readOnly) return 'ignored';
  // A handled Enter never submits an enclosing form.
  event.preventDefault();
  if (event.repeat) return 'repeat';
  if (confirm(input.value) === 'commit') {
    // A real blur: onBlur (the field's only commit path) runs exactly once.
    input.blur();
    return 'commit';
  }
  return 'invalid';
};

/**
 * The onKeyDown FormattedNumberInput installs. Without `enterConfirm` it is
 * exactly the caller's handler (unchanged default). With it, the caller's
 * handler runs first; a caller that prevented the default keeps that decision.
 */
export const createNumericKeyDownHandler = <E extends NumericKeyEventLike>(
  onKeyDown: ((event: E) => void) | undefined,
  enterConfirm: NumericEnterConfirm | undefined,
): ((event: E) => void) | undefined => {
  if (!enterConfirm) return onKeyDown;
  return (event: E) => {
    onKeyDown?.(event);
    handleNumericEnterKey(event, enterConfirm);
  };
};

/**
 * Maps a field's existing commit resolution to an Enter decision. For an
 * invalid resolution, `showInvalid` runs the field's existing validation
 * feedback path (no persistence) before focus is kept.
 */
export const numericEnterDecision = (
  resolution: { kind: string },
  showInvalid: () => void,
): NumericEnterDecision => {
  if (resolution.kind !== 'invalid') return 'commit';
  showInvalid();
  return 'invalid';
};
