/**
 * Deleting a stored file: one door (refactor 4.17 file identity spec §5.8).
 *
 * A stored file is a link (`doc_mount_file_links`), and it is deleted by its
 * link id. `deleteStoredFile(linkId, { dissociate })`:
 *
 *  1. asks what uses the file (`getFileAssociations`: portraits, per-chat
 *     avatar overrides, the messages whose attachments name it, the operator's
 *     profile picture). With
 *     uses and no `dissociate`, it deletes nothing and answers `in-use` with
 *     the list, which a route returns as `FILE_HAS_ASSOCIATIONS`; the client
 *     shows the list and asks again with `dissociate`. Deletes stay permanent
 *     (owner decision 16): only the confirmation says more. When a use cannot
 *     be read it throws, and nothing is deleted.
 *  2. removes the link through the store's own delete (`file-ops.deleteFile`:
 *     the store-write guard, `deleteDatabaseDocument` or the disk unlink, and
 *     so `removeLinkTx`, which takes the link's chunks, meta, subjects and
 *     aliases with it). The bytes go only when no other link holds them
 *     (`gcOrphanedFileRow`): an album keep, a copy or a hard link of the same
 *     bytes stays, with its own meta.
 *  3. with `dissociate`, takes the file out of those uses
 *     (`dissociateStoredFile`). Only now that it is gone: a store that refuses
 *     or fails the delete leaves the file with every use it had (#1139). Until
 *     then the uses name a link that is not there, as they do whenever a file is
 *     deleted outside Quilltap, and their readers pass over it.
 *  4. clears the link's cached thumbnails (`files/_thumbnails/<linkId>_*`).
 *
 * Every reference holds the link id (refactor 4.17 Phase 4 rewrote the older
 * ones), so the associations are asked over the link id alone. Because the
 * link is named, not found from a stored key, a file moved to another store
 * is deleted where it now is.
 *
 * Doors: `DELETE /api/v1/files/[id]`, `/api/v1/images/[id]`,
 * `/api/v1/chat-files/[id]`, the avatar-roll delete, the photo-album deletes,
 * and the store browser's per-file delete (`DELETE
 * /api/v1/mount-points/[id]/files/<path>` and `…/blobs/<path>`, through
 * {@link deleteStoreFileAtPath}), which is the Library's ⋮ Delete, and `POST
 * /api/v1/mount-points/[id]?action=delete-file`, the CLI's `stores delete`,
 * through the same function. A folder
 * deleted with everything in it (`folder-ops.deleteFolder`, `recursive`) goes
 * through {@link deleteStoredFiles}, which asks once for all of its files. So do
 * the pictures of a deleted character, a batch at a time (`lib/cascade-delete.ts`).
 *
 * Server-only.
 *
 * @module lib/files/delete-stored-file
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { deleteFile } from '@/lib/mount-index/file-ops';
import { storeMayBeRead } from '@/lib/mount-index/capabilities';
import { guardStoreWrite } from '@/lib/mount-index/store-write-guard';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { findFileEntry, findUploadBesideFile } from '@/lib/mount-index/indexed-place';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { findFileUses, type FileAssociation } from './get-file-associations';
import { dissociateCharacters, dissociateStoredFile } from './dissociate-stored-file';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { canGenerateThumbnail, cleanupThumbnails } from './thumbnail-utils';
import { storedFileNameOf, storedMimeTypeOf } from './stored-file-records';

const LOG_CONTEXT = 'files.delete-stored-file';

/**
 * Told of each file just before the store deletes it, with the path it is at
 * then. What it answers runs when the file is gone, and not when the delete was
 * refused or failed. Neither may throw.
 */
export type WatchRemoval = (file: { mountPointId: string; relativePath: string }) => Promise<() => Promise<void>>;

