/**
 * Embedding Reindex All Job Handler
 *
 * Handles EMBEDDING_REINDEX_ALL background jobs — a full embedding swap.
 * Re-embeds everything in the system:
 * 1. Help docs (first priority — needed for help search)
 * 2. Character memories
 * 3. Conversation chunks (Scriptorium)
 * 4. Document mount chunks (Scriptorium document stores)
 *
 * This is triggered after:
 * - TF-IDF vocabulary refit (for BUILTIN provider)
 * - Embedding provider/model change, or a different profile becoming default
 * - The startup dimension reconcile finding non-conforming vectors
 * - Manual reindex from the UI
 *
 * Stale chats are NOT skipped in the conversation-chunk phase — conversation-
 * chunk embeddings are never cold-tiered (see
 * `lib/background-jobs/maintenance/collapse-stale-chat-caches.ts`), so a
 * stale chat's chunks are re-embedded exactly like any other chat's.
 *
 * Either scope runs only for the default profile. One whose profile was replaced
 * while the job waited ends with nothing changed. When it is replaced while the
 * job runs, the commit fails with nothing changed, and the next attempt ends so.
 *
 * Document chunks whose file may not be embedded are left out in either scope, and
 * lose the vector they still have: one of another width would be found again by
 * the dimension reconcile at every start.
 *
 * A failed read of the memories fails the job, with nothing changed. One of the
 * help pages, of a chat's chunks or of a store's chunks costs those alone,
 * because a store database that is away must not cost the memories their
 * vectors. What was left out is not queued again by this job, so its last line
 * is then a warning that names it.
 *
 * In `mismatched-dim` scope, entities already marked FAILED for this profile
 * are skipped too — those are deterministic failures (oversize, over-context,
 * NaN inputs), and re-enqueueing them on every reconcile would re-pay for the
 * same guaranteed error. A document chunk that has no vector is not this scope's
 * either: `lib/startup/requeue-unembedded-chunks.ts` asks for it.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { newJobRow, type EmbeddingReindexAllPayload } from '../queue-service';
import { ensureProcessorRunning } from '../processor';
import { clearHelpDocVectors, clearSupersededEmbeddings, takeOverEmbeddingJobs } from '../superseded-embeddings';
import { syncHelpDocs } from '@/lib/help/help-doc-sync';
import { memoryIndex } from '@/lib/memory/index-store';
import { getErrorMessage } from '@/lib/error-utils';
import { skippedIds } from '@/lib/database/repositories/every-row';
import { isReadFailure } from '@/lib/database/repository-errors';
import { isDefaultEmbeddingProfile } from '@/lib/embedding/default-profile';
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key';
import { chunksToEmbed, dropVectorsOfClosedChunks } from '@/lib/mount-index/chunks-to-embed';

/** Max jobs per batch insert (SQLite variable limit is 999; stay well under). */
const BATCH_SIZE = 200;

/**
 * True if the stored embedding's length matches the active profile's target
 * dim. Treats null / undefined / empty as a mismatch so they get re-embedded.
 *
 * The repository deserializes Float32 BLOBs into number[] (or Float32Array
 * in some paths), so we use Array.length / typed-array.length without
 * touching byteLength.
 */
function embeddingMatchesDim(
  embedding: ArrayLike<number> | null | undefined,
  targetDim: number,
): boolean {
  if (!embedding) return false;
  return embedding.length === targetDim;
}

/**
 * Build a job row ready for batch insert. The whole fan-out is a rebuild, so
 * every row goes to the backfill lane whatever its entity type. `held` writes
 * it HELD until the profile has an API key (#648).
 */
function buildJobRecord(
  payload: Record<string, unknown>,
  held: boolean,
): Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'> {
  return newJobRow('EMBEDDING_GENERATE', payload, { lane: 'backfill', ...(held ? { held: true } : {}) });
}

/** Of the chats or stores that were left out, this many are named. */
const LEFT_OUT_IDS_LOGGED = 20;

/**
 * Handle an embedding reindex all job — full system-wide re-embedding
 */
