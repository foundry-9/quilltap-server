/**
 * Messages API v1 - Individual Message Endpoint
 *
 * GET /api/v1/messages/[id] - Get a specific message
 * GET /api/v1/messages/[id]?action=edit-impact - What editing it would disturb
 *   (later model calls that read it; memories it formed)
 * PUT /api/v1/messages/[id] - Edit any message (optionally regenerating the
 *   memories it formed: `regenerateMemories: true`)
 * DELETE /api/v1/messages/[id] - Delete a message (with optional memory cascade)
 * POST /api/v1/messages/[id]?action=swipe - Generate alternative response
 *   (add &stream=1 for a text/event-stream narration of the regeneration)
 * POST /api/v1/messages/[id]?action=reattribute - Re-attribute to different participant
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextParamsHandler, dispatchAction } from '@/lib/api/middleware';
import { badRequest, notFound, serverError, successResponse, created, validationError, type ApiResponse } from '@/lib/api/responses';
import type { MessageDeleteResponse } from '@/lib/api/contract/responses/messages';
import {
  runSwipeRegeneration,
  streamSwipeRegeneration,
} from '@/lib/services/chat-message';
import { retireMemories } from '@/lib/memory/retire';
import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary';
import { triggerConversationRender } from '@/lib/services/chat-message/memory-trigger.service';
import {
  assessMessageEditImpact,
  regenerateEditedMessageMemories,
  outlivesItsLine,
} from '@/lib/services/chat-message/message-edit-impact';
import { logger } from '@/lib/logger';
import type { ChatEvent, Memory, MessageEvent, ChatMetadata, ChatParticipant } from '@/lib/schemas/types';
import { MemoryCascadeActionEnum } from '@/lib/schemas/settings.types';
import { readJsonBody } from '@/lib/api/request-body';
import { API } from '@/lib/api/contract';
import { refuseRegenerateBesideRun } from '@/lib/api/second-run';
import { editMessageSchema, reattributeActionSchema, swipeActionSchema } from '@/lib/api/contract/schemas/messages';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

// =============================================================================
// Helper: Find message across user's chats
// =============================================================================

interface MessageSearchResult {
  chat: ChatMetadata;
  message: MessageEvent;
  allMessages: ChatEvent[];
  messageIndex: number;
}

async function findMessageInUserChats(
  repos: any,
  messageId: string
): Promise<MessageSearchResult | null> {
  // Resolve the owning chat with a single indexed lookup on the message id,
  // rather than loading and validating every message in every chat. Then load
  // only that one chat's messages.
  const chatId = await repos.chats.findChatIdForMessage(messageId);
  if (!chatId) {
    return null;
  }

  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return null;
  }

  const messages = await repos.chats.getMessages(chatId);
  const idx = messages.findIndex(
    (m: ChatEvent): m is MessageEvent => m.type === 'message' && m.id === messageId
  );
  if (idx === -1) {
    return null;
  }

  return {
    chat,
    message: messages[idx] as MessageEvent,
    allMessages: messages,
    messageIndex: idx,
  };
}

// =============================================================================
// GET /api/v1/messages/[id] - Get a specific message
// =============================================================================

export const GET = createContextParamsHandler<{ id: string }>(
  async (req, { repos }, { id: messageId }) =>
    dispatchAction(
      req,
      API['/api/v1/messages/[id]'].GET,
      { 'edit-impact': () => handleEditImpact(repos, messageId) },
      async () => {
        try {
          const result = await findMessageInUserChats(repos, messageId);
          if (!result) {
            return notFound('Message');
          }

          return successResponse({ message: result.message });
        } catch (error) {
          logger.error('[Messages API v1] Error fetching message', {}, toError(error));
          return serverError('Failed to fetch message');
        }
      }
    )
);

/** The chat's message events in transcript order. */
function messageEventsOf(result: MessageSearchResult): MessageEvent[] {
  return result.allMessages.filter((m): m is MessageEvent => m.type === 'message');
}

