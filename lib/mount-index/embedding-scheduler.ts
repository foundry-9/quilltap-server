/**
 * Mount Index Embedding Scheduler
 *
 * Enqueues EMBEDDING_GENERATE background jobs for document mount chunks
 * that don't yet have embeddings. Uses the same embedding infrastructure
 * as memories and conversation chunks.
 *
 * @module mount-index/embedding-scheduler
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import {
  enqueueEmbeddingGenerate,
  enqueueEmbeddingGenerateMany,
  type EnqueueJobOptions,
} from '@/lib/background-jobs/queue-service';
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key';
import { isEmbeddingProfileReady } from '@/lib/embedding/profile-readiness';
import { schedulePruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status';
import { themeDraftPathTester } from '@/lib/themes/drafts/location';
import { oweWhileHeld, trackWork } from '@/lib/process/deferred-work';
import { isJobChild } from '@/lib/process/runtime';
import type { EmbeddingProfile } from '@/lib/schemas/types';
import { UNFINISHED } from '@/lib/schemas/job-status-sets';
import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key';
import { forEachRow } from '@/lib/utils/for-each-row';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:EmbeddingScheduler');

/**
 * Store-wide passes, coalesced per mount: one running and one queued behind
 * it. A pass reads every link and chunk row of the store, so a burst of
 * writes (a Search & Replace rewriting hundreds of documents in one store)
 * that each asked for one must not start one each (#442).
 */
const coalescePass = createKeyedCoalescer('mount-index.embeddingPass');

/** A store's passes run one at a time, whichever rule they go by. */
const onePassAtATime = createKeyedLock('mount-index.embeddingPass');

/** Chunks asked about, and queued, in one statement. A walk gives the event loop its turn between two of them. */
const BATCH = 500;

/** What became of the chunks of one store that have no vector. Together they are all of them. */
export interface StoreVectorCounts {
  mountPointId: string;
  /** Jobs queued, or in a plan the jobs that would be. */
  queued: number;
  /** A job is in hand for these: it waits, also for a retry, runs, is paused, or is held for a key. */
  inQueue: number;
  /** These failed in a way that would come back (`embeddingFailureKind`). */
  permanent: number;
  /** Their file may not be embedded. */
  closed: number;
  /** Tried before without success, and left for a later pass ({@link TriedBeforeRule}). */
  heldBack: number;
  /** The queue could not be read or written for these. */
  failed: number;
}

/** A chunk whose last job used up its attempts on a failure that may pass. */
export interface TriedChunk {
  id: string;
  failedAt: string;
}

/**
 * How a pass that nobody asked for treats the chunks that were tried before: it
 * holds them back, unless the profile has embedded anything since they failed.
 * Without a rule, for a write or a person, they are queued like any other.
 */
export interface TriedBeforeRule {
  /** The ones that may be queued all the same. */
  retry: ReadonlySet<string>;
}

/** The counts of a store, with the chunks that were tried before. */
export interface StoreVectorPass {
  counts: StoreVectorCounts;
  heldBack: TriedChunk[];
  /** How many that were tried before have a job in hand again. */
  triedInQueue: number;
}

const nothingFor = (mountPointId: string): StoreVectorCounts =>
  ({ mountPointId, queued: 0, inQueue: 0, permanent: 0, closed: 0, heldBack: 0, failed: 0 });

/**
 * Enqueue embedding jobs for the un-embedded chunks in a mount point: what
 * follows a write to the store, and what **Scan** asks for.
 *
 * Requests for the same mount coalesce: one made while a pass is running is
 * served by the next pass, which starts once that one ends and so sees the
 * caller's write. Every caller of one pass gets its count.
 *
 * Every chunk without a vector gets a job, but for one whose file may not be
 * embedded, one that failed for good, and one that has a job in hand, which is
 * raised to this request's lane.
 *
 * While the instance is locked the pass is kept for the unlock, and the answer is 0.
 *
 * Rejects, with nothing queued, when the store's files, their failures or the
 * profile cannot be read.
 *
 * @param mountPointId - The mount point whose chunks need embedding
 */
export function enqueueEmbeddingJobsForMountPoint(mountPointId: string): Promise<number> {
  if (oweWhileHeld(`embedding pass:${mountPointId}`, () => enqueueEmbeddingJobsForMountPoint(mountPointId))) {
    return Promise.resolve(0);
  }
  return coalescePass(mountPointId, async () => (await runEmbeddingPass(mountPointId)).counts.queued);
}

/**
 * The pass over one store that nobody asked for (`requeueUnembeddedChunks`): in
 * the lowest lane, and by the rule for chunks that were tried before. It is not
 * coalesced with the ones above, which go by another rule. Without `act` it
 * writes nothing and says what it would queue.
 */
