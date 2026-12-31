/**
 * Chats API v1 — Save Image Action (chat-scoped)
 *
 * POST /api/v1/chats/[id]?action=save-image
 *
 * The chat-scoped twin of the message toolbar's
 * `POST /chats/[id]/messages/[messageId]?action=save-image`. Same body, same
 * album service, same attribution rule — a different guard.
 *
 * The message route asks *"is this image attached to this message"*, which is
 * a real invariant there: it is what the sidecar's scene snapshot and its
 * byline are anchored to. But half the gallery has no message at all — a
 * Lantern backdrop and an Aurora repaint post no announcement when
 * `alertCharactersOfLanternImages` is off (the default), and a participant's
 * standing portrait was never part of a turn. Rather than invent a message for
 * those, this route asks the question the gallery can actually answer: *"is
 * this image in this chat's gallery"*, which the enumerator already knows.
 *
 * @module api/v1/chats/[id]/actions/save-image
 */

import { logger } from '@/lib/logger';
import { storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { badRequest, notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import {
  saveImageToAlbum,
  SaveImageToAlbumError,
  SaveImageRequestSchema,
} from '@/lib/photos/save-image-to-album';
import { savedImageResponse, saveImageErrorResponse } from '@/lib/photos/save-image-response';
import { resolveSaveAttribution } from '@/lib/photos/save-attribution';
import { listChatGallery, type ChatGalleryEntry } from '@/lib/photos/chat-gallery';
import type { RequestContext } from '@/lib/api/middleware';
import { toError } from '@/lib/error-utils';

/**
 * The gallery entry a save names, by its stored file's link id (every entry
 * is addressed by it since refactor 4.17 Phase 8). A retired `files.id` names
 * no entry (refactor 4.17 Phase 11).
 */
function findGalleryEntry(entries: readonly ChatGalleryEntry[], id: string): ChatGalleryEntry | null {
  const entry = entries.find((e) => e.id === id) ?? null;
  logger.debug('[SaveGalleryImage] looked up the gallery entry a save names', { fileId: id, found: !!entry });
  return entry;
}

/**
 * Save any image the chat's gallery holds into a chosen photo album.
 */
export async function handleSaveGalleryImage(
  req: Request,
  chatId: string,
  ctx: RequestContext,
): Promise<ApiResponse> {
  const { user, repos } = ctx;
  const body = await req.json();
  try {
    const parsed = SaveImageRequestSchema.safeParse(body);
    if (!parsed.success) {
      return badRequest(parsed.error.issues.map((i) => i.message).join('; '));
    }
    const { fileId, mountPointId, caption, tags } = parsed.data;

    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }

    // The guard: the id must name a picture this conversation actually holds.
    // Without it the action would save any image in the instance into any
    // album on the strength of a chat id.
    const entries = await listChatGallery(chatId, repos);
    const entry = findGalleryEntry(entries, fileId);
    if (!entry) {
      logger.info('[SaveGalleryImage] rejected: id is not in this chat gallery', {
        chatId,
        fileId,
        galleryTotal: entries.length,
      });
      return badRequest('Image is not in this chat');
    }

    const attribution = await resolveSaveAttribution(chat, mountPointId, user, repos);

    logger.debug('[SaveGalleryImage] saving', {
      chatId,
      fileId,
      idKind: entry.idKind,
      source: entry.source,
      mountPointId,
      attributionRole: attribution.role,
    });

    const saved = await saveImageToAlbum({
      mountPointId,
      // The entry's own id: its link, whichever id the body sent.
      fileId: entry.id,
      caption: caption ?? null,
      tags: tags ?? [],
      chatId,
      attribution,
    });

    logger.info('[SaveGalleryImage] saved', {
      chatId,
      fileId,
      source: entry.source,
      mountPointId,
      relativePath: saved.relativePath,
      linkId: saved.linkId,
    });

    return savedImageResponse(saved);
  } catch (error) {
    if (error instanceof SaveImageToAlbumError) {
      logger.info('[SaveGalleryImage] rejected', {
        chatId,
        code: error.code,
        message: error.message,
      });
      return saveImageErrorResponse(error);
    }
    // The album's store is switched off or being converted; it says so.
    const refused = storeRefusalResponse(error, 'save the picture to an album', { chatId });
    if (refused) return refused;
    logger.error(
      '[SaveGalleryImage] failed',
      { chatId },
      toError(error),
    );
    return serverError('Failed to save image');
  }
}
