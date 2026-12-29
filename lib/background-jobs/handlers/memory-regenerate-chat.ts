/**
 * Memory Regenerate Chat Job Handler
 *
 * Wipes every memory tied to one chat (`retireChatMemories`, which spares
 * MANUAL rows, cold rows, the memories of a scene close and digests with a
 * surviving member, and here also the memories of a holder with no seat in the
 * chat, which the rebuild would not write again) and rebuilds them through the extraction pipeline:
 *
 *  - one MEMORY_EXTRACTION turn job per turn (`listExtractionTurns`: one per
 *    USER opener; one per closing ASSISTANT line in an autonomous room; one
 *    null-opener job for a greeting-only chat), so the rebuilt turns tile the
 *    chat exactly as the live pipeline does;
 *  - both fold passes' cursors cleared, so their rows (removed by the wipe)
 *    are rebuilt from the chat's start: an `other-fold` catch-up is enqueued
 *    now (in the `fold` / `hybrid` modes, where it owns the observations of
 *    others), and an `episode-fold` catch-up over the folded history — after
 *    the latest scene close that has memories, whose stretch the live pipeline
 *    does not read for episodes either (`planMemoryRebuild`).
 *
 * What the chat still has queued or running for the turns the rebuild reads is
 * deleted first, in the transaction that queues the new jobs
 * (`backgroundJobs.deleteChatExtractions`): left over from an earlier press or
 * from live turns, it would read them a second time and count each memory twice.
 * A turn begun since the transcript was read keeps its job.
 *
 * Each catch-up reads its backlog in slices, advancing its cursor past each
 * and enqueuing its own successor, so the rebuilt fold-grain rows cover the
 * whole history (bug 206).
 *
 * Nothing is removed on a doubt. Only a chat with no row at all leaves orphan
 * memories to wipe; one that is stored and cannot be read, or whose transcript
 * cannot, fails the job before the first write. So does a memory setting that
 * cannot be used, because every rebuild job would fail on it.
 */

