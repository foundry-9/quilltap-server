/**
 * Groups API v1 - PUT Handler
 *
 * PUT /api/v1/groups/[id] - Update group
 */

import { NextRequest, NextResponse } from 'next/server';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { handlePutDefault, handleSetState } from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import { handleGetHistory, handleHistoryFiling, handleHistorySweepNow, handlePutHistory } from '@/lib/history/routes/owner-history-actions';

/**
 * PUT handler for individual group
 *
 * PUT /api/v1/groups/[id]                 - Update group
 * PUT /api/v1/groups/[id]?action=set-state - Set group state
 */
export async function handlePut(
  req: NextRequest,
  ctx: RequestContext,
  groupId: string
): Promise<NextResponse> {
  return dispatchAction(
    req,
    API['/api/v1/groups/[id]'].PUT,
    {
      'set-state': () => handleSetState(req, groupId, ctx),
      history: () => handlePutHistory(req, 'group', groupId),
    },
    () => handlePutDefault(req, groupId, ctx)
  );
}
