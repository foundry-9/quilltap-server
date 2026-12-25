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
 *     (owner decision 16): only the confirmation says more.
 *  2. with `dissociate`, takes the file out of those uses
 *     (`dissociateStoredFile`).
 *  3. removes the link through the store's own delete (`file-ops.deleteFile`:
 *     the store-write guard, `deleteDatabaseDocument` or the disk unlink, and
 *     so `removeLinkTx`, which takes the link's chunks, meta, subjects and
 *     aliases with it). The bytes go only when no other link holds them
 *     (`gcOrphanedFileRow`): an album keep, a copy or a hard link of the same
 *     bytes stays, with its own meta.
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
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { deleteFile } from '@/lib/mount-index/file-ops';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';
import { getFileAssociations, type FileAssociation } from './get-file-associations';
import { dissociateCharacters, dissociateStoredFile } from './dissociate-stored-file';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { canGenerateThumbnail, cleanupThumbnails } from './thumbnail-utils';
import { storedFileNameOf, storedMimeTypeOf } from './stored-file-records';

const LOG_CONTEXT = 'files.delete-stored-file';

export interface DeleteStoredFileOptions {
  /**
   * Take the file out of everything that uses it first. Without it, a file in
   * use is not deleted and the answer is `in-use`.
   */
  dissociate?: boolean;
  /**
   * Work that must happen once the delete is going ahead and before the link
   * goes (the avatar-roll delete unbinds the chat seats showing the roll).
   * Runs after the association check and the dissociation.
   */
  beforeRemove?: () => Promise<void>;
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

/**
 * Remove one link whose uses are already settled: the store's own delete, then
 * its cached thumbnails. False when the file was gone before the delete
 * reached it.
 */
async function removeStoredLink(link: DocMountFileLinkWithContent, dissociated: boolean): Promise<boolean> {
  const at = { context: LOG_CONTEXT, linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath };
  // The store's own delete: guarded, by path (unique in its store), and it
  // tells open browsers the store changed.
  const removed = await deleteFile({ mountPointId: link.mountPointId, relativePath: link.relativePath });
  if (!removed.deleted) {
    logger.warn('The stored file was gone before its delete reached it', at);
    return false;
  }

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

  let dissociated = false;
  if (opts.dissociate) {
    await dissociateStoredFile({ linkId, refIds, fileName: storedFileNameOf(link) }, repos);
    dissociated = true;
  }

  if (opts.beforeRemove) {
    await opts.beforeRemove();
  }

  if (!(await removeStoredLink(link, dissociated))) return { status: 'not-found' };
  return {
    status: 'deleted',
    linkId,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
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
    for (const message of await repos.chats.getMessages(chatId)) {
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
 * list. Otherwise each file is taken out of its uses (with `dissociate`) and
 * its link removed, as {@link deleteStoredFile} does for one. Asking about the
 * uses reads every chat's messages and scans every character, so it is not
 * repeated for each file. The characters are taken off all the files before the
 * first one goes: if a delete then fails part-way, the files still there have
 * already lost the portraits and avatars the caller asked to clear.
 */
export async function deleteStoredFiles(
  linkIds: readonly string[],
  opts: Pick<DeleteStoredFileOptions, 'dissociate'> = {},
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
  if (dissociate && associations.characters.length > 0) {
    await dissociateCharacters(ids, repos);
  }
  let deleted = 0;
  for (const link of links) {
    if (carrying) {
      await dissociateStoredFile(
        {
          linkId: link.id,
          refIds: [link.id],
          fileName: storedFileNameOf(link),
          chatIds: Array.from(carrying.get(link.id) ?? []),
          charactersDone: true,
        },
        repos,
      );
    }
    if (await removeStoredLink(link, dissociate)) deleted++;
  }
  logger.info('Stored files deleted together', { context: LOG_CONTEXT, requested: linkIds.length, deleted, dissociated: dissociate });
  return { status: 'deleted', deleted, dissociated: dissociate };
}

export type DeleteStoreFileAtPathResult =
  | DeleteStoredFileResult
  | { status: 'deleted-unindexed'; mountPointId: string; relativePath: string };

/**
 * A store's delete by path (the store browser's, and the CLI's): the link at
 * the path goes through {@link deleteStoredFile}, so it gains the association
 * check. A file the index does not hold (a folder-backed store's file the scan
 * has not reached) is deleted by the store's own delete, as before.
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
  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
  if (link) {
    logger.debug('Store file delete found its link', { context: LOG_CONTEXT, mountPointId, relativePath, linkId: link.id });
    return deleteStoredFile(link.id, opts, repos);
  }
  const result = await deleteFile({ mountPointId, relativePath });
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
