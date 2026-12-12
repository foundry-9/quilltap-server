import { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { canGenerateThumbnail, cleanupThumbnails } from '@/lib/files/thumbnail-utils';
import { badRequest, notFound, serverError, successResponse } from '@/lib/api/responses';
import type { FileDeletedResponse } from '@/lib/api/contract/responses/files';
import { findFileRowForId, linkIdForFileRow, resolveStoredFile } from '@/lib/files/stored-file-ref';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { getFileAssociations } from '@/lib/files/get-file-associations';
import { dissociateStoredFile } from '@/lib/files/dissociate-stored-file';
import { fileInUseResponse, storeRefusalResponse } from '@/lib/api/stored-file-delete';
import type { FileEntry } from '@/lib/schemas/types';
import { getErrorMessage, toError } from '@/lib/error-utils';

/**
 * `DELETE /api/v1/files/[id]`.
 *
 * A stored file is deleted by its link through `deleteStoredFile` (refactor
 * 4.17 file identity spec §5.8): `id` is the link id (or, from an older
 * client, the id of a `files` row, whose link is used). A file in use is
 * refused with `FILE_HAS_ASSOCIATIONS` unless `dissociate=true` (or `force`,
 * which means the same here).
 *
 * A `files` row that no link holds (an archive bundle, a row whose bytes are
 * gone) is deleted on its own, as before: the archive guard, the row's
 * `linkedTo` for its associations, the storage manager for its bytes.
 */
export async function handleDeleteFile(
  request: NextRequest,
  ctx: RequestContext,
  fileId: string
): Promise<NextResponse> {
  try {
    const params = new URL(request.url).searchParams;
    const force = params.get('force') === 'true';
    const dissociate = params.get('dissociate') === 'true' || force;

    // The link: by its id, else the link of the row this id names.
    let linkId = (await resolveStoredFile(fileId, ctx.repos))?.linkId ?? null;
    let row: FileEntry | null = null;
    if (!linkId) {
      row = await findFileRowForId(fileId, ctx.repos);
      if (row) linkId = await linkIdForFileRow(row, ctx.repos);
    }
    logger.debug('[Files v1] Delete resolved its stored file', {
      requestedId: fileId,
      linkId,
      rowId: row?.id ?? null,
      dissociate,
    });

    if (linkId) {
      const result = await deleteStoredFile(linkId, { dissociate }, ctx.repos);
      if (result.status === 'in-use') return fileInUseResponse(result.associations);
      if (result.status === 'not-found') return notFound('File');
      return successResponse<FileDeletedResponse>({ success: true });
    }

    if (!row) {
      return notFound('File');
    }
    return deleteUnlinkedRow(row, ctx, { force, dissociate });
  } catch (error) {
    // A store that refuses the delete (disabled, being converted) is a 409 that says so.
    const refused = storeRefusalResponse(error, 'delete file', { fileId });
    if (refused) return refused;
    logger.error('[Files v1] Error deleting file', { fileId }, toError(error));
    return serverError('Failed to delete file');
  }
}

/** A `files` row no link holds: an archive bundle, or a row whose bytes are gone. */
async function deleteUnlinkedRow(
  row: FileEntry,
  ctx: RequestContext,
  opts: { force: boolean; dissociate: boolean },
): Promise<NextResponse> {
  // A held archive bundle is the only copy of an archived character's pruned
  // material (character-archive spec §4.2a) — deleting it leaves a tombstone
  // that can never be rehydrated. Raw read: a broken vault must not let the
  // holder slip past the guard.
  if (row.category === 'ARCHIVE' && !opts.force) {
    const holders = await getRepositories().characters.findAllRaw();
    const holder = holders.find((c) => c.archiveFileId === row.id);
    if (holder) {
      return badRequest(
        `This bundle holds the only copy of ${holder.name}'s archived effects. Rehydrate them first, or pass force=true to discard the bundle regardless.`,
        { code: 'ARCHIVE_BUNDLE_HELD', characterId: holder.id }
      );
    }
  }

  // No link: the row's own `linkedTo` is all that says what it was for.
  const subjects = row.linkedTo ?? [];
  if (subjects.length > 0) {
    if (opts.dissociate) {
      await dissociateStoredFile(
        { linkId: null, refIds: [row.id], fileName: row.originalFilename || 'unknown file', subjects },
        ctx.repos,
      );
    } else if (!opts.force) {
      const associations = await getFileAssociations([row.id], ctx.repos, { subjects });
      if (associations.characters.length > 0 || associations.messages.length > 0) {
        return fileInUseResponse(associations);
      }
    }
  }

  if (row.storageKey) {
    try {
      await fileStorageManager.deleteFile(row);
    } catch (storageError) {
      logger.warn('[Files v1] Failed to delete an unlinked row\'s bytes from storage', {
        fileId: row.id,
        storageKey: row.storageKey,
        error: getErrorMessage(storageError),
      });
    }
  }

  if (canGenerateThumbnail(row.mimeType)) {
    cleanupThumbnails(row.id).catch((error) => {
      logger.warn('[Files v1] Failed to clean up thumbnails', { fileId: row.id, error: getErrorMessage(error) });
    });
  }

  const deleted = await ctx.repos.files.delete(row.id);
  if (!deleted) {
    logger.warn('[Files v1] File metadata not found when attempting deletion', { fileId: row.id });
    return notFound('File');
  }

  logger.info('[Files v1] Deleted a file row no link holds', {
    fileId: row.id,
    category: row.category,
    hadStorageKey: !!row.storageKey,
  });
  return successResponse<FileDeletedResponse>({ success: true });
}
