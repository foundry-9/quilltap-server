/**
 * Chat File API Routes (v1)
 *
 * POST /api/v1/chat-files/:id?action=tag - Tag a chat file with CHARACTER
 * DELETE /api/v1/chat-files/:id - Delete a chat file (through `deleteStoredFile`; `dissociate=true` takes it off its messages)
 *
 * Metadata goes through the repositories; the bytes live in the document
 * stores. A delete goes through `deleteStoredFile`, the one delete door.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, validationError, successResponse } from '@/lib/api/responses';
import type { ChatFileDeletedResponse } from '@/lib/api/contract/responses/chat-files';
import { API } from '@/lib/api/contract';
import { tagSchema } from '@/lib/api/contract/schemas/chat-files';
import { findFileRowForId, linkIdForFileRow, resolveStoredFile } from '@/lib/files/stored-file-ref';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { fileStorageManager } from '@/lib/file-storage/manager';
import type { FileEntry } from '@/lib/schemas/file.types';
import { editTagForFileRow } from '@/lib/files/row-link-meta';

/**
 * What the file is filed for: its link's subjects (refactor 4.17 Phase 8; was
 * `files.linkedTo`). A row no link holds keeps its own `linkedTo`, the only
 * record left of it.
 */
async function subjectsOfFile(repos: RequestContext['repos'], fileEntry: FileEntry): Promise<string[]> {
  const linkId = await linkIdForFileRow(fileEntry, repos);
  if (!linkId) {
    logger.debug('[chat-files v1] No link holds the file; reading its row\'s linkedTo', { fileId: fileEntry.id });
    return fileEntry.linkedTo;
  }
  const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([linkId])).get(linkId) ?? [];
  logger.debug('[chat-files v1] Read the file\'s subjects', { fileId: fileEntry.id, linkId, subjects: subjects.length });
  return subjects;
}

/**
 * The chat a file belongs to: the first of its subjects that resolves to a
 * chat. Subjects (was `linkedTo`) hold message ids as well as chat ids, in no
 * promised order, so no entry can be taken for the chat by its shape (#524).
 */
async function findLinkedChat(
  repos: RequestContext['repos'],
  linkedTo: readonly string[],
  fileId: string
) {
  for (const linkId of linkedTo) {
    const chat = await repos.chats.findById(linkId);
    if (chat) {
      logger.debug('[chat-files v1] Resolved the file\'s chat', { fileId, chatId: chat.id, links: linkedTo.length });
      return chat;
    }
  }
  logger.debug('[chat-files v1] No subject of the file is a chat', { fileId, links: linkedTo.length });
  return null;
}

/**
 * Handle POST ?action=tag
 * Tag a chat file with a CHARACTER
 */
async function handleTag(
  request: NextRequest,
  ctx: RequestContext,
  params: { id: string }
): Promise<NextResponse> {
  const { id } = params;
  const { repos } = ctx;

  const body = await request.json();
  const parseResult = tagSchema.safeParse(body);

  if (!parseResult.success) {
    return validationError(parseResult.error);
  }

  const { tagType, tagId } = parseResult.data;

  // The row describing the file: by its own id, by the link id a chat
  // attachment holds from 4.17, or through that link's alias (a row written
  // before then; #599).
  const fileEntry = await findFileRowForId(id, repos);
  logger.debug('POST /api/v1/chat-files/[id]?action=tag - resolved the file row', { id, fileId: fileEntry?.id ?? null });

  if (!fileEntry) {
    return notFound('File');
  }

  // The file must belong to a chat that still exists
  const chat = await findLinkedChat(repos, await subjectsOfFile(repos, fileEntry), id);
  if (!chat) {
    return notFound('Chat');
  }

  // Verify the tagged entity exists and belongs to user
  const character = await repos.characters.findById(tagId);
  if (!character) {
    return notFound('Character');
  }

  // Check if tag already exists on this file
  const alreadyTagged = fileEntry.tags.includes(tagId);
  if (alreadyTagged) {
    return NextResponse.json({
      data: {
        fileId: id,
        tagType,
        tagId,
        alreadyTagged: true,
      },
    });
  }

  // Add the tag to the file using repository, and to its link's meta
  // (refactor 4.17 Phase 7)
  await repos.files.addTag(fileEntry.id, tagId);
  await editTagForFileRow(fileEntry, tagId, 'add', repos);

  return NextResponse.json({
    data: {
      fileId: id,
      tagType,
      tagId,
    },
  });
}

