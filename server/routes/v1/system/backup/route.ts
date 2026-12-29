/**
 * System Backup API v1 - Collection Endpoint
 *
 * POST /api/v1/system/backup - Create a new backup for download
 */

import { createContextHandler } from '@/lib/api/middleware';
import { readJsonBody } from '@/lib/api/request-body';
import { createBackup } from '@/lib/backup/backup-service';
import { storeTemporaryBackup } from '@/lib/backup/temporary-storage';
import { logger } from '@/lib/logger';
import { randomUUID } from 'crypto';
import { serverError } from '@/lib/api/responses';
import { toError } from '@/lib/error-utils';
import { runStoppable } from '@/lib/process/stoppable-runs';

/**
 * POST /api/v1/system/backup - Create a new backup
 */
export const POST = createContextHandler(async (req, { user }) => {
  // `{ compact?: boolean }` — omit or send `false` for a full-fidelity
  // backup, which is the default. A body is optional; a malformed one is the
  // middleware's 400.
  const body = await readJsonBody(req, {});
  const compact = (body as { compact?: unknown } | null)?.compact === true;

  try {
    logger.info('[System Backup v1] Creating backup', {
      userId: user.id,
      compact,
    });

    // Make the backup and keep it for download. Both in the run that must
    // finish: a lock deletes the backups waiting, so none may turn up after it.
    const backupId = randomUUID();
    const { zipPath, manifest } = await runStoppable('backup', async () => {
      const backup = await createBackup(user.id, { compact });
      storeTemporaryBackup(backupId, backup.zipPath, user.id);
      return backup;
    }, { mustFinish: 'a backup is being made' });

    logger.info('[System Backup v1] Backup stored for download', {
      userId: user.id,
      backupId,
      zipPath,
      expiresInMinutes: 30,
      manifest,
    });

    return Response.json(
      {
        success: true,
        backupId,
        manifest,
      },
      { status: 201 }
    );
  } catch (error) {
    logger.error('[System Backup v1] Error creating backup', {}, toError(error));
    return serverError('Failed to create backup');
  }
});