export interface DeleteStoredFileOptions {
  /**
   * Delete a file in use too, and take it out of everything that uses it.
   * Without it, a file in use is not deleted and the answer is `in-use`.
   */
  dissociate?: boolean;
  /**
   * Delete the file only where the caller found it. One that has been moved
   * since, into an album for example, is kept with its uses, and the answer is
   * `not-found` with `movedAway`.
   */
  onlyAt?: Pick<DocMountFileLinkWithContent, 'mountPointId' | 'relativePath'>;
  /**
   * Work of the caller's own that must happen because the file is gone (the
   * avatar-roll delete unbinds the chat seats showing the roll). Runs after the
   * link is removed and the file taken out of its uses, and never for a delete
   * that was refused or failed.
   */
  afterRemove?: () => Promise<void>;
  /**
   * What closes the documents that are open on the file (`closingOpenDocuments`,
   * `lib/services/librarian-notifications/deleted-open-documents.ts`). Every
   * route that deletes for the operator passes it, and a test holds them to it.
   * It is handed in because this module may not import `lib/services`.
   */
  watchRemoval?: WatchRemoval;
}

export type DeleteStoredFileResult =
  | {
      status: 'deleted';
      linkId: string;
      mountPointId: string;
      relativePath: string;
      dissociated: boolean;
    }
  /** `movedAway`, only with `onlyAt`: the file is somewhere else now, and is still there. */
  | { status: 'not-found'; movedAway?: true }
  | { status: 'in-use'; linkId: string; associations: FileAssociation };

/** True when the associations name anything. */
export function hasAssociations(associations: FileAssociation): boolean {
  return associations.characters.length > 0 || associations.messages.length > 0 || associations.profile === true;
}

/** What became of a link whose delete went ahead. */
type RemoveOutcome =
  | { status: 'removed'; mountPointId: string; relativePath: string }
  /** No link has the id any more: somebody else deleted the file. */
  | { status: 'gone' }
  /** The file has left the one path the caller deletes it at. */
  | { status: 'moved-away' };

/** How often a delete goes after a file that is moved from under it. */
const REMOVE_ATTEMPTS = 3;

/**
 * Remove one link whose delete may go ahead: the store's own delete, then its
 * cached thumbnails. Throws when the store refuses or fails it.
 *
 * Reading the uses takes a while, and the file can be moved meanwhile under the
 * same link id. So the link is read again here, and the file is deleted where
 * it now is; with `onlyAt` (a folder's delete) one that has left that path is
 * kept. A store's "nothing there" is no proof that the file is gone: only an id
 * that names no link is, and that read must not fail silently.
 */
async function removeStoredLink(
  linkId: string,
  opts: { dissociated: boolean; onlyAt?: Pick<DocMountFileLinkWithContent, 'mountPointId' | 'relativePath'>; watchRemoval?: WatchRemoval },
  repos: RepositoryContainer,
): Promise<RemoveOutcome> {
  const { onlyAt } = opts;
  for (let attempt = 1; attempt <= REMOVE_ATTEMPTS; attempt++) {
    const [link] = await repos.docMountFileLinks.findByIdsWithContentOrThrow([linkId]);
    if (!link) {
      logger.warn('The stored file was gone before its delete reached it', { context: LOG_CONTEXT, linkId });
      return { status: 'gone' };
    }
    const { mountPointId, relativePath } = link;
    if (onlyAt && (onlyAt.mountPointId !== mountPointId || !sameStorePath(onlyAt.relativePath, relativePath))) {
      logger.warn('A stored file was moved before its delete reached it; it is kept, with its uses', {
        context: LOG_CONTEXT, linkId, from: onlyAt.relativePath, mountPointId, relativePath,
      });
      return { status: 'moved-away' };
    }
    if (await removeLinkWhereItIs(link, opts)) return { status: 'removed', mountPointId, relativePath };
    logger.debug('Nothing was at a stored file\'s path; reading its link again', {
      context: LOG_CONTEXT, linkId, mountPointId, relativePath, attempt,
    });
  }
  throw new FileOpError('The file was moved while it was being deleted, so it was not deleted. Try again.', 'CONFLICT');
}

/** The store's own delete, with whoever asked to be told of it ({@link WatchRemoval}). */
async function deleteWatched(
  file: Parameters<WatchRemoval>[0],
  watchRemoval: WatchRemoval | undefined,
  linkId?: string,
): ReturnType<typeof deleteFile> {
  const afterwards = await watchRemoval?.(file);
  const result = await deleteFile({ ...file, ...(linkId ? { linkId } : {}) });
  if (result.deleted) await afterwards?.();
  return result;
}

