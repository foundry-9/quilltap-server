/**
 * Help Chats API v1 - Individual Endpoint
 *
 * GET /api/v1/help-chats/[id] - Get help chat details
 * PATCH /api/v1/help-chats/[id] - Update help chat (rename)
 * DELETE /api/v1/help-chats/[id] - Delete help chat
 * PATCH /api/v1/help-chats/[id]?action=update-context - Update page context
 * POST /api/v1/help-chats/[id]?action=stop-turn - Stop the reply being written
 */

import { createContextParamsHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { createServiceLogger } from '@/lib/logging/create-logger';
import type { ChatEvent } from '@/lib/schemas/types';
import { handleStopConversation } from '@/lib/api/stop-conversation';
import { notFound, badRequest, serverError, successResponse, messageResponse, type ApiResponse } from '@/lib/api/responses';
import { enrichParticipantSummary } from '@/lib/services/chat-enrichment.service';
import { API } from '@/lib/api/contract';
import { renameSchema, updateContextSchema } from '@/lib/api/contract/schemas/help-chats';

const logger = createServiceLogger('HelpChatsItemRoute');


// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Verify chat exists, belongs to user, and is a help chat.
 * Returns the chat or a Response error.
 */
async function verifyHelpChat(
  id: string,
  context: RequestContext
): Promise<{ chat: any } | ApiResponse> {
  const { user, repos } = context;
  const chat = await repos.chats.findById(id);

  if (!chat) {
    return notFound('Help chat');
  }

  if (chat.chatType !== 'help') {
    return notFound('Help chat');
  }

  return { chat };
}

// ============================================================================
// Handler Functions
// ============================================================================

/**
 * Get help chat details
 */
async function handleGet(
  _req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyHelpChat(id, context);
  if (result instanceof Response) return result;
  const { chat } = result;

  const enrichedParticipants = await Promise.all(
    chat.participants.map((p: any) => enrichParticipantSummary(p, repos))
  );

  const messages = await repos.chats.getMessages(id);

  return successResponse({
    chat: {
      ...chat,
      participants: enrichedParticipants,
      messageCount: messages.length,
    },
  });
}

/**
 * Rename a help chat
 */
async function handleRename(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyHelpChat(id, context);
  if (result instanceof Response) return result;

  const body = await req.json();
  const validatedData = renameSchema.parse(body);

  const updated = await repos.chats.update(id, {
    title: validatedData.title,
    isManuallyRenamed: true,
  });

  if (!updated) {
    return serverError('Failed to update help chat');
  }

  logger.info('Help chat renamed', { chatId: id, title: validatedData.title });

  return successResponse({ chat: updated });
}

/**
 * Update page context for a help chat
 */
async function handleUpdateContext(
  req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyHelpChat(id, context);
  if (result instanceof Response) return result;

  const body = await req.json();
  const validatedData = updateContextSchema.parse(body);

  // Update the helpPageUrl on the chat
  const updated = await repos.chats.update(id, {
    helpPageUrl: validatedData.pageUrl,
  });

  if (!updated) {
    return serverError('Failed to update help chat context');
  }

  // Inject a system message noting the navigation
  const systemMessage: ChatEvent = {
    type: 'message',
    id: crypto.randomUUID(),
    role: 'SYSTEM',
    content: `[System: User navigated to ${validatedData.pageUrl}]`,
    attachments: [],
    createdAt: new Date().toISOString(),
  };
  await repos.chats.addMessage(id, systemMessage);

  logger.info('Help chat context updated', { chatId: id, pageUrl: validatedData.pageUrl });

  return successResponse({ chat: updated });
}

/** Stop the reply being written. What had streamed is kept as the reply. */
async function handleStop(context: RequestContext, id: string): Promise<ApiResponse> {
  const result = await verifyHelpChat(id, context);
  if (result instanceof Response) return result;
  return handleStopConversation(id, 'help-chat');
}

/**
 * Delete a help chat
 */
async function handleDelete(
  _req: Request,
  context: RequestContext,
  id: string
): Promise<ApiResponse> {
  const { repos } = context;

  const result = await verifyHelpChat(id, context);
  if (result instanceof Response) return result;

  const deleted = await repos.chats.delete(id);
  if (!deleted) {
    return serverError('Failed to delete help chat');
  }

  logger.info('Help chat deleted', { chatId: id });

  return messageResponse('Help chat deleted successfully');
}

// ============================================================================
// Route Handlers
// ============================================================================

/**
 * GET /api/v1/help-chats/[id]
 * Get help chat details
 */
export const GET = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) => {
    return handleGet(req, context, id);
  }
);

/**
 * PATCH /api/v1/help-chats/[id]
 * Update help chat — rename or update context
 */
export const PATCH = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) =>
    dispatchAction(
      req,
      API['/api/v1/help-chats/[id]'].PATCH,
      { 'update-context': () => handleUpdateContext(req, context, id) },
      () => handleRename(req, context, id)
    )
);

/**
 * POST /api/v1/help-chats/[id]?action=stop-turn
 * Stop the reply being written
 */
export const POST = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) =>
    dispatchAction(req, API['/api/v1/help-chats/[id]'].POST, { 'stop-turn': () => handleStop(context, id) })
);

/**
 * DELETE /api/v1/help-chats/[id]
 * Delete a help chat
 */
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(
  async (req, context, { id }) => {
    return handleDelete(req, context, id);
  }
);
