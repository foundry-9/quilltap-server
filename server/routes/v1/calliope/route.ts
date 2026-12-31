/**
 * Calliope API v1 - Collection Endpoint
 *
 * GET  /api/v1/calliope?draftId=<id>             - List the conversations about a theme draft
 * GET  /api/v1/calliope?action=picture-route     - What a Send would do with an attached picture (#657)
 * POST /api/v1/calliope                          - Open a conversation about a theme draft
 * POST /api/v1/calliope?action=upload            - Store a reference picture under Calliope/ in Quilltap General
 * POST /api/v1/calliope?action=discard-upload    - Remove an upload dropped before sending
 *
 * Calliope is a character-less, memory-free console about one theme draft
 * (Calliope Live, Spec J). A conversation belongs to its draft and is deleted
 * with it. Uploads are not bound to a conversation (one may be made before it
 * exists); an abandoned one stays in `Calliope/` until the daily maintenance
 * deletes it, a week after it was made (`sweepUnsentConsoleUploads`).
 */

import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, withCollectionActionDispatch, type RequestContext } from '@/lib/api/middleware';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { badRequest, created, notFound, storeWriteErrorResponse, serverError, successResponse } from '@/lib/api/responses';
import { byChatActivityDesc } from '@/lib/chat/chat-activity';
import {
  discardConsoleAttachment,
  findConsoleAttachmentLink,
  storeConsoleAttachment,
} from '@/lib/console-engine/attachments';
import { listConversations } from '@/lib/console-engine/conversation-list';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { CALLIOPE_ATTACHMENT_FOLDER, CALLIOPE_PERSONA } from '@/lib/services/calliope/persona';
import { resolveConsolePinnedProfile } from '@/lib/services/console-engine/engine';
import { readDraft, ThemeDraftNotFoundError } from '@/lib/themes/drafts';
import { validateChatFile } from '@/lib/chat-files';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { API } from '@/lib/api/contract';
import { createCalliopeChatSchema, discardUploadSchema, listSchema, pictureRouteQuerySchema } from '@/lib/api/contract/schemas/calliope';
import { resolveConsolePictureRoute } from '@/lib/services/console-engine/picture-gate';

const logger = createServiceLogger('CalliopeRoute');

// ============================================================================
// Handler Functions
// ============================================================================

/** The conversations about one draft, most recent first. */
async function handleList(req: Request, context: RequestContext) {
  const { repos } = context;
  const { draftId } = listSchema.parse({ draftId: requestUrl(req).searchParams.get('draftId') ?? '' });

  const chats = (await withStrictRepositoryFailures(() => repos.chats.findCalliopeByThemeDraft(draftId)))
    .sort(byChatActivityDesc);

  const listed = await listConversations(chats, repos);
  const enriched = listed.map(({ chat, messageCount, attachmentCount }) => ({
    id: chat.id,
    title: chat.title,
    themeDraftId: chat.themeDraftId ?? null,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    lastMessageAt: chat.lastMessageAt ?? null,
    messageCount,
    consoleConnectionProfileId: chat.consoleConnectionProfileId ?? null,
    attachmentCount,
  }));

  logger.debug('Listed Calliope conversations', { draftId, count: enriched.length });
  return successResponse({ chats: enriched });
}

/**
 * What a Send would do with an attached picture now: the model reads it, a
 * named describer writes a description instead, or no one can. The composer
 * shows this beside the attachment before Send; it calls no provider.
 */
async function handlePictureRoute(req: Request, context: RequestContext) {
  const { user, repos } = context;
  const sp = requestUrl(req).searchParams;
  const { chatId, tried } = pictureRouteQuerySchema.parse({
    chatId: sp.get('chatId') || undefined,
    tried: sp.get('tried') || undefined,
  });

  let chat = null;
  if (chatId) {
    chat = await repos.chats.findById(chatId);
    if (!chat || chat.chatType !== 'calliope') return notFound('Calliope conversation');
  }
  const triedIds = (tried ?? '').split(',').map((id) => id.trim()).filter(Boolean);

  const route = await resolveConsolePictureRoute(CALLIOPE_PERSONA, repos, user.id, { chat, tried: triedIds });
  logger.debug('Calliope picture route answered', { chatId: chatId ?? null, tried: triedIds.length, kind: route.kind });
  return successResponse({ route });
}

