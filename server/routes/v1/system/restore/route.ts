/**
 * System Restore API v1
 *
 * POST /api/v1/system/restore?action=upload   - Upload backup file as raw binary stream
 * POST /api/v1/system/restore?action=preview  - Preview an already-uploaded backup
 * POST /api/v1/system/restore                 - Restore from an already-uploaded backup
 *
 * Uses an upload-then-reference pattern to eliminate double uploads and avoid buffering large files in memory.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { processSingleton } from '@/lib/utils/process-singleton';
import { randomUUID } from 'crypto';
import { createContextHandler } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { restore, previewRestore } from '@/lib/backup/restore-service';
import { logger } from '@/lib/logger';
import { badRequest, serverError, type ApiResponse } from '@/lib/api/responses';
import { RestorePreviewSchema, RestoreSchema } from '@/lib/api/contract/schemas/system';
import { API } from '@/lib/api/contract';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { runStoppable } from '@/lib/process/stoppable-runs';

// --- Pending upload tracking ---

interface PendingUpload {
  path: string;
  createdAt: number;
  userId: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Uploads waiting for their restore, by id. Process-wide, so the restore
 * request finds an upload made through another copy of this route (a
 * development reload makes another).
 */
const pendingUploads = processSingleton('system.restore.pending-uploads', () => new Map<string, PendingUpload>());

/**
 * Clean up uploads older than UPLOAD_TTL_MS. Called lazily on each request.
 */
function cleanupExpiredUploads(): void {
  const now = Date.now();
  for (const [id, upload] of pendingUploads) {
    if (now - upload.createdAt > UPLOAD_TTL_MS) {
      pendingUploads.delete(id);
      fs.promises.unlink(upload.path).catch(() => {});
    }
  }
}

/**
 * Look up a pending upload, validating ownership and existence.
 */
function getPendingUpload(uploadId: string): PendingUpload | null {
  if (!UUID_REGEX.test(uploadId)) return null;
  const upload = pendingUploads.get(uploadId);
  if (!upload) return null;
  return upload;
}

/**
 * Remove a pending upload from the map and delete its temp file.
 */
async function removePendingUpload(uploadId: string): Promise<void> {
  const upload = pendingUploads.get(uploadId);
  if (upload) {
    pendingUploads.delete(uploadId);
    try {
      await fs.promises.unlink(upload.path);
    } catch {
      // Ignore cleanup errors
    }
  }
}

// --- Action handlers ---

/**
 * POST /api/v1/system/restore?action=upload
 *
 * Accepts raw binary body (Content-Type: application/octet-stream).
 * Streams req.body to a temp file on disk. Returns { uploadId, size }.
 */
async function handleUpload(req: Request, userId: string): Promise<ApiResponse> {
  cleanupExpiredUploads();

  const body = req.body;
  if (!body) {
    return badRequest('No request body');
  }

  const uploadId = randomUUID();
  const tempZipPath = path.join(os.tmpdir(), `quilltap-restore-${uploadId}.zip`);

  try {
    const writeStream = fs.createWriteStream(tempZipPath);
    const reader = body.getReader();
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      const ok = writeStream.write(value);
      if (!ok) {
        // Wait for drain if back-pressure
        await new Promise<void>((resolve) => writeStream.once('drain', resolve));
      }
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.on('error', reject);
    });

    pendingUploads.set(uploadId, {
      path: tempZipPath,
      createdAt: Date.now(),
      userId,
    });

    logger.info('[System Restore v1] Upload complete', { uploadId, userId, size: totalBytes });

    return Response.json({
      success: true,
      uploadId,
      size: totalBytes,
    });
  } catch (error) {
    // Clean up partial file on error
    await fs.promises.unlink(tempZipPath).catch(() => {});
    logger.error('[System Restore v1] Upload failed', { uploadId }, toError(error));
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
  cleanupExpiredUploads();

  // A malformed body is the middleware's 400.
  const { uploadId } = RestorePreviewSchema.parse(await req.json());

  const upload = getPendingUpload(uploadId);
  if (!upload) {
    return badRequest('Upload not found or expired');
  }

  try {
    const preview = await previewRestore(upload.path);

    logger.info('[System Restore v1] Preview generated', { uploadId, preview });

    return Response.json({
      success: true,
      preview,
    });
  } catch (error) {
    logger.error('[System Restore v1] Error generating preview', { uploadId }, toError(error));
    return serverError(getErrorMessage(error, 'Failed to preview backup'));
  }
}

/**
 * POST /api/v1/system/restore (no action)
 *
 * Accepts JSON body: { uploadId, mode, keepArchivedCharacterBundles? }
 * Performs the restore and cleans up the temp file.
 */
async function handleRestore(req: Request): Promise<ApiResponse> {
  cleanupExpiredUploads();

  // A malformed body is the middleware's 400. Replace mode spares
  // archived-character bundles unless the client explicitly opts out
  // (spec §4.7).
  const { uploadId, mode, keepArchivedCharacterBundles } = RestoreSchema.parse(await req.json());

  const upload = getPendingUpload(uploadId);
  if (!upload) {
    return badRequest('Upload not found or expired');
  }

  try {
    logger.info('[System Restore v1] Starting restore', {
      uploadId,
      mode,
      keepArchivedCharacterBundles,
    });

    const summary = await runStoppable('restore', () => restore(upload.path, {
      mode,
      keepArchivedCharacterBundles,
    }), { mustFinish: 'a backup is being restored' });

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
  } finally {
    await removePendingUpload(uploadId);
  }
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
