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
import { enqueueEmbeddingGenerate } from '@/lib/background-jobs/queue-service';
import { isEmbeddingProfileReady } from '@/lib/embedding/profile-readiness';
import { schedulePruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status';
import { themeDraftPathTester } from '@/lib/themes/drafts/location';
import { oweWhileHeld } from '@/lib/process/deferred-work';
import { createKeyedCoalescer } from '@/lib/utils/coalesce-by-key';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:EmbeddingScheduler');

/**
 * Store-wide passes, coalesced per mount: one running and one queued behind
 * it. A pass reads every link and chunk row of the store, so a burst of
 * writes (a Search & Replace rewriting hundreds of documents in one store)
 * that each asked for one must not start one each (#442).
 */
const coalescePass = createKeyedCoalescer('mount-index.embeddingPass');

/**
 * Enqueue embedding jobs for all un-embedded chunks in a mount point.
 *
 * Requests for the same mount coalesce: one made while a pass is running is
 * served by the next pass, which starts once that one ends and so sees the
 * caller's write. Every caller of one pass gets its count.
 *
 * Finds all chunks without embeddings, determines the user's default
 * embedding profile, and enqueues an EMBEDDING_GENERATE job for each.
 *
 * While the instance is locked the pass is kept for the unlock, and the answer is 0.
 *
 * @param mountPointId - The mount point whose chunks need embedding
 */
export function enqueueEmbeddingJobsForMountPoint(mountPointId: string): Promise<number> {
  if (oweWhileHeld(`embedding pass:${mountPointId}`, () => enqueueEmbeddingJobsForMountPoint(mountPointId))) {
    return Promise.resolve(0);
  }
  return coalescePass(mountPointId, async () => {
    logger.debug('Store embedding pass starting', { mountPointId });
    const enqueued = await runEmbeddingPass(mountPointId);
    // A pass follows a write to the store, which may have retired chunks;
    // their embedding status rows go too (#624). Debounced instance-wide (#703).
    void schedulePruneEmbeddingStatus();
    return enqueued;
  });
}

async function runEmbeddingPass(mountPointId: string): Promise<number> {
  const repos = getRepositories();

  // Per-document `embed:false` policy is the single steady-state enforcement
  // point for embeddings: this scheduler both (a) skips enqueueing for blocked
  // links and (b) erases any vectors a blocked link still carries (e.g. the
  // flag flipped after the doc was already embedded). Build the allow map and
  // the blocked-link set up front from the link rows.
  //
  // A theme draft's files (`Themes/` in Quilltap General) are blocked the
  // same way, whatever their policy says: a theme is not knowledge. The
  // chunker already declines them; this is the backstop for chunks any
  // other path made.
  const links = await repos.docMountFileLinks.findByMountPointId(mountPointId);
  const isDraftPath = await themeDraftPathTester(mountPointId);
  const allowEmbedByLink = new Map<string, boolean>();
  const blockedLinkIds: string[] = [];
  for (const link of links) {
    const allowed = link.allowEmbed && !isDraftPath(link.relativePath);
    allowEmbedByLink.set(link.id, allowed);
    if (!allowed) blockedLinkIds.push(link.id);
  }

  // Erase lingering embeddings for blocked links (NULL, don't delete — chunk
  // text survives and re-embedding is possible if the flag flips back). The
  // repository invalidates the mount-chunk cache for any link it actually
  // clears, so freshly-NULLed vectors don't linger in memory.
  for (const linkId of blockedLinkIds) {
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

  // Find chunks without embeddings for this mount point, skipping any whose
  // link is `embed:false` (a link absent from the map — e.g. a chunk whose link
  // row was just deleted — defaults to allowed, preserving prior behaviour).
  // Only the ids are read: a pass follows every write to the store, and
  // decoding the vectors of every chunk that already has one, each time, is
  // what a burst of writes could not afford.
  const unembeddedChunks = (await repos.docMountChunks.findUnembeddedByMountPointId(mountPointId))
    .filter(chunk => allowEmbedByLink.get(chunk.linkId) !== false);

  if (unembeddedChunks.length === 0) {
    return 0;
  }

  // The **default** embedding profile, and only the default: every vector in
  // the instance — memories, conversation chunks, help docs, mount chunks —
  // must come from the same profile, or semantic search silently compares
  // apples to oranges. No fallback to an arbitrary profile: with no default
  // marked, these chunks wait (the startup reconcile re-enqueues them once
  // one is configured), exactly as memories do.
  const profiles = await repos.embeddingProfiles.findAll();
  const defaultProfile = profiles.find(p => p.isDefault);

  if (!defaultProfile) {
    logger.warn('No default embedding profile configured, skipping mount chunk embedding', {
      mountPointId,
      unembeddedCount: unembeddedChunks.length,
    });
    return 0;
  }

  // An unfitted Built-in profile would fail every job; its first fit enqueues
  // a full reindex, which covers these chunks.
  if (!(await isEmbeddingProfileReady(defaultProfile, repos))) {
    logger.debug('Mount chunks wait for the Built-in vocabulary to be fitted', {
      mountPointId,
      unembeddedCount: unembeddedChunks.length,
    });
    return 0;
  }

  // Get the user ID (single-user system — use the first user)
  const users = await repos.users.findAll();
  const userId = users[0]?.id;

  if (!userId) {
    logger.warn('No user found, skipping mount chunk embedding', { mountPointId });
    return 0;
  }

  logger.info('Enqueuing embedding jobs for mount chunks', {
    mountPointId,
    chunkCount: unembeddedChunks.length,
    profileId: defaultProfile.id,
    profileName: defaultProfile.name,
  });

  let enqueued = 0;

  for (const chunk of unembeddedChunks) {
    try {
      const result = await enqueueEmbeddingGenerate({
        entityType: 'MOUNT_CHUNK',
        entityId: chunk.id,
        profileId: defaultProfile.id,
      });

      if (result.isNew) {
        enqueued++;
      }
    } catch (error) {
      logger.warn('Failed to enqueue embedding job for mount chunk', {
        chunkId: chunk.id,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('Embedding job enqueueing complete', {
    mountPointId,
    totalChunks: unembeddedChunks.length,
    enqueued,
  });

  return enqueued;
}
