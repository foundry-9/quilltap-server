/**
 * Messages API v1 - Collection Endpoint
 *
 * GET /api/v1/messages?chatId= - List messages for a chat
 * GET /api/v1/messages?chatId=&action=transcript&knownVersion= - Conditional Salon transcript read
 * POST /api/v1/messages?chatId= - Send a message (returns streaming SSE response)
 *
 * The POST endpoint returns Server-Sent Events for real-time streaming.
 */

import { requireLinkIdsField } from '@/lib/api/stored-file-field';
import { requestUrl } from '@/lib/api/request-url';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { withCollectionActionDispatch } from '@/lib/api/middleware/actions';
import { projectChatTranscript } from '@/lib/chat/transcript-projection';
import {
  handleSendMessage,
  sendMessageSchema,
  continueMessageSchema,
  buildSendMessageOptions,
  buildContinueMessageOptions,
  sseStreamResponse,
} from '@/lib/services/chat-message';
import { logger } from '@/lib/logger';
import { notFound, badRequest, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { scrubUserAgent } from '@/lib/utils/user-agent';
import { refuseSeatlessOperatorPost } from '@/lib/api/operator-seat';
import { isRunOpen } from '@/lib/chat/turn-control';
import { refuseSecondRun } from '@/lib/api/second-run';
import { isOperatorWhisperSend } from '@/lib/services/chat-message/whisper-send';
import { API } from '@/lib/api/contract';
import { toError } from '@/lib/error-utils';

/**
 * GET /api/v1/messages?chatId= - List raw message events for a chat.
 *
 * The lightweight listing: stored `type === 'message'` events, unprojected.
 * The Salon's own read is `?action=transcript` below.
 */
async function handleListMessages(req: Request, { repos }: RequestContext): Promise<ApiResponse> {
  const { searchParams } = requestUrl(req);
  const chatId = searchParams.get('chatId');

  if (!chatId) {
    return badRequest('Query parameter required: chatId');
  }

  try {// Verify chat ownership
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      // `notFound` rather than `forbidden`, matching the per-message endpoints:
      // a chat this account does not own should not be distinguishable from one
      // that does not exist.
      return notFound('Chat');
    }

    // Get messages
    const messages = await repos.chats.getMessages(chatId);

    // Filter to only message events (not system events, context summaries, etc.)
    const messageEvents = messages.filter((m) => m.type === 'message');

    return successResponse({
      messages: messageEvents,
      count: messageEvents.length,
    });
  } catch (error) {
    logger.error('[Messages API v1] Error listing messages', {}, toError(error));
    return serverError('Failed to list messages');
  }
}

/**
 * GET /api/v1/messages?chatId=&action=transcript&knownVersion=N
 *
 * The Salon's authoritative transcript read, and the one a realtime
 * `{topic:'chats', id}` hint drives. The whole point is that it can answer
 * *nothing changed* without serializing a line of the conversation: the tab
 * hands back the `transcriptVersion` it last saw and gets `{ unchanged: true }`
 * when the counter still agrees.
 *
 * That conditional is not an optimisation but the thing that makes the
 * subscription affordable. One busy turn fires wardrobe, backdrop, whisper and
 * memory hints at the same `chats` topic, and a Commonplace whisper alone can
 * run to 17 KB — so a hint storm must cost round trips, not payloads.
 *
 * Both answers carry the chat's title: a retitle adds no line and moves no
 * counter, so an open chat learns of it from the "unchanged" answer (#1040).
 *
 * Omit `knownVersion` (or pass one that no longer matches) to get the full
 * projection back, identical to the transcript embedded in
 * `GET /api/v1/chats/[id]` because both come from `projectChatTranscript`.
 */
