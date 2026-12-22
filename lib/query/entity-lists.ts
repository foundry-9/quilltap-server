/**
 * The entity lists' shared shapes and pure helpers: row and envelope types,
 * the character list's address, the owner-store keys, and what a plugin or
 * provider read says when it goes wrong.
 *
 * Both UIs read each list through one function per entity (React's hooks in
 * `lib/hooks/use-*.ts`, the Angular app's `inject…` functions in
 * `web/src/app/data/`). The query bindings differ by framework; everything
 * here is what they would otherwise each hold a copy of.
 *
 * Pure and client-safe.
 *
 * @module lib/query/entity-lists
 */

import { apiErrorMessage } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'

/** The fields every list row carries; callers name the rest. */
export interface EntityRow {
  id: string
  name: string
}

export interface EntityListOptions<P, R> {
  /** Gate the fetch (a dialog that reads the list only while open). */
  enabled?: boolean
  /** Narrow the rows. Runs on the cached list, so it costs no fetch. */
  select?: (rows: P[]) => R
  /** Override the client default (reference lists that rarely change). */
  staleTime?: number
  /** `'always'` for a view that must not show a list another tab may have changed. */
  refetchOnMount?: boolean | 'always'
}

// --- Profiles, keys and providers -------------------------------------------

/** An API key as `GET /api/v1/api-keys` lists it (never the secret). */
export interface ApiKeyRow {
  id: string
  label: string
  provider: string
  isActive: boolean
}

/** An image profile as `GET /api/v1/image-profiles` lists it. */
export interface ImageProfileRow {
  id: string
  name: string
  provider: string
  modelName: string
  isDefault: boolean
  apiKeyId?: string
  baseUrl?: string
  parameters: Record<string, unknown>
  isDangerousCompatible?: boolean
  apiKey?: ApiKeyRow | null
  tags?: unknown[]
}

export type ProfileListKind = 'connectionProfiles' | 'imageProfiles' | 'embeddingProfiles' | 'apiKeys' | 'roleplayTemplates'

/**
 * What an editor says, beside its Retry, when the providers list could not be
 * read; or null while it reads fine. The editors keep no stale list to fall
 * back on.
 */
export function providersLoadErrorMessage(error: unknown): string | null {
  if (!error) return null
  return `The roster of providers could not be fetched (${apiErrorMessage(error, 'the server did not answer')}).`
}

// --- Characters --------------------------------------------------------------

export type CharactersListFilters = {
  /** `user`: the operator's personas; `llm`: characters a model plays. */
  controlledBy?: 'user' | 'llm'
  /** Archived characters are left out unless asked for. */
  archived?: 'include' | 'only'
  npc?: boolean
}

/**
 * The filters as the cache key and the address read them: undefined values
 * dropped, and an empty set undefined, so neither splits the cache from the
 * bare list.
 */
export function definedCharactersListFilters(filters?: CharactersListFilters): CharactersListFilters | undefined {
  const keyFilters: CharactersListFilters | undefined = filters
    ? Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined))
    : undefined
  return keyFilters && Object.keys(keyFilters).length > 0 ? keyFilters : undefined
}

/** The request URL for a filter set. */
export function charactersListUrl(filters?: CharactersListFilters): string {
  const params = new URLSearchParams()
  if (filters?.controlledBy) params.set('controlledBy', filters.controlledBy)
  if (filters?.archived) params.set('archived', filters.archived)
  if (filters?.npc !== undefined) params.set('npc', String(filters.npc))
  const query = params.toString()
  return query ? `/api/v1/characters?${query}` : '/api/v1/characters'
}

// --- Document stores and tags ------------------------------------------------

/** The store list response's envelope, for callers that edit the cached entry. */
export interface DocumentStoresResponse<S> {
  mountPoints?: S[]
}

/** The tag list response's envelope, for callers that edit the cached entry. */
export interface TagsResponse<T> {
  tags?: T[]
}

// --- Stores linked to a project or a group -----------------------------------

export type StoreOwnerKind = 'project' | 'group'

export interface StoreOwner {
  kind: StoreOwnerKind
  id: string
}

/** `GET /api/v1/{projects|groups}/{id}/mount-points`. */
export interface OwnerStoresResponse<S> {
  mountPoints: S[]
  officialMountPointId: string | null
}

export function ownerStoresKey(owner: StoreOwner) {
  return owner.kind === 'project' ? queryKeys.projects.stores(owner.id) : queryKeys.groups.stores(owner.id)
}

export function ownerStoresUrl(owner: StoreOwner): string {
  const base = owner.kind === 'project' ? '/api/v1/projects' : '/api/v1/groups'
  return `${base}/${owner.id}/mount-points`
}

// --- Plugins -----------------------------------------------------------------

export interface PluginStats {
  total: number
  enabled: number
  disabled: number
  errors: number
  initialized: boolean
}

export interface PluginsResponse<P> {
  plugins?: P[]
  stats?: PluginStats | null
  errors?: unknown[]
}

/**
 * A plugin row's load errors: why a switched-on plugin's module did not load
 * or lacked an export its capabilities need (`loadErrors`, S1.P10). Such a
 * plugin is registered and on, but provides nothing.
 */
export function pluginLoadErrors(plugin: unknown): string[] {
  const errors = (plugin as { loadErrors?: unknown } | null)?.loadErrors
  return Array.isArray(errors) ? errors.map(String) : []
}

/**
 * How many plugins need attention: those the scan refused (`errors`) and
 * those switched on whose module failed to load (#586). The Plugins card's
 * Errors count and the settings attention strip both read this.
 */
export function pluginProblemCount(data: PluginsResponse<unknown> | undefined): number {
  const refused = data?.errors?.length ?? 0
  const failedToLoad = (data?.plugins ?? []).filter((p) => pluginLoadErrors(p).length > 0).length
  return refused + failedToLoad
}
