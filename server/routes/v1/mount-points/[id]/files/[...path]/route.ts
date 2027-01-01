/**
 * Mount Points API v1 — Canonical per-file item endpoint.
 *
 * GET    /api/v1/mount-points/[id]/files/<path>  — Read file content
 *          ?action=links        — every place the file's content appears
 *          ?action=render-html  — a .docx as HTML, for the read-only viewer
 * PUT    /api/v1/mount-points/[id]/files/<path>  — Write file content (an existing file needs `force`)
 * DELETE /api/v1/mount-points/[id]/files/<path>  — Delete the file (through `deleteStoredFile`; `dissociate=true`)
 * PATCH  /api/v1/mount-points/[id]/files/<path>  — Rename and/or set description
 *
 * This is the one file-CRUD surface for both the `quilltap docs` CLI and the
 * Scriptorium file browser/editor. Content round-trips as UTF-8 **or** base64
 * (so any file — text or binary — can be read and written), with mtime-based
 * optimistic concurrency for conflict detection.
 *
 * GET shapes:
 *   - default / `?encoding=utf-8` → JSON envelope (text, with optional
 *     `?offset`/`?limit` line window; `notUtf8: true` when the file is not
 *     valid UTF-8, and then that text put back is refused, `NOT_UTF8`).
 *   - `?encoding=base64` → JSON envelope with base64 content (any file).
 *   - `?raw=1` or `Accept: application/octet-stream` → raw byte stream.
 *
 * Cross-mount move/copy/link and folder operations are NOT here — they live on
 * the action-dispatch route (`POST /api/v1/mount-points/[id]?action=...`)
 * because they involve a destination mount or are mount-scoped.
 */

import { z } from 'zod';
import { createContextParamsHandler } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { badRequest, notFound, successResponse, type ApiResponse } from '@/lib/api/responses';
import { dispositionFor } from '@/lib/api/content-disposition';
import { serveStoredBytes } from '@/lib/api/serve-stored-bytes';
import { findFileEntry, findUploadBesideFile } from '@/lib/mount-index/indexed-place';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { readMountFile, readMountFileBytes } from '@/lib/mount-index/read-file';
import { moveFile } from '@/lib/mount-index/file-ops';
import { afterChange } from '@/lib/mount-index/after-change';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { deleteStoreFileAtPath } from '@/lib/files/delete-stored-file';
import { fileInUseResponse } from '@/lib/api/stored-file-delete';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';
import { captionTargetAt, captionTargetAfterMove, writeCaption, type CaptionTarget } from '@/lib/mount-index/link-caption';
import { isSvgFilePath } from '@/lib/mount-index/text-file-types';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { fileOpFailure } from '@/lib/api/file-op-failure';
import { joinMountPath } from '@/lib/api/mount-file-route';
import { renderDocxToHtml } from '@/lib/mount-index/converters/docx-html';
import type { DocMountLinkLocation } from '@/lib/schemas/mount-index.types';
import { compareTitles } from '@/lib/utils/title-sort';
import { API } from '@/lib/api/contract';
import { patchBodySchema, readQuerySchema } from '@/lib/api/contract/schemas/mount-points';
import type { MountFileWrittenResponse } from '@/lib/api/contract/responses/mount-points';
import { readOr } from '@/lib/database/repositories/read-or';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';

type Params = { id: string; path: string[] };

const joinPath = joinMountPath;

// ============================================================================
// GET — read file content
// ============================================================================

