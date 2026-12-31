/**
 * Chat File API Routes (v1)
 *
 * POST /api/v1/chat-files/:id?action=tag - Tag a chat file with CHARACTER
 * DELETE /api/v1/chat-files/:id - Delete a chat file (through `deleteStoredFile`; `dissociate=true` takes it off its messages)
 *
 * Metadata goes through the repositories; the bytes live in the document
 * stores. A delete goes through `deleteStoredFile`, the one delete door.
 */

import { guardLinkStore } from '@/lib/files/link-store-guard';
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
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { toError } from '@/lib/error-utils';

/**
 * The stored file a chat-file id names: the link id an attachment holds.
 * Null when it names no link (refactor 4.17 Phase 11: a retired row id names
 * nothing here).
 */
async function resolveChatFile(repos: RequestContext['repos'], id: string): Promise<string | null> {
  // Strict: a file that could not be read is not "no such file".
  const linkId = (await withStrictRepositoryFailures(() => resolveStoredFile(id, repos)))?.linkId ?? null;
  logger.debug('[chat-files v1] Resolved the stored file', { id, linkId });
  return linkId;
}

/** What ties a file to a chat that still exists. */
interface FileChats {
  /** One of the chats, for the log. */
  chatId: string;
  /**
   * The chats the file was uploaded to or made in. Empty for a file that is only
   * attached: its original belongs to a document store or an album.
   */
  filedForChats: string[];
}

/**
 * The chats a file belongs to, or null when no chat that still exists has it.
 * The subjects of its link (was `linkedTo`) name the chats it was uploaded to or
 * made in. They hold message ids as well, in no promised order, so none can be
 * taken for a chat by its shape (#524). A file attached from a store is filed
 * for no chat: the messages that carry it say which chats have it
 * (`chats.findAttachmentUses`).
 *
 * @throws when any of that cannot be read: "no chat has it" always means that
 *   everything was asked and answered
 */
function findFileChats(repos: RequestContext['repos'], linkId: string): Promise<FileChats | null> {
  return withStrictRepositoryFailures(async () => {
    const subjects = (await repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow([linkId])).get(linkId) ?? [];
    const filedForChats = subjects.length > 0 ? (await repos.chats.findByIds(subjects)).map((chat) => chat.id) : [];
    if (filedForChats.length > 0) {
      logger.debug('[chat-files v1] The file is filed for a chat', { linkId, filedForChats, subjects: subjects.length });
      return { chatId: filedForChats[0], filedForChats };
    }
    const carriedIn = [...new Set((await repos.chats.findAttachmentUses([linkId])).map((use) => use.chatId))];
    const chats = carriedIn.length > 0 ? await repos.chats.findByIds(carriedIn) : [];
    logger.debug('[chat-files v1] The file is filed for no chat; asked the messages that carry it', {
      linkId, subjects: subjects.length, carriedIn: carriedIn.length, live: chats.length,
    });
    return chats.length > 0 ? { chatId: chats[0].id, filedForChats: [] } : null;
  });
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
  const meta = linkId ? (await repos.docMountLinkMeta.findByLinkIdsOrThrow([linkId])).get(linkId) ?? null : null;
  logger.debug('POST /api/v1/chat-files/[id]?action=tag - resolved the stored file', { id, linkId, hasMeta: !!meta });

  if (!linkId || !meta) {
    return notFound('File');
  }

  // The file must belong to a chat that still exists
  if (!(await findFileChats(repos, linkId))) {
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
  await guardLinkStore(linkId, 'chat-files.addTag');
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
 * must belong to a chat that still exists: it is filed for one, or a message of
 * one carries it (`findFileChats`). The message it is attached to is one of its
 * uses, so without `dissociate=true` it answers `FILE_HAS_ASSOCIATIONS` with the
 * list and `filedForChats`; with it, the file goes and is taken off the message
 * (which notes the deletion). For a file attached from a store that is the
 * original, so the client says so when `filedForChats` does not name its chat.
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
      const chats = await findFileChats(repos, linkId);
      if (!chats) {
        return notFound('Chat');
      }

      const result = await deleteStoredFile(linkId, { dissociate: new URL(request.url).searchParams.get('dissociate') === 'true', watchRemoval: closingOpenDocuments(repos) }, repos);
      if (result.status === 'in-use') return fileInUseResponse(result.associations, chats.filedForChats);
      if (result.status === 'not-found') return notFound('File');

      logger.info('DELETE /api/v1/chat-files/[id] - deleted', { id, linkId, chatId: chats.chatId, filedForChats: chats.filedForChats, dissociated: result.dissociated });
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

