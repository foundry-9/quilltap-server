/**
 * Chat Message API v1 - Individual Message Endpoint
 *
 * POST /api/v1/chats/[id]/messages/[messageId]?action=override-danger-flag
 *   - Override danger flags on a message
 * POST /api/v1/chats/[id]/messages/[messageId]?action=resolve-external-turn
 *   - Resolve a Courier (manual / clipboard) placeholder turn by attaching
 *     the pasted reply
 * POST /api/v1/chats/[id]/messages/[messageId]?action=cancel-external-turn
 *   - Cancel a Courier placeholder turn: delete the message and unpause
 * POST /api/v1/chats/[id]/messages/[messageId]?action=save-image
 *   - Save an attached image to a chosen photo album
 * POST /api/v1/chats/[id]/messages/[messageId]?action=retry-uncensored
 *   - Regenerate an assistant message on the Concierge's uncensored desk, as a
 *     new swipe (add &stream=1 for the regeneration's SSE narration). 409
 *     `locked` / `no-understudy` when it cannot be done.
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { badRequest, conflict, created, notFound, successResponse, serverError } from '@/lib/api/responses';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { settleBeforeRegenerate } from '@/lib/api/line-memory-choice';
import { runSwipeRegeneration, streamSwipeRegeneration } from '@/lib/services/chat-message';
import {
  composeRetryRouteTrail,
  resolveTextRetryUnderstudy,
} from '@/lib/services/dangerous-content/retry-uncensored';
import type { MessageEvent } from '@/lib/schemas/types';
import {
  triggerTurnMemoryExtraction,
  triggerChatDangerClassification,
  triggerContextSummaryCheck,
  triggerConversationRender,
  type MemoryChatSettings,
} from '@/lib/services/chat-message/memory-trigger.service';
import {
  saveImageToAlbum,
  SaveImageToAlbumError,
  SaveImageRequestSchema,
} from '@/lib/photos/save-image-to-album';
import { resolveSaveAttribution } from '@/lib/photos/save-attribution';
import { savedImageResponse, saveImageErrorResponse } from '@/lib/photos/save-image-response';
import { API } from '@/lib/api/contract';
import { refuseRegenerateBesideRun } from '@/lib/api/second-run';
import { resolveExternalTurnSchema } from '@/lib/api/contract/schemas/chats';
import { getInstanceSettings } from '@/lib/instance-settings';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { runDetached } from '@/lib/process/stoppable-runs';
import { publicErrorMessage } from '@/lib/public-error-text';
import { markMailAlertsDelivered } from '@/lib/post-office/mailbox';
import { checkpointAfterPaste } from '@/lib/llm/courier/checkpoint';
import { isReadFailure, isUnreadableError } from '@/lib/database/repository-errors';

/**
 * Handle overriding danger flags on a message
 * Sets all dangerFlags entries to userOverridden: true
 */
