/**
 * Search and Replace API Routes (v1)
 *
 * Scoped to one chat or one character (the Salon's and Aurora's wizard):
 * POST /api/v1/search-replace?action=execute - Execute a search/replace operation
 * POST /api/v1/search-replace?action=preview - Get preview counts for a search/replace operation
 *
 * Across the whole instance (the Library's Search & Replace tab):
 * POST /api/v1/search-replace?action=global-preview  - Count what a replace would change, class by class
 * POST /api/v1/search-replace?action=global-execute  - Rewrite the classes named in the body
 * GET  /api/v1/search-replace?action=global-progress - Live progress of a running replace (SSE)
 * GET  /api/v1/search-replace?action=global-status   - What replace is running, and how the last one ended
 * POST /api/v1/search-replace?action=global-stop     - Ask the running replace to stop before its next record
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { withCollectionActionDispatch } from '@/lib/api/middleware/actions';
import { executeSearchReplace, getSearchReplacePreview } from '@/lib/search-replace/search-replace-service';
import {
  executeGlobalReplace,
  previewGlobalReplace,
  ReplaceInProgressError,
} from '@/lib/search-replace/global/engine';
import { getGlobalReplaceStatus, requestGlobalReplaceStop } from '@/lib/search-replace/run-lock';
import { REPLACE_TARGET_IDS } from '@/lib/search-replace/targets';
import { GLOBAL_REPLACE_MAX_TEXT_LENGTH, type GlobalReplaceProgressEvent } from '@/lib/search-replace/types';
import { operationProgressSseResponse } from '@/lib/progress/operation-progress-sse';
import { badRequest, conflict } from '@/lib/api/responses';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { API } from '@/lib/api/contract';

// Validation schema for the request
// User-controlled characters use controlledBy: 'user' on the CHARACTER type
const searchReplaceSchema = z.object({
  scope: z.discriminatedUnion('type', [
    z.object({ type: z.literal('chat'), chatId: z.uuid() }),
    z.object({ type: z.literal('character'), characterId: z.uuid() }),
  ]),
  // The counts refuse a longer term (they answer 0), so the replace must too.
  searchText: z.string().min(1, 'Search text is required').max(GLOBAL_REPLACE_MAX_TEXT_LENGTH),
  replaceText: z.string().max(GLOBAL_REPLACE_MAX_TEXT_LENGTH),
  includeMessages: z.boolean().prefault(true),
  includeMemories: z.boolean().prefault(true),
});

/**
 * Handle POST ?action=execute
 * Execute a search/replace operation
 */
async function handleExecute(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  logger.info('POST /api/v1/search-replace?action=execute - Executing search/replace');

  // Parse and validate request body
  const body = await request.json();
  const parseResult = searchReplaceSchema.safeParse(body);

  if (!parseResult.success) {
    logger.warn('Invalid search-replace execute request', {
      errors: parseResult.error.issues,
    });
    return badRequest('Invalid request');
  }

  const validatedRequest = parseResult.data;

  // Execute search/replace. Refused while the Library's replace runs (#441).
  let result;
  try {
    result = await executeSearchReplace(validatedRequest, ctx.user.id);
  } catch (error) {
    if (error instanceof ReplaceInProgressError) {
      logger.info('Refused a scoped search and replace: the global one is running');
      return conflict(error.message);
    }
    throw error;
  }

  logger.info('Search-replace execution complete', result);

  return NextResponse.json(result);
}

/**
 * Handle POST ?action=preview
 * Get preview counts for a search/replace operation
 */
async function handlePreview(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  // Parse and validate request body
  const body = await request.json();
  const parseResult = searchReplaceSchema.safeParse(body);

  if (!parseResult.success) {
    logger.warn('Invalid search-replace preview request', {
      errors: parseResult.error.issues,
    });
    return badRequest('Invalid request');
  }

  const validatedRequest = parseResult.data;

  // Get preview counts
  const preview = await getSearchReplacePreview(
    validatedRequest,
    ctx.user.id
  );

  return NextResponse.json(preview);
}