/**
 * What editing this line would disturb — asked by the Salon before it saves,
 * so it can warn that a model already read the old text and offer to
 * regenerate the memories that text formed.
 */
async function handleEditImpact(repos: any, messageId: string): Promise<ApiResponse> {
  const result = await findMessageInUserChats(repos, messageId);
  if (!result) {
    return notFound('Message');
  }
  const impact = await assessMessageEditImpact(result.chat, messageEventsOf(result), result.message);
  return successResponse({ impact });
}

// =============================================================================
// PUT /api/v1/messages/[id] - Edit a message
// =============================================================================

export const PUT = createContextParamsHandler<{ id: string }>(
  async (req, { user, repos }, { id: messageId }) => {
    const body = await req.json();
    const { content, regenerateMemories } = editMessageSchema.parse(body);
    const result = await findMessageInUserChats(repos, messageId);
    if (!result) {
      return notFound('Message');
    }

    // Any line may be edited: the operator's, a character's, a Staff row's.
    // A Staff row may carry a persona-free `opaqueContent` that opaque chats
    // send to the model instead of `content`; the edited text is the truth
    // now, so drop the stale twin and let the model read what was written.
    const updates: Partial<MessageEvent> = { content };
    if (typeof result.message.opaqueContent === 'string') {
      updates.opaqueContent = null;
    }

    // Update only the edited row. (The old path deleted every message in the
    // chat and re-inserted them one by one, which was O(n²) and would silently
    // drop any sibling message that failed validation.)
    const updatedMessage = await repos.chats.updateMessage(result.chat.id, messageId, updates);
    if (!updatedMessage) {
      return notFound('Message');
    }

    // Update chat's updatedAt timestamp
    await repos.chats.update(result.chat.id, {});

    // Phase 4: invalidate the context summary if this message was part of
    // the set that fed it.
    await invalidateContextSummaryIfMessageCovered(result.chat.id, [messageId]);

    // The search chunks still hold the old text until the chat is rendered
    // again. Never throws: the edit stands whether or not the job is queued.
    await triggerConversationRender(repos, { chatId: result.chat.id, userId: user.id });

    logger.info('[Messages API v1] Message edited', {
      messageId,
      chatId: result.chat.id,
      role: result.message.role,
      systemSender: result.message.systemSender ?? null,
      clearedOpaqueContent: 'opaqueContent' in updates,
      regenerateMemories: !!regenerateMemories,
    });

    // After the write: the regenerate job reads the transcript when it runs.
    let memoriesRetired = 0;
    let memoryJobId: string | null = null;
    let memoryRegenerateFailed = false;
    if (regenerateMemories) {
      try {
        const regen = await regenerateEditedMessageMemories(
          result.chat,
          messageEventsOf(result),
          result.message,
        );
        memoriesRetired = regen.memoriesRetired;
        memoryJobId = regen.jobId;
      } catch (error) {
        // The edit stands; the old memories may or may not have been retired.
        memoryRegenerateFailed = true;
        logger.error(
          '[Messages API v1] Failed to regenerate memories for edited message',
          { messageId, chatId: result.chat.id },
          toError(error)
        );
      }
    }

    return successResponse({ message: updatedMessage, memoriesRetired, memoryJobId, memoryRegenerateFailed });
  }
);

