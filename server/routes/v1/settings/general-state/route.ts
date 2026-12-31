/**
 * General State Settings Routes (v1)
 *
 * GET    /api/v1/settings/general-state - Read instance-wide general state
 * PUT    /api/v1/settings/general-state - Replace instance-wide general state
 * DELETE /api/v1/settings/general-state - Reset general state to {}
 *
 * General state is the bottom tier of the four-tier state cascade
 * (chat → project → group → general). Unlike chat/project/group state there is
 * no entity row or repo — it lives as a `state.json` document at the root of
 * the singleton "Quilltap General" mount, provisioned idempotently at startup
 * (see `lib/mount-index/general-state.ts`). Hence this route is bespoke rather
 * than built on the shared entity state handlers.
 */

import { createContextHandler } from '@/lib/api/middleware';
import { successResponse, storeWriteErrorResponse, serverError, validationError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { stateBodySchema } from '@/lib/api/state-handlers';
import { readGeneralStateForEditor, writeGeneralState } from '@/lib/mount-index/general-state';
import { FixedPathOccupiedError } from '@/lib/mount-index/fixed-path-occupied-error';
import { toError } from '@/lib/error-utils';

export const GET = createContextHandler(async () => {
  try {
    const { state, unreadable } = await readGeneralStateForEditor();
    // `unreadable`: the file exists but reads as `{}` — its raw text, so the
    // State dialog can show it instead of an empty object (#700).
    return successResponse({ success: true, state, unreadable });
  } catch (error) {
    logger.error('[Settings v1] Error reading general state', {}, toError(error));
    return serverError('Failed to read general state');
  }
});

export const PUT = createContextHandler(async (req: Request) => {
  try {
    const body = await req.json();
    const parsed = stateBodySchema.safeParse(body);
    if (!parsed.success) {
      return validationError(parsed.error);
    }

    await writeGeneralState(parsed.data.state);
    logger.info('[Settings v1] General state updated (instance-wide)', {
      stateKeys: Object.keys(parsed.data.state),
    });
    return successResponse({ success: true, state: parsed.data.state });
  } catch (error) {
    // An upload holds state.json's path: the middleware answers the 409.
    if (error instanceof FixedPathOccupiedError) throw error;
    const noRoom = storeWriteErrorResponse(error);
    if (noRoom) return noRoom;
    logger.error('[Settings v1] Error updating general state', {}, toError(error));
    return serverError('Failed to update general state');
  }
});

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextHandler(async () => {
  try {
    const { state: previousState } = await readGeneralStateForEditor();
    await writeGeneralState({});
    logger.info('[Settings v1] General state reset (instance-wide)');
    return successResponse({ success: true, previousState });
  } catch (error) {
    // An upload holds state.json's path: the middleware answers the 409.
    if (error instanceof FixedPathOccupiedError) throw error;
    const noRoom = storeWriteErrorResponse(error);
    if (noRoom) return noRoom;
    logger.error('[Settings v1] Error resetting general state', {}, toError(error));
    return serverError('Failed to reset general state');
  }
});