// The Library's global tool. Strict: an unknown field, an unknown class or a
// search for nothing but whitespace is a 400 (the middleware answers a thrown
// ZodError), never a replace of something the operator did not ask for.
const globalReplaceSchema = z
  .strictObject({
    searchText: z
      .string()
      .min(1, 'Search text is required')
      .max(GLOBAL_REPLACE_MAX_TEXT_LENGTH)
      .refine((text) => text.trim().length > 0, 'Search text is required'),
    replaceText: z.string().max(GLOBAL_REPLACE_MAX_TEXT_LENGTH),
    caseSensitive: z.boolean(),
    wholeWord: z.boolean(),
    targets: z.array(z.enum(REPLACE_TARGET_IDS)).min(1, 'Choose at least one class'),
    progressId: z.uuid().optional(),
  })
  .refine((body) => body.searchText !== body.replaceText, {
    error: 'The replacement is the same as the search text',
    path: ['replaceText'],
  });

/**
 * Handle POST ?action=global-preview
 * Count what a replace would change in each class. Writes nothing.
 */
async function handleGlobalPreview(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  const body = globalReplaceSchema.parse(await request.json());
  logger.debug('POST /api/v1/search-replace?action=global-preview', {
    searchTextLength: body.searchText.length,
    classes: body.targets.length,
  });
  return NextResponse.json(await previewGlobalReplace(body, ctx.user.id));
}

/**
 * Handle POST ?action=global-execute
 * Rewrite the classes named in the body. Blocks until the replace is done;
 * progress travels on the side channel below, under the body's `progressId`.
 */
async function handleGlobalExecute(
  request: NextRequest,
  ctx: RequestContext
): Promise<NextResponse> {
  const body = globalReplaceSchema.parse(await request.json());
  logger.info('POST /api/v1/search-replace?action=global-execute', {
    searchTextLength: body.searchText.length,
    replaceTextLength: body.replaceText.length,
    targets: body.targets,
    tracked: !!body.progressId,
  });
  try {
    return NextResponse.json(await executeGlobalReplace(body, ctx.user.id));
  } catch (error) {
    if (error instanceof ReplaceInProgressError) {
      logger.info('Refused a search and replace: one is already running');
      return conflict(error.message);
    }
    throw error;
  }
}

/**
 * Handle GET ?action=global-progress&id=<progressId>
 * The progress side channel of a running replace. The bus buffers per id, so
 * a reader that attaches late replays what it missed.
 */
async function handleGlobalProgress(request: NextRequest): Promise<NextResponse> {
  const id = request.nextUrl.searchParams.get('id');
  if (!id || !z.uuid().safeParse(id).success) {
    return badRequest('Missing progress id');
  }
  logger.debug('GET /api/v1/search-replace?action=global-progress - attaching a progress reader', {
    progressId: id,
  });
  return operationProgressSseResponse<GlobalReplaceProgressEvent>(id, request);
}

/**
 * Handle GET ?action=global-status
 * What replace is running (so a reloaded page can re-attach to its progress
 * by `progressId`), and how the last one ended (#441).
 */
async function handleGlobalStatus(): Promise<NextResponse> {
  const status = getGlobalReplaceStatus();
  logger.debug('GET /api/v1/search-replace?action=global-status', {
    running: status.running !== null,
    stopRequested: status.running?.stopRequested ?? false,
    last: status.last?.outcome ?? null,
    scopedRuns: status.scopedRuns,
  });
  return NextResponse.json(status);
}

/**
 * Handle POST ?action=global-stop
 * Ask the running replace to stop before its next record. What it has
 * already rewritten stays rewritten. 409 when nothing is running.
 */
async function handleGlobalStop(): Promise<NextResponse> {
  if (!requestGlobalReplaceStop()) {
    logger.info('Asked to stop a search and replace, but none is running');
    return conflict('No search and replace is running.');
  }
  return NextResponse.json({ stopRequested: true });
}

/**
 * POST /api/v1/search-replace
 * Requires action parameter: execute, preview, global-execute, global-preview or global-stop
 */
export const POST = createContextHandler(
  withCollectionActionDispatch(
    API['/api/v1/search-replace'].POST,
    {
      execute: handleExecute,
      preview: handlePreview,
      'global-execute': handleGlobalExecute,
      'global-preview': handleGlobalPreview,
      'global-stop': handleGlobalStop,
    },
    // No default handler - action is required
    async () => badRequest('Action parameter required: execute, preview, global-execute, global-preview or global-stop')
  )
);

/**
 * GET /api/v1/search-replace
 * Requires action parameter: global-progress or global-status
 */
export const GET = createContextHandler(
  withCollectionActionDispatch(
    API['/api/v1/search-replace'].GET,
    {
      'global-progress': handleGlobalProgress,
      'global-status': handleGlobalStatus,
    },
    async () => badRequest('Action parameter required: global-progress or global-status')
  )
);