// =============================================================================
// DELETE /api/v1/messages/[id] - Delete a message
// =============================================================================

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (req, { user, repos }, { id: messageId }) => {
    try {
      // Parse query params for memory handling
      const { searchParams } = requestUrl(req);
      const rawMemoryAction = searchParams.get('memoryAction');
      const parsedMemoryAction = rawMemoryAction === null ? null : MemoryCascadeActionEnum.safeParse(rawMemoryAction);
      if (parsedMemoryAction && !parsedMemoryAction.success) {
        return validationError(parsedMemoryAction.error);
      }
      const memoryAction = parsedMemoryAction?.data ?? null;
      const skipConfirmation = searchParams.get('skipConfirmation') === 'true';
const result = await findMessageInUserChats(repos, messageId);
      if (!result) {
        return notFound('Message');
      }

      // Collect all message IDs to be deleted (for memory cascade)
      let messageIdsToDelete: string[] = [];
      if (result.message.swipeGroupId) {
        // Get all messages in swipe group
        messageIdsToDelete = result.allMessages
          .filter(
            (m): m is MessageEvent =>
              m.type === 'message' && m.swipeGroupId === result.message.swipeGroupId
          )
          .map((m) => m.id);
      } else {
        messageIdsToDelete = [messageId];
      }

      // Check for associated memories
      const memoryCount = await repos.memories.countBySourceMessageIds(messageIdsToDelete);

      // If memories exist and no action specified, return info for confirmation dialog
      if (memoryCount > 0 && !memoryAction && !skipConfirmation) {return successResponse<MessageDeleteResponse>({
          requiresConfirmation: true,
          memoryCount,
          messageIds: messageIdsToDelete,
          isSwipeGroup: !!result.message.swipeGroupId,
        });
      }

      // Handle memory cascade based on action
      let memoriesDeleted = 0;
      if (memoryCount > 0 && memoryAction && memoryAction !== 'KEEP_MEMORIES') {
        if (memoryAction === 'DELETE_MEMORIES' || memoryAction === 'REGENERATE_MEMORIES') {
          const memoryIds: string[] = [];
          for (const sourceMessageId of messageIdsToDelete) {
            memoryIds.push(...(await repos.memories.findBySourceMessageId(sourceMessageId)).map((m) => m.id));
          }
          const report = await retireMemories(memoryIds, { reason: 'message-cascade' });
          memoriesDeleted = report.retired;
          logger.info('[Messages API v1] Cascade deleted memories with message', {
            messageId,
            memoriesDeleted: report.retired,
            vectorsRemoved: report.vectorsRemoved,
          });
        }
      }

      // Delete only the targeted message(s) by id, leaving every other row —
      // including any unrelated corrupted message — untouched. (The old path
      // cleared the whole chat and re-inserted the survivors, which silently
      // dropped any sibling message that failed validation on reload.)
      await repos.chats.deleteMessagesByIds(result.chat.id, messageIdsToDelete);

      // Update chat's updatedAt timestamp
      await repos.chats.update(result.chat.id, {});

      // Phase 4: invalidate the context summary if any deleted message was
      // part of the set that fed it.
      await invalidateContextSummaryIfMessageCovered(result.chat.id, messageIdsToDelete);

      // The search chunks still hold the deleted text until the next render.
      await triggerConversationRender(repos, { chatId: result.chat.id, userId: user.id });

      logger.info('[Messages API v1] Message deleted', {
        messageId,
        chatId: result.chat.id,
        memoriesDeleted,
      });

      return successResponse<MessageDeleteResponse>({
        success: true,
        memoriesDeleted,
      });
    } catch (error) {
      logger.error('[Messages API v1] Error deleting message', {}, toError(error));
      return serverError('Failed to delete message');
    }
  }
);

// =============================================================================
// POST /api/v1/messages/[id]?action= - Actions
// =============================================================================

export const POST = createContextParamsHandler<{ id: string }>(
  async (req, { user, repos }, { id: messageId }) =>
    dispatchAction(req, API['/api/v1/messages/[id]'].POST, {
      swipe: () => handleSwipeAction(req, { user, repos }, messageId),
      reattribute: () => handleReattributeAction(req, { user, repos }, messageId),
    })
);

// =============================================================================
// Action Handlers
// =============================================================================

