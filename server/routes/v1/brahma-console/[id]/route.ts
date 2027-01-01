/**
 * Brahma Console API v1 - Individual Endpoint
 *
 * GET    /api/v1/brahma-console/[id]                     - Get chat details (mode, resolved context)
 * PATCH  /api/v1/brahma-console/[id]                     - Rename
 * PATCH  /api/v1/brahma-console/[id]?action=set-model    - Switch model (same chat continues)
 * PATCH  /api/v1/brahma-console/[id]?action=set-context  - Replace a Writing Assistant conversation's context
 * POST   /api/v1/brahma-console/[id]?action=save-output  - Save a Writing Assistant output to a store
 * POST   /api/v1/brahma-console/[id]?action=stop-turn    - Stop the reply being written, keeping what streamed
 * DELETE /api/v1/brahma-console/[id]                     - Delete (with its attachments under Brahma/)
 *
 * No update-context action: the Brahma Console is not page-aware. The mode
 * (`consoleMode`) is set at creation and never changed by any route.
 */

import path from 'path';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { createServiceLogger } from '@/lib/logging/create-logger';
import type { ChatMetadata } from '@/lib/schemas/types';
import { isRunOpen } from '@/lib/chat/turn-control';
import { handleStopConversation } from '@/lib/api/stop-conversation';
import { badRequest, conflict, errorResponse, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { DatabaseStoreError } from '@/lib/mount-index/database-store-error';
import { resolveConsoleContext, dedupeContextRefs } from '@/lib/brahma-console/writing-context';
import { WRITING_OUTPUT_KIND } from '@/lib/brahma-console/writing-output';
import { deleteConsoleAttachments, readConsoleAttachmentIds } from '@/lib/brahma-console/attachments';
import { sanitizeLeafName } from '@/lib/file-storage/bridge-path-helpers';
import { resolveInsideSync } from '@/lib/paths/resolve-inside';
import { resolveOperatorDocPath, STANDALONE_ACCESS_CONTEXT } from '@/lib/documents/operator-doc-actions';
import { createDocument, DocumentConflictError, readDocument, writeDocument } from '@/lib/documents/core';
import type { ResolvedPath } from '@/lib/doc-edit/path-resolver';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { docStoreUriFor } from '@/lib/doc-edit/uri-producers';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { BRAHMA_CONSOLE_PERSONA } from '@/lib/services/brahma-console/orchestrator.service';
import { resolveConsolePinnedProfile } from '@/lib/services/console-engine/engine';
import { verifyBrahmaChat, validateConsoleContextRefs } from '../_shared';
import { API } from '@/lib/api/contract';
import { renameSchema, saveOutputSchema, setContextSchema, setModelSchema } from '@/lib/api/contract/schemas/brahma-console';

const logger = createServiceLogger('BrahmaConsoleItemRoute');

// ============================================================================
// Handler Functions
// ============================================================================

async function handleGet(
  _req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;
  const { chat } = result;

  // A reply is being written now, on whatever page's stream. Read before the
  // count, so a run said to be over has all its lines in the count.
  const runOpen = isRunOpen(id);
  const messageCount = await repos.chats.getMessageCount(id);
  const writing = chat.consoleMode === 'writing';

  logger.debug('Loaded Brahma Console chat', { chatId: id, messages: messageCount, runOpen });

  return successResponse({
    chat: {
      id: chat.id,
      title: chat.title,
      chatType: chat.chatType,
      consoleConnectionProfileId: chat.consoleConnectionProfileId ?? null,
      consoleMode: chat.consoleMode ?? null,
      // Resolved here so the client renders chips from one read and never
      // resolves names itself.
      context: writing ? await resolveConsoleContext(repos, chat.consoleContext) : null,
      contextRefs: writing ? (chat.consoleContext ?? []) : null,
      runOpen,
      messageCount,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      lastMessageAt: chat.lastMessageAt ?? null,
    },
  });
}

async function handleRename(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;

  const body = await req.json();
  const validatedData = renameSchema.parse(body);

  const updated = await repos.chats.update(id, {
    title: validatedData.title,
    isManuallyRenamed: true,
  });

  if (!updated) {
    return serverError('Failed to rename Brahma Console chat');
  }

  logger.info('Brahma Console chat renamed', { chatId: id, title: validatedData.title });

  return successResponse({ chat: updated });
}

/**
 * Switch the model for this Brahma chat. The same conversation continues; the
 * new model applies from the next turn forward.
 */
async function handleSetModel(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;

  const body = await req.json();
  const { connectionProfileId } = setModelSchema.parse(body);

  // The profile must exist, belong to this user and allow tools.
  const pinned = await resolveConsolePinnedProfile(BRAHMA_CONSOLE_PERSONA, repos, connectionProfileId);
  if (!pinned.ok) {
    logger.debug('Brahma Console model switch refused', { chatId: id, connectionProfileId, reason: pinned.message });
    return badRequest(pinned.message);
  }

  const updated = await repos.chats.update(id, {
    consoleConnectionProfileId: connectionProfileId,
  } as Partial<ChatMetadata>);

  if (!updated) {
    return serverError('Failed to switch the Console model');
  }

  logger.info('Brahma Console model switched', { chatId: id, connectionProfileId });

  return successResponse({ chat: updated });
}

/**
 * Replace a Writing Assistant conversation's context (whole list). Applies
 * from the next turn. Refused on an ordinary Console chat.
 */
async function handleSetContext(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;
  const { chat } = result;

  if (chat.consoleMode !== 'writing') {
    return badRequest('Only a Writing Assistant conversation has a context');
  }

  const { context: rawRefs } = setContextSchema.parse(await req.json());
  const refs = dedupeContextRefs(rawRefs);
  const problem = await validateConsoleContextRefs(refs, context);
  if (problem) return badRequest(problem);

  const updated = await repos.chats.update(id, { consoleContext: refs } as Partial<ChatMetadata>);
  if (!updated) {
    return serverError('Failed to update the Writing Assistant context');
  }

  logger.info('Writing Assistant context replaced', { chatId: id, refs: refs.length });

  return successResponse({
    contextRefs: refs,
    context: await resolveConsoleContext(repos, refs),
  });
}

/**
 * The modification time of the text at a path, or null where there is none to
 * read: nothing is there, or what is there is no document (a folder). Strictly:
 * text that could not be read is not text that is not there.
 */
async function mtimeOfTextAt(resolved: ResolvedPath): Promise<number | null> {
  try {
    return (await withStrictRepositoryFailures(() => readDocument(resolved))).mtime;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Put a piece at a path: as a new document in one step, so that a write that
 * fails leaves nothing there, or over the file there when the person asked for
 * that. False when something is there and nobody asked.
 *
 * @throws DocumentConflictError when the file there changes after it was read
 */
async function putPiece(resolved: ResolvedPath, content: string, overwrite: boolean): Promise<boolean> {
  if (!overwrite) return (await createDocument(resolved, content)).created;
  const at = { mountPointId: resolved.mountPointId, relativePath: resolved.relativePath };
  // Twice: a file can arrive between the look and the create.
  for (let look = 1; look <= 2; look++) {
    const mtime = await mtimeOfTextAt(resolved);
    if (mtime !== null) {
      logger.debug('save-output: writing over the text at the destination', { ...at, look });
      await writeDocument(resolved, content, mtime);
      return true;
    }
    if ((await createDocument(resolved, content)).created) return true;
  }
  // Something that has no text holds the path, and the core's refusal says what.
  logger.debug('save-output: the destination is held by something without text', at);
  await writeDocument(resolved, content);
  return true;
}

/**
 * Save one Writing Assistant output to a document store. The server reads the
 * content from the stored message; the client never sends the text. An
 * operator action, not a tool call, so the read ceiling does not apply.
 */
async function handleSaveOutput(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;

  const body = saveOutputSchema.parse(await req.json());

  const messages = await repos.chats.getMessages(id);
  const message = messages.find(
    (m): m is Extract<typeof m, { type: 'message' }> => m.type === 'message' && m.id === body.messageId
  );
  if (!message) return notFound('Console message');
  if (message.systemKind !== WRITING_OUTPUT_KIND) {
    return badRequest('That message is not a Writing Assistant output');
  }

  const store = await repos.docMountPoints.findById(body.mountPointId);
  // A frozen store is there; the write below is refused with its reason (423).
  if (!store || !storeMayBeRead(store)) {
    return badRequest('Document store not found');
  }

  // One safe leaf name, always .md; the folder and name resolved inside the
  // store's root — never a string check.
  let filename = sanitizeLeafName(body.filename);
  if (!/\.md$/i.test(filename)) filename = `${filename.replace(/\.markdown$/i, '')}.md`;
  const folder = body.folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  let relativePath: string;
  try {
    const absolute = resolveInsideSync('/store-root', path.posix.join(folder, filename), { allowBase: false });
    relativePath = path.relative('/store-root', absolute).split(path.sep).join('/');
  } catch {
    return badRequest('That folder path leaves the store');
  }

  let resolved;
  try {
    resolved = await resolveOperatorDocPath(STANDALONE_ACCESS_CONTEXT, {
      scope: 'document_store',
      // By id, never by name: a store may be renamed, or share a reserved word.
      mountPoint: store.id,
      filePath: relativePath,
    });
  } catch (error) {
    logger.warn('save-output: destination did not resolve', {
      chatId: id,
      mountPointId: store.id,
      relativePath,
      error: getErrorMessage(error),
    });
    return badRequest(publicErrorMessage(error, 'That destination is not available'));
  }

  const address = await docStoreUriFor({
    mountPointId: store.id,
    mountPointName: store.name,
    relativePath,
  });

  try {
    if (!(await putPiece(resolved, message.content, body.onConflict === 'overwrite'))) {
      logger.debug('save-output: destination exists', { chatId: id, mountPointId: store.id, relativePath });
      return conflict(`A file already exists at ${relativePath}`);
    }
  } catch (error) {
    // Somebody saved the file while it was being written over, and theirs is
    // kept. A file is there, as with any 409 here, so the card asks again; the
    // code has it say why it does.
    if (error instanceof DocumentConflictError) {
      logger.debug('save-output: the file changed while it was being written over', {
        chatId: id,
        mountPointId: store.id,
        relativePath,
      });
      return errorResponse(
        `Somebody changed the file at ${relativePath} while it was being overwritten, so nothing was saved and their version is still there.`,
        409,
        { code: 'CHANGED_ELSEWHERE' },
      );
    }
    // The store cannot take the write right now (it is frozen or being converted). Not
    // a 409: on this action a 409 means "a file is already there", and the
    // card answers it by offering to overwrite. 423 carries the store's own
    // sentence to the operator instead.
    if (error instanceof FileOpError && error.code === 'CONFLICT') {
      logger.debug('save-output: the store refused the write', {
        chatId: id,
        mountPointId: store.id,
        relativePath,
        error: error.message,
      });
      return errorResponse(error.message, 423);
    }
    // The folder named runs through an uploaded file (#1144): another path is
    // needed, and the sentence says which part of this one is wrong. So it is
    // when an uploaded file has the name in another accent form or letter case:
    // a 409 would have the card offer an overwrite that can never be made.
    // And so it is below a file of a database store, or where it has a folder.
    if ((error instanceof FileOpError && (error.code === 'INVALID_PATH' || error.code === 'DEST_EXISTS'))
      || (error instanceof DatabaseStoreError && error.code === 'PATH_TAKEN')) {
      logger.debug('save-output: no file can be at the path', {
        chatId: id,
        mountPointId: store.id,
        relativePath,
        error: error.message,
      });
      return badRequest(error.message);
    }
    logger.error('save-output: write failed', {
      chatId: id,
      mountPointId: store.id,
      relativePath,
      error: getErrorMessage(error),
    });
    return serverError('The piece could not be saved');
  }

  logger.info('Writing Assistant output saved', {
    chatId: id,
    messageId: message.id,
    mountPointId: store.id,
    relativePath,
  });

  return successResponse({
    saved: true,
    mountPointId: store.id,
    storeName: store.name,
    path: relativePath,
    address,
  });
}

/** Stop the reply being written. What had streamed is kept as the reply. */
async function handleStop(context: RequestContext, id: string): Promise<ApiResponse> {
  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;
  return handleStopConversation(id, 'brahma-console');
}

async function handleDelete(
  _req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;

  // Attachments still under Brahma/ in General go with the conversation;
  // moved ones are kept. They go last, so a conversation that could not be
  // deleted keeps its files. (`chats.delete` discards them on every other path
  // that deletes a Brahma chat; here the answer counts them.)
  const { ids: attachmentIds, unreadableLists } = await readConsoleAttachmentIds(repos, id);

  const deleted = await repos.chats.delete(id, { discardAttachments: false });
  if (!deleted) {
    return serverError('Failed to delete Brahma Console chat');
  }
  const attachments = await deleteConsoleAttachments(repos, id, attachmentIds);

  logger.info('Brahma Console chat deleted', { chatId: id, attachmentsDeleted: attachments.deleted, attachmentsKept: attachments.kept, attachmentListsUnreadable: unreadableLists });

  return successResponse({
    message: 'Brahma Console chat deleted successfully',
    attachmentsDeleted: attachments.deleted,
    attachmentsKept: attachments.kept,
    attachmentListsUnreadable: unreadableLists,
  });
}

// ============================================================================
// Route Handlers
// ============================================================================

export const GET = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) => {
    return handleGet(req, context, id);
  }
);

export const PATCH = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) =>
    dispatchAction(
      req,
      API['/api/v1/brahma-console/[id]'].PATCH,
      {
        'set-model': () => handleSetModel(req, context, id),
        'set-context': () => handleSetContext(req, context, id),
      },
      () => handleRename(req, context, id)
    )
);

export const POST = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) =>
    dispatchAction(req, API['/api/v1/brahma-console/[id]'].POST, {
      'save-output': () => handleSaveOutput(req, context, id),
      'stop-turn': () => handleStop(context, id),
    })
);

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) => {
    return handleDelete(req, context, id);
  }
);
