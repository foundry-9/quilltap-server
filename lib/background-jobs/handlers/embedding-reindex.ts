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
 * while the job waited ends with nothing changed.
 *
 * In `mismatched-dim` scope, entities already marked FAILED for this profile
 * are skipped too — those are deterministic failures (oversize, over-context,
 * NaN inputs), and re-enqueueing them on every reconcile would re-pay for the
 * same guaranteed error.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { UNFINISHED } from '@/lib/schemas/job-status-sets';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { newJobRow, type EmbeddingReindexAllPayload } from '../queue-service';
import { ensureProcessorRunning } from '../processor';
import { syncHelpDocs } from '@/lib/help/help-doc-sync';
import { memoryIndex } from '@/lib/memory/index-store';
import { getErrorMessage } from '@/lib/error-utils';
import { isDefaultEmbeddingProfile } from '@/lib/embedding/default-profile';
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key';
import { pruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status';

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

  // For full scope only: cancel stale jobs, mark all statuses pending,
  // delete vector stores, and clear help-doc embeddings. None of those are
  // safe in partial scope because they would also wipe correctly-sized
  // entries that we want to keep.
  if (scope === 'all') {
    // Superseded embedding jobs are removed, not marked DEAD: the sweep below
    // re-enqueues their entities, and DEAD is the status the Tasks Queue uses
    // for jobs that gave up — a fresh instance's first provider switch showed a
    // list of them although nothing failed (#394). A still-running one's late
    // markCompleted/markFailed becomes a no-op, as for the memory sweeps.
    // Jobs held for an API key are superseded too: the sweep below queues
    // their entities again, held or not by the profile's key. So are paused
    // ones: resumed later, one would embed for the profile it was queued for.
    const removedCount = await repos.backgroundJobs.deleteByTypesAndStatuses(
      ['EMBEDDING_GENERATE'],
      UNFINISHED,
    );
    logger.debug('[EmbeddingReindexAll] Removed superseded embedding jobs', {
      context: 'handleEmbeddingReindexAll',
      removedCount,
    });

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
      { olderThan: job.createdAt },
    );
    await repos.backgroundJobs.deleteByTypesAndStatuses(
      ['EMBEDDING_REFIT'],
      UNFINISHED,
      { olderThan: job.createdAt, exceptProfileId: payload.profileId },
    );
    logger.debug('[EmbeddingReindexAll] Removed superseded whole-corpus jobs', {
      context: 'handleEmbeddingReindexAll',
      jobId: job.id,
      olderThan: job.createdAt,
    });

    // Rows for chunks that are gone and profiles that are deleted first, so
    // the re-embedding marks only rows a job will pick up (#624).
    await pruneEmbeddingStatus(repos);
    const markedCount = await repos.embeddingStatus.markAllPendingByProfileId(payload.profileId);
  }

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
  let failedSkipped = 0;

  // In mismatched-dim scope, entities that can never be embedded are excluded
  // per entity type; one that failed for a passing reason is tried again. Loaded lazily so 'all' scope pays nothing.
  const failedIdsFor = async (
    entityType: 'MEMORY' | 'CONVERSATION_CHUNK' | 'HELP_DOC' | 'MOUNT_CHUNK',
  ): Promise<Set<string>> =>
    scope === 'mismatched-dim'
      ? repos.embeddingStatus.listUnembeddableEntityIds(entityType, payload.profileId)
      : new Set<string>();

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
    const allHelpDocs = await repos.helpDocs.findAll();

    // For full scope, clear all help-doc embeddings up front so the
    // re-embedding pass writes into a known-empty column. Partial scope
    // keeps any matching-dim rows so they don't briefly disappear from
    // help search.
    if (scope === 'all') {
      await repos.helpDocs.clearAllEmbeddings();
      // Section vectors are written by the same HELP_DOC job as the
      // whole-document one, so they clear together — otherwise the re-embed
      // pass would skip every chunk that still had a (stale-profile) vector.
      await repos.helpDocChunks.clearAllEmbeddings();
    }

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
    const characterMemories = await repos.memories.findByCharacterId(characterId);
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
    const chats = await repos.chats.findAll();
    const failedChunkIds = await failedIdsFor('CONVERSATION_CHUNK');

    for (const chat of chats) {
      const chunks = await repos.conversationChunks.findByChatId(chat.id);
      const conversationChunks = enqueue('CONVERSATION_CHUNK', chunks, failedChunkIds, () => ({
        chatId: chat.id,
      }));
      chunkCount += conversationChunks.enqueued;
      chunksSkipped += conversationChunks.skippedDim;
    }
  } catch (error) {
    logger.error('[EmbeddingReindexAll] Failed to process conversation chunks', {
      context: 'handleEmbeddingReindexAll',
      error: getErrorMessage(error),
    });
  }

  // ============================================================================
  // Phase 4: Document mount chunks (Scriptorium document stores)
  // ============================================================================
  // Only enabled mount points: a disabled mount is not searchable, and its
  // scan pipeline re-embeds when it is re-enabled.
  try {
    const mountPoints = await repos.docMountPoints.findEnabled();
    const failedMountChunkIds = await failedIdsFor('MOUNT_CHUNK');

    for (const mountPoint of mountPoints) {
      const chunks = await repos.docMountChunks.findByMountPointId(mountPoint.id);
      const mountChunks = enqueue('MOUNT_CHUNK', chunks, failedMountChunkIds);
      mountChunkCount += mountChunks.enqueued;
      mountChunksSkipped += mountChunks.skippedDim;
    }
  } catch (error) {
    logger.error('[EmbeddingReindexAll] Failed to process document mount chunks', {
      context: 'handleEmbeddingReindexAll',
      error: getErrorMessage(error),
    });
  }

  // ============================================================================
  // Batch insert all jobs
  // ============================================================================
  const totalJobs = jobRecords.length;
  let inserted = 0;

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
    failedSkipped,
    totalEnqueued: totalJobs,
  });
}