async function handleOverrideDangerFlag(
  _req: Request,
  { repos }: RequestContext,
  { id, messageId }: { id: string; messageId: string }
) {
  try {
    // Verify chat exists
    const chat = await repos.chats.findById(id);
    if (!chat) {
      return notFound('Chat');
    }

    // Find the message
    const messages = await repos.chats.getMessages(id);
    const message = messages.find((m: { id: string }) => m.id === messageId);
    if (!message) {
      return notFound('Message');
    }

    // Only message events can have danger flags
    if (message.type !== 'message') {
      return notFound('Message');
    }

    // Override all danger flags
    const existingFlags = message.dangerFlags || [];
    const dangerFlags = existingFlags.map((flag) => ({
      ...flag,
      userOverridden: true,
    }));

    await repos.chats.updateMessage(id, messageId, { dangerFlags });

    logger.info('[DangerousContent] Danger flags overridden by user', {
      chatId: id,
      messageId,
      flagCount: dangerFlags.length,
    });

    return successResponse({ overridden: true, flagCount: dangerFlags.length });
  } catch (error) {
    logger.error('[DangerousContent] Failed to override danger flags', {
      chatId: id,
      messageId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to override danger flags');
  }
}

/**
 * Mark delivered what a Courier bundle carried, now that the character's reply
 * to it is saved: the finalizer's part, which a Courier turn never reaches.
 * The informs are tied to the reply, so a swipe of it re-applies them. A
 * failure costs a repeat on the next turn, never the saved reply.
 *
 * Only this chat's own informs are spent: a parked turn imported before the
 * import remapped these ids (#1023) still names the original chat's rows,
 * which are not the copy's to use up.
 */
async function spendCourierDelivery(
  repos: RequestContext['repos'],
  chatId: string,
  messageId: string,
  owed: MessageEvent['pendingExternalDelivery'],
): Promise<void> {
  if (!owed) return;
  try {
    let consumed = 0;
    if (owed.informRowIds.length > 0) {
      const own = new Set((await repos.chatInforms.findByChatId(chatId)).map((row) => row.id));
      consumed = await repos.chatInforms.markConsumed(owed.informRowIds.filter((rowId) => own.has(rowId)), messageId);
    }
    logger.debug('[Courier] Consumed informs for a resolved turn', {
      chatId,
      messageId,
      requested: owed.informRowIds.length,
      consumed,
    });
  } catch (error) {
    logger.warn('[Courier] Could not mark informs consumed; they will be delivered again', {
      chatId,
      messageId,
      error: getErrorMessage(error),
    });
  }
  try {
    await markMailAlertsDelivered(owed.mailAlertsOwed, { chatId, via: 'courier-resolve' });
  } catch (error) {
    logger.warn('[Courier] Could not mark mail alerts delivered; they will be announced again', {
      chatId,
      messageId,
      error: getErrorMessage(error),
    });
  }
}

/** A character's default connection profile; null when it has none or its vault cannot be read. */
async function defaultProfileOf(characterId: string, repos: RequestContext['repos']): Promise<string | null> {
  try {
    return (await repos.characters.findById(characterId))?.defaultConnectionProfileId ?? null;
  } catch (error) {
    if (!isUnreadableError(error) || isReadFailure(error)) throw error;
    logger.warn('[Courier] The character of a resolved turn cannot be read; going on without its default profile', {
      characterId, error: error.message,
    });
    return null;
  }
}

/**
 * Resolve a Courier (manual / clipboard) placeholder turn.
 * Clears the pending fields, attaches the pasted reply as the message
 * content, marks the informs and letters the bundle carried as delivered,
 * queues the conversation render, unpauses the chat, and fires the same
 * memory/danger triggers a normal turn would.
 */
async function handleResolveExternalTurn(
  req: Request,
  { user, repos }: RequestContext,
  { id, messageId }: { id: string; messageId: string }
) {
  const body = await req.json();
  try {
    const parsed = resolveExternalTurnSchema.safeParse(body);
    if (!parsed.success) {
      return badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }

    const chat = await repos.chats.findById(id);
    if (!chat) {
      return notFound('Chat');
    }

    const messages = await repos.chats.getMessages(id);
    const message = messages.find((m: { id: string }) => m.id === messageId);
    if (!message || message.type !== 'message') {
      return notFound('Message');
    }
    if (!message.pendingExternalPrompt) {
      return badRequest('Message is not awaiting an external reply');
    }
    if (message.role !== 'ASSISTANT') {
      return badRequest('Only assistant placeholder messages can be resolved');
    }

    // The profile the after-reply triggers run on; without one (deleted in the
    // meantime, say) they are skipped. Read before the reply is saved, since a
    // turn takes its reply only once. A character whose vault cannot be read
    // has no default to offer, which is no reason to refuse the reply.
    let connectionProfile = null;
    if (message.participantId) {
      const participant = chat.participants.find((p) => p.id === message.participantId);
      if (participant?.characterId) {
        const profileId = participant.connectionProfileId
          || await defaultProfileOf(participant.characterId, repos);
        if (profileId) {
          connectionProfile = await repos.connections.findById(profileId);
        }
      }
    }
    const chatSettings = await getInstanceSettings();

    const replyContent = parsed.data.replyContent;
    const nowIso = new Date().toISOString();

    await repos.chats.updateMessage(id, messageId, {
      content: replyContent,
      pendingExternalPrompt: null,
      pendingExternalPromptFull: null,
      pendingExternalAttachments: null,
      pendingExternalDelivery: null,
    });
    await spendCourierDelivery(repos, id, messageId, message.pendingExternalDelivery);
    // A parked turn queues no render of its own, so this one puts both the
    // reply and the user's line before it into conversation search. It needs no
    // model, so it does not wait on the profile below.
    await triggerConversationRender(repos, { chatId: id, userId: user.id });

    // The Courier — advance the per-character delta-mode checkpoint so the
    // NEXT Courier turn for this character renders only what the bundle just
    // answered did not carry: it counts from when that bundle was made, since
    // lines may have come in while it waited.
    const participantForCheckpoint = message.participantId
      ? chat.participants.find((p) => p.id === message.participantId)
      : undefined;
    const characterIdForCheckpoint = participantForCheckpoint?.characterId ?? null;
    const existingCheckpoints =
      (chat.courierCheckpoints as Record<string, unknown> | null | undefined) ?? {};
    const chatUpdate: Record<string, unknown> = {
      isPaused: false,
      lastMessageAt: nowIso,
      updatedAt: nowIso,
    };
    if (characterIdForCheckpoint) {
      const checkpoint = checkpointAfterPaste(existingCheckpoints[characterIdForCheckpoint], message);
      if (checkpoint) {
        chatUpdate.courierCheckpoints = { ...existingCheckpoints, [characterIdForCheckpoint]: checkpoint };
      }
      logger.debug('[Courier] Checkpoint for the next delta', {
        chatId: id,
        messageId,
        characterId: characterIdForCheckpoint,
        advanced: checkpoint !== null,
        renderedAt: message.createdAt,
        stillParked: checkpoint?.stillParked.length ?? 0,
      });
    }
    if ((await repos.chats.update(id, chatUpdate)) === null) return notFound('Chat');

    const memoryChatSettings: MemoryChatSettings = {
      cheapLLMSettings: chatSettings?.cheapLLMSettings,
    };

    // Fire-and-forget post-response triggers. Every Courier reply enqueues
    // extraction for the turn it closes; the queue dedupes a turn's repeat
    // enqueues on (chat, opener, anchor), so a multi-character Courier chain
    // still extracts each turn once.
    if (connectionProfile) {
      runDetached('after-courier-reply', () => triggerTurnMemoryExtraction(repos, {
        chatId: id,
        userId: user.id,
        connectionProfile,
        chatSettings: memoryChatSettings,
      }));
      runDetached('after-courier-reply', () => triggerChatDangerClassification(repos, {
        chatId: id,
        userId: user.id,
        connectionProfile,
        chatSettings: memoryChatSettings,
      }));
      runDetached('after-courier-reply', () => triggerContextSummaryCheck(repos, {
        chatId: id,
        provider: connectionProfile.provider,
        modelName: connectionProfile.modelName,
        userId: user.id,
        connectionProfile,
        chatSettings: memoryChatSettings,
      }));
    }

    logger.info('[Courier] External turn resolved', {
      chatId: id,
      messageId,
      userId: user.id,
      replyLength: replyContent.length,
      hasConnectionProfile: !!connectionProfile,
    });

    return successResponse({
      resolved: true,
      messageId,
      participantId: message.participantId ?? null,
    });
  } catch (error) {
    logger.error('[Courier] Failed to resolve external turn', {
      chatId: id,
      messageId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to resolve external turn');
  }
}

/**
 * Cancel a Courier placeholder turn. Deletes the placeholder message and
 * unpauses the chat. Does not chain a next turn — the user explicitly chose
 * to abort this one. What the bundle carried (`pendingExternalDelivery`) goes
 * with the row unspent, so its informs and letters wait for the next turn.
 * The user's line that asked for the turn stays, and the parked send queued no
 * render for it, so one is queued here.
 */
async function handleCancelExternalTurn(
  _req: Request,
  { user, repos }: RequestContext,
  { id, messageId }: { id: string; messageId: string }
) {
  try {
    const chat = await repos.chats.findById(id);
    if (!chat) {
      return notFound('Chat');
    }

    const messages = await repos.chats.getMessages(id);
    const message = messages.find((m: { id: string }) => m.id === messageId);
    if (!message || message.type !== 'message') {
      return notFound('Message');
    }
    if (!message.pendingExternalPrompt) {
      return badRequest('Message is not awaiting an external reply');
    }

    await repos.chats.deleteMessagesByIds(id, [messageId]);
    await triggerConversationRender(repos, { chatId: id, userId: user.id });
    const unpaused = await repos.chats.update(id, { isPaused: false, updatedAt: new Date().toISOString() });
    if (unpaused === null) return notFound('Chat');

    logger.info('[Courier] External turn cancelled', {
      chatId: id,
      messageId,
    });

    return successResponse({ cancelled: true, messageId });
  } catch (error) {
    logger.error('[Courier] Failed to cancel external turn', {
      chatId: id,
      messageId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to cancel external turn');
  }
}

/**
 * Save an image attachment from a chat message into a chosen photo album.
 * Mirrors the LLM `keep_image` tool but lets the human operator pick any
 * mount point (their persona's vault, any participant's vault, the project
 * album, a linked document store, or Quilltap General).
 */
async function handleSaveImage(
  req: Request,
  { user, repos }: RequestContext,
  { id, messageId }: { id: string; messageId: string }
) {
  const body = await req.json();
  try {
    const parsed = SaveImageRequestSchema.safeParse(body);
    if (!parsed.success) {
      return badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }
    const { fileId, mountPointId, caption, tags } = parsed.data;

    const chat = await repos.chats.findById(id);
    if (!chat) {
      return notFound('Chat');
    }

    const messages = await repos.chats.getMessages(id);
    const message = messages.find((m: { id: string }) => m.id === messageId);
    if (!message || message.type !== 'message') {
      return notFound('Message');
    }

    // Attached: named by the message's `attachments`, or a stored file filed
    // for the message (a subject of its link), which is what the transcript
    // lists beneath it by link id (refactor 4.17 Phase 8).
    const attachments = Array.isArray(message.attachments) ? message.attachments : [];
    const attached = attachments.includes(fileId)
      || (await repos.docMountLinkMeta.findLinksBySubject(messageId)).includes(fileId);
    logger.debug('[SaveImage] attachment check', { chatId: id, messageId, fileId, attached });
    if (!attached) {
      return badRequest('Image is not attached to this message');
    }

    // Who the save is attributed to — the one rule, shared with the
    // gallery's chat-scoped twin so both doors write the same byline into the
    // kept-image sidecar.
    const attribution = await resolveSaveAttribution(chat, mountPointId, user, repos);

    const saved = await saveImageToAlbum({
      mountPointId,
      fileId,
      caption: caption ?? null,
      tags: tags ?? [],
      chatId: id,
      attribution,
    });

    logger.info('[SaveImage] saved', {
      chatId: id,
      messageId,
      fileId,
      mountPointId,
      relativePath: saved.relativePath,
      linkId: saved.linkId,
    });

    return savedImageResponse(saved);
  } catch (error) {
    if (error instanceof SaveImageToAlbumError) {
      logger.info('[SaveImage] rejected', {
        chatId: id,
        messageId,
        code: error.code,
        message: error.message,
      });
      return saveImageErrorResponse(error);
    }
    // The album's store is switched off or being converted; it says so.
    const refused = storeRefusalResponse(error, 'save the picture to an album', { chatId: id, messageId });
    if (refused) return refused;
    logger.error('[SaveImage] failed', {
      chatId: id,
      messageId,
      error: getErrorMessage(error),
    }, toError(error));
    return serverError('Failed to save image');
  }
}

/**
 * "Try uncensored" on a text turn.
 *
 * A regenerate of the target assistant message — the same swipe the refresh
 * icon makes, with the same inform semantics (re-applied, never consumed) —
 * except that the Concierge's uncensored understudy takes it instead of the
 * responder's own profile. The chat's Concierge state is not touched.
 */
async function handleRetryUncensored(
  req: Request,
  { user, repos }: RequestContext,
  { id, messageId }: { id: string; messageId: string }
) {
  const chat = await repos.chats.findById(id);
  if (!chat) {
    return notFound('Chat');
  }

  const allMessages = (await repos.chats.getMessages(id)).filter(
    (m): m is MessageEvent => m.type === 'message'
  );
  const targetMessage = allMessages.find((m) => m.id === messageId);
  if (!targetMessage) {
    return notFound('Message');
  }
  if (targetMessage.role !== 'ASSISTANT') {
    return badRequest('Only assistant messages can be retried');
  }
  if (targetMessage.systemSender) {
    return badRequest('Staff and system messages cannot be regenerated');
  }

  const chatSettings = await getInstanceSettings({ require: ['conciergeSettings'] });
  const gate = await resolveTextRetryUnderstudy({
    repos,
    userId: user.id,
    chat,
    chatSettings,
    targetMessage,
  });
  if (!gate.ok) {
    logger.info('[DangerousContent] Uncensored retry refused', {
      chatId: id,
      messageId,
      reason: gate.reason,
    });
    return conflict(gate.reason);
  }

  const busy = refuseRegenerateBesideRun(id);
  if (busy) return busy;
  // The question about the memories that an ordinary regenerate asks.
  const settled = await settleBeforeRegenerate(req, chat, allMessages, targetMessage);
  if (!settled.ok) return settled.response;
  const refusal = refuseRegenerateBesideRun(id);
  if (refusal) return refusal;

  const { understudy } = gate;
  const options = {
    repos,
    userId: user.id,
    chat,
    targetMessage,
    allMessages,
    memories: settled.memories,
    activeUserParticipantId: chat.activeTypingParticipantId ?? null,
    profileOverride: understudy,
    routeTrail: composeRetryRouteTrail(targetMessage.routeTrail, understudy.profile, 'connection'),
  };

  logger.info('[DangerousContent] Retrying a turn on the uncensored desk', {
    chatId: id,
    messageId,
    understudyProfileId: understudy.profile.id,
    understudyName: understudy.profile.name,
  });

  if (requestUrl(req).searchParams.get('stream') === '1') {
    return streamSwipeRegeneration(options, '[DangerousContent] Uncensored retry:');
  }

  try {
    const newSwipe = await runSwipeRegeneration(options);
    return created({ message: newSwipe });
  } catch (error) {
    logger.error('[DangerousContent] Uncensored retry failed', {
      chatId: id,
      messageId,
      error: getErrorMessage(error),
    }, toError(error));
    return serverError(publicErrorMessage(error, 'Failed to retry uncensored'));
  }
}

export const POST = createContextParamsHandler<{ id: string; messageId: string }>(
  withActionDispatch(API['/api/v1/chats/[id]/messages/[messageId]'].POST, {
    'override-danger-flag': handleOverrideDangerFlag,
    'resolve-external-turn': handleResolveExternalTurn,
    'cancel-external-turn': handleCancelExternalTurn,
    'save-image': handleSaveImage,
    'retry-uncensored': handleRetryUncensored,
  })
);
