/**
 * Mount Points API v1 — Blob Item Endpoint
 *
 * GET    /api/v1/mount-points/[id]/blobs/*  — Stream blob bytes
 *   `?download=1` serves them as an attachment rather than inline.
 * DELETE /api/v1/mount-points/[id]/blobs/*  — Remove a blob
 * PATCH  /api/v1/mount-points/[id]/blobs/*  — Update the blob's description
 *
 * The [...path] catch-all carries the blob's relativePath within the mount
 * point (e.g. "images/avatar.webp"). This keeps Markdown references like
 * `![alt](images/avatar.webp)` resolvable against `/api/v1/mount-points/:id/blobs/`.
 *
 * Text documents (Markdown/txt/JSON/JSONL) live in `doc_mount_documents`, not
 * `doc_mount_blobs`, so GET falls back to the documents table when no blob
 * matches, and DELETE removes whichever the path holds through the document
 * core — callers hit a single URL scheme regardless of where the bytes live.
 */

import type { NextRequest } from 'next/server';
import { createContextParamsHandler } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { logger } from '@/lib/logger';
import { notFound, serverError, successResponse } from '@/lib/api/responses';
import { dispositionFor } from '@/lib/api/content-disposition';
import { serveStoredBytes } from '@/lib/api/serve-stored-bytes';
import { deleteDocument } from '@/lib/documents/core';
import type { DocMountDocument } from '@/lib/schemas/mount-index.types';

type Params = { id: string; path: string[] };

function joinPath(parts: string[]): string {
  return parts.map(p => decodeURIComponent(p)).join('/');
}

function mimeForDocument(doc: { fileType?: string }): string {
  switch (doc.fileType) {
    case 'markdown': return 'text/markdown; charset=utf-8';
    case 'txt': return 'text/plain; charset=utf-8';
    case 'json': return 'application/json; charset=utf-8';
    case 'jsonl': return 'application/jsonl; charset=utf-8';
    default: return 'application/octet-stream';
  }
}

export const GET = createContextParamsHandler<Params>(
  async (req: NextRequest, { repos }: RequestContext, { id, path }) => {
    try {
      const relativePath = joinPath(path);
      // `?download=1` saves rather than renders; see lib/api/content-disposition.
      const disposition = dispositionFor(req);
      const meta = await repos.docMountBlobs.findByMountPointAndPath(id, relativePath);
      if (meta) {
        const data = await repos.docMountBlobs.readData(meta.id);
        if (!data) return notFound('Blob data');

        // Copy into a fresh Uint8Array — Next.js' NextResponse body expects a
        // BlobPart / Uint8Array, and a Buffer's backing pool may otherwise
        // bleed unrelated bytes.
        const body = new Uint8Array(data.length);
        data.copy(body);

        logger.debug('[Mount Points v1] Serving blob bytes', {
          mountPointId: id,
          relativePath,
          storedMimeType: meta.storedMimeType,
        });
        return serveStoredBytes(body, {
          mimeType: meta.storedMimeType,
          // The stored basename, not originalFileName — images are transcoded
          // to WebP on upload, so the original name's extension can mismatch
          // the bytes actually served here.
          filename: relativePath.split('/').pop() || meta.originalFileName || 'file',
          requested: disposition,
          cacheControl: 'private, max-age=3600',
          extra: { 'X-Blob-Sha256': meta.sha256 },
        });
      }

      const doc = await repos.docMountDocuments.findByMountPointAndPath(id, relativePath);
      if (!doc) return notFound('Blob');

      const bytes = Buffer.from(doc.content, 'utf-8');
      const body = new Uint8Array(bytes.length);
      bytes.copy(body);

      return serveStoredBytes(body, {
        mimeType: mimeForDocument(doc),
        filename: relativePath.split('/').pop() || 'document',
        requested: disposition,
        cacheControl: 'private, max-age=3600',
        extra: { 'X-Blob-Sha256': doc.contentSha256 },
      });
    } catch (error) {
      logger.error(
        '[Mount Points v1] Error serving blob',
        { mountPointId: id, path },
        error instanceof Error ? error : undefined
      );
      return serverError('Failed to serve blob');
    }
  }
);

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
// (`path` is a catch-all array, so `withActionDispatch`'s string params don't fit.)
export const DELETE = createContextParamsHandler<Params>(
  async (req: NextRequest, { user }: RequestContext, { id, path }) => dispatchAction(req, {}, async () => {
    try {
      const relativePath = joinPath(path);
      // Blob or text document, the link at this path leaves through the
      // document core's one delete: its chunks, a hard-link group of one, and
      // the content row once no other link holds it, then the store event.
      // This route only ever addresses database-held bytes.
      const outcome = await deleteDocument({
        absolutePath: '',
        scope: 'document_store',
        mountPointId: id,
        mountType: 'database',
        basePath: '',
        relativePath,
      });
      if (outcome !== 'deleted') {
        logger.debug('[Mount Points v1] Nothing to delete at blob path', { mountPointId: id, relativePath, outcome });
        return notFound('Blob');
      }
      logger.info('[Mount Points v1] Deleted blob', {
        mountPointId: id,
        relativePath,
        userId: user.id,
      });
      return successResponse({ success: true });
    } catch (error) {
      logger.error(
        '[Mount Points v1] Error deleting blob',
        { mountPointId: id, path },
        error instanceof Error ? error : undefined
      );
      return serverError('Failed to delete blob');
    }
  })
);

export const PATCH = createContextParamsHandler<Params>(
  async (req: NextRequest, { user, repos }: RequestContext, { id, path }) => {
    try {
      const relativePath = joinPath(path);
      const meta = await repos.docMountBlobs.findByMountPointAndPath(id, relativePath);
      if (!meta) return notFound('Blob');
      const body = await req.json();
      const description = typeof body?.description === 'string' ? body.description : '';
      // The caption belongs to this *location*, not to the bytes. A vault
      // holds each avatar at both `photos/` and `images/history/`, identical
      // and so sharing one content row, and the two-argument form used to
      // pick an arbitrary link off that row (bug 157). `meta.linkId` is the
      // link the path resolved to.
      const updated = await repos.docMountBlobs.updateDescription(
        meta.id,
        description,
        meta.linkId
      );
      logger.info('[Mount Points v1] Updated blob description', {
        mountPointId: id,
        relativePath,
        userId: user.id,
      });
      return successResponse({ blob: updated });
    } catch (error) {
      logger.error(
        '[Mount Points v1] Error updating blob description',
        { mountPointId: id, path },
        error instanceof Error ? error : undefined
      );
      return serverError('Failed to update blob description');
    }
  }
);
