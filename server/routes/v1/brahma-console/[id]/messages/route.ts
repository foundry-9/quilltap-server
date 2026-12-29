/**
 * Brahma Console Messages API v1 Route
 *
 * POST /api/v1/brahma-console/[id]/messages - Send a message, get an SSE stream
 * GET  /api/v1/brahma-console/[id]/messages - Load messages
 */

import { refuseSecondRun } from '@/lib/api/second-run';
import { isRunOpen } from '@/lib/chat/turn-control';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { handleBrahmaConsoleMessage } from '@/lib/services/brahma-console/orchestrator.service';
import { badRequest, successResponse, type ApiResponse } from '@/lib/api/responses';
import { describeConsoleAttachments, findConsoleAttachmentLink, collectAttachmentIds } from '@/lib/brahma-console/attachments';
import { verifyBrahmaChat } from '../../_shared';
import { sendMessageSchema } from '@/lib/api/contract/schemas/brahma-console';

const logger = createServiceLogger('BrahmaConsoleMessagesRoute');

// ============================================================================
// Handler Functions
// ============================================================================

async function handleSendMessage(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { user, repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;

  const body = await req.json();
  const parsed = sendMessageSchema.parse(body);

  // Every attachment must be a Console attachment: a link still directly
  // under Brahma/ in Quilltap General.
  const fileIds = [...new Set(parsed.fileIds ?? [])];
  for (const fileId of fileIds) {
    if (!(await findConsoleAttachmentLink(fileId, repos))) {
      return badRequest(`Attachment ${fileId} is not a Console attachment`);
    }
  }

  const refusal = refuseSecondRun(id);
  if (refusal) return refusal;
  const stream = await handleBrahmaConsoleMessage(repos, id, user.id, {
    content: parsed.content,
    fileIds,
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}

async function handleGetMessages(
  _req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyBrahmaChat(id, context);
  if (result instanceof Response) return result;

  // Read before the transcript, so a run said to be over has all its lines in it.
  const runOpen = isRunOpen(id);
  const messages = await repos.chats.getMessages(id);

  // Attachments resolved for rendering: name, type, where it lives now, and
  // whether it is gone.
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

  logger.debug('Loaded Brahma Console messages', { chatId: id, messages: messages.length, runOpen });

  return successResponse({ messages: rendered, runOpen });
}

// ============================================================================
// Route Handlers
// ============================================================================

export const POST = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) => {
    return handleSendMessage(req, context, id);
  }
);

export const GET = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) => {
    return handleGetMessages(req, context, id);
  }
);