/** The store's own delete at the link's path. False when nothing was there. */
async function removeLinkWhereItIs(
  link: DocMountFileLinkWithContent,
  { dissociated, watchRemoval }: { dissociated: boolean; watchRemoval?: WatchRemoval },
): Promise<boolean> {
  const at = { context: LOG_CONTEXT, linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath };
  // The store's own delete: guarded, by path (unique in its store), and it
  // tells open browsers the store changed.
  const removed = await deleteWatched({ mountPointId: link.mountPointId, relativePath: link.relativePath }, watchRemoval, link.id);
  if (!removed.deleted) return false;

  if (canGenerateThumbnail(storedMimeTypeOf(link))) {
    cleanupThumbnails(link.id, link.sha256).catch((error) => {
      logger.warn('Could not clean up a deleted stored file\'s thumbnails', { ...at, error: getErrorMessage(error) });
    });
  }

  logger.info('Stored file deleted', { ...at, dissociated });
  return true;
}

/** Delete one stored file by its link id. See the module note. */
export async function deleteStoredFile(
  linkId: string,
  opts: DeleteStoredFileOptions = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoredFileResult> {
  const link = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByIdWithContent(linkId));
  if (!link) {
    logger.debug('No stored file to delete under this link id', { context: LOG_CONTEXT, linkId });
    return { status: 'not-found' };
  }

  const refIds = [linkId];
  const { associations, attachments, profileAddresses } = await findFileUses(refIds, repos);
  const inUse = hasAssociations(associations);
  logger.debug('Stored file delete read its associations', {
    context: LOG_CONTEXT,
    linkId,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    characters: associations.characters.length,
    messages: associations.messages.length,
    dissociate: opts.dissociate === true,
  });

  if (inUse && !opts.dissociate) {
    return { status: 'in-use', linkId, associations };
  }

  const dissociated = opts.dissociate === true;
  const removed = await removeStoredLink(linkId, { dissociated, onlyAt: opts.onlyAt, watchRemoval: opts.watchRemoval }, repos);
  if (removed.status === 'moved-away') return { status: 'not-found', movedAway: true };
  // A file that somebody else deleted meanwhile is as gone as one deleted here.
  if (dissociated) {
    await dissociateStoredFile({ linkId, refIds, fileName: storedFileNameOf(link), uses: attachments, profileAddresses: profileAddresses.get(linkId) }, repos);
  }
  await opts.afterRemove?.();

  if (removed.status !== 'removed') return { status: 'not-found' };
  return {
    status: 'deleted',
    linkId,
    mountPointId: removed.mountPointId,
    relativePath: removed.relativePath,
    dissociated,
  };
}

export interface DeleteStoredFilesOptions extends Pick<DeleteStoredFileOptions, 'dissociate' | 'watchRemoval'> {
  /** Judge each file by itself. Where the caller found each one, by link id: it goes only from there (`onlyAt`). */
  eachAt?: ReadonlyMap<string, NonNullable<DeleteStoredFileOptions['onlyAt']>>;
}

export type DeleteStoredFilesResult =
  | { status: 'deleted'; deleted: number; dissociated: boolean }
  | { status: 'in-use'; associations: FileAssociation };

/** What became of each file of a `deleteStoredFiles` with `eachAt`. Every link id is in one of the lists. */
export interface DeleteEachResult {
  status: 'each';
  deleted: string[];
  /** Still there: in use, moved since the caller found it, or its delete failed, which is logged. */
  kept: string[];
  /** Somebody else had deleted it already. */
  gone: string[];
}

