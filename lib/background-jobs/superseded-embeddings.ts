/**
 * What a full re-embedding clears before it starts over.
 *
 * It runs in the job child, so everything it writes lands when the job commits,
 * after all it has read. A write that names no rows ("every job", "every vector")
 * then also takes what was queued or embedded meanwhile, which the job never saw
 * and does not make again. So the rule is: **a job's bulk write names the rows
 * the job read, or takes only what is older than the job.** The jobs of other
 * profiles go whatever their date, because nothing of a re-embedding lands unless
 * its profile is still the default (`embeddingProfiles.requireStillDefault`,
 * which its handler asks first).
 *
 * The one door for these writes; `job-bulk-writes.test.ts` fails on another.
 *
 * @module background-jobs/superseded-embeddings
 */

import { pruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { UNFINISHED } from '@/lib/schemas/job-status-sets';
import type { BackgroundJob } from '@/lib/schemas/types';

const log = logger.child({ module: 'background-jobs:superseded-embeddings' });

/**
 * Clear what a full re-embedding for `profileId` replaces, whatever unfinished
 * status it has: retried or resumed later, it would do its part again. Deleted
 * and not marked DEAD, which the Tasks Queue shows as jobs that gave up (#394).
 * A running one's late completion then changes nothing. A job held for an API
 * key goes too: its row is queued again, held or not.
 */
export async function clearSupersededEmbeddings(job: BackgroundJob, profileId: string): Promise<void> {
  const repos = getRepositories();
  const olderThan = job.createdAt;

  // Of this profile, the jobs from before this one: a later one may be for a row
  // the job does not read. The date is the job's and not that of its first read,
  // since a job and its row can commit together, some time after the job was dated.
  await repos.backgroundJobs.deleteByTypesAndStatuses(['EMBEDDING_GENERATE'], UNFINISHED, { olderThan });
  // Of any other profile, whenever they were queued: a re-embedding for the
  // default before this one may have ended after this one was asked for.
  await repos.backgroundJobs.deleteByTypesAndStatuses(['EMBEDDING_GENERATE'], UNFINISHED, { exceptProfileId: profileId });

  // So is whatever would redo the whole corpus and was asked for before this
  // job: retried or resumed later, it would turn every vector back to its own
  // profile, or shorten them to its size. Only older ones go, so this job and
  // a newer request stay. A refit of this same profile stays too, because
  // nothing else fits its vocabulary. A refit of another profile queued with
  // `triggerReindex: false`, which only POST /api/v1/system/jobs can do, goes
  // as well although it would only rebuild that profile's vocabulary: making
  // that profile the default queues a refit again.
  await repos.backgroundJobs.deleteByTypesAndStatuses(
    ['EMBEDDING_REINDEX_ALL', 'EMBEDDING_REAPPLY_PROFILE'],
    UNFINISHED,
    { olderThan },
  );
  await repos.backgroundJobs.deleteByTypesAndStatuses(
    ['EMBEDDING_REFIT'],
    UNFINISHED,
    { olderThan, exceptProfileId: profileId },
  );

  // Rows for chunks that are gone and profiles that are deleted first, so
  // the re-embedding marks only rows a job will pick up (#624).
  await pruneEmbeddingStatus(repos);
  await repos.embeddingStatus.markAllPendingByProfileId(profileId, { olderThan });
  log.debug('Cleared what a full re-embedding replaces', { jobId: job.id, profileId, olderThan });
}

/**
 * Clear the later jobs of the rows a full re-embedding read, just before it
 * inserts its own for them: a restore's scan queues thousands, and each row
 * would be embedded twice. The new job reads the row's text when it runs.
 */
export async function takeOverEmbeddingJobs(job: BackgroundJob, profileId: string, entityIds: readonly string[]): Promise<void> {
  if (entityIds.length === 0) return;
  await getRepositories().backgroundJobs.deleteByTypesAndStatuses(['EMBEDDING_GENERATE'], UNFINISHED, { ofProfile: { profileId, entityIds } });
  log.debug('New jobs take the place of those queued meanwhile for the same rows', { jobId: job.id, profileId, rows: entityIds.length });
}

/**
 * Clear the vectors of these help pages and of their sections. Together: one job
 * writes both, and it skips a section that still has a vector.
 */
export async function clearHelpDocVectors(docIds: readonly string[]): Promise<void> {
  const repos = getRepositories();
  await repos.helpDocs.clearEmbeddings(docIds);
  await repos.helpDocChunks.clearEmbeddingsForDocs(docIds);
  log.debug('Cleared the vectors of the help pages', { pages: docIds.length });
}
