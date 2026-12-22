import { EnvironmentInjector, Injectable, inject, runInInjectionContext, type Signal, type WritableSignal } from '@angular/core';

import { parseRecents, pushRecent, serializeRecents } from '@/lib/char-insert/recents';
import type { CharProfile } from '@/lib/char-insert/types';

import { persistentState, type PersistentStateCodec } from './persistent-state';

/** The stored list is tolerant of junk: anything unrecognised reads as empty. */
const RECENTS_CODEC: PersistentStateCodec<string[]> = {
  parse: (raw) => parseRecents(raw),
  serialize: (list) => serializeRecents(list),
};

/**
 * Recently used characters, the storage side: the port of
 * `components/chat/char-insert/recents-storage.ts`.
 *
 * The list arithmetic is `lib/char-insert/recents.ts` and the key is the
 * profile's (`recentsStorageKey`); the key and the stored text are the same
 * as React's, so both apps on one origin keep one list per dataset. The
 * storage itself is `persistentState`, which never throws: with storage
 * blocked or full the pick still happened, and only the memory of it is lost.
 *
 * One for the app, so each key has one signal in the page.
 */
@Injectable({ providedIn: 'root' })
export class CharRecents {
  private readonly injector = inject(EnvironmentInjector);
  private readonly lists = new Map<string, WritableSignal<string[]>>();

  private list(profile: CharProfile): WritableSignal<string[]> {
    const key = profile.recentsStorageKey;
    let list = this.lists.get(key);
    if (!list) {
      list = runInInjectionContext(this.injector, () => persistentState<string[]>(key, [], RECENTS_CODEC));
      this.lists.set(key, list);
    }
    return list;
  }

  /** The profile's recents, most recent first. */
  read(profile: CharProfile): Signal<string[]> {
    return this.list(profile).asReadonly();
  }

  /** Record a pick and return the resulting list. Never throws. */
  record(profile: CharProfile, char: string): string[] {
    const list = this.list(profile);
    const next = pushRecent(list(), char);
    list.set(next);
    return next;
  }
}
