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

import type { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { badRequest, notFound, serverError } from '@/lib/api/responses';
import {
  saveImageToAlbum,
  SaveImageToAlbumError,
  SaveImageRequestSchema,
} from '@/lib/photos/save-image-to-album';
import { savedImageResponse, saveImageErrorResponse } from '@/lib/photos/save-image-response';
import { resolveSaveAttribution } from '@/lib/photos/save-attribution';
import { listChatGallery, type ChatGalleryEntry } from '@/lib/photos/chat-gallery';
import { findFileRowForId, linkIdsForFileRows } from '@/lib/files/stored-file-ref';
import type { RequestContext } from '@/lib/api/middleware';
import { toError } from '@/lib/error-utils';

/**
 * The gallery entry a save names. Every entry is addressed by its stored
 * file's link id (refactor 4.17 Phase 8); a client holding a gallery listed
 * before then may still send a picture's `files.id` (the body's `fileId` has
 * always taken either), which is matched through the row's link.
 */
async function findGalleryEntry(
  entries: readonly ChatGalleryEntry[],
  id: string,
  repos: RequestContext['repos'],
): Promise<ChatGalleryEntry | null> {
  const direct = entries.find((e) => e.id === id);
  if (direct) return direct;
  const row = await findFileRowForId(id, repos);
  if (!row) return null;
  const linkId = (await linkIdsForFileRows([row], repos)).get(row.id);
  const viaRow = linkId ? entries.find((e) => e.id === linkId) ?? null : null;
  logger.debug('[SaveGalleryImage] matched a files.id to its link\'s gallery entry', {
    fileId: id,
    rowId: row.id,
    linkId: linkId ?? null,
    found: !!viaRow,
  });
  return viaRow;
}

/**
 * Save any image the chat's gallery holds into a chosen photo album.
 */
export async function handleSaveGalleryImage(
  req: NextRequest,
  chatId: string,
  ctx: RequestContext,
): Promise<NextResponse> {
  const { user, repos } = ctx;
  try {
    const body = await req.json().catch(() => ({}));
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
    const entry = await findGalleryEntry(entries, fileId, repos);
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
    logger.error(
      '[SaveGalleryImage] failed',
      { chatId },
      toError(error),
    );
    return serverError('Failed to save image');
  }
}