async function handleSwipeAction(
  req: Request,
  { user, repos }: { user: { id: string }; repos: any },
  messageId: string
): Promise<ApiResponse> {
  // An empty body is "no swipeIndex" (regenerate); a body that is present but
  // not JSON is a 400 from the middleware, never a regeneration (#220).
  const body = await readJsonBody(req, {});
  const parsed = swipeActionSchema.safeParse(body);

  // A body that is present and fails the schema is a client error, never "no
  // swipeIndex" — that would run a billable regeneration (#168).
  if (!parsed.success) {
    return validationError(parsed.error);
  }

  // If swipeIndex is provided, this is a switch operation (like PUT)
  if (parsed.data.swipeIndex !== undefined) {
    return handleSwitchSwipe(repos, messageId, parsed.data.swipeIndex);
  }

  // Otherwise, generate a new swipe. `stream=1` narrates it as it happens —
  // the Salon shows the re-roll arriving in place of the line being replaced.
  const wantsStream = requestUrl(req).searchParams.get('stream') === '1';
  return wantsStream
    ? handleGenerateSwipeStreaming(repos, user.id, messageId)
    : handleGenerateSwipe(repos, user.id, messageId);
}

/**
 * Everything a regeneration needs, or the error response that says why it can't
 * happen. Shared by the JSON and SSE handlers so both refuse the same things
 * for the same reasons.
 */
async function resolveSwipeTarget(
  repos: any,
  messageId: string
): Promise<
  | { ok: true; result: MessageSearchResult }
  | { ok: false; response: ApiResponse }
> {
  const result = await findMessageInUserChats(repos, messageId);
  if (!result) {
    return { ok: false, response: notFound('Message') };
  }

  // Only character-authored assistant messages can be regenerated. Staff/system
  // messages share the ASSISTANT role but have no responder to regenerate from.
  if (result.message.role !== 'ASSISTANT') {
    return { ok: false, response: badRequest('Only assistant messages can be swiped') };
  }
  if (result.message.systemSender) {
    return { ok: false, response: badRequest('Staff and system messages cannot be regenerated') };
  }

  return { ok: true, result };
}

/**
 * The regeneration as a live narration.
 *
 * Same generation as the JSON handler — the service does the work either way —
 * but each step is reported as it happens: a `status` line, `content` deltas
 * (append) and cumulative `reasoning` (replace), then a final `done` carrying
 * the persisted swipe. That is what lets the Salon dim the line being replaced
 * and fill it back in as the new one arrives, instead of freezing on a spinner
 * until the whole thing lands.
 *
 * A failure that happens before the stream opens is an ordinary JSON error; one
 * that happens after it is an `error` event, because the headers are long gone.
 */
async function handleGenerateSwipeStreaming(
  repos: any,
  userId: string,
  messageId: string
): Promise<ApiResponse> {
  const target = await resolveSwipeTarget(repos, messageId);
  if (!target.ok) return target.response;
  const { result } = target;
  const refusal = refuseRegenerateBesideRun(result.chat.id);
  if (refusal) return refusal;

  return streamSwipeRegeneration(
    {
      repos,
      userId,
      chat: result.chat,
      targetMessage: result.message,
      allMessages: result.allMessages.filter(
        (m): m is MessageEvent => m.type === 'message'
      ),
      activeUserParticipantId: result.chat.activeTypingParticipantId ?? null,
    },
    '[Messages API v1]'
  );
}

async function handleGenerateSwipe(
  repos: any,
  userId: string,
  messageId: string
): Promise<ApiResponse> {
  const target = await resolveSwipeTarget(repos, messageId);
  if (!target.ok) return target.response;
  const { result } = target;
  const refusal = refuseRegenerateBesideRun(result.chat.id);
  if (refusal) return refusal;

  try {
    // Run the regeneration through the same context engine a normal turn uses,
    // so the swipe gets the responder's real system prompt, multi-character
    // attribution, and memory — and is attributed to the same participant.
    const newSwipe = await runSwipeRegeneration({
      repos,
      userId,
      chat: result.chat,
      targetMessage: result.message,
      allMessages: result.allMessages.filter(
        (m): m is MessageEvent => m.type === 'message'
      ),
      activeUserParticipantId: result.chat.activeTypingParticipantId ?? null,
    });

    return created({ message: newSwipe });
  } catch (error) {
    logger.error(
      '[Messages API v1] Swipe generation failed',
      { messageId, chatId: result.chat.id },
      toError(error)
    );
    return serverError(
      publicErrorMessage(error, 'Failed to generate alternative response')
    );
  }
}

