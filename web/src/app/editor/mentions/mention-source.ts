/**
 * Where the `@` typeahead gets its characters.
 *
 * React's `MentionTypeaheadPlugin` reads the character list itself
 * (`useCharactersList(undefined, { enabled: query !== null })`). An editor
 * plugin here is a plain function, not in an injection context, so the editor's owner makes a source
 * there and hands it over; `injectMentionCharacterSource` is the one over the
 * app's own character list (`data/characters-list.ts`), the same cache entry
 * every other reader of the bare list uses.
 */

import { signal } from '@angular/core';

import type { MentionCandidate } from '@/lib/mentions/mention-typeahead';

import { injectCharactersList } from '../../data/characters-list';

/**
 * What the plugin reads. The three readers are read reactively (a signal, or
 * a function that reads signals), so the menu follows the list as it arrives.
 */
export interface MentionCharacterSource {
  /** The list, once one has arrived; `undefined` before. */
  characters: () => readonly MentionCandidate[] | undefined;
  isPending: () => boolean;
  isError: () => boolean;
  /**
   * Whether a trigger is live. The list is fetched only then, so a writer who
   * never types `@` never asks for it.
   */
  setActive(active: boolean): void;
}

/**
 * The source over the character list. The endpoint already leaves archived
 * characters out. Call it in an injection context.
 */
export function injectMentionCharacterSource(): MentionCharacterSource {
  const active = signal(false);
  const list = injectCharactersList<MentionCandidate>(undefined, () => ({ enabled: active() }));
  return {
    characters: () => list.data(),
    isPending: () => list.isPending(),
    isError: () => list.isError(),
    setActive: (next) => active.set(next),
  };
}