/**
 * POST /api/v1/chat-files/:id
 * With ?action=tag - Tag a chat file
 */
export const POST = createContextParamsHandler<{ id: string }>(
  withActionDispatch(
    API['/api/v1/chat-files/[id]'].POST,
    {
      tag: handleTag,
    },
    // Default handler when no action specified - require action
    async () => badRequest('Action parameter required: tag')
  )
);

/**
 * A chat file whose `files` row no link holds (its bytes are gone): the row's
 * own `linkedTo` names its chat, and the row goes with whatever storage it
 * still names, as before Phase 9. Nothing names it any more, so there is no
 * use to ask about.
 */
async function deleteUnlinkedChatFile(repos: RequestContext['repos'], row: FileEntry, id: string): Promise<NextResponse> {
  const chat = await findLinkedChat(repos, row.linkedTo, id);
  if (!chat) {
    return notFound('Chat');
  }
  if (row.storageKey) {
    try {
      await fileStorageManager.deleteFile(row);
    } catch (storageError) {
      logger.warn('DELETE /api/v1/chat-files/[id] - Failed to delete an unlinked row\'s bytes', {
        fileId: row.id,
        storageKey: row.storageKey,
        error: getErrorMessage(storageError),
      });
    }
  }
  const deleted = await repos.files.delete(row.id);
  if (!deleted) {
    return notFound('File');
  }
  logger.info('DELETE /api/v1/chat-files/[id] - deleted a row no link holds', { id, fileId: row.id, chatId: chat.id });
  return successResponse<ChatFileDeletedResponse>({ success: true });
}

/**
 * DELETE /api/v1/chat-files/:id
 *
 * Delete a chat file through `deleteStoredFile` (refactor 4.17 file identity
 * spec §5.8), by its link: `id` is the link id an attachment holds (or the id
 * of a `files` row describing it, from an older client). The file must belong
 * to a chat that still exists (one of its subjects). The message it is
 * attached to is one of its uses, so without `dissociate=true` it answers
 * `FILE_HAS_ASSOCIATIONS` with the list; with it, the attachment is taken off
 * the message (which notes the deletion) before the file goes. A row no link
 * holds (its bytes are gone) is deleted on its own, found by its `linkedTo`.
 */
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (request: NextRequest, ctx, params) => {
    const { id } = params;
    const { repos } = ctx;

    try {
      let linkId = (await resolveStoredFile(id, repos))?.linkId ?? null;
      let row: FileEntry | null = null;
      if (!linkId) {
        row = await findFileRowForId(id, repos);
        if (row) linkId = await linkIdForFileRow(row, repos);
      }
      logger.debug('DELETE /api/v1/chat-files/[id] - resolved the stored file', { id, linkId, rowId: row?.id ?? null });
      if (!linkId) {
        return row ? deleteUnlinkedChatFile(repos, row, id) : notFound('File');
      }

      // The file must belong to a chat that still exists
      const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([linkId])).get(linkId) ?? [];
      const chat = await findLinkedChat(repos, subjects, id);
      if (!chat) {
        return notFound('Chat');
      }

      const result = await deleteStoredFile(linkId, { dissociate: new URL(request.url).searchParams.get('dissociate') === 'true' }, repos);
      if (result.status === 'in-use') return fileInUseResponse(result.associations);
      if (result.status === 'not-found') return notFound('File');

      logger.info('DELETE /api/v1/chat-files/[id] - deleted', { id, linkId, chatId: chat.id, dissociated: result.dissociated });
      return successResponse<ChatFileDeletedResponse>({ success: true });
    } catch (error) {
      // A store that refuses the delete (disabled, being converted) is a 409 that says so.
      const refused = storeRefusalResponse(error, 'delete file', { id });
      if (refused) return refused;
      logger.error('Error deleting file', { context: 'DELETE /api/v1/chat-files/[id]' }, toError(error));
      return serverError('Failed to delete file');
    }
  }
);

