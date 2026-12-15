/**
 * Projects API v1 - State Actions
 *
 * GET /api/v1/projects/[id]?action=get-state - Get project state
 * PUT /api/v1/projects/[id]?action=set-state - Set project state
 * DELETE /api/v1/projects/[id]?action=reset-state - Reset project state to empty
 */

import { NextResponse } from 'next/server';
import { exists } from '@/lib/api/middleware';
import { notFound, successResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { createResetStateHandler, createSetStateHandler } from '@/lib/api/state-handlers';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';

const STATE_CFG = {
  entityName: 'Project',
  idLogKey: 'projectId',
  selectRepo: (repos: RequestContext['repos']) => repos.projects,
} as const;

/**
 * Get project state
 */
export async function handleGetState(
  projectId: string,
  { repos }: RequestContext
): Promise<NextResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }

  const projectState = (project.state || {}) as Record<string, unknown>;
  // The store's state.json may exist but read as `{}`: say so, with its raw
  // text, so the State dialog never offers `{}` to save over it (#700).
  const unreadable = await readProjectStoreUnreadableState(project);

  return successResponse({
    success: true,
    state: projectState,
    unreadable,
  });
}

export const handleSetState = createSetStateHandler(STATE_CFG);
export const handleResetState = createResetStateHandler(STATE_CFG);
