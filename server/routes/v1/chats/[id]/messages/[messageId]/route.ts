/**
 * Chat Message API v1 - Individual Message Endpoint
 *
 * POST /api/v1/chats/[id]/messages/[messageId]?action=override-danger-flag
 *   - Override danger flags on a message
 * POST /api/v1/chats/[id]/messages/[messageId]?action=resolve-external-turn
 *   - Resolve a Courier (manual / clipboard) placeholder turn by attaching
 *     the pasted reply; `cutAt` names the character at whose line it was cut
 * POST /api/v1/chats/[id]/messages/[messageId]?action=cancel-external-turn
 *   - Cancel a Courier placeholder turn: unpause and delete the message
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
import type { ChatMetadata, ConnectionProfile, MessageEvent } from '@/lib/schemas/types';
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
import { loadSeatNameTerms } from '@/lib/characters/outward/seat-names';
import { isMultiCharacterChat } from '@/lib/chat/turn-manager/utils';
import { cleanReplyAsSeat } from '@/lib/services/chat-message/reply-speaker-cleanup';
import { isReadFailure, isUnreadableError } from '@/lib/database/repository-errors';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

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

/** The chat of a Courier turn; null when it has gone. A read that failed is thrown, and never "gone". */
async function readCourierChat(repos: RequestContext['repos'], chatId: string): Promise<ChatMetadata | null> {
  return withStrictRepositoryFailures(() => repos.chats.findById(chatId));
}

/** What `read` finds; null when its record is there and damaged. A read that failed is thrown, and never "not there". */
async function unlessDamaged<T>(read: () => Promise<T | null>, what: string, chatId: string): Promise<T | null> {
  try {
    return await withStrictRepositoryFailures(read);
  } catch (error) {
    if (!isUnreadableError(error) || isReadFailure(error)) throw error;
    logger.warn(`[Courier] Going on without ${what} of a resolved turn: its record is damaged or its vault cannot be read`, {
      chatId, error: error.message,
    });
    return null;
  }
}

/**
 * The profile the work after a pasted reply runs on: the seat's, else the
 * character's default, else the default profile. One that has been deleted, or
 * is damaged, gives way to the next; a read that failed is thrown, so that the
 * work never runs on another profile because of it. Null when none is left; the
 * work that needs a model is then not done.
 */
async function profileAfterPaste(
  chat: ChatMetadata,
  participantId: string | null | undefined,
  repos: RequestContext['repos'],
): Promise<ConnectionProfile | null> {
  const seat = chat.participants.find((p) => p.id === participantId);
  const profileById = (profileId: string | null | undefined, what: string) =>
    profileId ? unlessDamaged(() => repos.connections.findById(profileId), what, chat.id) : null;

  const ofSeat = await profileById(seat?.connectionProfileId, 'the seat\'s profile');
  if (ofSeat) return ofSeat;
  const characterId = seat?.characterId;
  const character = characterId
    ? await unlessDamaged(() => repos.characters.findById(characterId), 'the character', chat.id)
    : null;
  const found = (await profileById(character?.defaultConnectionProfileId, 'the character\'s default profile'))
    ?? (await unlessDamaged(() => repos.connections.findDefault(), 'the default profile', chat.id));
  logger.debug('[Courier] The seat has no profile of its own any more; using a fallback', {
    chatId: chat.id, participantId: participantId ?? null, profileId: found?.id ?? null,
  });
  return found;
}

/**
 * The pasted text as the seat's own words, through the clean-up every filed
 * reply gets. `cutAt` is the name of the other character whose line ended it.
 * A seat with no character to name has no name tag to take off, so its text is
 * filed as it was pasted.
 */
