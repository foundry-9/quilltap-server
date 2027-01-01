/**
 * Chats API v1 - Danger Classification Actions
 *
 * POST /api/v1/chats/[id]?action=reclassify-danger - Reset and re-queue danger classification
 */

import { logger } from '@/lib/logger';
import { badRequest, notFound, successResponse, serverError, type ApiResponse } from '@/lib/api/responses';
import { enqueueChatDangerClassification } from '@/lib/background-jobs/queue-service';
import { resolveChatBackgroundModel } from '@/lib/llm/chat-background-model';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadataBase } from '@/lib/schemas/types';
import { getErrorMessage } from '@/lib/error-utils';

/**
 * Reset danger classification and re-queue for this chat
 */
export async function handleReclassifyDanger(
  chatId: string,
  chat: ChatMetadataBase,
  ctx: RequestContext
): Promise<ApiResponse> {
  const { repos } = ctx;

  try {
    // Found before anything is cleared: without one no job could classify the
    // chat again. The classifier itself never goes to the uncensored desk.
    const model = await resolveChatBackgroundModel(chat, 'danger-classification');
    if (!model.ok) {
      logger.info('[ChatDangerClassification] No connection profile to classify with; nothing cleared', { chatId });
      return badRequest(model.message);
    }

    // Clear the classifier's telemetry. This never moves the chat's Concierge
    // state (only `applyConciergeFlip` does): an Unmoderated or Locked chat
    // stays put, and the re-queued job bails on anything but Moderated.
    const updatedChat = await repos.chats.update(chatId, {
      isDangerousChat: null,
      dangerScore: null,
      dangerCategories: [],
      dangerClassifiedAt: null,
      dangerClassifiedAtMessageCount: null,
    });
    if (!updatedChat) return notFound('Chat');

    const result = await enqueueChatDangerClassification({
      chatId,
      connectionProfileId: model.anchor.id,
    });

    logger.info('[ChatDangerClassification] Reclassification queued', {
      chatId,
      jobId: result.jobId,
      isNew: result.isNew,
    });

    return successResponse({
      message: 'Danger classification reset and re-queued',
      jobId: result.jobId,
    });
  } catch (error) {
    logger.error('[ChatDangerClassification] Failed to reclassify', {
      chatId,
      error: getErrorMessage(error),
    });
    return serverError('Failed to reset danger classification');
  }
}
