/**
 * Projects API v1 - POST Handler
 *
 * POST /api/v1/projects/[id]?action=add-character - Add character to roster
 * POST /api/v1/projects/[id]?action=add-chat - Associate chat with project
 * POST /api/v1/projects/[id]?action=add-file - Associate file with project
 * POST /api/v1/projects/[id]?action=update-tool-settings - Update default tool settings
 */

import type { ApiResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { handleAddCharacter, handleAddChat, handleAddFile, handleUpdateToolSettings } from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import { handleGetHistory, handleHistoryFiling, handleHistorySweepNow, handlePutHistory } from '@/lib/history/routes/owner-history-actions';


/**
 * POST handler for individual project
 */
export async function handlePost(
  req: Request,
  ctx: RequestContext,
  projectId: string
): Promise<ApiResponse> {
  return dispatchAction(req, API['/api/v1/projects/[id]'].POST, {
    'add-character': () => handleAddCharacter(req, projectId, ctx),
    'add-chat': () => handleAddChat(req, projectId, ctx),
    'add-file': () => handleAddFile(req, projectId, ctx),
    'update-tool-settings': () => handleUpdateToolSettings(req, projectId, ctx),
    'history-sweep': () => handleHistorySweepNow('project', projectId),
    'history-filing': () => handleHistoryFiling(req, 'project', projectId),
  });
}
