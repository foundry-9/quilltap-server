'use client'

/**
 * `useCharactersList(filters)` — the one read of the character list
 * (`GET /api/v1/characters`).
 *
 * The filters are the endpoint's own query parameters and are folded into
 * `queryKeys.characters.list(filters)`, so each server-side filter caches
 * separately while `queryKeys.characters.all` (the `characters` realtime
 * topic, every character write) sweeps them all. With no filters the list
 * leaves archived characters out, which is what every picker wants. The
 * rows are `CharacterListRow` (`lib/api/contract/responses/characters.ts`);
 * a caller may read them as a narrower type of its own and narrow with
 * `select`, but never as one that needs a field the list does not send.
 *
 * @module lib/hooks/use-characters-list
 */

import { queryKeys } from '@/lib/query/keys'
import type { CharacterListResponse, CharacterListRow } from '@/lib/api/contract/responses/characters'
import { useEnvelopeListQuery, type EntityListOptions } from './use-profiles'

export type CharactersListFilters = {
  /** `user`: the operator's personas; `llm`: characters a model plays. */
  controlledBy?: 'user' | 'llm'
  /** Archived characters are left out unless asked for. */
  archived?: 'include' | 'only'
  npc?: boolean
}

/** The request URL for a filter set. */
function charactersListUrl(filters?: CharactersListFilters): string {
  const params = new URLSearchParams()
  if (filters?.controlledBy) params.set('controlledBy', filters.controlledBy)
  if (filters?.archived) params.set('archived', filters.archived)
  if (filters?.npc !== undefined) params.set('npc', String(filters.npc))
  const query = params.toString()
  return query ? `/api/v1/characters?${query}` : '/api/v1/characters'
}

/**
 * A row type a caller may read the list as: one the server's row
 * (`CharacterListRow`) satisfies. A caller narrows to the fields it uses, but
 * a row that requires a field the list does not send fails to compile.
 */
type ListedAs<C> = [CharacterListRow] extends [C] ? unknown : 'requires a field GET /api/v1/characters does not send'

export function useCharactersList<C extends ListedAs<C> = CharacterListRow, R = C[]>(
  filters?: CharactersListFilters,
  options?: EntityListOptions<C, R>,
) {
  // `ListedAs` has already held C to what the server sends.
  const unwrapCharacters = (data: CharacterListResponse) => data.characters as unknown as C[]
  // Undefined filter values must not split the cache from the bare list.
  const keyFilters: CharactersListFilters | undefined = filters
    ? Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined))
    : undefined
  const listFilters = keyFilters && Object.keys(keyFilters).length > 0 ? keyFilters : undefined
  return useEnvelopeListQuery<CharacterListResponse, C, R>({
    queryKey: queryKeys.characters.list(listFilters),
    url: charactersListUrl(listFilters),
    unwrap: unwrapCharacters,
    options,
  })
}