import { BackgroundJob, MessageEvent } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { retireChatMemories } from '@/lib/memory/retire';
import { listExtractionTurns, loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript';
import { planMemoryRebuild } from '@/lib/scene-close/regenerate';
import { readExtractionSettings } from '@/lib/memory/settings';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { enqueueMemoryExtraction } from '../queue-service';
import { logger } from '@/lib/logger';
import type { MemoryRegenerateChatPayload } from '../queue-service';

/**
 * Throws unless the chat is truly gone. `findById` answers null for a missing
 * row, a row that does not validate and a failed read alike; only the first
 * leaves orphan memories.
 */
async function assertChatIsGone(jobId: string, chatId: string): Promise<void> {
  const existing = await getRepositories().chats.findExistingIds([chatId]);
  if (existing && !existing.has(chatId)) return;
  logger.error('[MemoryRegenerateChat] The chat could not be read; its memories were left alone', {
    jobId,
    chatId,
    rowPresent: existing ? true : null,
  });
  throw new Error(
    existing
      ? `Chat ${chatId} is stored but could not be read; none of its memories were removed`
      : `Whether chat ${chatId} still exists could not be read; none of its memories were removed`,
  );
}

export async function handleMemoryRegenerateChat(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as MemoryRegenerateChatPayload;
  const repos = getRepositories();

  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    await assertChatIsGone(job.id, payload.chatId);
    // Orphaned memories: chat is gone, just wipe whatever is left and stop.
    await repos.backgroundJobs.deleteChatExtractions(payload.chatId, null);
    const wipeResult = await retireChatMemories(payload.chatId);
    logger.info('[MemoryRegenerateChat] Chat no longer exists; deleted orphan memories', {
      jobId: job.id,
      chatId: payload.chatId,
      deleted: wipeResult.retired,
      spared: wipeResult.spared,
      vectorsRemoved: wipeResult.vectorsRemoved,
    });
    return;
  }

  // Verify the connection profile is still resolvable. If it's not, fail loud
  // rather than silently skipping all the extraction passes downstream.
  const connectionProfile = await repos.connections.findById(payload.connectionProfileId);
  if (!connectionProfile) {
    throw new Error(
      `Connection profile not found for memory regeneration: ${payload.connectionProfileId}`,
    );
  }

  // The read every rebuild job makes, before anything is removed: one that
  // stops them (a failed read, any memory setting damaged) stops the wipe.
  const { mode } = (await readExtractionSettings()).memory.extraction;

  // What the wipe spares and what is rebuilt both come from these reads, so a
  // failed one must not pass for "nothing there".
  const { messages, plan } = await withStrictRepositoryFailures(async () => {
    const messages = await loadChatMessageEvents(payload.chatId);
    return { messages, plan: await planMemoryRebuild(chat, messages) };
  });
  if (messages.length === 0 && (chat.messageCount ?? 0) > 0) {
    // Lines that do not validate are left out of the read one by one.
    logger.error('[MemoryRegenerateChat] No line of the transcript could be read; the memories were left alone', {
      jobId: job.id,
      chatId: payload.chatId,
      messageCount: chat.messageCount,
    });
    throw new Error(
      `The transcript of chat ${payload.chatId} read as empty, but the chat counts ${chat.messageCount} messages; none of its memories were removed`,
    );
  }
  await repos.backgroundJobs.deleteChatExtractions(payload.chatId, {
    messageIds: messages.map((message) => message.id),
    episodesAfterMessageId: plan.resumeAfterMessageId,
  });
  const wipeResult = await retireChatMemories(payload.chatId, { keepIds: plan.keepIds });
  const clearedCursors = await repos.memoryExtractionCursors.clearForChat(payload.chatId);
  if (plan.resumeAfterMessageId) {
    await repos.memoryExtractionCursors.setCursor(payload.chatId, 'episode-fold', plan.resumeAfterMessageId);
  }
  logger.debug('[MemoryRegenerateChat] Cleared extraction cursors', {
    jobId: job.id,
    chatId: payload.chatId,
    clearedCursors,
    episodesResumeAfter: plan.resumeAfterMessageId,
  });

  const turns = listExtractionTurns(messages, chat.chatType);

  // The earlier jobs of these turns go in the same commit, which a dedupe scan
  // here would not see: it would find one of them and queue nothing.
  for (const turn of turns) {
    await enqueueMemoryExtraction(
      {
        chatId: payload.chatId,
        turnOpenerMessageId: turn.turnOpenerMessageId,
        extractionAnchorMessageId: turn.extractionAnchorMessageId ?? null,
        // An autonomous room's speaker reads past the previous one (bug 245).
        ...(turn.extractAfterMessageId ? { extractAfterMessageId: turn.extractAfterMessageId } : {}),
        connectionProfileId: payload.connectionProfileId,
        backfill: true,
      },
      { skipDedupCheck: true },
    );
  }

  const catchups: Array<'other-fold' | 'episode-fold'> =
    mode.otherPass === 'turn' ? ['episode-fold'] : ['other-fold', 'episode-fold'];
  for (const pass of catchups) {
    await enqueueMemoryExtraction(
      {
        chatId: payload.chatId,
        turnOpenerMessageId: null,
        extractionAnchorMessageId: `regenerate:${job.id}`,
        connectionProfileId: payload.connectionProfileId,
        pass,
        ignoreIdle: true,
        backfill: true,
      },
      { skipDedupCheck: true },
    );
  }

  logger.info('[MemoryRegenerateChat] Wiped chat and enqueued its rebuild', {
    jobId: job.id,
    chatId: payload.chatId,
    chatType: chat.chatType ?? null,
    deleted: wipeResult.retired,
    spared: wipeResult.spared,
    vectorsRemoved: wipeResult.vectorsRemoved,
    turnJobs: turns.length,
    catchups,
  });
}
