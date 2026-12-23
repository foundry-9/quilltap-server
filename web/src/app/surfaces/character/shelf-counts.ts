/**
 * How many disguises a character keeps, for the Appearance section. The list
 * is lane L16's (React's `useDisguiseList`); this read uses its key and address,
 * so the cache is one, and that lane's own read takes its place. Called in an
 * injection context.
 */

import { computed, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { disguiseCollectionUrl, encodeDisguiseContainer } from '@/lib/disguises/container';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

const CURRENT = { includeArchived: false };

/** Disguises kept in the character's own vault, the archived left out. */
export function injectDisguiseCount(characterId: () => string): Signal<number> {
  const query = injectQuery(() => {
    const container = { scope: 'character' as const, id: characterId() };
    return {
      queryKey: queryKeys.disguises.list(encodeDisguiseContainer(container), CURRENT),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (await apiFetch<{ disguises?: unknown[] }>(disguiseCollectionUrl(container), { signal }))?.disguises ?? [],
    };
  });
  return computed(() => query.data()?.length ?? 0);
}
