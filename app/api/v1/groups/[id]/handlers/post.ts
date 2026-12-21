/**
 * Groups API v1 - POST Handler
 *
 * POST /api/v1/groups/[id]?action=addMember - Add character to group
 */

import type { ApiResponse } from '@/lib/api/responses';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { handleAddMember } from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import { handleGetHistory, handleHistoryFiling, handleHistorySweepNow, handlePutHistory } from '@/lib/history/routes/owner-history-actions';


/**
 * POST handler for individual group
 */
export async function handlePost(
  req: Request,
  ctx: RequestContext,
  groupId: string
): Promise<ApiResponse> {
  return dispatchAction(req, API['/api/v1/groups/[id]'].POST, {
    addMember: () => handleAddMember(req, groupId, ctx),
    'history-sweep': () => handleHistorySweepNow('group', groupId),
    'history-filing': () => handleHistoryFiling(req, 'group', groupId),
  });
}
