/**
 * Projects API v1 - State Actions
 *
 * GET /api/v1/projects/[id]?action=get-state - Get project state
 * PUT /api/v1/projects/[id]?action=set-state - Set project state
 * DELETE /api/v1/projects/[id]?action=reset-state - Reset project state to empty
 */

import { logger } from '@/lib/logger';
import { exists } from '@/lib/api/middleware';
import { notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { createResetStateHandler, createSetStateHandler } from '@/lib/api/state-handlers';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { toError } from '@/lib/error-utils';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';
import { ProjectStoreUnavailableError } from '@/lib/projects/project-store/schema';

const STATE_CFG = {
  entityName: 'Project',
  idLogKey: 'projectId',
  selectRepo: (repos: RequestContext['repos']) => repos.projects,
} as const;

/**
 * Get project state. A failed read of the store is an error and never an empty
 * state, which the State dialog would save over what is stored.
 */
export async function handleGetState(
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    return await withStrictRepositoryFailures(async () => {
      const project = await repos.projects.findById(projectId);
      if (!exists(project)) {
        return notFound('Project');
      }

      const projectState = (project.state || {}) as Record<string, unknown>;
      // The store's state.json may exist but read as `{}`: say so, with its raw
      // text, so the State dialog never offers `{}` to save over it (#700).
      const unreadable = await readProjectStoreUnreadableState(project);
      logger.debug('[Projects v1] State read for its editor', { projectId, unreadable: unreadable !== null });

      return successResponse({
        success: true,
        state: projectState,
        unreadable,
      });
    });
  } catch (error) {
    // A store that is gone or broken: the middleware answers the 503.
    if (error instanceof ProjectStoreUnavailableError) throw error;
    logger.error('[Projects v1] Error getting state', { projectId }, toError(error));
    return serverError('Failed to get state');
  }
}

export const handleSetState = createSetStateHandler(STATE_CFG);
export const handleResetState = createResetStateHandler(STATE_CFG);
