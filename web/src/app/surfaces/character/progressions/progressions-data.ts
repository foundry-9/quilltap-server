import { computed, inject, type Signal } from '@angular/core';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

import { UNREADABLE_KEY_MESSAGE, rawProgressionsOf } from '@/lib/progressions/editor-form';
import { parseProgressions } from '@/lib/progressions/engine';
import { PROGRESSIONS_METADATA_KEY, type Progression } from '@/lib/progressions/schema';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { characterDetailQuery, injectCharacter } from '../../../data/character';

/** One progression with its id. */
export interface ProgressionEntry {
  id: string;
  progression: Progression;
}

export interface CharacterProgressions {
  /** The character's readable progressions, by id. */
  entries: Signal<ProgressionEntry[]>;
  /** Ids the vault holds that could not be read, so the card can say so. */
  invalidIds: Signal<string[]>;
  isArchived: Signal<boolean>;
  isLoading: Signal<boolean>;
  saving: Signal<boolean>;
  removing: Signal<boolean>;
  /** Write one entry; every other one, readable or not, and the rest of the metadata survive. */
  save: (entry: ProgressionEntry) => Promise<void>;
  /** Delete one entry by id; every other survives. */
  remove: (id: string) => Promise<void>;
}

/**
 * A character's progressions and their two writes.
 *
 * They live under one reserved key of the vault's `metadata.json`, read off
 * the character's own row. A write sets (or unsets) that one key through
 * `?action=patch-metadata`, and is built from the raw object the vault holds
 * rather than the parsed list, so an entry that could not be read is handed
 * back as it was (#239). The whole key is replaced, so each write reads the
 * row again first: a tool may have changed another entry since the page read it
 * (#872). A read that fails fails the write. Call it in an injection context.
 */
export function injectCharacterProgressions(characterId: () => string): CharacterProgressions {
  const queryClient = inject(QueryClient);
  const row = injectCharacter(characterId);
  const metadata = computed(() => row.data()?.metadata);
  const parsed = computed(() => {
    const invalidIds: string[] = [];
    const progressions = parseProgressions(metadata(), (id) => invalidIds.push(id));
    const entries = Object.entries(progressions)
      .map(([id, progression]) => ({ id, progression }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { entries, invalidIds };
  });

  const patchWith = async (apply: (current: Record<string, unknown>) => void): Promise<void> => {
    // Taken before the read, so turning to another character cannot redirect the write.
    const id = characterId();
    const detail = characterDetailQuery(id);
    // A read already under way may have started before the other change: ask anew.
    await queryClient.cancelQueries({ queryKey: detail.queryKey, exact: true });
    const { character } = await queryClient.fetchQuery({ ...detail, staleTime: 0 });
    const raw = rawProgressionsOf(character.metadata);
    // Refuse rather than overwrite a reserved key that cannot be read at all.
    if (raw === null) throw new Error(UNREADABLE_KEY_MESSAGE);
    const next = { ...raw };
    apply(next);
    await apiFetch(`/api/v1/characters/${id}?action=patch-metadata`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        Object.keys(next).length === 0 ? { unset: [PROGRESSIONS_METADATA_KEY] } : { set: { [PROGRESSIONS_METADATA_KEY]: next } },
      ),
    });
    void queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(id) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
  };

  const saving = injectMutation(() => ({
    mutationFn: ({ id, progression }: ProgressionEntry) =>
      patchWith((current) => {
        current[id] = progression;
      }),
  }));
  const removing = injectMutation(() => ({
    mutationFn: (id: string) =>
      patchWith((current) => {
        delete current[id];
      }),
  }));

  return {
    entries: computed(() => parsed().entries),
    invalidIds: computed(() => parsed().invalidIds),
    isArchived: computed(() => Boolean(row.data()?.archivedAt)),
    isLoading: row.isLoading,
    saving: saving.isPending,
    removing: removing.isPending,
    save: (entry) => saving.mutateAsync(entry),
    remove: (id) => removing.mutateAsync(id),
  };
}