async function handleRead(req: Request, id: string, path: string[]): Promise<ApiResponse> {
  // The path as the router decoded it, for the error log until joinPath() has
  // normalised it (it throws FileOpError on a traversing path).
  let relativePath = path.join('/');
  try {
    relativePath = joinPath(path);
    const url = new URL(req.url);
    const parsed = readQuerySchema.safeParse({
      encoding: url.searchParams.get('encoding') ?? undefined,
      offset: url.searchParams.get('offset') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
      raw: url.searchParams.get('raw') ?? undefined,
    });
    if (!parsed.success) {
      return badRequest(`Invalid query: ${parsed.error.issues.map(i => i.message).join(', ')}`);
    }

    const accept = req.headers.get('accept') ?? '';
    const wantsRaw = parsed.data.raw === true || accept.includes('application/octet-stream');

    if (wantsRaw) {
      const { bytes, mimeType, sha256 } = await readMountFileBytes(id, relativePath, { ownView: true });
      // Buffer is already a Uint8Array; hand back a bounds-respecting view
      // (no copy). The Response honours byteOffset/byteLength, so a pooled
      // Buffer can't bleed neighbouring bytes. The cast satisfies the DOM
      // BodyInit type, which wants Uint8Array<ArrayBuffer> rather than the
      // ArrayBufferLike-generic view.
      const body = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      logger.debug('[Mount Points v1] Serving raw file bytes', { mountPointId: id, relativePath, mimeType });
      return serveStoredBytes(req, body, {
        mimeType,
        filename: relativePath.split('/').pop() || 'file',
        requested: dispositionFor(req),
        extra: { 'X-File-Sha256': sha256 },
      });
    }

    const result = await readMountFile(id, relativePath, {
      ownView: true,
      encoding: parsed.data.encoding,
      offset: parsed.data.offset,
      limit: parsed.data.limit,
    });
    return successResponse(result);
  } catch (error) {
    return fileOpFailure(error, 'read file', { mountPointId: id, relativePath });
  }
}

/** `?action=links`: every place this file's content appears, and which are hard-linked to it. */
async function handleLinks(ctx: RequestContext, id: string, path: string[]): Promise<ApiResponse> {
  let relativePath = path.join('/');
  try {
    relativePath = joinPath(path);
    const { repos } = ctx;
    const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(id));
    // Named through a linked folder, the file's entry is under its own path.
    const link = store ? await findFileEntry(store, relativePath, repos) : null;
    if (!link) return notFound('File');
    const siblings = await repos.docMountFileLinks.findByFileId(link.fileId);
    const grouped = link.linkGroupId
      ? await repos.docMountFileLinks.findByLinkGroupId(link.linkGroupId)
      : [];
    // A grouped sibling normally shares the content row; one mid-write may not
    // yet, so the group is unioned in.
    const byId = new Map([...siblings, ...grouped].map((l) => [l.id, l]));
    const names = new Map<string, string>();
    for (const mountPointId of new Set(Array.from(byId.values()).map((l) => l.mountPointId))) {
      const mp = await readOr(null, () => repos.docMountPoints.findById(mountPointId), 'the location is listed as in an unknown store');
      names.set(mountPointId, mp?.name ?? 'Unknown store');
    }
    const locations: DocMountLinkLocation[] = Array.from(byId.values())
      .map((l) => ({
        linkId: l.id,
        mountPointId: l.mountPointId,
        mountPointName: names.get(l.mountPointId) ?? 'Unknown store',
        relativePath: l.relativePath,
        grouped: Boolean(link.linkGroupId) && l.linkGroupId === link.linkGroupId,
        self: l.id === link.id,
      }))
      .sort((a, b) => Number(b.self) - Number(a.self) || compareTitles(a.mountPointName, b.mountPointName) || compareTitles(a.relativePath, b.relativePath));
    logger.debug('[Mount Points v1] Listed file locations', { mountPointId: id, relativePath, count: locations.length });
    return successResponse({ linkGroupId: link.linkGroupId ?? null, locations });
  } catch (error) {
    return fileOpFailure(error, 'list file locations', { mountPointId: id, relativePath });
  }
}

/** `?action=render-html`: a `.docx` as HTML for the read-only viewer. */
async function handleRenderHtml(id: string, path: string[]): Promise<ApiResponse> {
  let relativePath = path.join('/');
  try {
    relativePath = joinPath(path);
    const { bytes, fileType } = await readMountFileBytes(id, relativePath, { ownView: true });
    if (fileType !== 'docx' && !relativePath.toLowerCase().endsWith('.docx')) {
      return badRequest('Only .docx files can be rendered to HTML');
    }
    const { html, warnings } = await renderDocxToHtml(bytes);
    logger.debug('[Mount Points v1] Rendered DOCX for viewing', { mountPointId: id, relativePath, warnings: warnings.length });
    return successResponse({ html });
  } catch (error) {
    return fileOpFailure(error, 'render file', { mountPointId: id, relativePath });
  }
}

export const GET = createContextParamsHandler<Params>(
  async (req: Request, ctx: RequestContext, { id, path }) =>
    dispatchAction(
      req,
      API['/api/v1/mount-points/[id]/files/[...path]'].GET,
      {
        links: () => handleLinks(ctx, id, path),
        'render-html': () => handleRenderHtml(id, path),
      },
      () => handleRead(req, id, path),
    ),
);

