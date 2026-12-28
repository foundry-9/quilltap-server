/**
 * Conversation Render Job Handler (Scriptorium)
 *
 * Handles CONVERSATION_RENDER background jobs by deterministically rendering
 * a chat conversation to Markdown and storing its interchange chunks for
 * embedding. The Markdown itself is not persisted; see render-chat.ts.
 * No LLM involvement - pure template-based rendering.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { renderChatConversation } from '@/lib/scriptorium/render-chat';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { enqueueEmbeddingGenerate } from '../queue-service';
import { laneOfJob } from '../job-lanes';
import type { ConversationRenderPayload } from '../queue-service';
import type { InterchangeInfo } from '@/lib/schemas/scriptorium.types';
import { getErrorMessage } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { hasWhisperTargets } from '@/lib/schemas/chat.types';

const logger = createServiceLogger('ConversationRenderHandler');

/** A chunk to upsert, with its embedding decision made from the committed row. */
interface PlannedChunk {
  interchange: InterchangeInfo;
  existingId: string | undefined;
  needsEmbedding: boolean;
}

/**
 * The ids, among every chunk's messages, of the messages that are whispers
 * (`hasWhisperTargets`, the one rule). Only the target columns are read.
 */
async function findWhisperedMessageIds(
  chatId: string,
  interchanges: readonly InterchangeInfo[],
): Promise<Set<string>> {
  const ids = [...new Set(interchanges.flatMap(ic => ic.messageIds))];
  if (ids.length === 0) return new Set();
  const rows = await getRepositories().chats.findWhisperTargets(chatId, ids);
  return new Set(rows.filter(row => hasWhisperTargets(row)).map(row => row.id));
}

/** Delete chunks the chat no longer renders to, with their embedding status rows. */
async function removeChunks(chatId: string, chunkIds: string[]): Promise<void> {
  const repos = getRepositories();
  await repos.conversationChunks.deleteByIdsForChat(chatId, chunkIds);
  await repos.embeddingStatus.deleteByEntityIds('CONVERSATION_CHUNK', chunkIds);
}

