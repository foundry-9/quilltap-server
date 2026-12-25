/**
 * Calliope Messages API v1 Route
 *
 * POST /api/v1/calliope/[id]/messages - Send a message, get an SSE stream
 * GET  /api/v1/calliope/[id]/messages - Load messages, with her proposals judged against the draft as it now is
 *
 * The stream is the console engine's stream frames, as Brahma's. A picture
 * her model cannot read passes the picture gate first (#657): one describer,
 * the one the composer named, one call; a stale name or a failed description
 * is a 409 carrying what to offer next, and nothing is stored or streamed.
 */

import { refuseSecondRun } from '@/lib/api/second-run';
import { isRunOpen } from '@/lib/chat/turn-control';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { badRequest, errorResponse, successResponse, type ApiResponse } from '@/lib/api/responses';
import { gateConsolePictures } from '@/lib/services/console-engine/picture-gate';
import { PICTURE_NOT_DESCRIBED, PICTURE_ROUTE_CHANGED } from '@/lib/console-engine/picture-consent';
import { collectAttachmentIds, describeConsoleAttachments, findConsoleAttachmentLink } from '@/lib/console-engine/attachments';
import { CALLIOPE_ATTACHMENT_FOLDER, CALLIOPE_PERSONA, handleCalliopeMessage } from '@/lib/services/calliope/persona';
import { storedProposals, viewProposal, type ProposalView } from '@/lib/calliope/proposals';
import { readDraft, ThemeDraftNotFoundError } from '@/lib/themes/drafts';

import { verifyCalliopeChat } from '../../_shared';
import { sendMessageSchema } from '@/lib/api/contract/schemas/calliope';

const logger = createServiceLogger('CalliopeMessagesRoute');

// ============================================================================
// Handler Functions
// ============================================================================

async function handleSendMessage(req: Request, context: RequestContext, id: string): Promise<ApiResponse> {
  const { user, repos } = context;
  const result = await verifyCalliopeChat(id, context);
  if (result instanceof Response) return result;
  const { chat } = result;

  // Before the picture gate, which may call a model.
  const busy = refuseSecondRun(id);
  if (busy) return busy;

  const parsed = sendMessageSchema.parse(await req.json());

  // Every attachment must still sit directly under Calliope/ in Quilltap General.
  const fileIds = [...new Set(parsed.fileIds ?? [])];
  for (const fileId of fileIds) {
    if (!(await findConsoleAttachmentLink(CALLIOPE_ATTACHMENT_FOLDER, fileId, repos))) {
      return badRequest(`Attachment ${fileId} is not one of Calliope's attachments`);
    }
  }

  // A picture her model cannot read goes only where the composer said, once.
  const gate = await gateConsolePictures(CALLIOPE_PERSONA, repos, user.id, {
    chat,
    fileIds,
    tried: parsed.pictureRoute?.tried ?? [],
    expected: parsed.pictureRoute?.expected,
  });
  if (!gate.ok) {
    const { refusal } = gate;
    logger.debug('Calliope Send held at the picture gate', { chatId: id, reason: refusal.reason, next: refusal.route.kind });
    return errorResponse(
      refusal.reason === 'not-described'
        ? 'The picture could not be described, so nothing was sent.'
        : 'Where the picture would go has changed, so nothing was sent.',
      409,
      { code: refusal.reason === 'not-described' ? PICTURE_NOT_DESCRIBED : PICTURE_ROUTE_CHANGED, details: refusal },
    );
  }

  const refusal = refuseSecondRun(id);
  if (refusal) return refusal;
  const stream = await handleCalliopeMessage(repos, id, user.id, {
    content: parsed.content,
    fileIds,
    describedPictures: gate.described,
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}

async function handleGetMessages(_req: Request, context: RequestContext, id: string): Promise<ApiResponse> {
  const { repos } = context;
  const result = await verifyCalliopeChat(id, context);
  if (result instanceof Response) return result;
  const { chat } = result;

  // Read before the transcript, so a run said to be over has all its lines in it.
  const runOpen = isRunOpen(id);
  const messages = await repos.chats.getMessages(id);

  // Attachments resolved for rendering, as Brahma's are.
  const views = await describeConsoleAttachments(collectAttachmentIds(messages), repos);
  const rendered = messages.map((m) => {
    if (m.type !== 'message' || !m.attachments || m.attachments.length === 0) return m;
    return {
      ...m,
      attachments: m.attachments.map((attachmentId) => views.get(attachmentId) ?? {
        id: attachmentId,
        filename: 'Missing file',
        mimeType: 'application/octet-stream',
        isImage: false,
        path: null,
        mountPointId: null,
        missing: true,
      }),
    };
  });

  // Her proposals, each judged against the draft as it now is.
  let proposals: ProposalView[] = [];
  let draftMissing = false;
  try {
    const draft = await readDraft(chat.themeDraftId);
    proposals = storedProposals(messages).map((stored) => viewProposal(stored, draft));
  } catch (error) {
    if (!(error instanceof ThemeDraftNotFoundError)) throw error;
    draftMissing = true;
  }
  logger.debug('Loaded Calliope messages', { chatId: id, messages: messages.length, proposals: proposals.length, draftMissing });

  return successResponse({ messages: rendered, proposals, draftMissing, runOpen });
}

// ============================================================================
// Route Handlers
// ============================================================================

export const POST = createContextParamsHandler<{ id: string }>(async (req, context, { id }) =>
  handleSendMessage(req, context, id)
);

export const GET = createContextParamsHandler<{ id: string }>(async (req, context, { id }) =>
  handleGetMessages(req, context, id)
);