// ============================================================================
// PUT — write file content (JSON or multipart); `force` replaces an existing file
// ============================================================================

const writeBodySchema = z.object({
  content: z.string(),
  encoding: z.enum(['utf-8', 'base64']).default('utf-8'),
  expected_mtime: z.number().int().nonnegative().optional(),
  force: z.boolean().optional(),
});

// No actions on PUT: an unknown `?action=` is a 400 and writes nothing.
export const PUT = createContextParamsHandler<Params>(
  async (req: Request, _ctx: RequestContext, { id, path }) => {
    // The path as the router decoded it, for the error log until joinPath() has
    // normalised it (it throws FileOpError on a traversing path).
    let relativePath = path.join('/');
    try {
      relativePath = joinPath(path);
      const contentType = req.headers.get('content-type') || '';
      let data: Buffer;
      let expectedMtime: number | undefined;
      let force: boolean | undefined;
      let originalMimeType: string | undefined;
      let originalFileName: string | undefined;
      let sentAsText = false;

      if (contentType.includes('multipart/form-data')) {
        const form = await req.formData();
        const file = form.get('file');
        if (!(file instanceof File)) {
          return badRequest('Missing "file" field in multipart body');
        }
        data = Buffer.from(await file.arrayBuffer());
        originalMimeType = file.type || undefined;
        originalFileName = file.name || undefined;
        const mtimeRaw = form.get('expected_mtime');
        if (mtimeRaw != null && String(mtimeRaw) !== '') {
          const parsedMtime = Number(mtimeRaw);
          if (!Number.isInteger(parsedMtime) || parsedMtime < 0) {
            return badRequest('expected_mtime must be a non-negative integer');
          }
          expectedMtime = parsedMtime;
        }
        force = String(form.get('force') ?? '').toLowerCase() === 'true';
      } else {
        const body = await req.json();
        const parsed = writeBodySchema.safeParse(body);
        if (!parsed.success) {
          return badRequest(`Invalid body: ${parsed.error.issues.map(i => i.message).join(', ')}`);
        }
        sentAsText = parsed.data.encoding === 'utf-8';
        data = Buffer.from(parsed.data.content, parsed.data.encoding === 'base64' ? 'base64' : 'utf-8');
        expectedMtime = parsed.data.expected_mtime;
        force = parsed.data.force;
      }

      const result = await storeMountFile({
        mountPointId: id,
        relativePath,
        data,
        originalMimeType,
        originalFileName,
        expectedMtime,
        force,
        sentAsText,
        // An occupied destination (the stored path, which a transcoded bitmap
        // changes to .webp) is refused with DEST_EXISTS unless `force` is set.
        collisionStrategy: force ? 'overwrite' : 'error-if-exists',
      });

      logger.info('[Mount Points v1] Wrote file (item route)', {
        mountPointId: id,
        relativePath: result.relativePath,
        kind: result.kind,
        converted: result.converted,
        sizeBytes: result.sizeBytes,
      });

      return successResponse<MountFileWrittenResponse>({
        mountPointId: result.mountPointId,
        relativePath: result.relativePath,
        kind: result.kind,
        fileType: result.fileType,
        sha256: result.sha256,
        converted: result.converted,
        sizeBytes: result.sizeBytes,
        mimeType: result.storedMimeType,
        mtime: result.mtime,
      });
    } catch (error) {
      return fileOpFailure(error, 'write file', { mountPointId: id, relativePath });
    }
  }
);

// ============================================================================
// DELETE
// ============================================================================

// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
// (`path` is a catch-all array, so `withActionDispatch`'s string params don't fit.)
//
// The store browser's (the Library's) per-file delete goes through
// `deleteStoredFile` (refactor 4.17 file identity spec §5.8), so it checks
// what uses the file: one in use (a portrait, an override, an attachment) is
// refused with `FILE_HAS_ASSOCIATIONS` unless `dissociate=true`.
export const DELETE = createContextParamsHandler<Params>(
  async (req: Request, { repos }: RequestContext, { id, path }) => {
    // The path as the router decoded it, for the error log until joinPath() has
    // normalised it (it throws FileOpError on a traversing path).
    let relativePath = path.join('/');
    try {
      relativePath = joinPath(path);
      const result = await deleteStoreFileAtPath(id, relativePath, { dissociate: new URL(req.url).searchParams.get('dissociate') === 'true', watchRemoval: closingOpenDocuments(repos) }, repos);
      logger.info('[Mount Points v1] Delete through the item route', {
        mountPointId: id,
        relativePath,
        status: result.status,
      });
      if (result.status === 'in-use') return fileInUseResponse(result.associations);
      if (result.status === 'not-found') return notFound('File');
      return successResponse({ deleted: true, mountPointId: result.mountPointId, path: result.relativePath, ...('uploadKept' in result ? { uploadKept: true } : {}) });
    } catch (error) {
      return fileOpFailure(error, 'delete file', { mountPointId: id, relativePath });
    }
  }
);