async function handleTranscript(req: Request, { repos }: RequestContext): Promise<ApiResponse> {
  const { searchParams } = requestUrl(req);
  const chatId = searchParams.get('chatId');

  if (!chatId) {
    return badRequest('Query parameter required: chatId');
  }

  try {
    const chat = await repos.chats.findById(chatId);
    if (!chat) {
      return notFound('Chat');
    }

    // Whether a reply is being written now; read first, so a run said to be
    // over has all its lines in the version read next.
    const runOpen = isRunOpen(chatId);

    // Read the counter *before* projecting. The pairing the caller stores must
    // never claim a version newer than the rows beside it: a version read after
    // the projection could have moved on, and the tab would then be answered
    // "unchanged" for a write it has not seen. Reading first can only cost an
    // extra round trip later, which is the harmless direction.
    const version = await repos.chats.getTranscriptVersion(chatId);
    const knownVersionParam = searchParams.get('knownVersion');
    const knownVersion = knownVersionParam === null ? null : Number(knownVersionParam);

    if (knownVersion !== null && Number.isInteger(knownVersion) && knownVersion === version) {
      logger.debug('[Messages API v1] Transcript unchanged', { chatId, version });
      return successResponse({ unchanged: true, version, runOpen, title: chat.title });
    }

    const { messages, offSceneCharacters } = await projectChatTranscript(
      chatId,
      chat,
      repos,
    );

    logger.debug('[Messages API v1] Transcript read', {
      chatId,
      version,
      knownVersion,
      count: messages.length,
    });

    return successResponse({
      unchanged: false,
      version,
      runOpen,
      title: chat.title,
      messages,
      offSceneCharacters,
      count: messages.length,
    });
  } catch (error) {
    logger.error('[Messages API v1] Error reading transcript', { chatId }, toError(error));
    return serverError('Failed to read transcript');
  }
}

export const GET = createContextHandler(
  withCollectionActionDispatch(API['/api/v1/messages'].GET, { transcript: handleTranscript }, handleListMessages),
);

/**
 * POST /api/v1/messages?chatId= - Send a message and get streaming response
 *
 * Returns Server-Sent Events (SSE) stream for real-time response.
 */
export const POST = createContextHandler(async (req, { user, repos }) => {
  // Get chatId from query string
  const { searchParams } = requestUrl(req);
  const chatId = searchParams.get('chatId');

  if (!chatId) {
    return badRequest('Query parameter required: chatId');
  }

  // Validate chatId is a UUID
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(chatId)) {
    return badRequest('Invalid chatId format');
  }

  // Verify chat ownership
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return notFound('Chat');
  }

  // Parse request body
  const body = await req.json();
  const isContinueMode = body.continueMode === true;

  // A send is the operator's voice; asking the cast to continue is not.
  if (!isContinueMode) {
    const refusal = refuseSeatlessOperatorPost(chat, 'message');
    if (refusal) return refusal;
  }

  // Capture browser User-Agent for tool use (e.g., curl), scrubbing
  // Electron/Quilltap tokens so it looks like a normal browser.
  const browserUserAgent = scrubUserAgent(req.headers.get('user-agent') || undefined);

  // Validate request based on mode, then build options via the shared helper
  // so the forwarded field set stays in lockstep with /api/v1/chats/[id]/messages.
  const options = isContinueMode
    ? buildContinueMessageOptions(continueMessageSchema.parse(body), { browserUserAgent })
    : buildSendMessageOptions(sendMessageSchema.parse(body), { browserUserAgent });

  // Attachments are stored references: link ids and nothing else (refactor
  // 4.17 Phase 5). A retired `files.id` is a 400 naming the field.
  if (options.fileIds && options.fileIds.length > 0) {
    const check = await requireLinkIdsField(options.fileIds, 'linkIds', repos);
    if (!check.ok) return check.response;
  }

  // A whisper waits for the runs before it, and an opening joins the one that runs.
  if (!isOperatorWhisperSend(options) && !options.opening) {
    const refusal = refuseSecondRun(chatId);
    if (refusal) return refusal;
  }
  const stream = await handleSendMessage(repos, chatId, user.id, options);
  return sseStreamResponse(stream);
});
