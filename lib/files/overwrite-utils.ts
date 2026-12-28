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
 * This only looks. The replacing is `replaceStoredFile`
 * (`lib/files/replace-stored-file.ts`), which the chat upload's "replace" shares.
 *
 * @module lib/files/overwrite-utils
 */

import { logger } from '@/lib/logger';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { normalizeFolderPath } from '@/lib/files/folder-utils';
import { folderPathOfLink } from '@/lib/files/refiled-folder';
import { findStoredFilesByLinkIds, storedFileNameOf, type StoredFileRecord } from '@/lib/files/stored-file-records';
import { safeStoreFolder, sanitizeLeafName } from '@/lib/file-storage/bridge-path-helpers';
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge';
import { getUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import type { RepositoryContainer } from '@/lib/repositories/factory';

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
 * The stored file that a new upload with the same name in the same place
 * replaces. Null when there is none (or nowhere for the upload to go, which the
 * upload itself reports). Throws when the store could not be read: taken for
 * "none", that would file the upload beside the file it was to replace.
 */
export async function findOverwritten(
  repos: RepositoryContainer,
  params: OverwriteScopeParams
): Promise<StoredFileRecord | null> {
  const target = await uploadTarget(params);
  if (!target) {
    logger.debug('No store for this upload; nothing to overwrite', { context: LOG_CONTEXT, projectId: params.projectId });
    return null;
  }

  const names = new Set([params.filename, sanitizeLeafName(params.filename)]);
  const candidates = await withStrictRepositoryFailures(async () => {
    const filed = await repos.docMountLinkMeta.findInMountPoints([target.mountPointId]);
    return findStoredFilesByLinkIds(filed.map(({ meta }) => meta.linkId), repos);
  });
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
  return existing ?? null;
}