/** Open a conversation about a draft that exists. */
async function handleCreate(req: Request, context: RequestContext) {
  const { repos } = context;

  const body = await req.json();
  const validated = createCalliopeChatSchema.parse(body ?? {});

  try {
    await readDraft(validated.draftId);
  } catch (error) {
    if (error instanceof ThemeDraftNotFoundError) return notFound('Theme draft');
    throw error;
  }

  // The profile asked for, else hers (setting → default). Either way it must
  // allow tools — she reads the draft and proposes only through them.
  const pinned = await resolveConsolePinnedProfile(
    CALLIOPE_PERSONA,
    repos,
    validated.connectionProfileId,
    { noProfileMessage: 'No connection profile available — establish one before summoning Calliope.' },
  );
  if (!pinned.ok) {
    logger.debug('Calliope conversation refused', { reason: pinned.message });
    return badRequest(pinned.message);
  }
  const profileId = pinned.profile.id;

  const chat = await repos.chats.create({
    participants: [],
    title: 'A Word with the Muse',
    chatType: 'calliope',
    themeDraftId: validated.draftId,
    consoleConnectionProfileId: profileId,
  });

  logger.info('Calliope conversation opened', { chatId: chat.id, draftId: validated.draftId, connectionProfileId: profileId });
  return created({ chat });
}

/** Store one reference picture (FormData `file`) under `Calliope/` in Quilltap General. */
async function handleUpload(req: Request, context: RequestContext) {
  const { user, repos } = context;

  const formData = await req.formData();
  const file = formData.get('file');
  if (!file || typeof file === 'string') return badRequest('No file provided');

  try {
    validateChatFile(file);
  } catch (error) {
    return badRequest(publicErrorMessage(error));
  }

  try {
    const attachment = await storeConsoleAttachment({
      folder: CALLIOPE_ATTACHMENT_FOLDER,
      bytes: Buffer.from(await file.arrayBuffer()),
      filename: file.name,
      mimeType: file.type,
      userId: user.id,
      repos,
    });
    logger.debug('Calliope upload stored', { linkId: attachment.id, path: attachment.path, size: attachment.size });
    return created(attachment);
  } catch (error) {
    const noRoom = storeWriteErrorResponse(error);
    if (noRoom) return noRoom;
    logger.error('Calliope upload failed', { filename: file.name, error: getErrorMessage(error) });
    return serverError('The attachment could not be stored');
  }
}

/** Remove an upload dropped before sending, while it is still directly under `Calliope/`. */
async function handleDiscardUpload(req: Request, context: RequestContext) {
  const { repos } = context;
  const { fileId } = discardUploadSchema.parse(await req.json());

  const link = await findConsoleAttachmentLink(CALLIOPE_ATTACHMENT_FOLDER, fileId, repos);
  if (!link) return successResponse({ outcome: 'missing' as const });
  const outcome = await discardConsoleAttachment(CALLIOPE_ATTACHMENT_FOLDER, fileId, repos);
  logger.debug('Calliope upload discarded', { fileId, outcome });
  return successResponse({ outcome });
}

// ============================================================================
// Route Handlers
// ============================================================================

export const GET = createContextHandler(
  withCollectionActionDispatch(API['/api/v1/calliope'].GET, { 'picture-route': handlePictureRoute }, handleList)
);

export const POST = createContextHandler(
  withCollectionActionDispatch(
    API['/api/v1/calliope'].POST,
    {
      upload: handleUpload,
      'discard-upload': handleDiscardUpload,
    },
    handleCreate
  )
);
