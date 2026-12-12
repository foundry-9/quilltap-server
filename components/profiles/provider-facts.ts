/**
 * What the profile editors ask of the provider catalogue, asked one way for
 * every kind (refactor 4.17 profile kernel, §5.13): which providers a kind's
 * picker lists, whether a provider wants a key and an address, which stored
 * keys belong to it, and what choosing a provider fills in.
 *
 * The facts are rows of `GET /api/v1/providers` (`useProvidersQuery`); a
 * legacy provider name resolves through `findProvider`. Pure and client-safe:
 * it imports nothing server-side; keep it that way, because the editors are
 * browser code.
 *
 * @module components/profiles/provider-facts
 */

import { findProvider } from '@/components/providers/find-provider'
import { providerAcceptsApiKey, providerRequiresApiKey, type ApiKeyConfigRequirements } from '@/lib/llm/api-key-support'
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds'

/** A provider as `GET /api/v1/providers` lists it, as far as the profile editors read one. */
export interface ProfileProviderRow {
  name: string
  displayName?: string
  description?: string
  /** The kinds of work the provider serves (`chat`, `image`, `embedding`, `search`). */
  kinds?: string[]
  legacyNames?: string[]
  configRequirements?: (ApiKeyConfigRequirements & {
    requiresBaseUrl?: boolean
    baseUrlLabel?: string
    baseUrlDefault?: string
  }) | null
  /** The older capability flags; read only when a row carries no `kinds`. */
  capabilities?: {
    chat?: boolean
    imageGeneration?: boolean
    embeddings?: boolean
  } | null
}

/** A stored key as `GET /api/v1/api-keys` lists it (never the secret). */
export interface ProfileKeyRow {
  id: string
  label: string
  provider: string
}

/** Whether a profile's key field is shown, and whether it must be filled. */
export type KeyRequirement = 'required' | 'optional' | 'none'

/**
 * Whether a provider serves a profile kind: the catalogue's `kinds`, or, for a
 * row that predates them, its capability flags.
 */
export function providerServesKind(row: ProfileProviderRow, kind: ProfileKind): boolean {
  const capability = PROFILE_KIND_INFO[kind].capability
  if (row.kinds) return row.kinds.includes(capability)
  const caps = row.capabilities
  if (!caps) return false
  if (capability === 'chat') return caps.chat === true
  if (capability === 'image') return caps.imageGeneration === true
  return caps.embeddings === true
}

/** The providers a kind's picker lists, in the catalogue's order. */
export function providersForKind<R extends ProfileProviderRow>(rows: readonly R[], kind: ProfileKind): R[] {
  return rows.filter((row) => providerServesKind(row, kind))
}

/** The catalogue's row for a stored provider name (a legacy name included). */
export function providerRow<R extends ProfileProviderRow>(rows: readonly R[], provider: string): R | undefined {
  return provider ? findProvider(rows, provider) : undefined
}

/**
 * Whether the key field is shown, and starred. A provider the catalogue does
 * not know (not loaded, or its plugin gone) demands a key: absence is not
 * evidence that it needs none.
 */
export function keyRequirement(row: ProfileProviderRow | undefined): KeyRequirement {
  const requirements = row?.configRequirements
  if (providerRequiresApiKey(requirements)) return 'required'
  return providerAcceptsApiKey(requirements) ? 'optional' : 'none'
}

/** Whether the provider takes an address (its plugin says it requires one). */
export function takesBaseUrl(row: ProfileProviderRow | undefined): boolean {
  return row?.configRequirements?.requiresBaseUrl ?? false
}

/** The address a provider listens at when none is typed, if its plugin names one. */
export function defaultBaseUrl(row: ProfileProviderRow | undefined): string | undefined {
  return row?.configRequirements?.baseUrlDefault || undefined
}

/**
 * Whether a key saved for `keyProvider` is a key for `provider`: the same
 * name, or two names the catalogue resolves to one plugin (a legacy name).
 */
export function isKeyForProvider(
  keyProvider: string,
  provider: string,
  rows: readonly ProfileProviderRow[],
): boolean {
  if (keyProvider === provider) return true
  const a = providerRow(rows, keyProvider)
  return !!a && a === providerRow(rows, provider)
}

/** The stored keys the key field offers for a provider. */
export function keysForProvider<K extends ProfileKeyRow>(
  keys: readonly K[],
  provider: string,
  rows: readonly ProfileProviderRow[],
): K[] {
  return keys.filter((key) => isKeyForProvider(key.provider, provider, rows))
}

