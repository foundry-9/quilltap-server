/**
 * Chats API v1 - Story Background Actions
 *
 * GET /api/v1/chats/[id]?action=get-background - Get story background URL
 * POST /api/v1/chats/[id]?action=regenerate-background - Queue regeneration of story background
 */

import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { resolveStoredFile, storedFileUrl } from '@/lib/files/stored-file-ref';
import { storedFileNameOf } from '@/lib/files/stored-file-records';
import { enqueueStoryBackgroundGeneration } from '@/lib/background-jobs/queue-service';
import { resolveImageProfileForChat } from '@/lib/image-gen/profile-resolution';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadata } from '@/lib/schemas/types';
import { getInstanceSettings } from '@/lib/instance-settings';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { guardBackdropStore } from '@/lib/file-storage/backdrop-store';
import { storeWriteErrorResponse } from '@/lib/api/responses';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';

/**
 * Handle get-background action
 * Returns the story background URL for the chat, or nulls when there is none.
 */
export async function handleGetStoryBackground(
  chatId: string,
  ctx: RequestContext
): Promise<ApiResponse> {
  const { repos } = ctx;

  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }

    // Check if the chat has a story background image
    if (!chat.storyBackgroundImageId) {
      return successResponse({ backgroundUrl: null, fileId: null, filename: null, sha256: null, linkSummary: null });
    }

    // The backdrop as a stored file, by its link id. `fileId` answers with the link id.
    const resolved = await resolveStoredFile(chat.storyBackgroundImageId, repos);
    if (!resolved) {
      logger.warn('[Chats v1] Story background file not found', {
        chatId,
        storyBackgroundImageId: chat.storyBackgroundImageId,
      });
      return successResponse({ backgroundUrl: null, fileId: null, filename: null, sha256: null, linkSummary: null });
    }

    const { link } = resolved;
    const backgroundUrl = storedFileUrl(resolved.linkId);
    const linkSummary = link.sha256
      ? await getPhotoLinkSummaryBySha256(link.sha256, repos)
      : null;
    logger.debug('[Chats v1] Story background resolved', { chatId, linkId: resolved.linkId, via: resolved.via });
    return successResponse({
      backgroundUrl,
      fileId: resolved.linkId,
      filename: storedFileNameOf(link),
      sha256: link.sha256,
      linkSummary,
    });
  } catch (error) {
    logger.error('[Chats v1] Failed to get story background', { chatId }, toError(error));
    return serverError('Failed to get story background');
  }
}

/**
 * Handle regenerate-background action
 * Queues a background job to regenerate the story background for the chat
 */
export async function handleRegenerateBackground(
  chatId: string,
  chat: ChatMetadata,
  ctx: RequestContext,
  options: {
    /**
     * "Try uncensored": the job paints on the Concierge's uncensored
     * understudy. The caller has already checked there is one.
     */
    forceUncensored?: boolean;
    /**
     * With `forceUncensored`: image profiles the refused backdrop's trail
     * names, excluded from the job's understudy lookup.
     */
    excludeImageProfileIds?: string[];
  } = {}
): Promise<ApiResponse> {
  const { repos } = ctx;
  const forceUncensored = options.forceUncensored === true;
  const excludeImageProfileIds = forceUncensored ? options.excludeImageProfileIds ?? [] : [];

  try {
    // Get chat settings to check if story backgrounds are enabled
    const chatSettings = await getInstanceSettings();

    // Check if story backgrounds are enabled
    if (!chatSettings?.storyBackgroundsSettings?.enabled) {
      return badRequest('Story backgrounds are not enabled. Enable them in Settings > Chat Settings > Story Backgrounds.');
    }

    // Resolve the image profile to use
    const imageProfileId = await resolveImageProfileForChat(chat, chatSettings, repos);
    if (!imageProfileId) {
      return badRequest('No image profile available for story background generation. Configure an image profile in Chat Settings.');
    }

    // Get character IDs from participants who are actually in the scene. Absent
    // and (soft-)removed participants must never be painted into the background;
    // 'silent' counts as present — they are standing there, just not speaking.
    const characterIds = chat.participants
      .filter(p => isParticipantPresent(p.status) && p.characterId)
      .map(p => p.characterId!);

    if (characterIds.length === 0) {
      return badRequest('No characters present in chat to generate background for.');
    }

    // The job skips quietly when the picture has nowhere to go; a person who asks is told.
    await guardBackdropStore(chat.projectId ?? null, 'regenerate-background');

    // Queue the story background generation job
    const { jobId, isNew } = await enqueueStoryBackgroundGeneration({
      chatId: chat.id,
      imageProfileId,
      characterIds,
      sceneContext: chat.title,
      projectId: chat.projectId ?? null,
      ...(forceUncensored ? { forceUncensored: true } : {}),
      ...(excludeImageProfileIds.length > 0 ? { excludeImageProfileIds } : {}),
    });

    if (isNew) {
      logger.info('[Chats v1] Queued story background regeneration', {
        chatId,
        jobId,
        imageProfileId,
        characterCount: characterIds.length,
        forceUncensored,
        excludeImageProfileIds,
      });
    } else {
      // Only a pending job of the same kind absorbs a request: a "Try
      // uncensored" one is never folded into an ordinary one (#681).
      logger.info('[Chats v1] Story background generation already queued; request absorbed', {
        chatId,
        jobId,
        imageProfileId,
        forceUncensoredRequested: forceUncensored,
      });
    }

    return successResponse({
      message: isNew ? 'Story background regeneration queued' : 'Story background generation already in progress',
      queued: true,
      isNew,
      jobId,
    });
  } catch (error) {
    // A store that takes no write, or a project with no store that can keep a picture.
    const refused = storeWriteErrorResponse(error) ?? storeRefusalResponse(error, 'regenerate background', { chatId });
    if (refused) return refused;
    logger.error('[Chats v1] Failed to queue story background regeneration', {
      chatId,
      error: getErrorMessage(error),
    }, toError(error));
    return serverError('Failed to queue story background regeneration');
  }
}