async function pastedReplyAsSeat(
  chat: ChatMetadata,
  participantId: string | null | undefined,
  pasted: string,
): Promise<{ content: string; cutAt: string | null }> {
  const seatNames = participantId ? await loadSeatNameTerms(chat, participantId) : null;
  if (!seatNames) {
    logger.debug('[Courier] No name to clean a pasted reply by; filing it as it is', { chatId: chat.id, participantId });
    return { content: pasted, cutAt: null };
  }
  const { cleaned, cutAt } = cleanReplyAsSeat({
    response: pasted,
    seatNames,
    character: {
      id: chat.participants.find((p) => p.id === participantId)?.characterId ?? '',
      name: seatNames.anchorName,
      aliases: [],
    },
    isMultiCharacter: isMultiCharacterChat(chat.participants),
    participantCharacters: new Map(),
    chatId: chat.id,
  });
  return { content: cleaned, cutAt };
}

/** The Courier turn that waits in this row, or the answer to give when none does. */
async function readParkedTurn(
  repos: RequestContext['repos'],
  chatId: string,
  messageId: string,
): Promise<{ message: MessageEvent } | { response: Response }> {
  const message = await repos.chats.findMessage(chatId, messageId);
  if (!message || message.type !== 'message') return { response: notFound('Message') };
  if (!message.pendingExternalPrompt) return { response: badRequest('Message is not awaiting an external reply') };
  return { message };
}

/**
 * Advance the seat's delta checkpoint and the chat's dates, now that its reply
 * is saved. The NEXT Courier turn of this character then renders only what the
 * bundle just answered did not carry: it counts from when that bundle was made,
 * since lines may have come in while it waited. The stored checkpoints are read
 * again here, as another seat's paste may have moved its own. A failure costs a
 * repeat in the next bundle, never the saved reply.
 */
async function noteCourierPaste(repos: RequestContext['repos'], chatId: string, message: MessageEvent): Promise<void> {
  try {
    const chat = await readCourierChat(repos, chatId);
    if (!chat) {
      logger.warn('[Courier] The chat of a resolved turn has gone; no checkpoint kept', { chatId, messageId: message.id });
      return;
    }
    const nowIso = new Date().toISOString();
    const existing = chat.courierCheckpoints ?? {};
    const characterId = chat.participants.find((p) => p.id === message.participantId)?.characterId;
    const checkpoint = characterId ? checkpointAfterPaste(existing[characterId], message) : null;
    const updated = await repos.chats.update(chatId, {
      lastMessageAt: nowIso,
      updatedAt: nowIso,
      ...(characterId && checkpoint ? { courierCheckpoints: { ...existing, [characterId]: checkpoint } } : {}),
    });
    logger.debug('[Courier] Checkpoint for the next delta', {
      chatId,
      messageId: message.id,
      characterId,
      chatFound: updated !== null,
      advanced: checkpoint !== null,
      renderedAt: message.createdAt,
      stillParked: checkpoint?.stillParked.length ?? 0,
    });
  } catch (error) {
    logger.warn('[Courier] Could not advance the checkpoint; the next bundle will repeat some lines', {
      chatId,
      messageId: message.id,
      error: getErrorMessage(error),
    });
  }
}

/** Save the reply into its waiting row. False when the row has gone meanwhile. */
async function savePastedReply(
  repos: RequestContext['repos'],
  chatId: string,
  messageId: string,
  content: string,
  wasPaused: boolean,
): Promise<boolean> {
  try {
    const saved = await repos.chats.updateMessage(chatId, messageId, {
      content,
      pendingExternalPrompt: null,
      pendingExternalPromptFull: null,
      pendingExternalAttachments: null,
      pendingExternalDelivery: null,
    });
    return saved !== null;
  } catch (error) {
    // The turn still waits for its paste, so the chat waits with it.
    if (wasPaused) {
      try {
        const paused = await repos.chats.update(chatId, { isPaused: true });
        logger.debug('[Courier] Paused the chat again: the reply was not saved', { chatId, messageId, chatFound: paused !== null });
      } catch (pauseError) {
        logger.warn('[Courier] Could not pause the chat again after a reply was not saved', {
          chatId, messageId, error: getErrorMessage(pauseError),
        });
      }
    }
    throw error;
  }
}

