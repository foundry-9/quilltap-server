/**
 * Brahma Console API v1 - Collection Endpoint
 *
 * GET  /api/v1/brahma-console                         - List the user's Brahma Console chats
 * POST /api/v1/brahma-console                         - Create a new Brahma Console chat
 * POST /api/v1/brahma-console?action=upload           - Store an attachment under Brahma/ in Quilltap General
 * POST /api/v1/brahma-console?action=discard-upload   - Remove an attachment dropped before sending
 *
 * The Brahma Console is a character-less, memory-free generic-LLM surface, so
 * there is no eligibility action — the only precondition is "at least one
 * connection profile exists", which the provider checks via the connections
 * query directly.
 *
 * Uploads are not bound to a chat: a launcher upload happens before the chat
 * exists. An upload abandoned without sending or discarding stays in
 * `Brahma/` until the daily maintenance deletes it, a week after it was made
 * (`sweepUnsentConsoleUploads`).
 */

import { createContextHandler, withCollectionActionDispatch, type RequestContext } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { badRequest, created, storeWriteErrorResponse, serverError, successResponse } from '@/lib/api/responses';
import { byChatActivityDesc } from '@/lib/chat/chat-activity';
import { dedupeContextRefs } from '@/lib/brahma-console/writing-context';
import {
  discardConsoleAttachment,
  findConsoleAttachmentLink,
  storeConsoleAttachment,
} from '@/lib/brahma-console/attachments';
import { listConversations } from '@/lib/console-engine/conversation-list';
import { validateChatFile } from '@/lib/chat-files';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { BRAHMA_CONSOLE_PERSONA } from '@/lib/services/brahma-console/orchestrator.service';
import { resolveConsolePinnedProfile } from '@/lib/services/console-engine/engine';
import { validateConsoleContextRefs } from './_shared';
import { API } from '@/lib/api/contract';
import { createBrahmaChatSchema, discardUploadSchema } from '@/lib/api/contract/schemas/brahma-console';

const logger = createServiceLogger('BrahmaConsoleRoute');

// ============================================================================
// Handler Functions
// ============================================================================

/**
 * List the user's Brahma Console chats (most-recent first).
 */
async function handleList(_req: Request, context: RequestContext) {
  const { repos } = context;

  const brahmaChats = (await repos.chats.findByTypes(['brahma'])).sort(byChatActivityDesc);

  const listed = await listConversations(brahmaChats, repos);
  const enrichedChats = listed.map(({ chat, messageCount, attachmentCount }) => ({
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    lastMessageAt: chat.lastMessageAt ?? null,
    messageCount,
    consoleConnectionProfileId: chat.consoleConnectionProfileId ?? null,
    consoleMode: chat.consoleMode ?? null,
    attachmentCount,
  }));

  logger.debug('Listed Brahma Console conversations', { count: enrichedChats.length });

  return successResponse({ chats: enrichedChats });
}

/**
 * Create a new Brahma Console chat.
 */
async function handleCreate(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const body = await readJsonBody(req, {});
  const validatedData = createBrahmaChatSchema.parse(body ?? {});

  if (validatedData.context && validatedData.mode !== 'writing') {
    return badRequest('A context is only for a Writing Assistant conversation');
  }
  const contextRefs = validatedData.context ? dedupeContextRefs(validatedData.context) : [];
  const contextProblem = await validateConsoleContextRefs(contextRefs, context);
  if (contextProblem) return badRequest(contextProblem);

  // Resolve the starting connection profile: the one requested, else the
  // user's default profile (or, if that allows no tools, the first that does).
  // Either way it must allow tools — the Console is a tool loop.
  const pinned = await resolveConsolePinnedProfile(
    BRAHMA_CONSOLE_PERSONA,
    repos,
    validatedData.connectionProfileId,
    { noProfileMessage: 'No connection profile available — establish one before opening the Console.' },
  );
  if (!pinned.ok) {
    logger.debug('Brahma Console chat refused', { reason: pinned.message });
    return badRequest(pinned.message);
  }
  const profileId = pinned.profile.id;

  const writing = validatedData.mode === 'writing';
  const chat = await repos.chats.create({
    participants: [],
    title: writing ? 'A Fresh Sheet at the Writing Desk' : 'A Fresh Audience at the Console',
    chatType: 'brahma',
    consoleConnectionProfileId: profileId,
    ...(writing ? { consoleMode: 'writing' as const, consoleContext: contextRefs } : {}),
  });

  logger.info('Brahma Console chat created', {
    chatId: chat.id,
    userId: user.id,
    connectionProfileId: profileId,
    consoleMode: writing ? 'writing' : null,
    contextRefs: contextRefs.length,
  });

  return created({ chat });
}

/**
 * Store one attachment (FormData `file`) under `Brahma/` in Quilltap General.
 */
async function handleUpload(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const formData = await req.formData();
  const file = formData.get('file');
  if (!file || typeof file === 'string') {
    return badRequest('No file provided');
  }

  try {
    validateChatFile(file);
  } catch (error) {
    return badRequest(publicErrorMessage(error));
  }

  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const attachment = await storeConsoleAttachment({
      bytes,
      filename: file.name,
      mimeType: file.type,
      userId: user.id,
      repos,
    });
    logger.debug('Console upload stored', { linkId: attachment.id, path: attachment.path, size: attachment.size });
    return created(attachment);
  } catch (error) {
    const noRoom = storeWriteErrorResponse(error);
    if (noRoom) return noRoom;
    logger.error('Console upload failed', { filename: file.name, error: getErrorMessage(error) });
    return serverError('The attachment could not be stored');
  }
}

/**
 * Remove an upload the operator dropped from the composer before sending.
 * Only a file still directly under `Brahma/` in General is removed.
 */
async function handleDiscardUpload(req: Request, context: RequestContext) {
  const { repos } = context;
  const { fileId } = discardUploadSchema.parse(await req.json());

  const link = await findConsoleAttachmentLink(fileId, repos);
  if (!link) {
    // Already gone, or moved somewhere the operator chose: nothing to do.
    return successResponse({ outcome: 'missing' as const });
  }
  const outcome = await discardConsoleAttachment(fileId, repos);
  logger.debug('Console upload discarded', { fileId, outcome });
  return successResponse({ outcome });
}

// ============================================================================
// Route Handlers
// ============================================================================

/**
 * GET /api/v1/brahma-console
 */
export const GET = createContextHandler(async (req, context) => {
  return handleList(req, context);
});

/**
 * POST /api/v1/brahma-console[?action=upload|discard-upload]
 */
export const POST = createContextHandler(
  withCollectionActionDispatch(
    API['/api/v1/brahma-console'].POST,
    {
      upload: handleUpload,
      'discard-upload': handleDiscardUpload,
    },
    handleCreate
  )
);
