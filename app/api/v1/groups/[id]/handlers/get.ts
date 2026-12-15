/**
 * Groups API v1 - GET Handler
 *
 * GET /api/v1/groups/[id] - Get group details
 * GET /api/v1/groups/[id]?action=members - List member characters
 * GET /api/v1/groups/[id]?action=get-state - Get the group's state
 *
 * The registry entry, `lib/api/contract/resources/groups.ts`, declares them.
 */

import { NextRequest, NextResponse } from 'next/server';
import { dispatchAction } from '@/lib/api/middleware/actions';
import {
  handleGetDefault,
  handleGetMembers,
  handleGetState,
} from '../actions';
import type { RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import { handleGetHistory, handleHistoryFiling, handleHistorySweepNow, handlePutHistory } from '@/lib/history/routes/owner-history-actions';


/**
 * GET handler for individual group
 */
export async function handleGet(
  req: NextRequest,
  ctx: RequestContext,
  groupId: string
): Promise<NextResponse> {
  return dispatchAction(
    req,
    API['/api/v1/groups/[id]'].GET,
    {
      members: () => handleGetMembers(groupId, ctx),
      'get-state': () => handleGetState(groupId, ctx),
      history: () => handleGetHistory('group', groupId),
    },
    () => handleGetDefault(groupId, ctx)
  );
}