export function passOverStoreVectors(
  mountPointId: string,
  profile: EmbeddingProfile,
  rule: TriedBeforeRule,
  { act }: { act: boolean },
): Promise<StoreVectorPass> {
  if (act) return trackWork(runEmbeddingPass(mountPointId, rule));
  return closedLinksOf(mountPointId).then(closedLinks =>
    settleChunks(mountPointId, closedLinks, profile, async (_waiting, free) => free.length, rule));
}

/**
 * The profile that document chunks are embedded with, or null while there is
 * nothing to embed with.
 *
 * The **default** embedding profile, and only the default: every vector in
 * the instance — memories, conversation chunks, help docs, mount chunks —
 * must come from the same profile, or semantic search silently compares
 * apples to oranges. No fallback to an arbitrary profile: with no default
 * marked, the chunks wait (`lib/startup/requeue-unembedded-chunks.ts` asks for
 * them once there is one), exactly as memories do.
 *
 * An unfitted Built-in profile would fail every job; its first fit enqueues a
 * full reindex, which covers the chunks.
 *
 * Throws when it cannot be read.
 */
export async function profileForStoreVectors(): Promise<EmbeddingProfile | null> {
  return withStrictRepositoryFailures(async () => {
    const repos = getRepositories();
    const profile = (await repos.embeddingProfiles.findAll()).find(p => p.isDefault);
    return profile && (await isEmbeddingProfileReady(profile, repos)) ? profile : null;
  });
}

/**
 * The links of a store whose chunks get no vector: closed by their own policy
 * (`embed: false`), or a theme draft's file (`Themes/` in Quilltap General),
 * since a theme is not knowledge. The chunker already declines those; this is
 * the backstop for chunks any other path made.
 *
 * Throws when they cannot be read: "none is closed" would send the text of a
 * closed file to the provider.
 */
async function closedLinksOf(mountPointId: string): Promise<Set<string>> {
  const { links, isDraftPath } = await withStrictRepositoryFailures(async () => ({
    links: await getRepositories().docMountFileLinks.findByMountPointId(mountPointId),
    isDraftPath: await themeDraftPathTester(mountPointId),
  }));
  return new Set(links.filter(link => !link.allowEmbed || isDraftPath(link.relativePath)).map(link => link.id));
}

/** `rule` is given for a pass nobody asked for. */
async function runEmbeddingPass(mountPointId: string, rule?: TriedBeforeRule): Promise<StoreVectorPass> {
  return onePassAtATime(mountPointId, async () => {
    logger.debug('Store embedding pass starting', { mountPointId, unasked: rule !== undefined });
    const result = await enforceAndQueue(mountPointId, rule);
    // A pass follows a write to the store, which may have retired chunks;
    // their embedding status rows go too (#624). Debounced instance-wide (#703).
    void schedulePruneEmbeddingStatus();
    return result;
  });
}

async function enforceAndQueue(mountPointId: string, rule?: TriedBeforeRule): Promise<StoreVectorPass> {
  const repos = getRepositories();
  const nothing: StoreVectorPass = { counts: nothingFor(mountPointId), heldBack: [], triedInQueue: 0 };

  // Per-document `embed:false` policy is the single steady-state enforcement
  // point for embeddings: this scheduler both (a) skips enqueueing for blocked
  // links and (b) erases any vectors a blocked link still carries (e.g. the
  // flag flipped after the doc was already embedded).
  const closedLinks = await closedLinksOf(mountPointId);

  // Erase lingering embeddings for blocked links (NULL, don't delete — chunk
  // text survives and re-embedding is possible if the flag flips back). The
  // repository invalidates the mount-chunk cache for any link it actually
  // clears, so freshly-NULLed vectors don't linger in memory.
  for (const linkId of closedLinks) {
    try {
      await repos.docMountChunks.clearEmbeddingsByLinkId(linkId);
    } catch (error) {
      logger.warn('Failed to clear embeddings for embed:false link', {
        mountPointId,
        linkId,
        error: getErrorMessage(error),
      });
    }
  }

  const profile = await profileForStoreVectors();
  if (!profile) {
    logger.debug('No embedding is set up yet, so the store\'s chunks wait for their vectors', { mountPointId });
    return nothing;
  }

  // Get the user ID (single-user system — use the first user)
  const users = await repos.users.findAll();
  if (!users[0]?.id) {
    logger.warn('No user found, skipping mount chunk embedding', { mountPointId });
    return nothing;
  }

  const options: EnqueueJobOptions = rule ? { lane: 'backfill' } : {};
  const result = await settleChunks(mountPointId, closedLinks, profile, async (waiting, free) => {
    // The lowest lane raises no job, so only a request that somebody made names the ones that wait.
    const payloads = [...(rule ? [] : waiting), ...free]
      .map(entityId => ({ entityType: 'MOUNT_CHUNK' as const, entityId, profileId: profile.id }));
    if (!isJobChild()) return (await enqueueEmbeddingGenerateMany(payloads, options)).length;
    // A job asks one by one: a later request in the same job sees a job it
    // created by `create` (the queued-job overlay), and not one of a batch.
    let created = 0;
    await forEachRow(payloads, async (payload) => {
      if ((await enqueueEmbeddingGenerate(payload, options)).isNew) created++;
    });
    return created;
  }, rule);
  const { counts } = result;
  if (counts.queued > 0 || counts.failed > 0) {
    logger.info('Embedding jobs queued for document chunks', { ...counts, profileId: profile.id });
  } else {
    logger.debug('No embedding job to queue for the store', { ...counts });
  }
  return result;
}