// ============================================================================
// PATCH — rename and/or update description
// ============================================================================

// No actions on PATCH: an unknown `?action=` is a 400 and changes nothing.
export const PATCH = createContextParamsHandler<Params>(
  async (req: Request, { repos }: RequestContext, { id, path }) => {
    // The path as the router decoded it, for the error log until joinPath() has
    // normalised it (it throws FileOpError on a traversing path).
    let relativePath = path.join('/');
    try {
      relativePath = joinPath(path);
      const body = await req.json();
      const parsed = patchBodySchema.safeParse(body);
      if (!parsed.success) {
        return badRequest(parsed.error.issues.map(i => i.message).join(', '));
      }

      let currentPath = relativePath;
      let captioned: CaptionTarget | null = null;

      // A caption is kept only on a blob or an SVG (`captionTargetAt`). Refuse before anything changes, so a
      // request that answers 400 has not renamed the file on the way. A caption
      // is a write to the store, too: refused (409) while the store is being
      // converted or is disabled, as the rename below is by `moveFile`.
      if (parsed.data.description !== undefined) {
        await guardStoreWriteById(id, 'write', { door: 'files.PATCH', relativePath });
        const before = await captionTargetAt(id, relativePath, repos);
        if (!before) {
          logger.debug('[Mount Points v1] Refused a caption on a path that holds no blob or SVG', { mountPointId: id, relativePath });
          return badRequest('Descriptions are only supported for binary (blob) files and SVG drawings');
        }
        // An SVG kept as a document carries a caption only while it is an SVG.
        if (parsed.data.rename && !before.blobId && !isSvgFilePath(parsed.data.rename)) {
          logger.debug('[Mount Points v1] Refused a caption with a rename away from .svg', { mountPointId: id, relativePath });
          return badRequest('An SVG renamed to another kind of text file cannot keep a description');
        }
        // Where a folder has another file at the path of an upload, the rename is of that file, and the caption is the upload's.
        const store = parsed.data.rename ? await withStrictRepositoryFailures(() => repos.docMountPoints.findById(id)) : null;
        if (store && (await findUploadBesideFile(store, relativePath))) {
          logger.debug('[Mount Points v1] Refused a caption with a rename: a file on disk has the path of the upload', { mountPointId: id, relativePath });
          return badRequest('A file in the folder has the same name as this uploaded file, and only that file would be renamed. Rename it first, without a description');
        }
        captioned = before;
      }

      // Rename first (so a description update lands on the new path).
      if (parsed.data.rename) {
        const moved = await moveFile({
          sourceMountPointId: id,
          sourcePath: currentPath,
          destMountPointId: id,
          destPath: parsed.data.rename,
        });
        currentPath = moved.destPath;
        logger.info('[Mount Points v1] Renamed file (item route)', {
          mountPointId: id,
          from: relativePath,
          to: currentPath,
        });
      }

      if (parsed.data.description !== undefined) {
        // A look that fails leaves the link it was before the rename, which keeps its id.
        const before = captioned;
        const target = before && parsed.data.rename
          ? await afterChange('find the link of a renamed file', { mountPointId: id, relativePath: currentPath },
            () => captionTargetAfterMove(before, id, currentPath, repos), before)
          : captioned;
        if (!target) {
          // Checked above, so only somebody else's change at the same moment does this.
          throw new FileOpError(`The renamed file cannot carry a description: ${currentPath}`, 'SOURCE_NOT_FOUND');
        }
        await writeCaption(target, parsed.data.description, repos);
      }

      const updated = await readMountFile(id, currentPath, { encoding: 'base64', limit: 1 }).catch(() => null);
      return successResponse({
        mountPointId: id,
        relativePath: currentPath,
        renamed: !!parsed.data.rename,
        descriptionUpdated: parsed.data.description !== undefined,
        fileType: updated?.fileType,
      });
    } catch (error) {
      return fileOpFailure(error, 'update file', { mountPointId: id, relativePath });
    }
  }
);