/**
 * The key to choose for a provider when the draft holds none: the provider's
 * only stored key, when it needs a key or when the editor was opened from
 * that provider's card. An optional key is offered, not assumed, when the
 * provider is picked by hand. `''` when there is nothing to choose.
 */
export function preselectedKeyId(
  keys: readonly ProfileKeyRow[],
  provider: string,
  rows: readonly ProfileProviderRow[],
  options: { fromCard?: boolean } = {},
): string {
  const requirement = keyRequirement(providerRow(rows, provider))
  if (requirement === 'none') return ''
  if (requirement === 'optional' && !options.fromCard) return ''
  const candidates = keysForProvider(keys, provider, rows)
  return candidates.length === 1 ? candidates[0].id : ''
}

/** The fields every kind's draft shares. */
export interface SharedProfileDraft {
  name: string
  provider: string
  apiKeyId: string
  baseUrl: string
  modelName: string
  isDefault: boolean
}

/** Whether an address is one some provider's plugin names as its default: filled in, not typed. */
function isADefaultBaseUrl(baseUrl: string, rows: readonly ProfileProviderRow[]): boolean {
  return !!baseUrl && rows.some((row) => defaultBaseUrl(row) === baseUrl)
}

/**
 * The draft after a provider is chosen, past whatever the kind itself resets:
 * the address filled with the provider's default, and the provider's key
 * chosen when the draft holds none ({@link preselectedKeyId}).
 *
 * An address the user typed is kept. One that is only another provider's
 * default (filled in when that provider was chosen) gives way to the chosen
 * provider's own, or to nothing when it names none, so llama.cpp's address is
 * never left standing for Ollama. A provider that takes no address leaves the
 * field as it was; {@link outboundBaseUrl} keeps it off the wire.
 */
export function withProviderChosen<D extends SharedProfileDraft>(
  draft: D,
  provider: string,
  context: { rows: readonly ProfileProviderRow[]; keys: readonly ProfileKeyRow[]; fromCard?: boolean },
): D {
  const row = providerRow(context.rows, provider)
  const next: D = { ...draft, provider }
  const fallbackUrl = defaultBaseUrl(row)
  if (takesBaseUrl(row) && (!next.baseUrl || isADefaultBaseUrl(next.baseUrl, context.rows))) {
    next.baseUrl = fallbackUrl ?? ''
  }
  if (!next.apiKeyId) {
    next.apiKeyId = preselectedKeyId(context.keys, provider, context.rows, { fromCard: context.fromCard })
  }
  return next
}

/**
 * The address as it may leave the editor (Bug 73): a provider the catalogue
 * knows and that takes no address sends none, so a URL typed for a provider
 * the user has since moved off never reaches the wire. A provider the
 * catalogue does not know keeps what is held.
 */
export function outboundBaseUrl(
  provider: string,
  baseUrl: string,
  rows: readonly ProfileProviderRow[],
): string {
  const row = providerRow(rows, provider)
  if (row && !takesBaseUrl(row)) return ''
  return baseUrl || ''
}

/**
 * The key as it may leave the editor (Bug 76): only a key the key field could
 * show for the provider. A provider that takes no key sends none; a key saved
 * for another provider is not sent. Absence is not evidence in either list: a
 * provider list or key list that has not loaded keeps what is held.
 */
export function outboundApiKeyId(
  provider: string,
  apiKeyId: string,
  rows: readonly ProfileProviderRow[],
  keys: readonly ProfileKeyRow[],
): string {
  if (!apiKeyId) return ''
  const row = providerRow(rows, provider)
  if (row && keyRequirement(row) === 'none') return ''
  if (keys.length > 0) {
    const shown = keys.some((key) => key.id === apiKeyId && isKeyForProvider(key.provider, provider, rows))
    if (!shown) return ''
  }
  return apiKeyId
}

/**
 * Which kinds of profile a provider's card may add: what its catalogue row
 * serves. Before the catalogue has loaded every kind is offered (the editor
 * waits for it); a provider it does not list serves none.
 */
export function kindsOffered(
  row: ProfileProviderRow | undefined,
  catalogueLoaded: boolean,
): Record<ProfileKind, boolean> {
  if (!row) {
    return { connection: !catalogueLoaded, image: !catalogueLoaded, embedding: !catalogueLoaded }
  }
  return {
    connection: providerServesKind(row, 'connection'),
    image: providerServesKind(row, 'image'),
    embedding: providerServesKind(row, 'embedding'),
  }
}