/**
 * Sort the chunks of a store that have no vector, and hand the ones that need a
 * job to `take`, a batch at a time, beside the ones whose job waits. `take`
 * answers how many it queued. Only ids are read: a pass follows every write to
 * the store, and decoding the vectors of every chunk that already has one, each
 * time, is what a burst of writes could not afford.
 *
 * Throws when the chunks or their failures cannot be read.
 */
async function settleChunks(
  mountPointId: string,
  closedLinks: ReadonlySet<string>,
  profile: EmbeddingProfile,
  take: (waiting: string[], free: string[]) => Promise<number>,
  rule?: TriedBeforeRule,
): Promise<StoreVectorPass> {
  const repos = getRepositories();
  const counts = nothingFor(mountPointId);
  const result: StoreVectorPass = { counts, heldBack: [], triedInQueue: 0 };
  // A link that is not in the store any more (a chunk whose link row was just
  // deleted) closes nothing.
  const missing = await repos.docMountChunks.findUnembeddedByMountPointId(mountPointId);
  const open = missing.filter(chunk => !closedLinks.has(chunk.linkId));
  counts.closed = missing.length - open.length;
  if (open.length === 0) return result;

  const failures = new Map((await repos.embeddingStatus.findFailures('MOUNT_CHUNK', profile.id))
    .map(failure => [failure.entityId, failure]));
  // A chunk's text never changes under its id, so one that failed for good
  // would fail again.
  const wanted = open.filter(chunk => failures.get(chunk.id)?.kind !== 'permanent').map(chunk => chunk.id);
  counts.permanent = open.length - wanted.length;
  if (wanted.length === 0) return result;

  // One that failed because nothing was set up was never sent anywhere.
  const anyTried = rule !== undefined && wanted.some(id => failures.get(id)?.kind === 'passing');
  const lastSuccessAt = anyTried ? await repos.embeddingStatus.findLastSuccessAt(profile.id) : null;
  const triedAt = (id: string): string | null => {
    const failure = rule && failures.get(id);
    if (failure?.kind !== 'passing') return null;
    return lastSuccessAt !== null && lastSuccessAt > failure.failedAt ? null : failure.failedAt;
  };

  const batches = Array.from({ length: Math.ceil(wanted.length / BATCH) }, (_, i) => wanted.slice(i * BATCH, (i + 1) * BATCH));
  await forEachRow(batches, async (ids) => {
    try {
      const { inHand, waiting } = await jobsInHand(ids, profile);
      const free: string[] = [];
      const heldBack: TriedChunk[] = [];
      for (const id of ids) {
        const failedAt = triedAt(id);
        if (inHand.has(id)) {
          if (failedAt !== null) result.triedInQueue++;
        } else if (failedAt !== null && !rule?.retry.has(id)) {
          heldBack.push({ id, failedAt });
        } else {
          free.push(id);
        }
      }
      const queued = free.length + waiting.length > 0 ? await take(waiting, free) : 0;
      counts.queued += queued;
      counts.heldBack += heldBack.length;
      counts.inQueue += ids.length - queued - heldBack.length;
      result.heldBack.push(...heldBack);
    } catch (error) {
      counts.failed += ids.length;
      logger.warn('Failed to queue embedding jobs for document chunks', {
        mountPointId,
        chunks: ids.length,
        error: getErrorMessage(error),
      });
    }
  });
  return result;
}

/**
 * Of these chunks, the ones with a job in hand, and of those the ones whose job
 * waits to run for the first time. The job's row says so and not the status row,
 * which stands as PENDING when its job was lost. A job that failed and waits for
 * its retry is in hand, and so is one the operator paused. One held for an API key
 * is while the key is missing.
 */
async function jobsInHand(
  chunkIds: string[],
  profile: EmbeddingProfile,
): Promise<{ inHand: Set<string>; waiting: string[] }> {
  const repos = getRepositories();
  const jobs = await repos.backgroundJobs.findAbsorbers('EMBEDDING_GENERATE', UNFINISHED, {
    payloadField: 'entityId',
    payloadValues: chunkIds,
  });
  const heldStands = jobs.some(job => job.status === 'HELD') && await embeddingProfileLacksKey(repos, profile);
  const standing = jobs.filter(job => job.status !== 'HELD' || heldStands);
  const chunksOf = (list: typeof jobs) => new Set(list.map(job => (job.payload as { entityId: string }).entityId));
  return {
    inHand: chunksOf(standing),
    waiting: [...chunksOf(standing.filter(job => job.status === (heldStands ? 'HELD' : 'PENDING')))],
  };
}
