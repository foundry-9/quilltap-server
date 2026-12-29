/**
 * Whether an embedding profile is the default one, for work that rewrites the
 * whole corpus.
 *
 * There is one embedding standard per instance, the default profile's output.
 * A full or partial re-embedding, or a re-apply, for any other profile would
 * turn the stored vectors into ones nothing searches with, so each of those
 * jobs asks here before it changes anything, and each route before it queues
 * one (L364). A job asks again when it runs: the default can change while it
 * waits.
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { getRepositories } from '@/lib/repositories/factory'
import type { EmbeddingProfile } from '@/lib/schemas/types'

const logger = createServiceLogger('DefaultEmbeddingProfile')

/** The default profile, or null when there is none. Throws when it cannot be read: a failed read is not "no default". */
export async function readDefaultEmbeddingProfile(): Promise<EmbeddingProfile | null> {
  return withStrictRepositoryFailures(() => getRepositories().embeddingProfiles.findDefault())
}

/** Throws when the default cannot be read. */
export async function isDefaultEmbeddingProfile(profileId: string): Promise<boolean> {
  const current = await readDefaultEmbeddingProfile()
  logger.debug('Checked whether a profile is the default', { profileId, defaultProfileId: current?.id ?? null })
  return current?.id === profileId
}

/** What a route answers when asked to rewrite the stored vectors for another profile. */
export const NOT_DEFAULT_PROFILE_MESSAGE =
  'This embedding profile is not the default, so the stored embeddings are not made for it. Make it the default to re-embed everything with it.'