export async function handleEmbeddingReindexAll(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as EmbeddingReindexAllPayload;
  const repos = getRepositories();
  const scope = payload.scope ?? 'all';

  logger.info('[EmbeddingReindexAll] Starting reindex', {
    context: 'handleEmbeddingReindexAll',
    jobId: job.id,
    profileId: payload.profileId,
    scope,
  });

  // Get the embedding profile
  const profile = await repos.embeddingProfiles.findById(payload.profileId);
  if (!profile) {
    throw new Error(`Embedding profile not found: ${payload.profileId}`);
  }

  // Before anything is deleted or marked: the stored vectors are the default
  // profile's, and the jobs in the queue may be a newer default's.
  if (!(await isDefaultEmbeddingProfile(profile.id))) {
    logger.info('[EmbeddingReindexAll] The profile is not the default; nothing re-embedded', {
      context: 'handleEmbeddingReindexAll',
      jobId: job.id,
      profileId: payload.profileId,
      scope,
    });
    return;
  }

  // And again when the job commits. The re-embedding for a newer default may have
  // queued and embedded by then, and this one would undo that.
  await repos.embeddingProfiles.requireStillDefault(profile.id);

  // A profile that needs an API key and has none (a restore into another
  // instance leaves keys out) gets its embedding jobs written HELD, not run
  // and retried to DEAD; saving a key releases them (#648).
  const awaitingKey = await embeddingProfileLacksKey(repos, profile);

  // For partial scope, we need a target dim to compare against. Prefer the
  // Matryoshka truncation; fall back to the profile's raw dim. BUILTIN
  // profiles have neither and don't have a fixed-dim concept, so partial
  // scope is rejected for them.
  let mismatchedTargetDim: number | null = null;
  if (scope === 'mismatched-dim') {
    mismatchedTargetDim = profile.truncateToDimensions ?? profile.dimensions ?? null;
    if (!mismatchedTargetDim || mismatchedTargetDim <= 0) {
      throw new Error(
        `Cannot run mismatched-dim reindex: profile ${profile.id} has no truncateToDimensions or dimensions set. Use scope='all' instead.`,
      );
    }
  }

  // Drop the document mount chunk cache — partial scope still benefits from
  // a clean cache because some of the underlying chunk vectors may change.
  const { invalidateAll } = await import('@/lib/mount-index/mount-chunk-cache');
  invalidateAll();

  // For full scope only: clear the jobs and marks this one replaces. None of
  // it is safe in partial scope because it would also wipe correctly-sized
  // entries that we want to keep.
  if (scope === 'all') await clearSupersededEmbeddings(job, payload.profileId);

  // Collect all job records, then batch-insert them at the end.
  const jobRecords: Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'>[] = [];
  let helpDocCount = 0;
  let memoryCount = 0;
  let chunkCount = 0;
  let mountChunkCount = 0;
  let helpDocsSkipped = 0;
  let memoriesSkipped = 0;
  let chunksSkipped = 0;
  let mountChunksSkipped = 0;
  let mountChunksClosed = 0;
  let failedSkipped = 0;
  /** What could not be read, so that nothing was queued for it. */
  const leftOut: Array<{ part: string; count?: number; ids?: string[] }> = [];

  // In mismatched-dim scope, entities that can never be embedded are excluded
  // per entity type; one that failed for a passing reason is tried again. Loaded lazily so 'all' scope pays nothing.
  const failedIdsFor = async (
    entityType: 'MEMORY' | 'CONVERSATION_CHUNK' | 'HELP_DOC' | 'MOUNT_CHUNK',
  ): Promise<Set<string>> =>
    scope === 'mismatched-dim'
      ? repos.embeddingStatus.listUnembeddableEntityIds(entityType, payload.profileId)
      : new Set<string>();

  /**
   * Take each chat or store in turn. One whose chunks cannot be read is noted
   * and the next is taken; an error that is not about a read is thrown.
   */
  const forEachOwner = async (part: string, ownerIds: readonly string[], work: (id: string) => Promise<void>): Promise<void> => {
    const unread: string[] = [];
    for (const id of ownerIds) {
      try {
        await work(id);
      } catch (error) {
        if (!isReadFailure(error)) throw error;
        unread.push(id);
      }
    }
    if (unread.length > 0) leftOut.push({ part, count: unread.length, ids: unread.slice(0, LEFT_OUT_IDS_LOGGED) });
  };

  /**
   * Queue one EMBEDDING_GENERATE job per row, skipping rows whose vector
   * already matches the target dimension (mismatched-dim scope only) and rows
   * in `failedIds`. `extra` supplies the per-entity payload fields beyond
   * entityType / entityId / profileId. Returns the per-call tallies; the
   * shared `failedSkipped` counter is bumped in place.
   */
  const enqueue = <T extends { id: string; embedding?: ArrayLike<number> | null }>(
    entityType: 'MEMORY' | 'CONVERSATION_CHUNK' | 'HELP_DOC' | 'MOUNT_CHUNK',
    rows: readonly T[],
    failedIds: Set<string>,
    extra: (row: T) => Record<string, unknown> = () => ({}),
  ): { enqueued: number; skippedDim: number } => {
    let enqueued = 0;
    let skippedDim = 0;
    for (const row of rows) {
      if (scope === 'mismatched-dim' && embeddingMatchesDim(row.embedding, mismatchedTargetDim!)) {
        skippedDim++;
        continue;
      }
      if (failedIds.has(row.id)) {
        failedSkipped++;
        continue;
      }
      jobRecords.push(buildJobRecord({
        entityType,
        entityId: row.id,
        ...extra(row),
        profileId: payload.profileId,
      }, awaitingKey));
      enqueued++;
    }
    return { enqueued, skippedDim };
  };

  // ============================================================================
  // Phase 1: Help docs (highest priority — embed first)
  // ============================================================================
  try {
    // Sync help docs from disk to DB first
    const syncResult = await syncHelpDocs();
    logger.info('[EmbeddingReindexAll] Help docs synced from disk', {
      context: 'handleEmbeddingReindexAll',
      created: syncResult.created,
      updated: syncResult.updated,
      unchanged: syncResult.unchanged,
      deleted: syncResult.deleted,
      totalOnDisk: syncResult.totalOnDisk,
    });

    // Get all help docs and enqueue embeddings
    const { rows: allHelpDocs } = await repos.helpDocs.readEvery();

    // For full scope, clear the embeddings of these help docs up front so the
    // re-embedding pass writes into a known-empty column. Partial scope
    // keeps any matching-dim rows so they don't briefly disappear from
    // help search.
    if (scope === 'all') await clearHelpDocVectors(allHelpDocs.map((doc) => doc.id));

    const failedHelpDocIds = await failedIdsFor('HELP_DOC');
    const helpDocs = enqueue('HELP_DOC', allHelpDocs, failedHelpDocIds);
    helpDocCount += helpDocs.enqueued;
    helpDocsSkipped += helpDocs.skippedDim;
  } catch (error) {
    logger.error('[EmbeddingReindexAll] Failed to process help docs', {
      context: 'handleEmbeddingReindexAll',
      error: getErrorMessage(error),
    });
    // Continue with memories and chunks even if help docs fail
    leftOut.push({ part: 'help pages' });
  }

  // ============================================================================
  // Phase 2: Character memories
  // ============================================================================
  // Enumerate character ids from the memories table itself, NOT the characters
  // repository: `characters.findAll` silently drops characters whose
  // vault is unavailable, and a dropped character's memories would then be
  // left permanently un-re-embedded. Memories are the ground truth here.
  const memoryCharacterIds = await repos.memories.findDistinctCharacterIds();
  // Nothing to clear: the memory index is the rows themselves, and each
  // EMBEDDING_GENERATE rewrites its row's vector through `memoryIndex`; the
  // parent drops a character's cache as each of those batches commits. Until
  // then the cache matches the rows. A search mid-reindex scores the vectors
  // that match the query's length and skips the rest.

  const failedMemoryIds = await failedIdsFor('MEMORY');
  for (const characterId of memoryCharacterIds) {
    const { rows: characterMemories } = await repos.memories.readEveryOfCharacter(characterId);
    const memories = enqueue('MEMORY', characterMemories, failedMemoryIds, (memory) => ({
      characterId: memory.characterId,
    }));
    memoryCount += memories.enqueued;
    memoriesSkipped += memories.skippedDim;
  }

  // ============================================================================
  // Phase 3: Conversation chunks (Scriptorium)
  // ============================================================================
  try {
    // A chat whose own row is damaged still has its chunks.
    const chats = await repos.chats.readEvery();
    const failedChunkIds = await failedIdsFor('CONVERSATION_CHUNK');

    await forEachOwner('conversation chunks', [...chats.rows.map((chat) => chat.id), ...skippedIds(chats.skipped)], async (chatId) => {
      const { rows: chunks } = await repos.conversationChunks.readEveryOfChat(chatId);
      const conversationChunks = enqueue('CONVERSATION_CHUNK', chunks, failedChunkIds, () => ({ chatId }));
      chunkCount += conversationChunks.enqueued;
      chunksSkipped += conversationChunks.skippedDim;
    });
  } catch (error) {
    logger.error('[EmbeddingReindexAll] Failed to process conversation chunks', {
      context: 'handleEmbeddingReindexAll',
      error: getErrorMessage(error),
    });
    leftOut.push({ part: 'conversation chunks' });
  }

  // ============================================================================
  // Phase 4: Document mount chunks (Scriptorium document stores)
  // ============================================================================
  // Not a frozen store: its index is frozen with it, and its text is sent nowhere.
  // It is searched by the vectors it has, and those of another width are left out
  // (`searchDocumentChunks`). Once it is unfrozen, its scan and the pass over
  // vectors bring it up to date.
  try {
    const stores = await repos.docMountPoints.readEvery();
    const failedMountChunkIds = await failedIdsFor('MOUNT_CHUNK');
    // Whether a damaged store is frozen is not known, and no search can use it.
    if (stores.skipped.length > 0) {
      leftOut.push({ part: 'damaged document stores', count: stores.skipped.length, ids: skippedIds(stores.skipped).slice(0, LEFT_OUT_IDS_LOGGED) });
    }

    const unreadFiles = new Set<string>();
    await forEachOwner('document store chunks', stores.rows.filter((store) => store.enabled).map((store) => store.id), async (mountPointId) => {
      const readAt = new Date().toISOString();
      const { rows } = await repos.docMountChunks.readEveryOfMountPoint(mountPointId);
      const { open: chunks, closed, unread } = await chunksToEmbed(mountPointId, rows);
      await dropVectorsOfClosedChunks(closed, readAt);
      for (const chunk of unread) unreadFiles.add(chunk.linkId);
      mountChunksClosed += closed.length;
      // In partial scope, one with no vector is left to `requeueUnembeddedChunks`,
      // which limits how often a chunk that failed is tried again.
      const theirs = scope === 'all' ? chunks : chunks.filter((chunk) => chunk.embedding && chunk.embedding.length > 0);
      const mountChunks = enqueue('MOUNT_CHUNK', theirs, failedMountChunkIds);
      mountChunkCount += mountChunks.enqueued;
      mountChunksSkipped += mountChunks.skippedDim;
    });
    if (unreadFiles.size > 0) {
      leftOut.push({ part: 'files of document stores whose record is damaged or missing', count: unreadFiles.size, ids: [...unreadFiles].slice(0, LEFT_OUT_IDS_LOGGED) });
    }
  } catch (error) {
    logger.error('[EmbeddingReindexAll] Failed to process document mount chunks', {
      context: 'handleEmbeddingReindexAll',
      error: getErrorMessage(error),
    });
    leftOut.push({ part: 'document store chunks' });
  }

  // ============================================================================
  // Batch insert all jobs
  // ============================================================================
  const totalJobs = jobRecords.length;
  let inserted = 0;

  // Before the inserts, which it would otherwise take.
  if (scope === 'all') {
    await takeOverEmbeddingJobs(job, payload.profileId, jobRecords.map((record) => String(record.payload.entityId)));
  }

  for (let i = 0; i < totalJobs; i += BATCH_SIZE) {
    const batch = jobRecords.slice(i, i + BATCH_SIZE);
    await repos.backgroundJobs.createBatch(batch);
    inserted += batch.length;

    if (inserted % 1000 === 0 || inserted === totalJobs) {
    }
  }

  // Start the processor now that all jobs are enqueued
  ensureProcessorRunning();

  // One line for the fan-out; when the jobs are held it says so and why.
  logger.info(awaitingKey
    ? '[EmbeddingReindexAll] Reindex jobs enqueued, held until the embedding profile has an API key'
    : '[EmbeddingReindexAll] Reindex jobs enqueued', {
    context: 'handleEmbeddingReindexAll',
    heldForApiKey: awaitingKey,
    jobId: job.id,
    profileId: payload.profileId,
    scope,
    targetDim: mismatchedTargetDim,
    helpDocCount,
    memoryCount,
    chunkCount,
    mountChunkCount,
    helpDocsSkipped,
    memoriesSkipped,
    chunksSkipped,
    mountChunksSkipped,
    mountChunksClosed,
    failedSkipped,
    totalEnqueued: totalJobs,
  });

  if (leftOut.length > 0) {
    logger.warn('[EmbeddingReindexAll] The re-embedding could not read everything; nothing was queued for what is named here', {
      context: 'handleEmbeddingReindexAll',
      jobId: job.id,
      profileId: payload.profileId,
      scope,
      leftOut,
    });
  }
}
