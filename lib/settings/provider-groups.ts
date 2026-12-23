/**
 * The read-time regrouping behind Providers → *By provider* (D10): keys and
 * the three kinds of profile, gathered under the provider each one names.
 *
 * A provider is "configured" when it has a key or any profile names it, so a
 * keyless local provider (Ollama, the built-in embedder) still gets a card. A
 * profile is grouped by its own `provider` field, falling back to its key's
 * provider when the field is empty. Pure and client-safe.
 *
 * @module lib/settings/provider-groups
 */

import type { SettingsPersona } from '@/lib/settings/registry'
import { slugify } from '@/lib/utils/slug'
import { compareTitles } from '@/lib/utils/title-sort'

export type ProviderProfileKind = 'connection' | 'image' | 'embedding'

/** The order kinds are listed in, inside a provider card and its Add menu. */
export const PROVIDER_PROFILE_KINDS: readonly ProviderProfileKind[] = ['connection', 'image', 'embedding']

export const PROVIDER_PROFILE_KIND_LABELS: Record<ProviderProfileKind, string> = {
  connection: 'Connection',
  image: 'Image',
  embedding: 'Embedding',
}

/**
 * The group a Courier connection profile is listed under. Not a real provider:
 * a Courier profile's `provider` field is informational (older ones say
 * `OPENAI`), and the request is carried by hand.
 */
export const COURIER_PROVIDER_GROUP = 'COURIER'

interface KeyLike {
  id: string
  provider: string
  label: string
}

interface ProfileLike {
  id: string
  name: string
  provider?: string | null
  apiKeyId?: string | null
  /** Connection profiles only: `'courier'` sends the profile to {@link COURIER_PROVIDER_GROUP}. */
  transport?: string | null
}

export interface ProviderGroup<K, C, I, E> {
  /** The provider's identifier as keys and profiles store it (e.g. `OPENAI`). */
  provider: string
  keys: K[]
  /** Every profile that uses this provider, connection → image → embedding, then by name. */
  profiles: Array<
    | { kind: 'connection'; profile: C }
    | { kind: 'image'; profile: I }
    | { kind: 'embedding'; profile: E }
  >
}

export interface GroupByProviderInput<K, C, I, E> {
  keys: readonly K[]
  connection: readonly C[]
  image: readonly I[]
  embedding: readonly E[]
}

/**
 * Gather keys and profiles under their providers. Groups come back sorted by
 * provider identifier; the caller re-sorts by display name if it has them.
 */
export function groupByProvider<
  K extends KeyLike,
  C extends ProfileLike,
  I extends ProfileLike,
  E extends ProfileLike,
>(input: GroupByProviderInput<K, C, I, E>): ProviderGroup<K, C, I, E>[] {
  const groups = new Map<string, ProviderGroup<K, C, I, E>>()
  const keyProvider = new Map(input.keys.map((k) => [k.id, k.provider]))

  const groupFor = (provider: string): ProviderGroup<K, C, I, E> => {
    let group = groups.get(provider)
    if (!group) {
      group = { provider, keys: [], profiles: [] }
      groups.set(provider, group)
    }
    return group
  }

  const providerOf = (profile: ProfileLike): string | null =>
    (profile.transport === 'courier' ? COURIER_PROVIDER_GROUP : null) ||
    profile.provider || (profile.apiKeyId ? keyProvider.get(profile.apiKeyId) ?? null : null)

  for (const key of input.keys) {
    groupFor(key.provider).keys.push(key)
  }

  type Entry = ProviderGroup<K, C, I, E>['profiles'][number]
  const add = (entry: Entry) => {
    const provider = providerOf(entry.profile)
    if (provider) groupFor(provider).profiles.push(entry)
  }
  for (const profile of input.connection) add({ kind: 'connection', profile })
  for (const profile of input.image) add({ kind: 'image', profile })
  for (const profile of input.embedding) add({ kind: 'embedding', profile })

  const kindRank = (kind: ProviderProfileKind) => PROVIDER_PROFILE_KINDS.indexOf(kind)
  for (const group of groups.values()) {
    group.keys.sort((a, b) => compareTitles(a.label, b.label))
    group.profiles.sort(
      (a, b) => kindRank(a.kind) - kindRank(b.kind) || compareTitles(a.profile.name, b.profile.name)
    )
  }

  return [...groups.values()].sort((a, b) => a.provider.localeCompare(b.provider))
}

// --- How the two views draw a group --------------------------------------------

/** Who answers for each row kind (D1's persona mixing, inside one card). */
export const KIND_PERSONA: Record<ProviderProfileKind, SettingsPersona> = {
  connection: 'forge',
  image: 'lantern',
  embedding: 'commonplace-book',
}

/** What the Courier's card is called; it is not a provider the list knows. */
export const COURIER_DISPLAY_NAME = 'The Courier'

/** The DOM id of a provider's card, so a link (an attention chip) can land on it. */
export function providerCardDomId(provider: string): string {
  return `provider-${slugify(provider, { trimSeparators: false })}`
}

/** The Providers card's two arrangements. */
export type ProvidersView = 'provider' | 'kind'

/** Where a browser keeps the chosen arrangement. */
export const PROVIDERS_VIEW_STORAGE_KEY = 'quilltap.settings.providersView'
