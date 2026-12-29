/**
 * Chats API v1 - Bulk Actions
 *
 * Handles bulk-reattribute action
 */

import { logger } from '@/lib/logger';
import { badRequest, type ApiResponse } from '@/lib/api/responses';
import { isOperatorsOwnLine } from '@/lib/chat/chat-activity';
import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary';
import { retireMemories } from '@/lib/memory/retire';
import { triggerConversationRender } from '@/lib/services/chat-message/memory-trigger.service';
import { bulkReattributeSchema } from '@/lib/api/contract/schemas/chats';
import type { RequestContext } from '@/lib/api/middleware';
import { outlivesItsLine } from '@/lib/services/chat-message/message-edit-impact';
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * Bulk re-attribute messages from one participant to another
 */
export async function handleBulkReattribute(
  req: Request,
  chatId: string,
  chat: ChatMetadata,
  { user, repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const validatedData = bulkReattributeSchema.parse(body);
  const { sourceParticipantId, targetParticipantId, roleFilter } = validatedData;

  if (sourceParticipantId === targetParticipantId) {
    return badRequest('Source and target participants must be different');
  }

  // Validate participants exist in this chat
  if (sourceParticipantId !== null) {
    const sourceParticipant = chat.participants.find((p) => p.id === sourceParticipantId);
    if (!sourceParticipant) {
      return badRequest('Source participant not found in chat');
    }
  }

  const targetParticipant = chat.participants.find((p) => p.id === targetParticipantId);
  if (!targetParticipant) {
    return badRequest('Target participant not found in chat');
  }

  // Get all messages
  const allMessages = await repos.chats.getMessages(chatId);

  // Find all messages matching the criteria
  const affectedMessages = allMessages.filter((msg): msg is MessageEvent => {
    if (msg.type !== 'message') return false;
    // No source seat means the operator's own lines, not every row without a seat.
    if (sourceParticipantId === null) {
      if (!isOperatorsOwnLine(msg)) return false;
    } else {
      if (msg.participantId !== sourceParticipantId) return false;
    }
    if (roleFilter === 'both') return true;
    return msg.role === roleFilter;
  });

  logger.debug('[Chats v1] Bulk re-attribute: messages chosen', {
    chatId,
    sourceParticipantId,
    roleFilter,
    chosen: affectedMessages.length,
    stored: allMessages.length,
  });

  if (affectedMessages.length === 0) {
    return Response.json({
      success: true,
      messagesUpdated: 0,
      memoriesDeleted: 0,
    });
  }

  // Delete memories for all affected messages
  let memoriesDeleted = 0;

  // The re-attributed lines' memories were extracted for the old speaker;
  // they go together, through the deletion chokepoint. A closed scene's
  // memory, an episode and a keystone are not the line's own, and stay.
  const memoryIdsToRetire: string[] = [];
  for (const msg of affectedMessages) {
    const memoriesFromMessage = (await repos.memories.findBySourceMessageId(msg.id)).filter((memory) => !outlivesItsLine(memory));
    memoryIdsToRetire.push(...memoriesFromMessage.map((memory) => memory.id));
  }
  if (memoryIdsToRetire.length > 0) {
    try {
      const report = await retireMemories(memoryIdsToRetire, { reason: 'message-reattribution' });
      memoriesDeleted = report.retired;
    } catch (error) {
      logger.error(
        '[Chats v1] Failed to delete memories during bulk re-attribution',
        {
          memoryCount: memoryIdsToRetire.length,
          error: getErrorMessage(error),
        }
      );
      // Best effort cleanup: the re-attribution itself still proceeds
    }
  }

  // Update only the re-attributed rows' participantId, one row at a time —
  // never a clear-and-replay of the whole transcript (#164), which ran
  // addMessage's per-message bookkeeping over the history and lost every row
  // after a failed insert. A row that fails to update is logged and left as
  // it was; every other row stays in place. The answer counts the rows that
  // moved, and when none did because of a failure it is that failure.
  const movedIds: string[] = [];
  const failures: unknown[] = [];
  for (const msg of affectedMessages) {
    try {
      const updated = await repos.chats.updateMessage(chatId, msg.id, {
        participantId: targetParticipantId,
      });
      if (updated) movedIds.push(msg.id);
      else logger.debug('[Chats v1] Bulk re-attribute: a message has gone meanwhile', { chatId, messageId: msg.id });
    } catch (error) {
      failures.push(error);
      logger.warn('[Chats v1] Bulk re-attribute could not update a message', {
        chatId,
        messageId: msg.id,
        error: getErrorMessage(error),
      });
    }
  }
  if (movedIds.length === 0 && failures.length > 0) throw failures[0];

  // Update chat's updatedAt timestamp
  await repos.chats.update(chatId, {});

  // A summary that covers a moved line credits it to the old speaker. One call
  // for the lot, after every row is written.
  const summaryCleared = await invalidateContextSummaryIfMessageCovered(chatId, movedIds);
  logger.debug('[Chats v1] Bulk re-attribute checked against the running summary', {
    chatId,
    moved: movedIds.length,
    summaryCleared,
  });

  // The search chunks still name the old speaker until the next render.
  if (movedIds.length > 0) {
    await triggerConversationRender(repos, { chatId, userId: user.id });
  }

  const messagesUpdated = movedIds.length;

  logger.info('[Chats v1] Bulk character replace completed', {
    chatId,
    sourceParticipantId,
    targetParticipantId,
    roleFilter,
    messagesUpdated,
    messagesFailed: failures.length,
    memoriesDeleted,
  });

  return Response.json({
    success: true,
    messagesUpdated,
    memoriesDeleted,
  });
}