async function handleSwitchSwipe(
  repos: any,
  messageId: string,
  swipeIndex: number
): Promise<ApiResponse> {
  const result = await findMessageInUserChats(repos, messageId);
  if (!result) {
    return notFound('Message');
  }

  if (!result.message.swipeGroupId) {
    return badRequest('Message is not part of a swipe group');
  }

  // Find the target swipe
  const targetSwipe = result.allMessages.find(
    (m): m is MessageEvent =>
      m.type === 'message' &&
      m.swipeGroupId === result.message.swipeGroupId &&
      m.swipeIndex === swipeIndex
  );

  if (!targetSwipe) {
    return notFound('Swipe');
  }

  return successResponse({ message: targetSwipe });
}

async function handleReattributeAction(
  req: Request,
  { user, repos }: { user: { id: string }; repos: any },
  messageId: string
): Promise<ApiResponse> {
  const body = await req.json();
  const { newParticipantId } = reattributeActionSchema.parse(body);
  const result = await findMessageInUserChats(repos, messageId);
  if (!result) {
    return notFound('Message');
  }

  // Validate the target participant exists in the chat
  const targetParticipant = result.chat.participants.find(
    (p: ChatParticipant) => p.id === newParticipantId
  );

  if (!targetParticipant) {
    logger.warn('[Messages API v1] Target participant not found in chat', {
      messageId,
      chatId: result.chat.id,
      newParticipantId,
    });
    return badRequest('Target participant not found in chat');
  }

  // The line's memories and the running summary already credit this speaker.
  if (result.message.participantId === newParticipantId) {
    logger.debug('[Messages API v1] Re-attribution refused: the message already has that participant', {
      messageId,
      chatId: result.chat.id,
      participantId: newParticipantId,
    });
    return badRequest('The message already belongs to that participant');
  }

  // Find and delete memories associated with this message: they were
  // extracted for the old speaker. A closed scene's memory, an episode and a
  // keystone are not the line's own, and stay.
  const memoriesFromMessage = (await repos.memories.findBySourceMessageId(messageId))
    .filter((memory: Memory) => !outlivesItsLine(memory));
  let memoriesDeleted = 0;
  if (memoriesFromMessage.length > 0) {
    try {
      const report = await retireMemories(memoriesFromMessage.map((memory: { id: string }) => memory.id), {
        reason: 'message-reattribution',
      });
      memoriesDeleted = report.retired;
    } catch (error) {
      logger.error('[Messages API v1] Failed to delete memories during re-attribution', {
        messageId,
        memoryCount: memoriesFromMessage.length,
        error: getErrorMessage(error),
      });
    }
  }

  // Update only the re-attributed row's participantId.
  const updatedMessage = await repos.chats.updateMessage(result.chat.id, messageId, {
    participantId: newParticipantId,
  });
  if (!updatedMessage) {
    return notFound('Message');
  }

  // Update chat's updatedAt timestamp
  await repos.chats.update(result.chat.id, {});

  // A summary that covers this line credits it to the old speaker.
  const summaryCleared = await invalidateContextSummaryIfMessageCovered(result.chat.id, [messageId]);
  logger.debug('[Messages API v1] Re-attribution checked against the running summary', {
    messageId,
    chatId: result.chat.id,
    summaryCleared,
  });

  // The search chunks still name the old speaker until the next render.
  await triggerConversationRender(repos, { chatId: result.chat.id, userId: user.id });

  logger.info('[Messages API v1] Message re-attributed successfully', {
    messageId,
    chatId: result.chat.id,
    oldParticipantId: result.message.participantId,
    newParticipantId,
    memoriesDeleted,
  });

  return successResponse({
    success: true,
    message: updatedMessage,
    memoriesDeleted,
  });
}
