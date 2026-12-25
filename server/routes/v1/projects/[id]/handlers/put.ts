/**
 * Projects API v1 - PUT Handler
 *
 * PUT /api/v1/projects/[id] - Update project
 * PUT /api/v1/projects/[id]?action=set-state - Set project state
 */

import type { ApiResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { handlePutDefault, handleSetState, handlePutAesthetic } from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import { handleGetHistory, handleHistoryFiling, handleHistorySweepNow, handlePutHistory } from '@/lib/history/routes/owner-history-actions';


/**
 * PUT handler for individual project
 */
export async function handlePut(
  req: Request,
  ctx: RequestContext,
  projectId: string
): Promise<ApiResponse> {
  return dispatchAction(
    req,
    API['/api/v1/projects/[id]'].PUT,
    {
      'set-state': () => handleSetState(req, projectId, ctx),
      aesthetic: () => handlePutAesthetic(req, projectId, ctx),
      history: () => handlePutHistory(req, 'project', projectId),
    },
    () => handlePutDefault(req, projectId, ctx)
  );
}
