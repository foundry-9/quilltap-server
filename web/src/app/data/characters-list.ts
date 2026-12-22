/**
 * `injectCharactersList(filters)`: the one read of the character list
 * (`GET /api/v1/characters`). The port of `lib/hooks/use-characters-list.ts`.
 *
 * The filters are the endpoint's own query parameters and are folded into
 * `queryKeys.characters.list(filters)`, so each server-side filter caches
 * separately while `queryKeys.characters.all` (the `characters` realtime
 * topic, every character write) sweeps them all. With no filters the list
 * leaves archived characters out, which is what every picker wants. The rows
 * are `CharacterListRow` (`lib/api/contract/responses/characters.ts`); a
 * caller may read them as a narrower type of its own and narrow with `select`,
 * but never as one that needs a field the list does not send.
 */

import type { CharacterListResponse, CharacterListRow } from '@/lib/api/contract/responses/characters';
import {
  charactersListUrl,
  definedCharactersListFilters,
  type CharactersListFilters,
} from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';

import { injectEnvelopeListQuery, type EntityListOptionsInput } from './entity-list';
import { readReactive, type Reactive } from './reactive';

export type { CharactersListFilters } from '@/lib/query/entity-lists';

/**
 * A row type a caller may read the list as: one the server's row
 * (`CharacterListRow`) satisfies. A caller narrows to the fields it uses, but
 * a row that requires a field the list does not send fails to compile.
 */
type ListedAs<C> = [CharacterListRow] extends [C] ? unknown : 'requires a field GET /api/v1/characters does not send';

const unwrapCharacters = (data: CharacterListResponse) => data.characters;

export function injectCharactersList<C extends ListedAs<C> = CharacterListRow, R = C[]>(
  filters?: Reactive<CharactersListFilters | undefined>,
  options?: EntityListOptionsInput<C, R>,
) {
  return injectEnvelopeListQuery<CharacterListResponse, C, R>(() => {
    // Undefined filter values must not split the cache from the bare list.
    const listFilters = definedCharactersListFilters(readReactive(filters));
    return {
      queryKey: queryKeys.characters.list(listFilters),
      url: charactersListUrl(listFilters),
      // `ListedAs` has already held C to what the server sends.
      unwrap: unwrapCharacters as unknown as (data: CharacterListResponse) => C[],
      options: readReactive(options),
    };
  });
}
