/**
 * Session API Route (Single-User Mode)
 *
 * GET /api/v1/session - Returns the current user session
 *
 * In single-user mode, this always returns the single user's session.
 */

import { createContextHandler } from '@/lib/api/middleware';
import { successResponse } from '@/lib/api/responses';
import { getOrCreateWorkspaceScopeId } from '@/lib/instance-settings';

/**
 * GET /api/v1/session
 *
 * Returns the current user session.
 * In single-user mode, always returns the single user's session.
 * `instanceId` is this instance's workspace scope id (null if it could not be
 * read): the browser keys its saved tab layout by it (#663).
 */
export const GET = createContextHandler(async (_request, { session }) => {
  return successResponse({
    user: session.user,
    expires: session.expires,
    instanceId: await getOrCreateWorkspaceScopeId(),
  });
});
