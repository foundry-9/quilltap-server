/**
 * Chat File API Routes (v1)
 *
 * POST /api/v1/chat-files/:id?action=tag - Tag a chat file with CHARACTER
 * DELETE /api/v1/chat-files/:id - Delete a chat file (through `deleteStoredFile`; `dissociate=true` takes it off its messages)
 *
 * Metadata goes through the repositories; the bytes live in the document
 * stores. A delete goes through `deleteStoredFile`, the one delete door.
 */

import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { withActionDispatch } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, validationError, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { ChatFileDeletedResponse } from '@/lib/api/contract/responses/chat-files';
import { API } from '@/lib/api/contract';
import { tagSchema } from '@/lib/api/contract/schemas/chat-files';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { toError } from '@/lib/error-utils';

/**
 * The stored file a chat-file id names: the link id an attachment holds.
 * Null when it names no link (refactor 4.17 Phase 11: a retired row id names
 * nothing here).
 */
async function resolveChatFile(repos: RequestContext['repos'], id: string): Promise<string | null> {
  const linkId = (await resolveStoredFile(id, repos))?.linkId ?? null;
  logger.debug('[chat-files v1] Resolved the stored file', { id, linkId });
  return linkId;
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
  request: Request,
  ctx: RequestContext,
  params: { id: string }
): Promise<ApiResponse> {
  const { id } = params;
  const { repos } = ctx;

  const body = await request.json();
  const parseResult = tagSchema.safeParse(body);

  if (!parseResult.success) {
    return validationError(parseResult.error);
  }

  const { tagType, tagId } = parseResult.data;

  // The stored file, with its meta and subjects (refactor 4.17 Phase 8 part
  // 2: a chat file's record).
  const linkId = await resolveChatFile(repos, id);
  const meta = linkId ? (await repos.docMountLinkMeta.findByLinkIds([linkId])).get(linkId) ?? null : null;
  logger.debug('POST /api/v1/chat-files/[id]?action=tag - resolved the stored file', { id, linkId, hasMeta: !!meta });

  if (!linkId || !meta) {
    return notFound('File');
  }

  // The file must belong to a chat that still exists
  const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([linkId])).get(linkId) ?? [];
  const chat = await findLinkedChat(repos, subjects, id);
  if (!chat) {
    return notFound('Chat');
  }

  // Verify the tagged entity exists and belongs to user
  const character = await repos.characters.findById(tagId);
  if (!character) {
    return notFound('Character');
  }

  // Check if tag already exists on this file
  const alreadyTagged = meta.tags.includes(tagId);
  if (alreadyTagged) {
    return Response.json({
      data: {
        fileId: id,
        tagType,
        tagId,
        alreadyTagged: true,
      },
    });
  }

  // The tag goes on the stored file's meta.
  await repos.docMountLinkMeta.addTag(linkId, tagId);
  logger.debug('POST /api/v1/chat-files/[id]?action=tag - tagged', { id, linkId, tagId });

  return Response.json({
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
 *
 * Delete a chat file through `deleteStoredFile` (refactor 4.17 file identity
 * spec §5.8), by its link: `id` is the link id an attachment holds. The file
 * must belong to a chat that still exists (one of its subjects). The message
 * it is attached to is one of its uses, so without `dissociate=true` it
 * answers `FILE_HAS_ASSOCIATIONS` with the list; with it, the attachment is
 * taken off the message (which notes the deletion) before the file goes.
 */
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (request: Request, ctx, params) => {
    const { id } = params;
    const { repos } = ctx;

    try {
      const linkId = await resolveChatFile(repos, id);
      if (!linkId) {
        return notFound('File');
      }

      // The file must belong to a chat that still exists
      const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([linkId])).get(linkId) ?? [];
      const chat = await findLinkedChat(repos, subjects, id);
      if (!chat) {
        return notFound('Chat');
      }

      const result = await deleteStoredFile(linkId, { dissociate: new URL(request.url).searchParams.get('dissociate') === 'true', watchRemoval: closingOpenDocuments(repos) }, repos);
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

