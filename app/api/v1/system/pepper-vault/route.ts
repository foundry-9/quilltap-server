/**
 * Pepper Vault API v1 — DEPRECATED
 *
 * This endpoint has been replaced by /api/v1/system/unlock.
 * Returns 410 Gone for all requests to signal clients to update.
 *
 * @deprecated Use /api/v1/system/unlock instead
 */

import { createContextFreeHandler } from '@/lib/api/middleware';
import { categoryErrorResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

/** A category answer: `error` is 'Gone', `message` the sentence. */
function gone() {
  logger.debug('[Pepper Vault v1] Retired endpoint called; answering 410');
  return categoryErrorResponse('Gone', 'The pepper-vault endpoint has been replaced by /api/v1/system/unlock', 410, {
    extra: { replacement: '/api/v1/system/unlock' },
  });
}

export const GET = createContextFreeHandler(async () => gone());

export const POST = createContextFreeHandler(async () => gone());