/**
 * Resolve a Courier (manual / clipboard) placeholder turn.
 *
 * Everything that may refuse the paste comes first: what is needed is read, the
 * text is cleaned as the seat's own, the chat is unpaused, and the reply is
 * saved. Until then a failure is an error and the turn goes on waiting, so the
 * same paste can be sent again. Once the reply is saved the answer is success,
 * because a second try would be refused: the checkpoint, the informs and
 * letters the bundle carried, the conversation render and the memory / danger /
 * summary triggers each fail alone.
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

    const chat = await readCourierChat(repos, id);
    if (!chat) {
      return notFound('Chat');
    }

    const asked = await readParkedTurn(repos, id, messageId);
    if ('response' in asked) return asked.response;
    const { participantId } = asked.message;
    if (asked.message.role !== 'ASSISTANT') {
      return badRequest('Only assistant placeholder messages can be resolved');
    }

    const { content, cutAt } = await pastedReplyAsSeat(chat, participantId, parsed.data.replyContent);
    if (!content.trim()) {
      logger.info('[Courier] A paste with no words of the character was refused', { chatId: id, messageId });
      return badRequest('There are no words for the character in that reply');
    }
    const connectionProfile = await profileAfterPaste(chat, participantId, repos);
    const chatSettings = await getInstanceSettings();

    // Asked again after the reads above: another window may have handed in a
    // reply, or cancelled the turn, while they ran.
    const waiting = await readParkedTurn(repos, id, messageId);
    if ('response' in waiting) return waiting.response;
    const { message } = waiting;

    const unpaused = await repos.chats.update(id, { isPaused: false, updatedAt: new Date().toISOString() });
    if (unpaused === null) return notFound('Chat');
    if (!(await savePastedReply(repos, id, messageId, content, chat.isPaused === true))) {
      logger.warn('[Courier] The turn had gone before its reply could be saved', { chatId: id, messageId });
      return notFound('Message');
    }

    await noteCourierPaste(repos, id, message);
    await spendCourierDelivery(repos, id, messageId, message.pendingExternalDelivery);
    // A parked turn queues no render of its own, so this one puts both the
    // reply and the user's line before it into conversation search. It needs no
    // model, so it does not wait on the profile below. It never throws.
    await triggerConversationRender(repos, { chatId: id, userId: user.id });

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
      pastedLength: parsed.data.replyContent.length,
      replyLength: content.length,
      cut: cutAt !== null,
      connectionProfileId: connectionProfile?.id ?? null,
    });

    return successResponse({
      resolved: true,
      messageId,
      participantId: participantId ?? null,
      cutAt,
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
 * Cancel a Courier placeholder turn. Unpauses the chat and deletes the
 * placeholder message, in that order: a cancel that fails halfway leaves the
 * turn waiting in a chat that goes on, where it can be cancelled again, and
 * never a paused chat with nothing to settle. Does not chain a next turn — the
 * user explicitly chose to abort this one. What the bundle carried
 * (`pendingExternalDelivery`) goes with the row unspent, so its informs and
 * letters wait for the next turn. The user's line that asked for the turn
 * stays, and the parked send queued no render for it, so one is queued here.
 */
async function handleCancelExternalTurn(
  _req: Request,
  { user, repos }: RequestContext,
  { id, messageId }: { id: string; messageId: string }
) {
  try {
    const chat = await readCourierChat(repos, id);
    if (!chat) {
      return notFound('Chat');
    }

    const asked = await readParkedTurn(repos, id, messageId);
    if ('response' in asked) return asked.response;

    const unpaused = await repos.chats.update(id, { isPaused: false, updatedAt: new Date().toISOString() });
    if (unpaused === null) return notFound('Chat');
    await repos.chats.deleteMessagesByIds(id, [messageId]);
    await triggerConversationRender(repos, { chatId: id, userId: user.id });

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
