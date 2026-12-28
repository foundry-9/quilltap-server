/**
 * Deleting a stored file: one door (refactor 4.17 file identity spec §5.8).
 *
 * A stored file is a link (`doc_mount_file_links`), and it is deleted by its
 * link id. `deleteStoredFile(linkId, { dissociate })`:
 *
 *  1. asks what uses the file (`getFileAssociations`: portraits, per-chat
 *     avatar overrides, the messages it is attached to and filed for). With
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
 * through {@link deleteStoredFiles}, which asks once for all of its files.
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
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { findFileEntry } from '@/lib/mount-index/indexed-place';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { sameStorePath } from '@/lib/mount-index/store-path-fold';
import { getFileAssociations, type FileAssociation } from './get-file-associations';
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
  | { status: 'not-found' }
  | { status: 'in-use'; linkId: string; associations: FileAssociation };

/** True when the associations name a character or a message. */
export function hasAssociations(associations: FileAssociation): boolean {
  return associations.characters.length > 0 || associations.messages.length > 0;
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
  file: Parameters<typeof deleteFile>[0],
  watchRemoval: WatchRemoval | undefined,
): ReturnType<typeof deleteFile> {
  const afterwards = await watchRemoval?.(file);
  const result = await deleteFile(file);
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
  const removed = await deleteWatched({ mountPointId: link.mountPointId, relativePath: link.relativePath }, watchRemoval);
  if (!removed.deleted) return false;

  if (canGenerateThumbnail(storedMimeTypeOf(link))) {
    cleanupThumbnails(link.id, link.sha256).catch((error) => {
      logger.warn('Could not clean up a deleted stored file\'s thumbnails', { ...at, error: getErrorMessage(error) });
    });
  }

  logger.info('Stored file deleted', { ...at, dissociated });
  return true;
}

/** What each of these links is filed for (its messages and chats). Throws when that cannot be read. */
const subjectsOf = (linkIds: readonly string[], repos: RepositoryContainer): Promise<Map<string, string[]>> =>
  repos.docMountLinkMeta.findSubjectsByLinkIdsOrThrow(linkIds);

/** Delete one stored file by its link id. See the module note. */
export async function deleteStoredFile(
  linkId: string,
  opts: DeleteStoredFileOptions = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoredFileResult> {
  const link = await repos.docMountFileLinks.findByIdWithContent(linkId);
  if (!link) {
    logger.debug('No stored file to delete under this link id', { context: LOG_CONTEXT, linkId });
    return { status: 'not-found' };
  }

  const refIds = [linkId];
  const associations = await getFileAssociations(refIds, repos);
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
  // The subjects go with the link, so they are read before it does.
  const subjects = dissociated ? await subjectsOf(refIds, repos) : null;
  const removed = await removeStoredLink(linkId, { dissociated, watchRemoval: opts.watchRemoval }, repos);
  // A file that somebody else deleted meanwhile is as gone as one deleted here.
  if (subjects) {
    await dissociateStoredFile(
      {
        linkId,
        refIds,
        fileName: storedFileNameOf(link),
        subjects: subjects.get(linkId) ?? [],
        chatIds: Array.from(new Set(associations.messages.map((message) => message.chatId))),
      },
      repos,
    );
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

export type DeleteStoredFilesResult =
  | { status: 'deleted'; deleted: number; dissociated: boolean }
  | { status: 'in-use'; associations: FileAssociation };

/** Which chats' messages carry each of these links, read from the chats the associations name. */
async function chatsCarrying(
  linkIds: readonly string[],
  associations: FileAssociation,
  repos: RepositoryContainer,
): Promise<Map<string, Set<string>>> {
  const wanted = new Set(linkIds);
  const carrying = new Map<string, Set<string>>();
  for (const chatId of new Set(associations.messages.map((message) => message.chatId))) {
    for (const message of await withStrictRepositoryFailures(() => repos.chats.getMessages(chatId))) {
      if (message.type !== 'message') continue;
      for (const id of message.attachments ?? []) {
        if (!wanted.has(id)) continue;
        const chats = carrying.get(id) ?? new Set<string>();
        carrying.set(id, chats.add(chatId));
      }
    }
  }
  return carrying;
}

/**
 * Delete several stored files as one: what a recursive folder delete does.
 *
 * The uses are asked once, for all of them together. With uses and no
 * `dissociate`, nothing is deleted and the answer is `in-use` with the whole
 * list. Otherwise each link is removed and its file (with `dissociate`) taken
 * out of its uses, as {@link deleteStoredFile} does for one. Asking about the
 * uses reads every chat's messages and scans every character, so it is not
 * repeated for each file, and the characters are taken off all the files that
 * went at the end, together. If a delete fails part-way that is done for the
 * files already gone, and the ones still there keep every use they had (#1139).
 * So does a file that was moved somewhere else after the uses were asked: it is
 * no longer where the caller found it, and it is not deleted.
 */
export async function deleteStoredFiles(
  linkIds: readonly string[],
  opts: Pick<DeleteStoredFileOptions, 'dissociate' | 'watchRemoval'> = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoredFilesResult> {
  const dissociate = opts.dissociate === true;
  if (linkIds.length === 0) return { status: 'deleted', deleted: 0, dissociated: false };

  // A failed read must not pass for "no such files": the folder would then go on being emptied.
  const links = await repos.docMountFileLinks.findByIdsWithContentOrThrow([...linkIds]);
  const ids = links.map((link) => link.id);
  const associations = await getFileAssociations(ids, repos);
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

  const carrying = dissociate ? await chatsCarrying(ids, associations, repos) : null;
  const subjects = dissociate ? await subjectsOf(ids, repos) : null;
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
      if (carrying && subjects) {
        await dissociateStoredFile(
          {
            linkId: link.id,
            refIds: [link.id],
            fileName: storedFileNameOf(link),
            subjects: subjects.get(link.id) ?? [],
            chatIds: Array.from(carrying.get(link.id) ?? []),
            charactersDone: true,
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
  | { status: 'deleted-unindexed'; mountPointId: string; relativePath: string };

/**
 * A store's delete by path (the store browser's, and the CLI's): the link at
 * the path goes through {@link deleteStoredFile}, so it gains the association
 * check. A file named through a linked folder has its link under its own path
 * (`findFileEntry`, #1135). A file the index does not hold (a folder-backed
 * store's file the scan has not reached) is deleted by the store's own delete,
 * as before.
 *
 * The path is normalised first, as the store's delete does: `./a.webp` must
 * find `a.webp`'s link, not miss it and be deleted unchecked. A path that
 * leaves the store throws `FileOpError`.
 */
export async function deleteStoreFileAtPath(
  mountPointId: string,
  path: string,
  opts: DeleteStoredFileOptions = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoreFileAtPathResult> {
  const relativePath = normaliseRelativePath(path);
  // Strict: a link that could not be read is not a file the index does not
  // hold, which goes without the association check.
  const link = await withStrictRepositoryFailures(async () => {
    const store = await repos.docMountPoints.findById(mountPointId);
    return store ? findFileEntry(store, relativePath, repos) : null;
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
  });
  return result.deleted
    ? { status: 'deleted-unindexed', mountPointId: result.mountPointId, relativePath: result.path }
    : { status: 'not-found' };
}
