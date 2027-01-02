/**
 * Embedding jobs that wait for an API key (#648).
 *
 * An `EMBEDDING_GENERATE` job whose profile needs a key and has none
 * (`embeddingProfileLacksKey`) can only fail, and each failure used to be
 * retried until the job was DEAD: after a restore into another instance,
 * which brings profiles back without their keys, the first thing the user saw
 * was a failure count and the log filled with warnings. Such a job is written
 * `HELD` instead (by `enqueueEmbeddingGenerate`, `enqueueEmbeddingGenerateMany`
 * and the reindex fan-out), and a job that finds the key gone when it runs
 * puts itself back in the queue held. Saving a key releases them:
 * {@link releaseEmbeddingJobsAwaitingKey} runs after a key is stored, changed,
 * switched on, imported or attached to a profile. A key that is switched off
 * is no key.
 *
 * @module background-jobs/embedding-key-hold
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publishRealtime } from '@/lib/realtime/bus';
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key';
import { ensureProcessorRunning } from './processor';

const LOG_CONTEXT = 'background-jobs.embedding-key-hold';

/**
 * Of the given embedding profile ids, those whose profile needs an API key
 * and has none. A profile that is not found is not in the answer (its jobs
 * run and fail as before), and neither is one whose check fails: a job that
 * runs needlessly is retried, a job held needlessly waits for a key that may
 * never be saved.
 */
export async function embeddingProfilesAwaitingKey(profileIds: Iterable<string>): Promise<Set<string>> {
  const awaiting = new Set<string>();
  const repos = getRepositories();
  for (const profileId of new Set(profileIds)) {
    try {
      const profile = await repos.embeddingProfiles.findById(profileId);
      if (profile && (await embeddingProfileLacksKey(repos, profile))) {
        awaiting.add(profileId);
      }
    } catch (error) {
      logger.warn('[EmbeddingKeyHold] Could not check the embedding profile\'s key; the job is queued to run', {
        context: LOG_CONTEXT,
        profileId,
        error: getErrorMessage(error),
      });
    }
  }
  return awaiting;
}

/** Whether the profile's jobs must go on waiting: it has no key, or its key could not be read. */
async function stillLacksKey(
  repos: ReturnType<typeof getRepositories>,
  profile: Parameters<typeof embeddingProfileLacksKey>[1],
): Promise<boolean> {
  try {
    return await embeddingProfileLacksKey(repos, profile);
  } catch (error) {
    logger.warn('[EmbeddingKeyHold] Could not read the embedding profile\'s key; its jobs stay held', {
      context: LOG_CONTEXT,
      profileId: profile.id,
      error: getErrorMessage(error),
    });
    return true;
  }
}

/**
 * Release the embedding jobs held for a key, for every embedding profile that
 * now has the key it needs (or needs none): HELD becomes PENDING, scheduled
 * now. Run in the parent after anything that can give a profile its key: an
 * API key created, changed, switched on or imported, the key association
 * sweep, an embedding profile saved with a key. A profile whose key cannot be
 * read keeps its jobs held and does not stop the others. Returns how many jobs
 * were released. Never throws.
 */
export async function releaseEmbeddingJobsAwaitingKey(): Promise<number> {
  try {
    const repos = getRepositories();
    const profiles = await repos.embeddingProfiles.findAll();
    let released = 0;
    const releasedFor: string[] = [];
    for (const profile of profiles) {
      if (await stillLacksKey(repos, profile)) continue;
      const count = await repos.backgroundJobs.markHeldReleasedForPayload('EMBEDDING_GENERATE', 'profileId', profile.id);
      if (count > 0) {
        released += count;
        releasedFor.push(profile.id);
      }
    }
    if (released === 0) {
      logger.debug('[EmbeddingKeyHold] No embedding jobs were waiting for a key that is now saved', {
        context: LOG_CONTEXT,
        profiles: profiles.length,
      });
      return 0;
    }
    logger.info('[EmbeddingKeyHold] Released embedding jobs that were waiting for an API key', {
      context: LOG_CONTEXT,
      released,
      profileIds: releasedFor,
    });
    publishRealtime('jobs');
    ensureProcessorRunning();
    return released;
  } catch (error) {
    logger.warn('[EmbeddingKeyHold] Failed to release embedding jobs waiting for an API key', {
      context: LOG_CONTEXT,
      error: getErrorMessage(error),
    });
    return 0;
  }
}
