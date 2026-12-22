import { computed, Directive, effect, ElementRef, inject, input, signal, type Signal } from '@angular/core';

/** What `committedRange` returns: bind it to the slider with `[qtCommittedRange]`. */
export interface CommittedRange {
  /** What the slider and its label should show. */
  readonly value: Signal<number>;
  /** A step of the slider (a drag step or an arrow key): the value shown, not yet saved. */
  change: (event: Event) => void;
  /** The operator let go: save the pending value, if there is one. */
  flush: () => void;
}

/**
 * A range input that shows its value live and saves it once the operator lets
 * go, by mouse, touch, pen *or keyboard* (#259): the port of
 * `useCommittedRange` (`hooks/useCommittedRange.ts`).
 *
 * Every step (a drag step or an arrow key) becomes the displayed value; the
 * value is committed on pointer release, key release or blur, so a keyboard
 * user's arrow presses are saved the same way a drag is. While a commit is in
 * flight the committed value stays on screen; when it settles the input
 * follows the persisted value again (so a failed save snaps back).
 *
 * Put `[qtCommittedRange]` on the `<input type="range">`: it binds the value
 * and every event, as spreading `inputProps` did in React.
 *
 * @example
 * protected readonly volume = committedRange({
 *   persisted: () => this.settings().volume,
 *   commit: (value) => this.saveVolume(value),
 * });
 * // template:
 * // <input type="range" min="0" max="100" aria-label="Volume" [qtCommittedRange]="volume" />
 * // <span>{{ volume.value() }}</span>
 */
export function committedRange(options: {
  /** The saved value; shown whenever no change is pending. */
  persisted: () => number;
  /** Save a changed value. Called only when it differs from `persisted`. */
  commit: (value: number) => void | Promise<unknown>;
  /** Optional clamp / snap applied to each raw input value. */
  normalize?: (value: number) => number;
}): CommittedRange {
  const { persisted, commit, normalize } = options;
  const draft = signal<number | null>(null);
  // The pending value, read at once by the commit handlers (several of them
  // can fire for one release: pointerup, mouseup, then blur).
  let pending: number | null = null;

  const change = (event: Event) => {
    const raw = Number((event.target as HTMLInputElement).value);
    if (Number.isNaN(raw)) return;
    const next = normalize ? normalize(raw) : raw;
    pending = next;
    draft.set(next);
  };

  const flush = () => {
    const next = pending;
    if (next === null) return;
    pending = null;
    if (next === persisted()) {
      draft.set(null);
      return;
    }
    let result: void | Promise<unknown>;
    try {
      result = commit(next);
    } catch {
      draft.set(null);
      return;
    }
    if (result && typeof (result as Promise<unknown>).finally === 'function') {
      // Keep showing the committed value until the save settles, then follow
      // the persisted value, unless a newer change has started meanwhile.
      void (result as Promise<unknown>)
        .catch(() => undefined)
        .finally(() => {
          if (pending === null) draft.set(null);
        });
    } else {
      draft.set(null);
    }
  };

  // Never "equal": a step that is dropped (a failed save, a drag back to where
  // it started) returns to the number shown before it, and the slider, which
  // the operator has moved meanwhile, must still be told to go back.
  const value = computed(() => draft() ?? persisted(), { equal: () => false });

  return { value, change, flush };
}

/**
 * Wires a `committedRange` to its `<input type="range">`: the value it shows,
 * each step, and every way of letting go.
 *
 * The value is written to the input itself rather than bound: the operator
 * moves the slider without Angular's knowing, so a binding that returns to the
 * number it last wrote would leave the slider where it was dragged.
 */
@Directive({
  selector: 'input[qtCommittedRange]',
  host: {
    '(input)': 'range().change($event)',
    '(pointerup)': 'range().flush()',
    '(mouseup)': 'range().flush()',
    '(touchend)': 'range().flush()',
    '(keyup)': 'range().flush()',
    '(blur)': 'range().flush()',
  },
})
export class CommittedRangeInput {
  readonly range = input.required<CommittedRange>({ alias: 'qtCommittedRange' });

  constructor() {
    const element = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
    effect(() => {
      element.value = String(this.range().value());
    });
  }
}
