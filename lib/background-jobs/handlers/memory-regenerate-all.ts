/**
 * Memory Regenerate All — Fan-Out Job Handler
 *
 * The HTTP endpoint POST /api/v1/memories?action=regenerate-all enqueues
 * exactly one of these and returns immediately. The actual chat
 * enumeration and per-chat enqueues happen here, in the background, so
 * the operator never blocks waiting on a 2-minute request.
 *
 * Steps:
 * 1. List every chat.
 * 2. Run one DISTINCT query against the memories table and ask the chats
 *    table which of those ids have no row: the orphans, whose chat has been
 *    deleted. A chat that is stored and could not be read is not one; it is
 *    logged and left alone. If any of these reads fails, the job fails with
 *    nothing queued.
 * 3. Snapshot the in-flight job set ONCE (rather than per-call inside
 *    enqueueMemoryRegenerateChat) so the per-chat enqueues skip their
 *    own dedup queries.
 * 4. Enqueue MEMORY_REGENERATE_CHAT per chat (route dangerous chats
 *    through the dangerous-compatible cheap profile when one's set) and
 *    per orphan chatId.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import {
  enqueueMemoryRegenerateChat,
  type MemoryRegenerateAllPayload,
  type MemoryRegenerateChatPayload,
} from '../queue-service';
import { logger } from '@/lib/logger';
import { chunkArray } from '@/lib/utils/chunk';
import { shouldUseUncensoredRoute } from '@/lib/concierge/chat-override';
import { getErrorMessage } from '@/lib/error-utils';
import { skippedIds } from '@/lib/database/repositories/every-row';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

/** Every chat left alone is named in the log, this many to a line. */
const CHAT_IDS_PER_LOG_LINE = 20;

/**
 * The chats that memories name and that are gone. `knownChatIds` holds every
 * chat that was read, the damaged ones included. A chat made since is not in
 * it, so the id column is asked before one counts as gone.
 */
async function findOrphanChatIds(jobId: string, knownChatIds: ReadonlySet<string>): Promise<string[]> {
  const repos = getRepositories();
  const named = await withStrictRepositoryFailures(() => repos.memories.findDistinctChatIds());
  const unknown = named.filter((chatId) => !knownChatIds.has(chatId));
  const existing = await repos.chats.findExistingIds(unknown);
  if (!existing) {
    throw new Error('Could not read which chats still exist; no memories were queued for regeneration');
  }
  const orphans = unknown.filter((chatId) => !existing.has(chatId));
  logger.debug('[MemoryRegenerateAll] Looked for memories whose chat is gone', {
    jobId,
    named: named.length,
    unknown: unknown.length,
    orphans: orphans.length,
  });
  return orphans;
}

export async function handleMemoryRegenerateAll(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as MemoryRegenerateAllPayload;
  const repos = getRepositories();

  // Every read that decides what is wiped comes before the first enqueue.
  const { rows: userChats, skipped: damagedChats } = await repos.chats.readEvery();
  const damagedChatIds = skippedIds(damagedChats);
  for (const chatIds of chunkArray(damagedChatIds, CHAT_IDS_PER_LOG_LINE)) {
    logger.warn('[MemoryRegenerateAll] Chats that are stored but could not be read; their memories are left alone', {
      jobId: job.id,
      count: damagedChatIds.length,
      chatIds,
    });
  }
  // One DISTINCT and one id lookup: walking every character's memories was the
  // dominant cost on a 32k-memory instance.
  const orphansFound = await findOrphanChatIds(job.id, new Set([...userChats.map((c) => c.id), ...damagedChatIds]));

  // Snapshot in-flight regenerate-chat jobs once so the per-chat enqueues
  // can short-circuit their dedup scans (which previously hit the DB twice
  // per call, turning N enqueues into 2N queries).
  // Uncapped and type-scoped, so a backlog of other jobs cannot hide one.
  // A failed read leaves the set empty and each enqueue's own dedupe decides.
  const inFlight = await repos.backgroundJobs
    .findAbsorbers('MEMORY_REGENERATE_CHAT', ['PENDING', 'PROCESSING'])
    .catch((error: unknown) => {
      logger.warn('[MemoryRegenerateAll] Could not read in-flight per-chat jobs; relying on the enqueue dedupe', {
        jobId: job.id,
        error: getErrorMessage(error),
      });
      return [];
    });
  const inFlightChatIds = new Set<string>();
  for (const j of inFlight) {
    const p = j.payload as unknown as MemoryRegenerateChatPayload;
    if (p?.chatId) inFlightChatIds.add(p.chatId);
  }

  let chatsQueued = 0;
  let dangerousRouted = 0;
  let chatsSkippedDuplicate = 0;
  for (const chat of userChats) {
    if (inFlightChatIds.has(chat.id)) {
      chatsSkippedDuplicate++;
      continue;
    }
    // Off-duty chats forfeit the dangerous profile — the operator has
    // explicitly opted them out of any uncensored routing for the chat.
    const effectivelyDangerous = shouldUseUncensoredRoute(chat);
    const profileId =
      effectivelyDangerous ? payload.dangerousProfileId : payload.standardProfileId;
    if (effectivelyDangerous && profileId !== payload.standardProfileId) {
      dangerousRouted++;
    }
    try {
      await enqueueMemoryRegenerateChat({
        chatId: chat.id,
        connectionProfileId: profileId,
      }, { keepWaitingPayload: true });
      chatsQueued++;
    } catch (error) {
      logger.error('[MemoryRegenerateAll] Failed to enqueue per-chat wipe', {
        chatId: chat.id,
        error: getErrorMessage(error),
      });
    }
  }

  const orphanChatIds = orphansFound.filter((chatId) => !inFlightChatIds.has(chatId));

  let orphansQueued = 0;
  for (const orphanChatId of orphanChatIds) {
    try {
      await enqueueMemoryRegenerateChat({
        chatId: orphanChatId,
        connectionProfileId: payload.standardProfileId,
      }, { keepWaitingPayload: true });
      orphansQueued++;
    } catch (error) {
      logger.error('[MemoryRegenerateAll] Failed to enqueue orphan wipe', {
        orphanChatId,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('[MemoryRegenerateAll] Fan-out complete', {
    jobId: job.id,
    chatsQueued,
    chatsSkippedDuplicate,
    dangerousRouted,
    orphansQueued,
    standardProfileId: payload.standardProfileId,
    dangerousProfileId: payload.dangerousProfileId,
  });
}
