/**
 * POST /api/v1/files?action=relink-from-backup
 *
 * Point stored references that name a deleted `files` row back at a
 * document-store link holding the same content, matched through the row's
 * content hash in an older main-database backup (`relinkFromBackup`).
 * Body: `{ backup, dryRun? }`; `dryRun` defaults to true.
 */

import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, successResponse, validationError } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/request-body';
import { relinkFromBackupBody } from '@/lib/api/contract/schemas/files';
import type { RelinkFromBackupResponse } from '@/lib/api/contract/responses/files';
import { relinkFromBackup, RelinkFromBackupError } from '@/lib/backup/relink-from-backup';
import { BackupOpenError, listMainDatabaseBackups } from '@/lib/database/backends/sqlite/physical-backup';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';

export async function handleRelinkFromBackup(request: NextRequest): Promise<NextResponse> {
  const parsed = relinkFromBackupBody.safeParse(await readJsonBody(request, {}));
  if (!parsed.success) {
    return validationError(parsed.error);
  }
  const { backup, dryRun } = parsed.data;
  logger.debug('[Files API] Relink from backup', { backup, dryRun });
  try {
    const data = await relinkFromBackup({ backup, dryRun });
    return successResponse<RelinkFromBackupResponse>({ data });
  } catch (error) {
    if (error instanceof BackupOpenError) {
      const status = error.reason === 'unreadable' ? 409 : error.reason === 'not-found' ? 404 : 400;
      return errorResponse(error.message, status, {
        code: `BACKUP_${error.reason.toUpperCase().replace('-', '_')}`,
        details: { backups: listMainDatabaseBackups() },
      });
    }
    if (error instanceof RelinkFromBackupError) {
      return errorResponse(error.message, error.status, { code: 'RELINK_UNAVAILABLE' });
    }
    logger.error('[Files API] Relink from backup failed', { backup, dryRun, error: getErrorMessage(error) });
    return errorResponse('Relinking from the backup failed', 500, { code: 'RELINK_FAILED' });
  }
}
