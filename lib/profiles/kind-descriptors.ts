/**
 * What import, restore and key association need to know about each profile
 * kind (refactor 4.17 profile kernel, §5.1, §5.12), stated once: where its
 * rows live, under which key a bundle or backup carries them, which rows need
 * no key whatever their provider says, and what an older bundle's row must
 * have filled in.
 *
 * Domain layer and server only (it names the repositories). The route
 * descriptors (`lib/profiles/routes/descriptors.ts`, api layer) build on
 * these for the facts both need, the repository and the keyless rule; the
 * transfer loops (`lib/profiles/transfer.ts`) read nothing else per kind.
 *
 * @module profiles/kind-descriptors
 */

import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { DefaultableProfile, DefaultableProfileRepository } from '@/lib/database/repositories/defaultable-profile.repository'
import type { ConnectionProfile, EmbeddingProfile, ImageProfile } from '@/lib/schemas/profile.types'
import { seedLegacyConnectionProfileFields } from '@/lib/llm/connection-profile-legacy-fields'
import { PROFILE_KIND_INFO, type ProfileKind } from './kinds'
import type { ProfileKeyRule } from './usability'

/** A profile kind, as import, restore and key association read it. */
export interface ProfileKindBase<P extends DefaultableProfile> extends ProfileKeyRule<P> {
  kind: ProfileKind
  /** The kind in lower case, as warnings and log lines name it ("image profile"). */
  noun: string
  /** The key a `.qtap` bundle, a backup and an import's id maps carry this kind's rows under. */
  bundleKey: 'connectionProfiles' | 'imageProfiles' | 'embeddingProfiles'
  repo: (repos: RepositoryContainer) => DefaultableProfileRepository<P>
  /**
   * Fill in the columns a bundle or backup older than them could not carry,
   * so the row's age, not the table DEFAULT, decides what it comes back as
   * (connection: `seedLegacyConnectionProfileFields`). Returns a copy.
   */
  seedTransferred?: <T extends Partial<P>>(row: T) => T
}

/** A Courier profile is carried by hand to an external LLM: it needs no key and reaches no address. */
export function isCourierProfile(profile: { transport?: string | null }): boolean {
  return (profile.transport ?? 'api') === 'courier'
}

export const connectionProfileBase: ProfileKindBase<ConnectionProfile> = {
  kind: 'connection',
  noun: PROFILE_KIND_INFO.connection.noun,
  bundleKey: 'connectionProfiles',
  repo: (repos) => repos.connections,
  keyless: isCourierProfile,
  seedTransferred: seedLegacyConnectionProfileFields,
}

export const imageProfileBase: ProfileKindBase<ImageProfile> = {
  kind: 'image',
  noun: PROFILE_KIND_INFO.image.noun,
  bundleKey: 'imageProfiles',
  repo: (repos) => repos.imageProfiles,
}

export const embeddingProfileBase: ProfileKindBase<EmbeddingProfile> = {
  kind: 'embedding',
  noun: PROFILE_KIND_INFO.embedding.noun,
  bundleKey: 'embeddingProfiles',
  repo: (repos) => repos.embeddingProfiles,
}

const PROFILE_KIND_BASES = {
  connection: connectionProfileBase,
  image: imageProfileBase,
  embedding: embeddingProfileBase,
} as const

/**
 * The kind's base, for a loop over `PROFILE_KINDS`. Typed over the shared
 * profile columns: the transfer loops read those and pass every other
 * column through as it came.
 */
export function profileKindBase(kind: ProfileKind): ProfileKindBase<DefaultableProfile> {
  // The three bases differ only in their row type, which a loop over the
  // kinds cannot name; widening it here is the one place that happens.
  return PROFILE_KIND_BASES[kind] as unknown as ProfileKindBase<DefaultableProfile>
}
