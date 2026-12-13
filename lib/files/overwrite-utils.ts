/**
 * File Overwrite Utilities
 *
 * When the Files API uploads a file under a name already filed in the same
 * place, the earlier file is replaced: the upload answers 200 instead of 201.
 * "The same place" is the store and folder the upload will land in (a
 * project's own store at the chosen folder; Quilltap Uploads at the chosen
 * folder for a project-less upload, or `uploads/` / `images/` at its root),
 * never a same-named file in another folder, and "filed" means a stored file
 * Quilltap wrote with meta there (what a `files` row recorded before refactor
 * 4.17 Phase 8 part 2; rows written before then gave their links meta, so
 * they are found the same way). A file with no meta (a document a character
 * wrote, a store-browser upload) is never replaced; the upload takes a
 * ` (2)` name beside it, as before.
 *
 * The earlier file is removed where it is with its store's own delete
 * (`file-ops.deleteFile`: its link, meta, subjects and aliases, and its bytes
 * when no other link holds them), and its cached thumbnails go. It is a
 * replacement, not a delete: as when a `files` row was repointed at the new
 * bytes, nothing that used the file is asked about or rewritten, and the new
 * file takes its descriptive meta and its subjects (`replacedSubjects`).
 * `removeReplacedStoredFile` is shared with the chat upload's "replace".
 *
 * @module lib/files/overwrite-utils
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { normalizeFolderPath } from '@/lib/files/folder-utils';
import { folderPathOfLink } from '@/lib/files/refiled-folder';
import { findStoredFilesByLinkIds, storedFileNameOf, storedMimeTypeOf, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { safeStoreFolder, sanitizeLeafName } from '@/lib/file-storage/bridge-path-helpers';
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge';
import { getUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';

const LOG_CONTEXT = 'files:overwrite';

/**
 * Parameters for checking file overwrite scope
 */
export interface OverwriteScopeParams {
  projectId: string | null;
  /** The folder the upload is filed under (`/a/b/`), in the project's store or in Quilltap Uploads. */
  folderPath: string;
  filename: string;
  /** A project-less image lands in Uploads `images/`, anything else in `uploads/`. */
  category: string;
}

/**
 * Result when an existing file was found and replaced
 */
export interface OverwriteResult {
  /** The stored file that was replaced (now removed). */
  replaced: StoredFileRecord;
  /** What it was filed for (its subjects), read before it went. */
  replacedSubjects: string[];
}

/**
 * Remove a stored file that a new upload replaces: its link where it is, by
 * its store's own delete, the `files` rows that describe it (a file stored
 * before refactor 4.17 Phase 8 part 2; read before the link goes, since its
 * aliases go with it), and its cached thumbnails. Never throws (logged): a
 * file that could not be removed leaves the upload to take a ` (2)` name.
 */
export async function removeReplacedStoredFile(
  record: StoredFileRecord,
  repos: RepositoryContainer = getRepositories(),
): Promise<boolean> {
  try {
    // Loaded on use: the store's file operations drag in its converters, and
    // the thumbnail cache its image tooling (chat-files, and so the context
    // builder, import this module).
    const { deleteFile } = await import('@/lib/mount-index/file-ops');
    const { canGenerateThumbnail, cleanupThumbnails } = await import('@/lib/files/thumbnail-utils');
    const { rowsDescribingLink } = await import('@/lib/files/delete-stored-file');
    const rows = await rowsDescribingLink(record.linkId, repos);
    const result = await deleteFile({ mountPointId: record.link.mountPointId, relativePath: record.link.relativePath });
    let rowsDeleted = 0;
    if (result.deleted) {
      for (const row of rows) {
        if (await repos.files.delete(row.id)) rowsDeleted++;
      }
    }
    logger.debug('Removed a stored file a new upload replaces', {
      context: LOG_CONTEXT,
      linkId: record.linkId,
      deleted: result.deleted,
      rowsDeleted,
    });
    if (canGenerateThumbnail(storedMimeTypeOf(record.link))) {
      await cleanupThumbnails(record.linkId, ...rows.map((row) => row.id)).catch((error: unknown) => {
        logger.warn('Failed to clean up thumbnails of a replaced file — continuing', {
          context: LOG_CONTEXT,
          linkId: record.linkId,
          error: getErrorMessage(error),
        });
      });
    }
    return result.deleted;
  } catch (error) {
    logger.warn('Failed to remove a stored file a new upload replaces — continuing', {
      context: LOG_CONTEXT,
      linkId: record.linkId,
      error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * The store and folder an upload with these parameters lands in; null when it
 * has none. A project upload is filed under its folder in the project's own
 * store; a project-less one under its folder in Quilltap Uploads, or, at the
 * root, Uploads `images/` (a picture) or `uploads/` (anything else). The
 * folder is made safe as the bridges make it (`safeStoreFolder`), so the one
 * matched is the one the file is written into.
 */
async function uploadTarget(params: OverwriteScopeParams): Promise<{ mountPointId: string; folder: string } | null> {
  const folderDir = safeStoreFolder(params.folderPath);
  if (params.projectId) {
    const store = await getProjectDocumentStore(params.projectId);
    return store ? { mountPointId: store.mountPointId, folder: normalizeFolderPath(folderDir || '/') } : null;
  }
  const uploads = await getUserUploadsStore();
  if (!uploads) return null;
  const folder = folderDir || (params.category === 'IMAGE' ? 'images' : 'uploads');
  return { mountPointId: uploads.mountPointId, folder: normalizeFolderPath(folder) };
}

/**
 * Find the stored file a new upload with the same name in the same place
 * replaces, and delete it so the upload takes its place. Null when there is
 * none (or nowhere for the upload to go, which the upload itself reports).
 */
export async function findAndPrepareOverwrite(
  repos: RepositoryContainer,
  params: OverwriteScopeParams
): Promise<OverwriteResult | null> {
  const target = await uploadTarget(params);
  if (!target) {
    logger.debug('No store for this upload; nothing to overwrite', { context: LOG_CONTEXT, projectId: params.projectId });
    return null;
  }

  const names = new Set([params.filename, sanitizeLeafName(params.filename)]);
  const filed = await repos.docMountLinkMeta.findInMountPoints([target.mountPointId]);
  const candidates = await findStoredFilesByLinkIds(filed.map(({ meta }) => meta.linkId), repos);
  const existing = candidates.find((record) =>
    folderPathOfLink(record.link.relativePath) === target.folder && names.has(storedFileNameOf(record.link)),
  );
  logger.debug('Checked for a same-named file to overwrite', { context: LOG_CONTEXT,
    mountPointId: target.mountPointId,
    folder: target.folder,
    filename: params.filename,
    filed: candidates.length,
    found: existing?.linkId ?? null,
  });
  if (!existing) return null;

  logger.info('File overwrite detected — replacing the earlier file', { context: LOG_CONTEXT,
    linkId: existing.linkId,
    filename: params.filename,
    folder: target.folder,
    projectId: params.projectId,
  });

  const replacedSubjects = (await repos.docMountLinkMeta.findSubjectsByLinkIds([existing.linkId])).get(existing.linkId) ?? [];
  await removeReplacedStoredFile(existing, repos);

  return { replaced: existing, replacedSubjects };
}
