/**
 * System Restore API v1
 *
 * POST /api/v1/system/restore?action=upload   - Upload backup file as raw binary stream
 * POST /api/v1/system/restore?action=preview  - Preview an already-uploaded backup
 * POST /api/v1/system/restore                 - Restore from an already-uploaded backup
 *
 * Uses an upload-then-reference pattern to eliminate double uploads and avoid buffering large files in memory.
 */

import { createContextHandler } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { restore, previewRestore } from '@/lib/backup/restore-service';
import { BackupFromNewerVersionError } from '@/lib/backup/newer-version';
import { IncompleteBackupError } from '@/lib/backup/unread-parts';
import { JobsStillRunningError } from '@/lib/background-jobs/suspension';
import { consumeRestoreUpload, findRestoreUpload, receiveRestoreUpload } from '@/lib/backup/temporary-storage';
import { logger } from '@/lib/logger';
import { badRequest, errorResponse, serverError, type ApiResponse } from '@/lib/api/responses';
import { RestorePreviewSchema, RestoreSchema } from '@/lib/api/contract/schemas/system';
import { API } from '@/lib/api/contract';
import { toError } from '@/lib/error-utils';
import { runStoppable } from '@/lib/process/stoppable-runs';
import { publicErrorMessage } from '@/lib/public-error-text';

// --- Action handlers ---

/**
 * POST /api/v1/system/restore?action=upload
 *
 * Accepts raw binary body (Content-Type: application/octet-stream).
 * Streams req.body to a temp file on disk (`lib/backup/temporary-storage.ts`).
 * Returns { uploadId, size }.
 */
async function handleUpload(req: Request, userId: string): Promise<ApiResponse> {
  const body = req.body;
  if (!body) {
    return badRequest('No request body');
  }

  try {
    const { uploadId, size } = await receiveRestoreUpload(body);
    logger.info('[System Restore v1] Upload complete', { uploadId, userId, size });
    return Response.json({ success: true, uploadId, size });
  } catch (error) {
    logger.error('[System Restore v1] Upload failed', { userId }, toError(error));
    return serverError('Failed to upload backup file');
  }
}

/**
 * POST /api/v1/system/restore?action=preview
 *
 * Accepts JSON body: { uploadId }
 * Looks up the temp file and previews it without deleting.
 */
async function handlePreview(req: Request): Promise<ApiResponse> {
  // A malformed body is the middleware's 400.
  const { uploadId } = RestorePreviewSchema.parse(await req.json());

  const uploadPath = findRestoreUpload(uploadId);
  if (!uploadPath) {
    return badRequest('Upload not found or expired');
  }

  try {
    const preview = await previewRestore(uploadPath);

    logger.info('[System Restore v1] Preview generated', { uploadId, preview });

    return Response.json({
      success: true,
      preview,
    });
  } catch (error) {
    logger.error('[System Restore v1] Error generating preview', { uploadId }, toError(error));
    return serverError(publicErrorMessage(error, 'Failed to preview backup'));
  }
}

/**
 * POST /api/v1/system/restore (no action)
 *
 * Accepts JSON body: { uploadId, mode, keepArchivedCharacterBundles?, acceptMissingData? }
 * Performs the restore and, once it succeeds, deletes the temp file.
 *
 * A replace with a backup that says it could not read part of its instance
 * answers 409 `BACKUP_INCOMPLETE`, naming the parts in `details.unread`, with
 * nothing deleted, unless `acceptMissingData` is true (#1001). A replace that
 * cannot stop the running background jobs answers 409 `JOBS_STILL_RUNNING`,
 * with nothing deleted either. So does a replace with a backup that a newer
 * Quilltap made: 409 `BACKUP_FROM_NEWER_VERSION`, whatever was accepted. An
 * import as new data that cannot read the tags here answers 503
 * `TAGS_UNREADABLE` (`TagsUnreadableError`), with nothing written.
 */
async function handleRestore(req: Request): Promise<ApiResponse> {
  // A malformed body is the middleware's 400. Replace mode spares
  // archived-character bundles unless the client explicitly opts out
  // (spec §4.7).
  const { uploadId, mode, keepArchivedCharacterBundles, acceptMissingData } = RestoreSchema.parse(await req.json());

  logger.info('[System Restore v1] Starting restore', {
    uploadId,
    mode,
    keepArchivedCharacterBundles,
    acceptMissingData,
  });

  // The upload is deleted once the restore succeeds; after a failure it is kept, so the same id can be tried again.
  let restored;
  try {
    restored = await runStoppable('restore', () => consumeRestoreUpload(uploadId, (zipPath) => restore(zipPath, {
      mode,
      keepArchivedCharacterBundles,
      acceptMissingData,
    })), { mustFinish: 'a backup is being restored' });
  } catch (error) {
    if (error instanceof JobsStillRunningError) {
      logger.warn('[System Restore v1] Refused a replace: a job could not be stopped', { uploadId });
      return errorResponse(error.message, 409, { code: error.code });
    }
    if (error instanceof BackupFromNewerVersionError) {
      const { newerVersion, currentVersion } = error;
      logger.warn('[System Restore v1] Refused a replace: the backup is from a newer version', { uploadId, newerVersion, currentVersion });
      return errorResponse(error.message, 409, { code: error.code, details: { newerVersion, currentVersion } });
    }
    if (!(error instanceof IncompleteBackupError)) throw error;
    logger.warn('[System Restore v1] Refused a replace: the backup is missing parts', {
      uploadId,
      unread: error.unread.map((part) => part.name ?? part.kind),
    });
    return errorResponse(error.message, 409, { code: error.code, details: { unread: error.unread } });
  }
  if (!restored) {
    return badRequest('Upload not found or expired');
  }
  const summary = restored.result;

  logger.info('[System Restore v1] Restore completed', {
    uploadId,
    mode,
    restoreCounts: {
      characters: summary.characters,
      chats: summary.chats,
      messages: summary.messages,
      tags: summary.tags,
      files: summary.files,
      memories: summary.memories,
    },
    warnings: summary.warnings.length,
  });

  return Response.json({
    success: true,
    summary,
  });
}

/**
 * POST /api/v1/system/restore
 */
export const POST = createContextHandler(async (req, { user }) =>
  // The fallback runs a full restore, so an unknown action must be a 400
  // rather than falling through to it — `dispatchAction` guarantees that.
  dispatchAction(
    req,
    API['/api/v1/system/restore'].POST,
    {
      upload: () => handleUpload(req, user.id),
      preview: () => handlePreview(req),
    },
    () => handleRestore(req)
  )
);