/** {@link deleteStoredFiles} with `eachAt`. */
async function deleteEachUnused(
  linkIds: readonly string[],
  eachAt: NonNullable<DeleteStoredFilesOptions['eachAt']>,
  repos: RepositoryContainer,
): Promise<DeleteEachResult> {
  const result: DeleteEachResult = { status: 'each', deleted: [], kept: [], gone: [] };
  const there = (await repos.docMountFileLinks.findByIdsWithContentOrThrow([...linkIds])).map((link) => link.id);
  const found = new Set(there);
  result.gone.push(...new Set(linkIds.filter((linkId) => !found.has(linkId))));

  const { usedIds } = await findFileUses(there, repos);
  for (const linkId of there) {
    const onlyAt = eachAt.get(linkId);
    if (!onlyAt || usedIds.has(linkId)) {
      logger.debug('A stored file is in use, so it is kept', { context: LOG_CONTEXT, linkId });
      result.kept.push(linkId);
      continue;
    }
    try {
      const outcome = await removeStoredLink(linkId, { dissociated: false, onlyAt }, repos);
      if (outcome.status === 'removed') result.deleted.push(linkId);
      else if (outcome.status === 'gone') result.gone.push(linkId);
      else result.kept.push(linkId);
    } catch (error) {
      logger.error('Could not delete one of several stored files; it is kept', { context: LOG_CONTEXT, linkId, error: getErrorMessage(error) });
      result.kept.push(linkId);
    }
  }
  logger.info('Stored files deleted, each by itself', {
    context: LOG_CONTEXT, requested: linkIds.length, deleted: result.deleted.length, kept: result.kept.length, gone: result.gone.length,
  });
  return result;
}

/**
 * Delete several stored files as one: what a recursive folder delete does.
 *
 * The uses are asked once, for all of them together. With uses and no
 * `dissociate`, nothing is deleted and the answer is `in-use` with the whole
 * list. Otherwise each link is removed and its file (with `dissociate`) taken
 * out of its uses, as {@link deleteStoredFile} does for one. Asking about the
 * uses scans every message and every character, so it is not repeated for
 * each file, and the characters are taken off all the files that
 * went at the end, together. If a delete fails part-way that is done for the
 * files already gone, and the ones still there keep every use they had (#1139).
 * So does a file that was moved somewhere else after the uses were asked: it is
 * no longer where the caller found it, and it is not deleted.
 *
 * With `eachAt` (a character's delete) each file is judged by itself: the uses
 * are still asked once for all, but one that is in use, has left its place or
 * cannot be deleted is kept and the rest go. When the uses cannot be read it
 * throws, and nothing is deleted.
 */
