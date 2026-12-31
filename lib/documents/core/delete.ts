/**
 * Deleting a document from its store.
 *
 * @module lib/documents/core/delete
 */

import { logger } from '@/lib/logger';
import { deleteResolvedFile, type ResolvedPath } from '@/lib/doc-edit';
import { deleteDatabaseDocument } from '@/lib/mount-index/database-store';
import { assertMissingNotUnreachable, statDocument, uploadedFileAt } from './read';
import type { RemovedFileOrigin } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { guardDocumentWrite, type DocumentWriteOptions } from './store-guard';

/**
 * Delete the document at a path. A database store deletes the link (and
 * garbage-collects what it pointed at — an uploaded blob included). A file in
 * a filesystem store goes through the store's own delete (`deleteFile`), which
 * drops its index row as well as the file: the folder watcher used to be the
 * only thing that did, so a store with no watcher running kept a row for a
 * file that was gone. A path outside any store is unlinked. A symbolic link is
 * deleted as the link, one that leads nowhere included. `not-a-file`
 * means a folder sits there. With the store's own folder away nothing can be
 * said to be missing, and it is a `FileOpError('CONFLICT')` instead
 * ({@link assertMissingNotUnreachable}).
 * Refused, before anything is looked up, when the store is being converted or
 * is disabled ({@link guardDocumentWrite}).
 *
 * `deletedBy` is for a caller that tells the chats that have the file open: in the
 * job child it goes with the buffered delete, and the parent tells them.
 *
 * Where a file on disk and an upload with other bytes both have the path, the file
 * goes, which is the one a read gives, and the upload stays (`deleteFile`). A caller
 * that goes by a file's link passes `linkId`, and the upload it names goes instead.
 */
export async function deleteDocument(
  resolved: ResolvedPath,
  opts: DocumentWriteOptions & Partial<RemovedFileOrigin> & { linkId?: string } = {},
): Promise<'deleted' | 'not-found' | 'not-a-file'> {
  await guardDocumentWrite(resolved, 'delete', 'deleteDocument', opts);
  if (resolved.mountType === 'database' && resolved.mountPointId) {
    const at = [resolved.mountPointId, resolved.relativePath] as const;
    if (await (opts.deletedBy ? deleteDatabaseDocument(...at, { deletedBy: opts.deletedBy }) : deleteDatabaseDocument(...at))) {
      logger.debug('deleteDocument: deleted database document', {
        mountPointId: resolved.mountPointId,
        relativePath: resolved.relativePath,
      });
      return 'deleted';
    }
    return (await statDocument(resolved)) === 'folder' ? 'not-a-file' : 'not-found';
  }

  const existing = await statDocument(resolved);
  // An upload whose bytes the store keeps in the database has nothing on disk;
  // the store's own delete takes its link row away (#1131).
  const upload = existing === null ? await uploadedFileAt(resolved) : null;
  // A broken link has nothing behind it, and is itself what is deleted.
  const isBrokenLink = existing === null && !upload && resolved.entryPath !== undefined;
  if (isBrokenLink) {
    logger.debug('deleteDocument: the path is a symbolic link that leads nowhere; deleting the link', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
    });
  }
  if (existing === null && !upload && !isBrokenLink) {
    await assertMissingNotUnreachable(resolved);
    return 'not-found';
  }
  if (existing === 'folder') return 'not-a-file';
  if (resolved.mountPointId) {
    // Loaded here, not at the top: file-ops brings the converters with it,
    // which nothing else in the document core needs at load time.
    const { deleteFile } = await import('@/lib/mount-index/file-ops');
    const result = await deleteFile({
      mountPointId: resolved.mountPointId,
      relativePath: upload?.relativePath ?? resolved.relativePath,
      ...(opts.linkId ? { linkId: opts.linkId } : {}),
    });
    logger.debug('deleteDocument: deleted a filesystem store file and its index row', {
      mountPointId: resolved.mountPointId,
      relativePath: resolved.relativePath,
      deleted: result.deleted,
      uploadKept: result.uploadKept === true,
    });
    return result.deleted ? 'deleted' : 'not-found';
  }
  await deleteResolvedFile(resolved);
  logger.debug('deleteDocument: deleted file', { relativePath: resolved.relativePath });
  return 'deleted';
}
