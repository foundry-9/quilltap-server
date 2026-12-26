/**
 * What a character field block shows and what it calls, and the bindings that
 * tie one to the page's autosave engine.
 *
 * The blocks in `fields/` are presentational: the character page binds them
 * to its engine with the functions here; the New Character form (L12) and the
 * disguise editor (L16) bind them to state of their own.
 *
 * - **Text** (`textBinding`): the draft over the stored value; a draft on
 *   every keystroke, sent on blur or Enter.
 * - **Value** (`valueBinding`): the same for a structured value (pronouns, a
 *   birthday) whose controls commit themselves.
 * - **Markdown** (`markdownBinding`): drafts on change, sent after the idle
 *   delay or on blur. It ignores the editor's changes until the person has
 *   been in it, and takes a value written elsewhere only while the editor is
 *   neither focused nor drafted, so a refetch never clobbers what is being
 *   typed. `epoch` makes it take the value whatever holds it, after a
 *   generator rewrote the row.
 */

import { computed, linkedSignal, signal, untracked, type Signal } from '@angular/core';

import type { AutosaveFieldState, CharacterAutosave } from './character-autosave';

export interface TextFieldBinding {
  readonly value: Signal<string>;
  change(value: string): void;
  /** The person is done with the field (blur, Enter). */
  commit?(): void;
  /** The last save of this field failed; the text is still theirs. */
  readonly failed?: Signal<boolean>;
  /** A reason the value cannot be saved as it stands (an empty name). */
  readonly error?: Signal<string | null>;
}

export interface MarkdownFieldBinding extends TextFieldBinding {
  /** Keep the editor's own text whatever `value` says. */
  readonly hold?: Signal<boolean>;
  /** Goes up when the editor must take `value` afresh. */
  readonly epoch?: Signal<number>;
  /** Focus entered the field. */
  focus?(): void;
}

export interface ValueBinding<T> {
  readonly value: Signal<T>;
  change(value: T): void;
  commit?(): void;
  readonly failed?: Signal<boolean>;
  /** A reason the value cannot be saved as it stands (half-filled pronouns). */
  readonly error?: Signal<string | null>;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return !!a && !!b && typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b);
}

interface Shown<T> {
  value: T;
  /** While a draft's last word stands: what was stored when it was drafted. */
  heldOver?: { stored: T };
}

/**
 * The value a field shows: its draft while there is one; after the draft
 * goes, the last draft until the stored value moves from what it was (the
 * save has reached the cache, or someone else wrote it); otherwise the stored
 * value. The engine drops a draft the moment its save resolves, and the
 * cached row reaches the page a tick later: without this the field would
 * flash its old value.
 *
 * `discarded` counts the drafts given up because the person typed their way
 * back to the stored value; one of those is not held.
 */
export function heldValue<T>(state: () => AutosaveFieldState, stored: () => T, discarded: () => number = () => 0): Signal<T> {
  const shown = linkedSignal<{ state: AutosaveFieldState; stored: T; discarded: number }, Shown<T>>({
    source: () => ({ state: state(), stored: stored(), discarded: discarded() }),
    computation: (now, previous) => {
      if (now.state.hasDraft) return { value: now.state.draft as T, heldOver: { stored: now.stored } };
      const last = previous?.value;
      if (last?.heldOver && previous?.source.discarded === now.discarded && sameValue(last.heldOver.stored, now.stored)) return last;
      return { value: now.stored };
    },
  });
  return computed(() => shown().value);
}

/**
 * True while a save of the field has landed and `stored` still holds what it
 * held before: the cached row reaches the page a tick after the save resolves.
 * It ends when the stored value moves.
 *
 * It compares with what it saw when it was last read, so it must be read as
 * the row is drawn and on every change, not only when the answer matters.
 */
function overtakenBySave(autosave: CharacterAutosave, key: string, state: () => AutosaveFieldState, stored: () => unknown): Signal<boolean> {
  type Landed = ReturnType<CharacterAutosave['engine']['lastLanded']>;
  return linkedSignal<{ landed: Landed; stored: unknown }, boolean>({
    source: () => {
      state(); // The engine is no signal; the field's state says when to read it again.
      return { landed: autosave.engine.lastLanded(key), stored: stored() };
    },
    computation: (now, previous) => {
      if (!previous || !sameValue(previous.source.stored, now.stored)) return false;
      if (now.landed === previous.source.landed) return previous.value;
      return !sameValue(now.landed?.value, now.stored);
    },
  }).asReadonly();
}

/**
 * One field's draft over the page's engine.
 *
 * A value typed back to what is stored needs no save, so its draft is given
 * up, unless a save has overtaken `stored`: one is in flight for this field, or
 * one has landed and its row has not reached the page yet. Then the old value
 * is an edit like any other, and is sent. A draft proves nothing either way: it
 * may have been typed while the save was out.
 */
function draftBinding<T>(autosave: CharacterAutosave, key: string, stored: () => T, idle: boolean) {
  const state = computed(() => autosave.field(key));
  const discarded = signal(0);
  const shown = heldValue(state, stored, discarded);
  const overtaken = overtakenBySave(autosave, key, state, stored);
  return {
    state,
    value: computed(() => {
      overtaken(); // Keeps it abreast of every row the page draws.
      return shown();
    }),
    change: (value: T) => {
      const storedIsCurrent = !untracked(overtaken) && !autosave.engine.isSending(key);
      if (storedIsCurrent && sameValue(value, untracked(stored))) {
        discarded.update((n) => n + 1);
        autosave.engine.discard(key);
      } else {
        autosave.engine.setDraft(key, value, idle ? { idle } : {});
      }
    },
    commit: () => autosave.engine.commit(),
    failed: computed(() => state().failed),
    error: computed(() => state().invalid),
  };
}

export function textBinding(autosave: CharacterAutosave, key: string, stored: () => string | null | undefined): TextFieldBinding {
  const { value, change, commit, failed, error } = draftBinding(autosave, key, () => stored() ?? '', false);
  return { value, change, commit, failed, error };
}

export function valueBinding<T>(autosave: CharacterAutosave, key: string, stored: () => T): ValueBinding<T> {
  const { value, change, commit, failed, error } = draftBinding(autosave, key, stored, false);
  return { value, change, commit, failed, error };
}

export function markdownBinding(
  autosave: CharacterAutosave,
  key: string,
  stored: () => string | null | undefined,
  epoch: Signal<number>,
): MarkdownFieldBinding {
  const { state, value, change, commit, failed, error } = draftBinding(autosave, key, () => stored() ?? '', true);
  let visited = false;
  const focused = signal(false);
  return {
    value,
    change: (next) => {
      if (visited) change(next);
    },
    focus: () => {
      visited = true;
      focused.set(true);
    },
    commit: () => {
      focused.set(false);
      commit();
    },
    failed,
    error,
    hold: computed(() => focused() || state().hasDraft),
    epoch,
  };
}
