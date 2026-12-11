/**
 * Conversation Summaries System API v1
 *
 * - POST /api/v1/system/conversation-summaries?action=regenerate
 *     Enqueue a background backfill that re-mirrors every summarized chat's
 *     context summary into its participant character vaults (the files the
 *     Commonplace Book's relevant-conversations retrieval reads). Returns
 *     immediately; the work runs in the background.
 * - GET /api/v1/system/conversation-summaries?action=regenerate
 *     Report whether a regeneration is in flight.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, dispatchAction } from '@/lib/api/middleware';
import { serverError } from '@/lib/api/responses';
import { enqueueRegenerateConversationSummaries } from '@/lib/background-jobs/queue-service';
import { logger } from '@/lib/logger';
import { API } from '@/lib/api/contract';
import { getErrorMessage } from '@/lib/error-utils';

export const GET = createContextHandler(async (req, { user, repos }) =>
  dispatchAction(req, API['/api/v1/system/conversation-summaries'].GET, { regenerate: () => handleRegenerateStatus(req, { user, repos }) })
);

export const POST = createContextHandler(async (req) =>
  dispatchAction(req, API['/api/v1/system/conversation-summaries'].POST, { regenerate: () => handleRegenerate(req) })
);

async function handleRegenerate(_req: NextRequest) {
  try {
    const { jobId, isNew } = await enqueueRegenerateConversationSummaries();
    logger.info('[ConversationSummaries API] Enqueued summary regeneration', {
      jobId,
      isNew,
    });
    return NextResponse.json({
      success: true,
      jobId,
      message: isNew
        ? 'Conversation summaries are being re-mirrored into the character vaults in the background.'
        : 'A summary regeneration is already in flight; the existing one will complete.',
    });
  } catch (error) {
    logger.error('[ConversationSummaries API] Failed to enqueue summary regeneration', {
      error: getErrorMessage(error),
    });
    return serverError('Failed to enqueue summary regeneration');
  }
}

async function handleRegenerateStatus(
  _req: NextRequest,
  { repos }: { user: { id: string }; repos: any },
) {
  const counts = await repos.backgroundJobs.countByTypes(['REGENERATE_CONVERSATION_SUMMARIES'], ['PENDING', 'PROCESSING']);
  const inFlight = counts.REGENERATE_CONVERSATION_SUMMARIES ?? 0;
  logger.debug('[ConversationSummaries API] Regeneration status', { inFlight });
  return NextResponse.json({ success: true, inFlight });
}
