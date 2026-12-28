/**
 * System Tools — delete all user data, and its preview.
 *
 * Served by `server/routes/v1/system/tools/route.ts`:
 *   GET  ?action=delete-data-preview
 *   POST ?action=delete-data
 */

import { z } from 'zod';
import type { RequestContext } from '@/lib/api/middleware';
import { errorResponse, serverError, successResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { deleteAllUserData, previewDeleteAllUserData } from '@/lib/backup/restore-service';
import { toError } from '@/lib/error-utils';
import { runStoppable } from '@/lib/process/stoppable-runs';
import { JobsStillRunningError, withJobsSuspended } from '@/lib/background-jobs/suspension';

const DELETE_CONFIRMATION = 'DELETE_ALL_MY_DATA';

/** POST ?action=delete-data body. */
export const deleteDataBodySchema = z.object({
  confirm: z.literal(DELETE_CONFIRMATION, {
    error: `Confirmation required. Send { "confirm": "${DELETE_CONFIRMATION}" }`,
  }),
  // Archived-character bundles are kept unless the client explicitly opts
  // into wiping them (spec §4.7 — the destructive choice must be explicit).
  keepArchivedCharacterBundles: z.boolean().optional(),
});

export async function handleDeleteData(req: Request, context: RequestContext) {
  const { user } = context;

  try {
    const raw: unknown = await req.json();
    if ((raw as { confirm?: unknown } | null)?.confirm !== DELETE_CONFIRMATION) {
      logger.warn('[System Tools v1] Delete all data attempted without confirmation', {
        userId: user.id,
      });
    }
    const body = deleteDataBodySchema.parse(raw);

    const keepArchivedCharacterBundles = body.keepArchivedCharacterBundles !== false;

    logger.info('[System Tools v1] Starting complete data deletion', {
      userId: user.id,
      keepArchivedCharacterBundles,
    });

    const summary = await runStoppable(
      'delete-data',
      // No job runs through the wipe: its result would be written afterwards.
      () => withJobsSuspended('delete-data', () => deleteAllUserData({ keepArchivedCharacterBundles })),
      { mustFinish: 'all data is being deleted' },
    );

    logger.info('[System Tools v1] Complete data deletion finished', { userId: user.id, summary });

    return successResponse({ success: true, summary });
  } catch (error) {
    if (error instanceof z.ZodError) throw error;
    if (error instanceof JobsStillRunningError) {
      logger.warn('[System Tools v1] Refused to delete all data: a job could not be stopped', { userId: user.id });
      return errorResponse(error.message, 409, { code: error.code });
    }
    logger.error(
      '[System Tools v1] Delete all data failed',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to delete data');
  }
}

export async function handleDeleteDataPreview(_req: Request, context: RequestContext) {
  const { user } = context;

  try {
    logger.debug('[System Tools v1] Generating delete preview', { userId: user.id });

    const summary = await previewDeleteAllUserData();

    logger.info('[System Tools v1] Delete preview generated', { userId: user.id, summary });

    return successResponse({ success: true, summary });
  } catch (error) {
    logger.error(
      '[System Tools v1] Preview delete failed',
      { userId: user.id },
      toError(error)
    );
    return serverError('Failed to preview data deletion');
  }
}
