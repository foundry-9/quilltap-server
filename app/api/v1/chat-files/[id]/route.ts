/**
 * Chat File API Routes (v1)
 *
 * POST /api/v1/chat-files/:id?action=tag - Tag a chat file with CHARACTER
 * DELETE /api/v1/chat-files/:id - Delete a chat file
 *
 * Metadata goes through the repositories; the bytes live in the document
 * stores, through the file-storage manager.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, validationError, successResponse } from '@/lib/api/responses';
import type { ChatFileDeletedResponse } from '@/lib/api/contract/responses/chat-files';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { API } from '@/lib/api/contract';
import { tagSchema } from '@/lib/api/contract/schemas/chat-files';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { findFileRowForId, linkIdForFileRow } from '@/lib/files/stored-file-ref';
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
 * DELETE /api/v1/chat-files/:id
 * Delete a chat file and its physical file
 */
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (request: NextRequest, ctx, params) => {
    const { id } = params;
    const { repos } = ctx;

    try {
      // The row describing the file: by its own id, by the link id a chat
      // attachment holds from 4.17, or through that link's alias (a row
      // written before then; #599).
      const fileEntry = await findFileRowForId(id, repos);

      if (!fileEntry) {
        return notFound('File');
      }
      logger.debug('DELETE /api/v1/chat-files/[id] - resolved the file row', { id, fileId: fileEntry.id });

      // The file must belong to a chat that still exists
      const chat = await findLinkedChat(repos, await subjectsOfFile(repos, fileEntry), id);
      if (!chat) {
        return notFound('Chat');
      }

      // Delete from storage if file has storageKey
      if (fileEntry.storageKey) {
        try {
          await fileStorageManager.deleteFile(fileEntry);
        } catch (storageError) {
          logger.warn('DELETE /api/v1/chat-files/[id] - Failed to delete from storage', {
            fileId: id,
            storageKey: fileEntry.storageKey,
            error: getErrorMessage(storageError),
          });
          // Continue with metadata deletion even if storage deletion fails
        }
      }

      // Delete the file metadata from repository
      const deleted = await repos.files.delete(fileEntry.id);

      if (!deleted) {
        return notFound('File');
      }

      return successResponse<ChatFileDeletedResponse>({ success: true });
    } catch (error) {
      logger.error(
        'Error deleting file',
        { context: 'DELETE /api/v1/chat-files/[id]' },
        toError(error)
      );
      return serverError('Failed to delete file');
    }
  }
);
