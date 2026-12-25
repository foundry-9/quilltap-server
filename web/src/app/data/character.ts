/**
 * `injectCharacter(id)`: the one read of a character's own record
 * (`GET /api/v1/characters/[id]`).
 *
 * Keyed by `queryKeys.characters.detail(id)`, so the character page, its
 * sections and every reader share one cache entry, which the `characters`
 * realtime topic refreshes. Idle while `enabled` is false.
 */

import { injectQuery } from '@tanstack/angular-query';

import type { CharacterResponse } from '@/lib/api/contract/responses/characters';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { readReactive, type Reactive } from './reactive';

/** The read itself: the key and the request, for `injectCharacter` and for a write that needs the row as it is now. */
export const characterDetailQuery = (characterId: string) => ({
  queryKey: queryKeys.characters.detail(characterId),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    apiFetch<CharacterResponse>(`/api/v1/characters/${characterId}`, { signal, cache: 'no-store' }),
});

const unwrapCharacter = (data: CharacterResponse) => data.character;

export function injectCharacter(id: Reactive<string>, options?: Reactive<{ enabled?: boolean } | undefined>) {
  return injectQuery(() => ({
    ...characterDetailQuery(readReactive(id)),
    select: unwrapCharacter,
    enabled: readReactive(options)?.enabled ?? true,
  }));
}
