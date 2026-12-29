/**
 * Chats API v1 - Avatar Actions
 *
 * Handles get-avatars, avatar-timeline, set-avatar, and remove-avatar actions
 */

import { logger } from '@/lib/logger';
import { notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import { resolveStoredFileImage, storedFileImage } from '@/lib/files/stored-file-ref';
import { requireLinkIdField } from '@/lib/api/stored-file-field';
import { getPhotoLinkSummaryBySha256 } from '@/lib/photos/photo-link-summary';
import { avatarOverrideSchema, removeAvatarSchema } from '@/lib/api/contract/schemas/chats';
import { loadAvatarTimeline } from '@/lib/chat/salon-avatar-loader';
import { clearChatAvatar, setChatAvatar } from '@/lib/chat/chat-avatar';
import type { RequestContext } from '@/lib/api/middleware';
import { toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

/**
 * Get all avatar overrides for a chat
 */
export async function handleGetAvatars(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {

    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }

    // Get all characters that have avatar overrides for this chat
    const allCharacters = await repos.characters.findAll();

    // Collect avatar overrides from all characters for this chat
    const enrichedOverrides = await Promise.all(
      allCharacters.flatMap(character =>
        (character.avatarOverrides || [])
          .filter(override => override.chatId === chatId)
          .map(async (override) => {
            const resolved = await readOr(null, () => resolveStoredFileImage(override.imageId, repos), 'the chat avatar is listed without its picture');
            const linkSummary = resolved?.sha256
              ? await getPhotoLinkSummaryBySha256(resolved.sha256, repos)
              : null;
            return {
              chatId,
              characterId: character.id,
              imageId: override.imageId,
              character: { id: character.id, name: character.name },
              image: resolved ? {
                id: resolved.id,
                filepath: resolved.url,
                url: null,
                sha256: resolved.sha256,
                linkSummary,
              } : null,
            };
          })
      )
    );

    return Response.json({ data: enrichedOverrides });
  } catch (error) {
    logger.error('[Chats v1] Error fetching avatar overrides', { chatId }, toError(error));
    return serverError('Failed to fetch avatar overrides');
  }
}

/**
 * Set an avatar override for a character in a chat
 */
export async function handleSetAvatar(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const { characterId, imageId } = avatarOverrideSchema.parse(body);

  // Verify character exists and belongs to user
  const character = await repos.characters.findById(characterId);
  if (!character) {
    return notFound('Character');
  }

  // The image must be a stored file's link id (refactor 4.17 Phase 5); any
  // other id is a 400 naming the field. What is bound is that link id.
  const check = await requireLinkIdField(imageId, 'imageId', repos);
  if (!check.ok) return check.response;
  const resolved = storedFileImage(imageId, { linkId: check.link.id, link: check.link, via: 'link' });
  const boundImageId: string = resolved.linkId;
  logger.debug('[Chats v1] Avatar override is a stored file', { chatId, characterId, linkId: boundImageId });

  // The one door for a hand-set face: timeline row first, then the override.
  await setChatAvatar(repos, { chatId, characterId, imageId: boundImageId, source: 'operator' });

  const linkSummary = resolved.sha256
    ? await getPhotoLinkSummaryBySha256(resolved.sha256, repos)
    : null;
  const override = {
    chatId,
    characterId,
    imageId: boundImageId,
    character: { id: character.id, name: character.name },
    image: {
      id: boundImageId,
      filepath: resolved.url,
      url: null,
      sha256: resolved.sha256,
      linkSummary,
    },
  };

  logger.info('[Chats v1] Avatar override set', { chatId, characterId, imageId: boundImageId });

  return Response.json({ data: override });
}

/**
 * Remove an avatar override for a character in a chat
 */
export async function handleRemoveAvatar(
  req: Request,
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const body = await req.json();
  const { characterId } = removeAvatarSchema.parse(body);

  // Verify character exists and belongs to user
  const character = await repos.characters.findById(characterId);
  if (!character) {
    return notFound('Character');
  }

  // The one door: the character's own avatar from here on.
  await clearChatAvatar(repos, { chatId, characterId, source: 'operator-removed' });

  logger.info('[Chats v1] Avatar override removed', { chatId, characterId });

  return Response.json({ data: { success: true } });
}

/**
 * The chat's avatar timeline, images resolved: what each bubble's author
 * looked like when it was written. Read by the Salon's `getMessageAvatar`
 * through `avatarAt` (`lib/chat/salon-avatar.ts`).
 */
export async function handleGetAvatarTimeline(
  chatId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }
    const segments = await loadAvatarTimeline(chatId, repos);
    return Response.json({ data: segments });
  } catch (error) {
    logger.error('[Chats v1] Error loading avatar timeline', { chatId }, toError(error));
    return serverError('Failed to load avatar timeline');
  }
}
