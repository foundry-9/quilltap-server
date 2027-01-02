/**
 * The one way to ask for a full re-embed, and for one by hand of what does not fit.
 *
 * `EMBEDDING_REINDEX_ALL` clears the help pages' vectors and queues every row.
 * For a Built-in (TF-IDF) profile whose vocabulary is not fitted that empties
 * help search and makes nothing, since each of those jobs ends quietly until
 * there is a vocabulary. Such a profile is fitted first, and the refit queues
 * the re-embed itself. With no memories there is nothing to fit, so nothing is
 * queued and the vectors stay: the refit check at start-up, in the daily
 * maintenance and after a memory is saved by hand asks again once there are some.
 *
 * `reembed-door.test.ts` fails on a full re-embed queued without this module.
 *
 * @module background-jobs/reembed-all
 */

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { invalidateAllEmbeddings } from '@/lib/embedding/embedding-service';
import { isEmbeddingProfileReady } from '@/lib/embedding/profile-readiness';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { EmbeddingProfile } from '@/lib/schemas/types';
import { enqueueEmbeddingRefit, enqueueEmbeddingReindexAll } from './queue-service';

const log = logger.child({ module: 'background-jobs:reembed-all' });

export type FullReembed =
  | { queued: 'refit' | 'reindex'; jobId: string; invalidatedCount: number }
  /** An unfitted Built-in profile and no memories to fit it on. Nothing was changed. */
  | { queued: 'nothing'; jobId: null; invalidatedCount: 0 };

/** Which job re-embeds everything with `profile`. Throws when the vocabulary or the memories cannot be read. */
async function jobFor(profile: Pick<EmbeddingProfile, 'id' | 'provider'>, refitBuiltin: boolean): Promise<FullReembed['queued']> {
  if (profile.provider !== 'BUILTIN') return 'reindex';
  // A failed read is not "no vocabulary", nor "no memories".
  return withStrictRepositoryFailures(async () => {
    const repos = getRepositories();
    const fitted = await isEmbeddingProfileReady(profile, repos);
    if (fitted && !refitBuiltin) return 'reindex';
    const { total } = await repos.memories.countCorpusSince(null);
    if (total > 0) return 'refit';
    return fitted ? 'reindex' : 'nothing';
  });
}

/**
 * Queue the re-embedding of everything with `profile`, which the caller knows
 * to be the default one. Its status rows are marked pending first, so that the
 * count of what is left is right from the start.
 *
 * `refitBuiltin`: fit a Built-in vocabulary again although there is one, for a
 * change of what the profile produces.
 */
export async function queueFullReembed(
  profile: Pick<EmbeddingProfile, 'id' | 'provider'>,
  { refitBuiltin = false }: { refitBuiltin?: boolean } = {},
): Promise<FullReembed> {
  const queued = await jobFor(profile, refitBuiltin);
  if (queued === 'nothing') {
    log.info('No full re-embed queued: the Built-in profile has no vocabulary, and there are no memories to fit one on', {
      profileId: profile.id,
    });
    return { queued, jobId: null, invalidatedCount: 0 };
  }

  const invalidatedCount = await invalidateAllEmbeddings(profile.id);
  const jobId = queued === 'refit'
    ? await enqueueEmbeddingRefit({ profileId: profile.id, triggerReindex: true })
    : await enqueueEmbeddingReindexAll({ profileId: profile.id });
  log.debug('Queued a full re-embed', { profileId: profile.id, provider: profile.provider, queued, refitBuiltin, jobId, invalidatedCount });
  return { queued, jobId, invalidatedCount };
}

/**
 * Queue the re-embedding of only the rows whose vector is not of the profile's
 * size. It clears nothing, and the jobs mark the status rows of what they take.
 */
export async function queueMismatchedReembed(profileId: string): Promise<string> {
  const jobId = await enqueueEmbeddingReindexAll({ profileId, scope: 'mismatched-dim' });
  log.debug('Queued a re-embed of the vectors of another size', { profileId, jobId });
  return jobId;
}
