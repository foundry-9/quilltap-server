/**
 * One read function per settings entity list: connection, image and embedding
 * profiles, API keys, roleplay and prompt templates, and the provider
 * catalogue. The port of `lib/hooks/use-profiles.ts`.
 *
 * Each is the one query for its endpoint, keyed by `lib/query/keys.ts`, so
 * every view shares one cache entry. Callers narrow with their own `select`
 * and type the row they read with the first type parameter; the functions
 * unwrap the envelope. Writes invalidate the entity's `all` key;
 * `injectInvalidateProfileLists` names the keys for callers that change more
 * than one.
 */

import { QueryClient } from '@tanstack/angular-query';
import { inject } from '@angular/core';

import type { ApiKeyListResponse, ApiKeyListRow } from '@/lib/api/contract/responses/api-keys';
import type { EntityRow, ProfileListKind } from '@/lib/query/entity-lists';
import { queryKeys } from '@/lib/query/keys';

import { injectFixedListQuery, type EntityListOptionsInput } from './entity-list';

export { providersLoadErrorMessage } from '@/lib/query/entity-lists';
export type { ApiKeyRow, ImageProfileRow, ProfileListKind } from '@/lib/query/entity-lists';

const unwrapProfiles = <P>(data: { profiles?: P[] }) => data.profiles;
const unwrapArray = <T>(data: T[]) => data;
const unwrapTemplates = <T>(data: { templates?: T[] }) => data.templates;
const unwrapProviders = <P>(data: { providers?: P[] }) => data.providers;
const unwrapApiKeys = (data: ApiKeyListResponse) => data.apiKeys;

/**
 * A row type a caller may read the key list as: one the server's row
 * (`ApiKeyListRow`) satisfies, so a caller narrows but never needs a field the
 * list does not send (the secret above all).
 */
type ApiKeyListedAs<K> = [ApiKeyListRow] extends [K] ? unknown : 'requires a field GET /api/v1/api-keys does not send';

/** `GET /api/v1/connection-profiles` → `profiles`. */
export function injectConnectionProfiles<P = EntityRow, R = P[]>(options?: EntityListOptionsInput<P, R>) {
  return injectFixedListQuery<{ profiles?: P[] }, P, R>(
    { queryKey: queryKeys.connectionProfiles.all, url: '/api/v1/connection-profiles', unwrap: unwrapProfiles },
    options,
  );
}

/** `GET /api/v1/image-profiles` → `profiles`. */
export function injectImageProfiles<P = EntityRow, R = P[]>(options?: EntityListOptionsInput<P, R>) {
  return injectFixedListQuery<{ profiles?: P[] }, P, R>(
    { queryKey: queryKeys.imageProfiles.all, url: '/api/v1/image-profiles', unwrap: unwrapProfiles },
    options,
  );
}

/** `GET /api/v1/embedding-profiles` → `profiles`. */
export function injectEmbeddingProfiles<P = EntityRow, R = P[]>(options?: EntityListOptionsInput<P, R>) {
  return injectFixedListQuery<{ profiles?: P[] }, P, R>(
    { queryKey: queryKeys.embeddingProfiles.all, url: '/api/v1/embedding-profiles', unwrap: unwrapProfiles },
    options,
  );
}

/** `GET /api/v1/api-keys` → `apiKeys`. Rows carry a label and provider, never the secret. */
export function injectApiKeys<K extends ApiKeyListedAs<K> = ApiKeyListRow, R = K[]>(
  options?: EntityListOptionsInput<K, R>,
) {
  return injectFixedListQuery<ApiKeyListResponse, K, R>(
    {
      queryKey: queryKeys.apiKeys.all,
      url: '/api/v1/api-keys',
      // `ApiKeyListedAs` has already held K to what the server sends.
      unwrap: unwrapApiKeys as unknown as (data: ApiKeyListResponse) => K[],
    },
    options,
  );
}

/** `GET /api/v1/roleplay-templates` → the array itself (built-ins and the user's own). */
export function injectRoleplayTemplates<T = EntityRow, R = T[]>(options?: EntityListOptionsInput<T, R>) {
  return injectFixedListQuery<T[], T, R>(
    { queryKey: queryKeys.roleplayTemplates.all, url: '/api/v1/roleplay-templates', unwrap: unwrapArray },
    options,
  );
}

/** `GET /api/v1/prompt-templates` → `templates` (system-prompt templates, built-ins and the user's own). */
export function injectPromptTemplates<T = EntityRow, R = T[]>(options?: EntityListOptionsInput<T, R>) {
  return injectFixedListQuery<{ templates?: T[] }, T, R>(
    { queryKey: queryKeys.promptTemplates.list(), url: '/api/v1/prompt-templates', unwrap: unwrapTemplates },
    options,
  );
}

/**
 * `GET /api/v1/providers` → `providers`: the provider catalogue (LLM, image,
 * embedding and search plugins alike, each with the `kinds` it serves). The
 * one client door to provider facts; callers type the fields they read and
 * narrow with `select` (an editor's providers are a `kinds` filter).
 */
export function injectProviders<P = { name: string }, R = P[]>(options?: EntityListOptionsInput<P, R>) {
  return injectFixedListQuery<{ providers?: P[] }, P, R>(
    { queryKey: queryKeys.providers.all, url: '/api/v1/providers', unwrap: unwrapProviders },
    options,
  );
}

/**
 * Refresh the named lists everywhere they are shown. A write through any view
 * calls this (or invalidates the one key itself), never a private re-fetch
 * into component state. Call it in an injection context.
 */
export function injectInvalidateProfileLists() {
  const queryClient = inject(QueryClient);
  return (...kinds: ProfileListKind[]) =>
    Promise.all(kinds.map((kind) => queryClient.invalidateQueries({ queryKey: queryKeys[kind].all })));
}
