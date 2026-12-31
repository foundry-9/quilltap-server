/**
 * System Backup API v1 - Collection Endpoint
 *
 * POST /api/v1/system/backup                  - Create a new backup for download
 * POST /api/v1/system/backup?action=snapshot  - Copy the database files into data/backups
 */

import { createContextHandler, withCollectionActionDispatch, type RequestContext } from '@/lib/api/middleware';
import { API } from '@/lib/api/contract';
import type { DatabaseSnapshotResponse } from '@/lib/api/contract/responses/system';
import { SnapshotSchema } from '@/lib/api/contract/schemas/system';
import { readJsonBody } from '@/lib/api/request-body';
import { createBackup } from '@/lib/backup/backup-service';
import { storeTemporaryBackup } from '@/lib/backup/temporary-storage';
import { logger } from '@/lib/logger';
import { randomUUID } from 'crypto';
import { snapshotToNewFolder } from '@/lib/database/backends/sqlite/physical-backup';
import { serverError, type ApiResponse } from '@/lib/api/responses';
import { toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { runStoppable } from '@/lib/process/stoppable-runs';

/**
 * POST /api/v1/system/backup?action=snapshot
 *
 * `quilltap db backup` beside this server. Body: `{ databases }`, and no path.
 * The copies keep the instance's encryption and stay on this machine's disk;
 * the answer names the folder and never where it is. A database that could not
 * be copied is reported in its place, with a 200, because the others were.
 */
async function handleSnapshot(req: Request): Promise<ApiResponse> {
  const { databases } = SnapshotSchema.parse(await req.json());
  logger.debug('[System Backup v1] Database snapshot asked for', { databases });

  const { folder, copies } = await runStoppable(
    'backup',
    () => snapshotToNewFolder(databases),
    { mustFinish: 'a backup is being made' },
  );

  const body: DatabaseSnapshotResponse = {
    folder,
    copies: copies.map((copy) =>
      'error' in copy
        ? { database: copy.database, error: publicErrorMessage(copy.error, 'The database could not be copied') }
        : copy),
  };
  return Response.json(body);
}

/**
 * POST /api/v1/system/backup - Create a new backup
 */
async function handleCreate(req: Request, { user }: RequestContext): Promise<ApiResponse> {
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
}

export const POST = createContextHandler(
  withCollectionActionDispatch(API['/api/v1/system/backup'].POST, { snapshot: handleSnapshot }, handleCreate)
);
