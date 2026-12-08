/**
 * System Deployment API v1
 *
 * GET /api/v1/system/deployment - Returns deployment information
 */

import { isUserManaged } from '@/lib/env';
import { successResponse } from '@/lib/api/responses';
import { createContextFreeHandler } from '@/lib/api/middleware';

/**
 * GET /api/v1/system/deployment
 * Returns deployment information including whether this is a user-managed (self-hosted) deployment.
 * This endpoint is unauthenticated as it's needed during app initialization.
 */
export const GET = createContextFreeHandler(async () => {
  return successResponse({
    isUserManaged,
    // isHosted is the inverse - true if this is a hosted/cloud deployment
    isHosted: !isUserManaged,
  });
});