export async function handleConversationRender(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as ConversationRenderPayload;
  const repos = getRepositories();
  const startTime = Date.now();

  // 1. Load chat
  const chat = await repos.chats.findById(payload.chatId);
  if (!chat) {
    logger.warn('[ConversationRender] Chat not found, skipping', {
      jobId: job.id,
      chatId: payload.chatId,
    });
    return;
  }

  // 2. Render from the stored messages. The Markdown itself is not kept — it
  //    is re-rendered on demand (lib/scriptorium/render-chat.ts); only the
  //    interchange chunks are stored, for embedding and search.
  const result = await renderChatConversation(chat);
  if (!result) {
    // Its last message was deleted: what an earlier render stored must go too.
    // `getMessages` also answers [] when the read fails, and leaves out a row
    // that does not validate, so a count of the chat's rows has to say there
    // are none before anything is removed. The count stored on the chat proves
    // nothing. If the rows cannot be counted the job fails and is tried again.
    const rowsLeft = await withStrictRepositoryFailures(() => repos.chats.getMessageCount(payload.chatId));
    if (rowsLeft > 0) {
      logger.warn('[ConversationRender] No line of the chat could be read; its stored chunks were left alone', {
        jobId: job.id,
        chatId: payload.chatId,
        rows: rowsLeft,
      });
      return;
    }
    const leftover = (await repos.conversationChunks.findByChatId(payload.chatId)).map(chunk => chunk.id);
    if (leftover.length > 0) await removeChunks(payload.chatId, leftover);
    logger.debug('[ConversationRender] Chat has no events, nothing to render', {
      jobId: job.id,
      chatId: payload.chatId,
      staleRemoved: leftover.length,
    });
    return;
  }

  // 3. Decide what needs an embedding from the committed chunks before
  //    buffering any writes (bug 248). The renderer gives each chunk a unique
  //    index, so no lookup depends on an earlier upsert in this job. One read
  //    of the chat's chunks serves every index and finds the ones this render
  //    no longer produces.
  const storedChunks = await repos.conversationChunks.findByChatId(payload.chatId);
  const storedByIndex = new Map(storedChunks.map(chunk => [chunk.interchangeIndex, chunk]));

  // A chunk made of nothing but whispers is not stored (#699): its embedding
  // is the room's view, which is empty, so it could only ever sit FAILED, and
  // with no vector no search can reach it. Its index stays unused, so the
  // chunks after it keep theirs (and their vectors).
  const whispered = await findWhisperedMessageIds(payload.chatId, result.interchanges);
  const kept = result.interchanges.filter(
    ic => ic.messageIds.length === 0 || !ic.messageIds.every(id => whispered.has(id)),
  );

  const plannedChunks: PlannedChunk[] = [];
  for (const interchange of kept) {
    const existing = storedByIndex.get(interchange.index);
    plannedChunks.push({
      interchange,
      existingId: existing?.id,
      needsEmbedding: payload.fullReembed ||
        !existing || !existing.embedding || existing.content !== interchange.content,
    });
  }

  // Chunks stored by an earlier render that this one does not produce: a chat
  // that now renders to fewer chunks (an old oversize chunk re-split, messages
  // deleted) or a whisper-only chunk. They go, with their status rows.
  const keptIndexes = new Set(kept.map(ic => ic.index));
  const staleIds = storedChunks.filter(chunk => !keptIndexes.has(chunk.interchangeIndex)).map(chunk => chunk.id);

  const toEmbed: string[] = [];
  for (const { interchange, existingId, needsEmbedding } of plannedChunks) {
    const upserted = await repos.conversationChunks.upsert({
      chatId: payload.chatId,
      interchangeIndex: interchange.index,
      content: interchange.content,
      participantNames: interchange.participantNames,
      messageIds: interchange.messageIds,
    });

    const chunkId = existingId ?? upserted?.id;
    if (needsEmbedding && chunkId) {
      toEmbed.push(chunkId);
    }
  }

  if (staleIds.length > 0) {
    await removeChunks(payload.chatId, staleIds);
  }

  logger.debug('[ConversationRender] Chunks upserted', {
    jobId: job.id,
    chatId: payload.chatId,
    interchangeCount: result.interchanges.length,
    whisperOnlySkipped: result.interchanges.length - kept.length,
    staleRemoved: staleIds.length,
    needingEmbedding: toEmbed.length,
    fullReembed: !!payload.fullReembed,
  });

  // 4. Enqueue embedding for the chunks that need one (if an embedding
  //    profile is configured). When fullReembed is true, that is all of them.
  if (toEmbed.length > 0) {
    try {
      // Default profile only — every vector in the instance must come from
      // the same profile. With no default marked, chunks wait for the
      // startup reconcile rather than embedding under an arbitrary one.
      const embeddingProfiles = await repos.embeddingProfiles.findAll();
      const defaultProfile = embeddingProfiles.find(p => p.isDefault);

      if (defaultProfile) {
        for (const chunkId of toEmbed) {
          await enqueueEmbeddingGenerate({
            entityType: 'CONVERSATION_CHUNK',
            entityId: chunkId,
            chatId: payload.chatId,
            profileId: defaultProfile.id,
          }, { lane: laneOfJob(job) }); // a backfill render's chunks stay in backfill
        }
      } else {
        logger.debug('[ConversationRender] No default embedding profile; chunks left for the startup reconcile', {
          jobId: job.id,
          chatId: payload.chatId,
          pending: toEmbed.length,
        });
      }
    } catch (error) {
      // Don't fail the render job if embedding enqueue fails
      logger.warn('[ConversationRender] Failed to enqueue embedding, continuing', {
        jobId: job.id,
        chatId: payload.chatId,
        error: getErrorMessage(error),
      });
    }
  }

  const durationMs = Date.now() - startTime;
  logger.info('[ConversationRender] Conversation rendered successfully', {
    jobId: job.id,
    chatId: payload.chatId,
    interchangeCount: result.interchanges.length,
    markdownLength: result.markdown.length,
    durationMs,
  });
}