export async function deleteStoredFiles(
  linkIds: readonly string[],
  opts: { eachAt: NonNullable<DeleteStoredFilesOptions['eachAt']> },
  repos?: RepositoryContainer,
): Promise<DeleteEachResult>;
export async function deleteStoredFiles(
  linkIds: readonly string[],
  opts?: Pick<DeleteStoredFilesOptions, 'dissociate' | 'watchRemoval'>,
  repos?: RepositoryContainer,
): Promise<DeleteStoredFilesResult>;
export async function deleteStoredFiles(
  linkIds: readonly string[],
  opts: DeleteStoredFilesOptions = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoredFilesResult | DeleteEachResult> {
  if (opts.eachAt) return deleteEachUnused(linkIds, opts.eachAt, repos);
  const dissociate = opts.dissociate === true;
  if (linkIds.length === 0) return { status: 'deleted', deleted: 0, dissociated: false };

  // A failed read must not pass for "no such files": the folder would then go on being emptied.
  const links = await repos.docMountFileLinks.findByIdsWithContentOrThrow([...linkIds]);
  const ids = links.map((link) => link.id);
  const { associations, attachments, profileAddresses } = await findFileUses(ids, repos);
  logger.debug('Delete of several stored files read their associations', {
    context: LOG_CONTEXT,
    requested: linkIds.length,
    found: links.length,
    characters: associations.characters.length,
    messages: associations.messages.length,
    dissociate,
  });
  if (hasAssociations(associations) && !dissociate) {
    return { status: 'in-use', associations };
  }

  const usesByFile = Map.groupBy(attachments, (use) => use.fileId);
  const gone: string[] = [];
  let deleted = 0;
  let movedAway = 0;
  try {
    for (const link of links) {
      const outcome = await removeStoredLink(link.id, { dissociated: dissociate, onlyAt: link, watchRemoval: opts.watchRemoval }, repos);
      if (outcome.status === 'moved-away') {
        movedAway++;
        continue;
      }
      if (outcome.status === 'removed') deleted++;
      gone.push(link.id);
      if (dissociate) {
        await dissociateStoredFile(
          {
            linkId: link.id,
            refIds: [link.id],
            fileName: storedFileNameOf(link),
            uses: usesByFile.get(link.id) ?? [],
            charactersDone: true,
            profileAddresses: profileAddresses.get(link.id),
          },
          repos,
        );
      }
    }
  } finally {
    if (gone.length + movedAway < links.length) {
      logger.warn('Delete of several stored files stopped part-way; the files still there keep their uses', {
        context: LOG_CONTEXT,
        requested: linkIds.length,
        gone: gone.length,
        left: links.length - gone.length - movedAway,
      });
    }
    if (dissociate && gone.length > 0 && associations.characters.length > 0) {
      await dissociateCharacters(gone, repos);
    }
  }
  logger.info('Stored files deleted together', { context: LOG_CONTEXT, requested: linkIds.length, deleted, movedAway, dissociated: dissociate });
  return { status: 'deleted', deleted, dissociated: dissociate };
}

export type DeleteStoreFileAtPathResult =
  | DeleteStoredFileResult
  /** `uploadKept`: an upload with other bytes has the path too, and is still there (`DeleteResult`). */
  | { status: 'deleted-unindexed'; mountPointId: string; relativePath: string; uploadKept?: true };

/**
 * A store's delete by path (the store browser's, and the CLI's): the link at
 * the path goes through {@link deleteStoredFile}, so it gains the association
 * check. A file named through a linked folder has its link under its own path
 * (`findFileEntry`, #1135). A file the index does not hold (a folder-backed
 * store's file the scan has not reached, or a symbolic link, broken or not) is
 * deleted by the store's own delete. So is one that has the path of an upload with
 * other bytes (`findUploadBesideFile`): the entry there is the upload's, which
 * stays, and so do its uses. `asBlob` is for a caller whose path names the blob
 * there (the blob route, whose GET serves the upload): the upload goes then, and
 * the file stays.
 *
 * The path is normalised first, as the store's delete does: `./a.webp` must
 * find `a.webp`'s link, not miss it and be deleted unchecked. A path that
 * leaves the store throws `FileOpError`. A failed read of the index throws too: "no
 * link" would delete a file in use unasked, and "no upload" the upload for the file.
 */
export async function deleteStoreFileAtPath(
  mountPointId: string,
  path: string,
  opts: DeleteStoredFileOptions & { asBlob?: true } = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoreFileAtPathResult> {
  const relativePath = normaliseRelativePath(path);
  // Strict: a link that could not be read is not a file the index does not
  // hold, which goes without the association check.
  const link = await withStrictRepositoryFailures(async () => {
    const store = await repos.docMountPoints.findById(mountPointId);
    // One answer for every path, whatever uses the file or stands beside it.
    if (store && !storeMayBeRead(store)) await guardStoreWrite(store, 'delete', { door: 'deleteStoreFileAtPath', relativePath });
    return store && (opts.asBlob || !(await findUploadBesideFile(store, relativePath)))
      ? findFileEntry(store, relativePath, repos) : null;
  });
  if (link) {
    logger.debug('Store file delete found its link', { context: LOG_CONTEXT, mountPointId, relativePath, indexedAt: link.relativePath, linkId: link.id });
    return deleteStoredFile(link.id, opts, repos);
  }
  const result = await deleteWatched({ mountPointId, relativePath }, opts.watchRemoval);
  logger.debug('Store file delete found no link; used the store\'s delete', {
    context: LOG_CONTEXT,
    mountPointId,
    relativePath,
    deleted: result.deleted,
    uploadKept: result.uploadKept === true,
  });
  return result.deleted
    ? { status: 'deleted-unindexed', mountPointId: result.mountPointId, relativePath: result.path, ...(result.uploadKept ? { uploadKept: true as const } : {}) }
    : { status: 'not-found' };
}
