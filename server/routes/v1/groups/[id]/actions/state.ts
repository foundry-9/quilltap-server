/**
 * Groups API v1 - State Actions
 *
 * GET    /api/v1/groups/[id]?action=get-state   - Get group state
 * PUT    /api/v1/groups/[id]?action=set-state   - Set group state
 * DELETE /api/v1/groups/[id]?action=reset-state - Reset group state to empty
 *
 * Groups are instance-global (no per-user ownership), so state mutations reuse
 * the shared handlers with an existence-only check — the chat pattern, NOT the
 * project pattern's `exists`. Unlike chats, a group has no parent tier
 * in the cascade at this endpoint, so `handleGetState` simply returns the
 * group's own state (the cascade merge happens on the chat get-state route).
 */

import { logger } from '@/lib/logger';
import { serverError, notFound, type ApiResponse } from '@/lib/api/responses';
import type { RequestContext } from '@/lib/api/middleware';
import { createResetStateHandler, createSetStateHandler } from '@/lib/api/state-handlers';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { toError } from '@/lib/error-utils';
import { readGroupStoreUnreadableState } from '@/lib/groups/group-store/overlay';

const STATE_CFG = {
  entityName: 'Group',
  idLogKey: 'groupId',
  selectRepo: (repos: RequestContext['repos']) => repos.groups,
} as const;

/**
 * Get a single group's own state (no parent tier at this endpoint). A failed
 * read of the store is an error and never an empty state, which the State dialog
 * would save over what is stored.
 */
export async function handleGetState(
  groupId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  try {
    return await withStrictRepositoryFailures(async () => {
      const group = await repos.groups.findById(groupId);
      if (!group) {
        return notFound('Group');
      }

      // The store's state.json may exist but read as `{}`: say so, with its
      // raw text, so the State dialog never offers `{}` to save over it (#700).
      const unreadable = await readGroupStoreUnreadableState(group);
      logger.debug('[Groups v1] State read for its editor', { groupId, unreadable: unreadable !== null });

      return Response.json({
        success: true,
        state: (group.state ?? {}) as Record<string, unknown>,
        unreadable,
      });
    });
  } catch (error) {
    logger.error('[Groups v1] Error getting state', { groupId }, toError(error));
    return serverError('Failed to get state');
  }
}

export const handleSetState = createSetStateHandler(STATE_CFG);
export const handleResetState = createResetStateHandler(STATE_CFG);
