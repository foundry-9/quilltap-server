import type { RequestContext } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { badRequest, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import type { FileDeletedResponse } from '@/lib/api/contract/responses/files';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';
import {
  archiveBundleExistsSync,
  deleteArchiveBundle,
  isArchiveBundleId,
  readArchiveSidecar,
} from '@/lib/characters/archive-bundles';
import { closingOpenDocuments } from '@/lib/services/librarian-notifications/deleted-open-documents';
import { toError } from '@/lib/error-utils';

/**
 * `DELETE /api/v1/files/[id]`.
 *
 * A stored file is deleted by its link through `deleteStoredFile` (refactor
 * 4.17 file identity spec §5.8): `id` is the link id (or, from an older
 * client or old prose, a `files.id` through its alias). A file in use is
 * refused with `FILE_HAS_ASSOCIATIONS` unless `dissociate=true` (or `force`,
 * which means the same here).
 *
 * An id that names no link may be an archive bundle's
 * (`characters.archiveFileId`, §5.7): the bundle, its `bundle.json` sidecar
 * and its directory are deleted, refused with `ARCHIVE_BUNDLE_HELD` while an
 * archived character still holds it unless `force=true`.
 */
export async function handleDeleteFile(
  request: Request,
  ctx: RequestContext,
  fileId: string
): Promise<ApiResponse> {
  try {
    const params = new URL(request.url).searchParams;
    const force = params.get('force') === 'true';
    const dissociate = params.get('dissociate') === 'true' || force;

    const resolved = await resolveStoredFile(fileId, ctx.repos, { fromText: true });
    logger.debug('[Files v1] Delete resolved its stored file', {
      requestedId: fileId,
      linkId: resolved?.linkId ?? null,
      via: resolved?.via ?? null,
      dissociate,
    });

    if (resolved) {
      const result = await deleteStoredFile(resolved.linkId, { dissociate, watchRemoval: closingOpenDocuments(ctx.repos) }, ctx.repos);
      if (result.status === 'in-use') return fileInUseResponse(result.associations);
      if (result.status === 'not-found') return notFound('File');
      return successResponse<FileDeletedResponse>({ success: true });
    }

    // Not awaited here: what it throws goes to the middleware, which answers a failed read with a 503.
    return deleteArchiveBundleById(fileId, { force });
  } catch (error) {
    // A store that refuses the delete (disabled, being converted) is a 409 that says so.
    const refused = storeRefusalResponse(error, 'delete file', { fileId });
    if (refused) return refused;
    logger.error('[Files v1] Error deleting file', { fileId }, toError(error));
    return serverError('Failed to delete file');
  }
}

/** An archive bundle by its id; 404 when there is none. */
async function deleteArchiveBundleById(
  archiveFileId: string,
  opts: { force: boolean },
): Promise<ApiResponse> {
  if (!isArchiveBundleId(archiveFileId)) {
    logger.debug('[Files v1] Delete names no stored file or archive bundle', { fileId: archiveFileId });
    return notFound('File');
  }
  const sidecar = await readArchiveSidecar(archiveFileId);
  if (!sidecar && !archiveBundleExistsSync(archiveFileId)) {
    logger.debug('[Files v1] Delete names no stored file, and no archive bundle is on disk', { fileId: archiveFileId });
    return notFound('File');
  }

  // A held archive bundle is the only copy of an archived character's pruned
  // material (character-archive spec §4.2a) — deleting it leaves a tombstone
  // that can never be rehydrated. The lookup throws when it cannot tell, and a
  // damaged row holds its bundle like any other.
  if (!opts.force) {
    const holder = await getRepositories().characters.findArchiveHolder(archiveFileId);
    if (holder) {
      logger.debug('[Files v1] Refused to delete a held archive bundle', {
        fileId: archiveFileId,
        characterId: holder.id,
      });
      return badRequest(
        `This bundle holds the only copy of ${holder.name}'s archived effects. Rehydrate them first, or pass force=true to discard the bundle regardless.`,
        { code: 'ARCHIVE_BUNDLE_HELD', characterId: holder.id }
      );
    }
  }

  const removed = await deleteArchiveBundle(archiveFileId);
  if (!removed) {
    return notFound('File');
  }
  logger.info('[Files v1] Deleted an archive bundle', {
    fileId: archiveFileId,
    filename: sidecar?.originalFilename ?? null,
    force: opts.force,
  });
  return successResponse<FileDeletedResponse>({ success: true });
}
