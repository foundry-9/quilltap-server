import type { RequestContext } from '@/lib/api/middleware';
import { FileContentMissingError } from '@/lib/file-storage/errors';
import { logger } from '@/lib/logger';
import { notFound, serverError, type ApiResponse } from '@/lib/api/responses';
import { dispositionFor } from '@/lib/api/content-disposition';
import { mimeForExtension } from '@/lib/mount-index/path-utils';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { assertLinkMayBeViewed } from '@/lib/mount-index/read-file';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { readStoredFileBytes, resolveStoredFile } from '@/lib/files/stored-file-ref';
import {
  ifNoneMatchHits,
  notModifiedResponse,
  serveStoredBytes,
  storedBytesETag,
} from '@/lib/api/serve-stored-bytes';
import { toError } from '@/lib/error-utils';
import {
  ARCHIVE_BUNDLE_FILENAME,
  ARCHIVE_BUNDLE_MIME_TYPE,
  isArchiveBundleId,
  readArchiveBundleBytes,
  readArchiveSidecar,
} from '@/lib/characters/archive-bundles';

/**
 * Serve a stored file's bytes.
 *
 * The id resolves through `resolveStoredFile` (from text: it may come from a
 * URL in message prose): a link id, or an old `files.id` through its alias.
 * An id that names no link may be an archive bundle's id
 * (`characters.archiveFileId`), whose encrypted bytes are served from
 * `files/<id>/character-archive.qtap` under the name its `bundle.json`
 * sidecar records (refactor 4.17 file identity spec §5.7).
 *
 * `?download=1` switches the Content-Disposition from `inline` to
 * `attachment`, so the browser saves rather than renders and the Electron
 * shell streams through its `will-download` handler instead of the renderer
 * buffering a 4K image into a Blob. Headers come from `serveStoredBytes`:
 * only passive types are ever inline.
 *
 * The bytes under one fileId can change (an overwrite upload reuses the id;
 * an edit on disk keeps the storage key), so the response is never cached as
 * immutable: it carries an `ETag` of the content's sha256 and size, the browser
 * revalidates each use, and a matching `If-None-Match` is answered 304
 * without reading the bytes.
 */
export async function handleDownloadFile(
  ctx: RequestContext,
  fileId: string,
  request?: Request
): Promise<ApiResponse> {
  const disposition = dispositionFor(request);
  try {
    const resolved = await resolveStoredFile(fileId, ctx.repos, { fromText: true });
    if (resolved) {
      const { link } = resolved;
      await assertLinkMayBeViewed(link);
      const linkEtag = storedBytesETag(link.sha256, link.fileSizeBytes);
      if (ifNoneMatchHits(request, linkEtag)) {
        logger.debug('[Files v1] Stored file bytes unchanged since the client cached them', { fileId, linkId: link.id, etag: linkEtag });
        return notModifiedResponse(linkEtag!, { mimeType: mimeForExtension(link.fileName), requested: disposition });
      }
      const bytes = await readStoredFileBytes(link, { ownView: true });
      if (!bytes) {
        return notFound('File content');
      }
      logger.debug('[Files v1] Serving stored file bytes', {
        fileId,
        linkId: link.id,
        via: resolved.via,
        mimeType: bytes.mimeType,
        disposition,
        etag: linkEtag,
      });
      return serveStoredBytes(request, new Uint8Array(bytes.bytes), {
        mimeType: bytes.mimeType,
        // The stored leaf: images are transcoded to WebP on the way in, so an
        // original name's extension can mismatch the bytes served.
        filename: link.fileName,
        requested: disposition,
        validator: linkEtag,
      });
    }

    // Bytes outside every store: an archive bundle, by its id.
    if (!isArchiveBundleId(fileId)) {
      logger.debug('[Files v1] Download names no stored file or archive bundle', { fileId });
      return notFound('File');
    }
    const sidecar = await readArchiveSidecar(fileId);
    // The sidecar's sha256 is the plaintext digest, which a passphrase change
    // leaves alone while it rewrites the bytes: `updatedAt` (rewritten with
    // them) keeps the validator honest.
    const etag = sidecar ? storedBytesETag(sidecar.sha256, sidecar.size, sidecar.updatedAt) : undefined;
    if (ifNoneMatchHits(request, etag)) {
      logger.debug('[Files v1] Archive bundle unchanged since the client cached it', { fileId, etag });
      return notModifiedResponse(etag!, { mimeType: sidecar?.mimeType || ARCHIVE_BUNDLE_MIME_TYPE, requested: disposition });
    }
    const bytes = await readArchiveBundleBytes(fileId);
    if (!bytes) {
      logger.debug('[Files v1] Download names no stored file, and no archive bundle is on disk', {
        fileId,
        hasSidecar: !!sidecar,
      });
      return notFound('File');
    }

    logger.debug('[Files v1] Serving archive bundle bytes', {
      fileId,
      size: bytes.length,
      hasSidecar: !!sidecar,
      disposition,
      etag,
    });
    return serveStoredBytes(request, new Uint8Array(bytes), {
      mimeType: sidecar?.mimeType || ARCHIVE_BUNDLE_MIME_TYPE,
      filename: sidecar?.originalFilename || ARCHIVE_BUNDLE_FILENAME,
      requested: disposition,
      validator: etag,
    });
  } catch (error) {
    if (error instanceof FileOpError) return fileOpFailure(error, 'serve file', { fileId });
    // The link outlived its bytes (a dangling avatar, a deleted mount point).
    // That is permanent and the client's job to fall back from, so answer 404
    // rather than 500 — a server error invites a retry that can never work.
    if (error instanceof FileContentMissingError) {
      logger.warn('[Files v1] Stored file has no readable content', {
        fileId,
        storageKey: error.storageKey,
      });
      return notFound('File content');
    }
    logger.error('[Files v1] Error serving file', { fileId }, toError(error));
    return serverError('Failed to serve file');
  }
}
