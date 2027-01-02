/**
 * Whether an embedding profile is waiting for an API key (#648).
 *
 * A backup leaves API keys out, so a profile restored into another instance
 * comes back with no key (or names a key row that is not there). An embedding
 * job for such a profile can only fail, and used to be retried to DEAD; it is
 * held instead until a key arrives (`lib/background-jobs/embedding-key-hold.ts`).
 *
 * "Lacks a key" is the profile door's answer, `resolveProfileApiKey` with the
 * embedding kind's rule: the profile names no key and its provider needs one
 * (or no installed plugin answers to it), or the key it names is gone, empty
 * or switched off. A key that could not be read is none of these: the
 * question throws. A provider that needs no key (Built-in TF-IDF, Ollama) never lacks
 * one.
 *
 * Server only (it reads the provider catalogue and the key store).
 *
 * @module embedding/profile-key
 */

import { logger } from '@/lib/logger';
import { resolveProfileApiKey, type ProfileKeyRepos } from '@/lib/profiles/resolve-api-key';
import { embeddingProfileBase } from '@/lib/profiles/kind-descriptors';
import type { EmbeddingProfile } from '@/lib/schemas/profile.types';

const LOG_CONTEXT = 'embedding.profile-key';

/** Whether the stored embedding profile needs an API key it does not have. */
export async function embeddingProfileLacksKey(
  repos: ProfileKeyRepos,
  profile: EmbeddingProfile,
): Promise<boolean> {
  const result = await resolveProfileApiKey(repos, profile, embeddingProfileBase);
  const lacks = !result.ok;
  logger.debug('[Embedding] Checked whether the embedding profile has the key it needs', {
    context: LOG_CONTEXT,
    profileId: profile.id,
    provider: profile.provider,
    lacksKey: lacks,
    ...(result.ok ? {} : { reason: result.reason }),
  });
  return lacks;
}

/** The repositories {@link findEmbeddingProfilesLackingKey} reads. */
export interface EmbeddingProfileKeyRepos extends ProfileKeyRepos {
  embeddingProfiles: { findAll(): Promise<EmbeddingProfile[]> };
}

/** Every stored embedding profile that needs an API key it does not have. */
export async function findEmbeddingProfilesLackingKey(
  repos: EmbeddingProfileKeyRepos,
): Promise<EmbeddingProfile[]> {
  const profiles = await repos.embeddingProfiles.findAll();
  const lacking: EmbeddingProfile[] = [];
  for (const profile of profiles) {
    if (await embeddingProfileLacksKey(repos, profile)) lacking.push(profile);
  }
  logger.debug('[Embedding] Listed the embedding profiles waiting for an API key', {
    context: LOG_CONTEXT,
    profiles: profiles.length,
    lackingKey: lacking.length,
  });
  return lacking;
}
