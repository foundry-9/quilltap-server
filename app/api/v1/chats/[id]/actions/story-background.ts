/**
 * Chats API v1 - Story Background Actions
 *
 * GET /api/v1/chats/[id]?action=get-background - Get story background URL
 * POST /api/v1/chats/[id]?action=regenerate-background - Queue regeneration of story background
 */

import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError, successResponse } from '@/lib/api/responses';
import { findUnstoredLegacyRow, legacyRowUrl, resolveStoredFile, storedFileUrl } from '@/lib/files/stored-file-ref';
import { enqueueStoryBackgroundGeneration } from '@/lib/background-jobs/queue-service';
import { resolveImageProfileForChat } from '@/lib/image-gen/profile-resolution';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { isParticipantPresent } from '@/lib/schemas/chat.types';
import type { RequestContext } from '@/lib/api/middleware';
import type { ChatMetadata } from '@/lib/schemas/types';
import { getInstanceSettings } from '@/lib/instance-settings';

/**
 * Handle get-background action
 * Returns the story background URL for the chat, or nulls when there is none.
 */
export async function handleGetStoryBackground(
  chatId: string,
  ctx: RequestContext
): Promise<NextResponse> {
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

    // The backdrop as a stored file: a link id, or a `files.id` from before
    // 4.17 reached through its link. `fileId` answers with the link id.
    const resolved = await resolveStoredFile(chat.storyBackgroundImageId, repos);
    if (!resolved) {
      // A legacy row no store holds is served from the row, as before 4.17,
      // until Phase 4's boot step files it into a store.
      const row = await findUnstoredLegacyRow(chat.storyBackgroundImageId, repos);
      if (row) {
        logger.debug('[Chats v1] Story background served from an unstored legacy row', { chatId, fileId: row.id });
        return successResponse({
          backgroundUrl: legacyRowUrl(row.id),
          fileId: row.id,
          filename: row.originalFilename,
          sha256: row.sha256,
          linkSummary: row.sha256 ? await getPhotoLinkSummaryBySha256(row.sha256, repos) : null,
        });
      }
      logger.warn('[Chats v1] Story background file not found', {
        chatId,
        storyBackgroundImageId: chat.storyBackgroundImageId,
      });
      return successResponse({ backgroundUrl: null, fileId: null, filename: null, sha256: null, linkSummary: null });
    }

    const { link } = resolved;
    const file = await repos.files.findByIdOrMountLinkId(chat.storyBackgroundImageId);
    const backgroundUrl = storedFileUrl(resolved.linkId);
    const linkSummary = link.sha256
      ? await getPhotoLinkSummaryBySha256(link.sha256, repos)
      : null;
    logger.debug('[Chats v1] Story background resolved', { chatId, linkId: resolved.linkId, via: resolved.via });
    return successResponse({
      backgroundUrl,
      fileId: resolved.linkId,
      filename: file?.originalFilename ?? link.originalFileName ?? link.fileName,
      sha256: link.sha256,
      linkSummary,
    });
  } catch (error) {
    logger.error('[Chats v1] Failed to get story background', { chatId }, error instanceof Error ? error : undefined);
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
): Promise<NextResponse> {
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
      logger.info('[Chats v1] Story background generation already in progress', {
        chatId,
        jobId,
        imageProfileId,
        forceUncensoredRequested: forceUncensored,
      });
    }

    return successResponse({
      message: isNew ? 'Story background regeneration queued' : 'Story background generation already in progress',
      queued: true,
      jobId,
    });
  } catch (error) {
    logger.error('[Chats v1] Failed to queue story background regeneration', {
      chatId,
      error: error instanceof Error ? error.message : String(error),
    }, error instanceof Error ? error : undefined);
    return serverError('Failed to queue story background regeneration');
  }
}
