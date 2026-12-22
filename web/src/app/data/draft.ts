/**
 * A form's draft of a server value that a refetch must not overwrite. The
 * port of `useDraft` (`lib/hooks/use-draft.ts`), built on `linkedSignal`.
 *
 * Server state lives in the query cache and is refreshed whenever a topic or
 * a sibling write says so. A form seeded from a query by an effect, or by a
 * plain signal set once, either throws away what is being typed on a refetch
 * (#170) or, in a zoneless app, writes back the blanks it started with. A
 * draft is linked to the server value instead and adopts a new one only when
 * doing so loses nothing (`draftAdoptsServerValue`, `lib/query/draft.ts`):
 *
 *   - while the draft is clean (equal to the value it was last adopted from), or
 *   - when the new server value already equals the draft (a save landing).
 *
 * A dirty draft that disagrees with the server stays as the user left it;
 * `reset()` discards it and takes the current server value.
 */

import { computed, linkedSignal, untracked, type Signal } from '@angular/core';

import { draftAdoptsServerValue, jsonEqual, type DraftState } from '@/lib/query/draft';

export { jsonEqual } from '@/lib/query/draft';

export interface Draft<T> {
  /** What the form shows. */
  readonly value: Signal<T>;
  /** The draft differs from the server value it was last adopted from. */
  readonly dirty: Signal<boolean>;
  /** Replace the draft. */
  set(next: T): void;
  /** Replace the draft with a function of the current one. */
  update(change: (previous: T) => T): void;
  /** Discard the draft and adopt the current server value. */
  reset(): void;
}

/**
 * A draft of `serverValue`, a function that reads signals (a query's `data()`
 * narrowed to what the form edits). Bind the form to `value()` and write with
 * `set` / `update`; pass `dirty()` to the dialog that holds the form.
 */
export function draftOf<T>(serverValue: () => T, isEqual: (a: T, b: T) => boolean = jsonEqual): Draft<T> {
  const state = linkedSignal<T, DraftState<T>>({
    source: serverValue,
    computation: (server, previous) => {
      if (!previous || draftAdoptsServerValue(previous.value, server, isEqual)) {
        // Adopt: nothing the user typed is lost.
        return { base: server, draft: server };
      }
      return previous.value;
    },
  });

  return {
    value: computed(() => state().draft),
    dirty: computed(() => !isEqual(state().draft, state().base)),
    set: (next) => state.update((previous) => ({ ...previous, draft: next })),
    update: (change) => state.update((previous) => ({ ...previous, draft: change(previous.draft) })),
    reset: () => {
      const server = untracked(serverValue);
      state.set({ base: server, draft: server });
    },
  };
}
