/**
 * Mount Points API v1 — Blob Item Endpoint
 *
 * GET    /api/v1/mount-points/[id]/blobs/*  — Stream blob bytes
 *   `?download=1` serves them as an attachment rather than inline.
 * DELETE /api/v1/mount-points/[id]/blobs/*  — Remove a blob (through `deleteStoredFile`; `dissociate=true`)
 * PATCH  /api/v1/mount-points/[id]/blobs/*  — Update the description of the blob
 *   (or the SVG kept as a document) at the path
 *
 * The [...path] catch-all carries the blob's relativePath within the mount
 * point (e.g. "images/avatar.webp"). This keeps Markdown references like
 * `![alt](images/avatar.webp)` resolvable against `/api/v1/mount-points/:id/blobs/`.
 * In a folder-backed store the path may run through a linked folder: every verb
 * then goes on with the path the index holds the file under (`findFileEntry`).
 *
 * Text documents (Markdown/txt/JSON/JSONL) live in `doc_mount_documents`, not
 * `doc_mount_blobs`, so GET falls back to the documents table when no blob
 * matches, and DELETE removes whichever the path holds through the same delete
 * as `DELETE .../files/<path>` (`deleteStoreFileAtPath`: `deleteStoredFile`
 * for an indexed file, whose association check and `dissociate=true` it
 * shares, and `file-ops.deleteFile` beneath) — callers hit a single URL scheme
 * regardless of where the bytes live.
 *
 * GET serves only what the database holds, so an upload of a store whose folder
 * nobody has opened is served; one of a store that an import is still building is
 * refused (`storeOutOfSight`).
 */

import { createContextParamsHandler } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { notFound, successResponse } from '@/lib/api/responses';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { joinMountPath, parseDescriptionBody } from '@/lib/api/mount-file-route';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { fileInUseResponse } from '@/lib/api/stored-file-delete';
import { findFileEntry } from '@/lib/mount-index/indexed-place';
import { captionTargetAt, writeCaption } from '@/lib/mount-index/link-caption';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { assertStoreMayBeRead, storeMayBeRead, storeOutOfSight } from '@/lib/mount-index/capabilities';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import { dispositionFor } from '@/lib/api/content-disposition';
import { serveStoredBytes } from '@/lib/api/serve-stored-bytes';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

type Params = { id: string; path: string[] };

const joinPath = joinMountPath;

export const GET = createContextParamsHandler<Params>(
  async (req: Request, { repos }: RequestContext, { id, path }) => {
    try {
      let relativePath = joinPath(path);
      // `?download=1` saves rather than renders; see lib/api/content-disposition.
      const disposition = dispositionFor(req);
      const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(id));
      if (store && storeOutOfSight(store) === 'being-built') assertStoreMayBeRead(store);
      let meta = await repos.docMountBlobs.findByMountPointAndPath(id, relativePath);
      if (!meta) {
        // An upload named through a linked folder is filed under its own path.
        const entry = store && storeMayBeRead(store) ? await findFileEntry(store, relativePath, repos) : null;
        if (entry && entry.relativePath !== relativePath) {
          logger.debug('[Mount Points v1] Blob path leads to a file indexed elsewhere', {
            mountPointId: id, relativePath, indexedAt: entry.relativePath, linkId: entry.id,
          });
          relativePath = entry.relativePath;
          meta = await repos.docMountBlobs.findByMountPointAndPath(id, relativePath);
        }
      }
      if (meta) {
        const data = await repos.docMountBlobs.readData(meta.id);
        if (!data) return notFound('Blob data');

        // Copy into a fresh Uint8Array — a Response body expects a
        // BlobPart / Uint8Array, and a Buffer's backing pool may otherwise
        // bleed unrelated bytes.
        const body = new Uint8Array(data.length);
        data.copy(body);

        logger.debug('[Mount Points v1] Serving blob bytes', {
          mountPointId: id,
          relativePath,
          storedMimeType: meta.storedMimeType,
        });
        return serveStoredBytes(req, body, {
          mimeType: meta.storedMimeType,
          // The stored basename, not originalFileName — images are transcoded
          // to WebP on upload, so the original name's extension can mismatch
          // the bytes actually served here.
          filename: relativePath.split('/').pop() || meta.originalFileName || 'file',
          requested: disposition,
          extra: { 'X-Blob-Sha256': meta.sha256 },
        });
      }

      const doc = await repos.docMountDocuments.findByMountPointAndPath(id, relativePath);
      if (!doc) return notFound('Blob');

      const bytes = Buffer.from(doc.content, 'utf-8');
      const body = new Uint8Array(bytes.length);
      bytes.copy(body);

      return serveStoredBytes(req, body, {
        mimeType: mimeForExtension(relativePath),
        filename: relativePath.split('/').pop() || 'document',
        requested: disposition,
        extra: { 'X-Blob-Sha256': doc.contentSha256 },
      });
    } catch (error) {
      return fileOpFailure(error, 'serve blob', { mountPointId: id, path });
    }
  }
);

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
// (`path` is a catch-all array, so `withActionDispatch`'s string params don't fit.)
export const DELETE = createContextParamsHandler<Params>(
  async (req: Request, { repos }: RequestContext, { id, path }) => {
    try {
      const relativePath = joinPath(path);
      // Blob or text document, the path leaves through the files route's
      // delete: `deleteStoredFile` for an indexed file (what uses it is asked
      // first; `dissociate=true` takes it out of those uses), else the store's
      // own delete. An unknown store is a 404. Where a file on disk has the path of
      // an upload, the upload is what GET serves here, so it is what goes.
      const result = await deleteStoreFileAtPath(id, relativePath, { asBlob: true, dissociate: new URL(req.url).searchParams.get('dissociate') === 'true', watchRemoval: closingOpenDocuments(repos) }, repos);
      if (result.status === 'in-use') return fileInUseResponse(result.associations);
      if (result.status === 'not-found') {
        logger.debug('[Mount Points v1] Nothing to delete at blob path', { mountPointId: id, relativePath });
        return notFound('Blob');
      }
      logger.info('[Mount Points v1] Deleted blob', {
        mountPointId: id,
        relativePath,
      });
      return successResponse({ success: true });
    } catch (error) {
      return fileOpFailure(error, 'delete blob', { mountPointId: id, path });
    }
  }
);

// No actions on PATCH: an unknown `?action=` is a 400 and changes nothing.
export const PATCH = createContextParamsHandler<Params>(
  async (req: Request, { repos }: RequestContext, { id, path }) => {
    try {
      const relativePath = joinPath(path);
      // Same rules as `PATCH .../files/<path>`: the field is required, capped,
      // and a bad body is a 400 that leaves the caption alone.
      const body = await parseDescriptionBody(req);
      if (!body.ok) return body.response;
      const description = body.description;
      // A caption is a write to the store: refused (409) while it is being
      // converted or is disabled.
      await guardStoreWriteById(id, 'write', { door: 'blobs.PATCH', relativePath });
      const target = await captionTargetAt(id, relativePath, repos);
      if (!target) return notFound('Blob');
      // The caption belongs to this *location*, not to the bytes. A vault
      // holds each avatar at both `photos/` and `images/history/`, identical
      // and so sharing one content row, and the two-argument form used to
      // pick an arbitrary link off that row (bug 157). `target.linkId` is the
      // link the path resolved to.
      const updated = await writeCaption(target, description, repos);
      logger.info('[Mount Points v1] Updated blob description', {
        mountPointId: id,
        relativePath,
      });
      return successResponse({ blob: updated });
    } catch (error) {
      return fileOpFailure(error, 'update blob description', { mountPointId: id, path });
    }
  }
);
