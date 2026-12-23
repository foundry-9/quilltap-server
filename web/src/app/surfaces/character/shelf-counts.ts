/**
 * How much a character has on each shelf the Appearance section counts: what
 * they can wear, their own Atlas and their own disguises. The Inventory's list
 * is lane L14's (`surfaces/inventory/inventory-data.ts`).
 *
 * The three lists belong to lanes L13, L15 and L16 (React's
 * `useCharacterWardrobeItems`, `useAtlasList` and `useDisguiseList`). These
 * reads use their keys and addresses, so the cache is one; as each lane's read
 * lands, its function takes this one's place. Each is called in an injection
 * context.
 */

import { computed, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { atlasCollectionUrl, encodeAtlasContainer } from '@/lib/atlas/container';
import { disguiseCollectionUrl, encodeDisguiseContainer } from '@/lib/disguises/container';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { characterWardrobePoolUrl } from '@/lib/wardrobe/wardrobe-container';

/** What a character can wear outside any project, by the tier each garment comes from. */
export interface WardrobeReach {
  character: number;
  group: number;
  general: number;
}

const POOL = { projectId: null, chatId: null, includeArchived: false };

/** Null until the pool has been read. The server merges it: each garment counts once. */
export function injectWardrobeReach(characterId: () => string): Signal<WardrobeReach | null> {
  const query = injectQuery(() => {
    const id = characterId();
    return {
      queryKey: queryKeys.wardrobe.pool(id, POOL),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await apiFetch<{ projectId?: string | null; wardrobeItems?: Array<{ origin: { scope: string } }> }>(
          characterWardrobePoolUrl(id, POOL),
          { signal },
        );
        return { projectId: data?.projectId ?? null, items: data?.wardrobeItems ?? [] };
      },
    };
  });
  return computed(() => {
    if (!query.isFetched()) return null;
    const reach: WardrobeReach = { character: 0, group: 0, general: 0 };
    for (const { origin } of query.data()?.items ?? []) {
      if (origin.scope in reach) reach[origin.scope as keyof WardrobeReach]++;
    }
    return reach;
  });
}

const CURRENT = { includeArchived: false };

/** Entries in the character's private atlas, the archived left out. */
export function injectAtlasCount(characterId: () => string): Signal<number> {
  const query = injectQuery(() => {
    const container = { scope: 'character' as const, id: characterId() };
    return {
      queryKey: queryKeys.atlas.list(encodeAtlasContainer(container), CURRENT),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (await apiFetch<{ entries?: unknown[] }>(atlasCollectionUrl(container), { signal }))?.entries ?? [],
    };
  });
  return computed(() => query.data()?.length ?? 0);
}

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
