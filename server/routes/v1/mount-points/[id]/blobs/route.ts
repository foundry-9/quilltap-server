/**
 * Mount Points API v1 — Blob Collection Endpoint
 *
 * GET  /api/v1/mount-points/[id]/blobs          — List blob metadata
 * POST /api/v1/mount-points/[id]/blobs          — Upload a blob (multipart/form-data)
 *
 * Both the upload here and the canonical per-file `PUT .../files/[...path]`
 * funnel through the single `storeMountFile` ingest pipeline
 * (`lib/mount-index/store-file.ts`): bitmap images are transcoded to WebP,
 * WebP/SVG/binaries are stored as-is, and PDF/DOCX uploads have their text
 * extracted and chunked for embedding. Native-text uploads to database-backed
 * stores route into `doc_mount_documents`; everything else into
 * `doc_mount_blobs`. `assetStorage: 'database'` keeps blob bytes in the
 * mount-index DB even for filesystem mounts so persisted
 * `<img src=".../blobs/<path>">` URLs stay resolvable.
 */

import path from 'path';
import { createContextParamsHandler } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { badRequest, created, notFound, serverError } from '@/lib/api/responses';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { toError } from '@/lib/error-utils';
import { readOr } from '@/lib/database/repositories/read-or';

export const GET = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }: RequestContext, { id }) => {
    try {
      const mountPoint = await repos.docMountPoints.findById(id);
      if (!mountPoint) return notFound('Mount point');

      const url = new URL(req.url);
      const folder = url.searchParams.get('folder') ?? undefined;
      const blobs = await repos.docMountBlobs.listByMountPoint(id, folder ? { folder } : {});
      return Response.json({ blobs });
    } catch (error) {
      logger.error(
        '[Mount Points v1] Error listing blobs',
        { mountPointId: id },
        toError(error)
      );
      return serverError('Failed to list blobs');
    }
  }
);

// No actions on POST: an unknown `?action=` is a 400 and uploads nothing.
export const POST = createContextParamsHandler<{ id: string }>(
  async (req: Request, { repos }: RequestContext, { id }) => {
    try {
      const mountPoint = await repos.docMountPoints.findById(id);
      if (!mountPoint) return notFound('Mount point');

      const contentType = req.headers.get('content-type') || '';
      if (!contentType.includes('multipart/form-data')) {
        return badRequest('Expected multipart/form-data');
      }

      const form = await req.formData();
      const file = form.get('file');
      const relativePath = String(form.get('path') ?? '').trim();
      // An absent field is "no opinion": an upload over a captioned file keeps
      // the caption, and only a field sent empty clears it.
      const givenDescription = form.get('description');
      const description = givenDescription === null ? undefined : String(givenDescription);

      if (!(file instanceof File)) {
        return badRequest('Missing "file" field in multipart body');
      }
      if (!relativePath) {
        return badRequest('Missing "path" field');
      }

      const rawBytes = Buffer.from(await file.arrayBuffer());
      if (rawBytes.length === 0) {
        return badRequest('Empty file payload');
      }
      const originalMimeType = file.type || 'application/octet-stream';
      const originalFileName = file.name || relativePath.split('/').pop() || 'blob';

      // Single ingest pipeline. `database` keeps blob bytes in the mount-index
      // DB even on filesystem mounts (preserving the legacy /blobs behaviour);
      // `overwrite` matches the prior upsert-in-place semantics.
      const result = await storeMountFile({
        mountPointId: id,
        relativePath,
        data: rawBytes,
        originalMimeType,
        originalFileName,
        description,
        assetStorage: 'database',
        collisionStrategy: 'overwrite',
      });

      if (result.kind === 'document') {
        logger.info('[Mount Points v1] Uploaded native-text document', {
          mountPointId: id,
          relativePath: result.relativePath,
          fileType: result.fileType,
          sizeBytes: result.sizeBytes,
        });
        return created({
          document: {
            id: result.fileId ?? null,
            mountPointId: id,
            relativePath: result.relativePath,
            fileName: path.basename(result.relativePath),
            fileType: result.fileType,
            sizeBytes: result.sizeBytes,
            lastModified: new Date(result.mtime).toISOString(),
          },
        });
      }

      // Blob path — return the joined blob+link view the previous handler did.
      const blob = await readOr(
        null, () => repos.docMountBlobs.findByMountPointAndPath(id, result.relativePath), 'the upload is stored and answered without its details',
      );
      logger.info('[Mount Points v1] Uploaded blob', {
        mountPointId: id,
        relativePath: result.relativePath,
        storedMimeType: result.storedMimeType,
        sizeBytes: result.sizeBytes,
        fileType: result.fileType,
      });
      return created({ blob });
    } catch (error) {
      return fileOpFailure(error, 'upload blob', { mountPointId: id });
    }
  }
);
