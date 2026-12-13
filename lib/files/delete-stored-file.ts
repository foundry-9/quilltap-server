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
 *  4. deletes the `files` rows that described this link (while writers still
 *     write them: refactor 4.17 Phase 8 part 2 stops that), without touching
 *     storage again, and the link's cached thumbnails.
 *
 * Because the link is named, not found from a row's `mount-blob:` key, a
 * file moved to another store is deleted where it now is (`deleteMountBlob`
 * looked only in the key's store and left a moved link behind), and no row is
 * ever deleted while its link stays (which left a surviving link's meta, a
 * roll's `generationKey` among it, describing a picture nobody had deleted).
 *
 * Doors: `DELETE /api/v1/files/[id]`, `/api/v1/images/[id]`,
 * `/api/v1/chat-files/[id]`, the avatar-roll delete, the photo-album deletes,
 * and the store browser's per-file delete (`DELETE
 * /api/v1/mount-points/[id]/files/<path>` and `…/blobs/<path>`, through
 * {@link deleteStoreFileAtPath}), which is the Library's ⋮ Delete.
 *
 * Server-only.
 *
 * @module lib/files/delete-stored-file
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { deleteFile } from '@/lib/mount-index/file-ops';
import { getFileAssociations, type FileAssociation } from './get-file-associations';
import { dissociateStoredFile } from './dissociate-stored-file';
import { canGenerateThumbnail, cleanupThumbnails } from './thumbnail-utils';
import { storedFileNameOf, storedMimeTypeOf } from './stored-file-records';
import type { FileEntry } from '@/lib/schemas/file.types';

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
      /** The `files` rows that described the link, deleted with it. */
      rowsDeleted: number;
      dissociated: boolean;
    }
  | { status: 'not-found' }
  | { status: 'in-use'; linkId: string; associations: FileAssociation };

/** True when the associations name a character or a message. */
export function hasAssociations(associations: FileAssociation): boolean {
  return associations.characters.length > 0 || associations.messages.length > 0;
}

/**
 * The `files` rows that describe a link: the row recording it, and any row
 * whose alias names it while that row records no live link of its own (a row
 * written before 4.17; refactor 4.17 Phase 4's alias table). Twins whose
 * aliases share one link are all its rows. Read before the link goes (its
 * aliases go with it). Also used by a replacement (`removeReplacedStoredFile`),
 * which takes an older file's rows with its link.
 */
export async function rowsDescribingLink(
  linkId: string,
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases' | 'docMountFileLinks'>,
): Promise<FileEntry[]> {
  const rows = new Map<string, FileEntry>();
  const recorded = await repos.files.findByMountLinkId(linkId);
  if (recorded) rows.set(recorded.id, recorded);

  const aliased = (await aliasedRows(linkId, repos)).filter((row) => !rows.has(row.id));
  // A row that records another link that still exists is that link's.
  const live = await liveLinkIds(
    aliased.map((row) => row.mountLinkId).filter((id): id is string => !!id && id !== linkId),
    repos,
  );
  for (const row of aliased) {
    if (row.mountLinkId && row.mountLinkId !== linkId && live.has(row.mountLinkId)) continue;
    rows.set(row.id, row);
  }
  return Array.from(rows.values());
}

/** The rows whose alias names this link, by their own (retired) ids. */
async function aliasedRows(
  linkId: string,
  repos: Pick<RepositoryContainer, 'files' | 'docMountLinkAliases'>,
): Promise<FileEntry[]> {
  const rows: FileEntry[] = [];
  for (const legacyFileId of await repos.docMountLinkAliases.findLegacyFileIdsByLinkId(linkId)) {
    const row = await repos.files.findById(legacyFileId);
    if (row) rows.push(row);
  }
  return rows;
}

/** Which of these link ids name a link that exists. */
async function liveLinkIds(
  ids: readonly string[],
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  return new Set((await repos.docMountFileLinks.findByIdsWithContent(Array.from(new Set(ids)))).map((link) => link.id));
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

  const rows = await rowsDescribingLink(linkId, repos);
  const refIds = [linkId, ...rows.map((row) => row.id)];

  const associations = await getFileAssociations(refIds, repos);
  const inUse = hasAssociations(associations);
  logger.debug('Stored file delete read its associations', {
    context: LOG_CONTEXT,
    linkId,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    rows: rows.length,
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

  // The store's own delete: guarded, by path (unique in its store), and it
  // tells open browsers the store changed.
  const removed = await deleteFile({ mountPointId: link.mountPointId, relativePath: link.relativePath });
  if (!removed.deleted) {
    logger.warn('The stored file was gone before its delete reached it', {
      context: LOG_CONTEXT,
      linkId,
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
    });
    return { status: 'not-found' };
  }

  let rowsDeleted = 0;
  for (const row of rows) {
    try {
      if (await repos.files.delete(row.id)) rowsDeleted++;
    } catch (error) {
      logger.warn('Could not delete a file row that described a deleted link', {
        context: LOG_CONTEXT,
        linkId,
        fileId: row.id,
        error: getErrorMessage(error),
      });
    }
  }

  if (canGenerateThumbnail(storedMimeTypeOf(link))) {
    cleanupThumbnails(linkId, ...rows.map((row) => row.id)).catch((error) => {
      logger.warn('Could not clean up a deleted stored file\'s thumbnails', {
        context: LOG_CONTEXT,
        linkId,
        error: getErrorMessage(error),
      });
    });
  }

  logger.info('Stored file deleted', {
    context: LOG_CONTEXT,
    linkId,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    rowsDeleted,
    dissociated,
  });
  return {
    status: 'deleted',
    linkId,
    mountPointId: link.mountPointId,
    relativePath: link.relativePath,
    rowsDeleted,
    dissociated,
  };
}

export type DeleteStoreFileAtPathResult =
  | DeleteStoredFileResult
  | { status: 'deleted-unindexed'; mountPointId: string; relativePath: string };

/**
 * The store browser's per-file delete: the link at a path goes through
 * {@link deleteStoredFile}, so it gains the association check. A file the
 * index does not hold (a folder-backed store's file the scan has not reached)
 * is deleted by the store's own delete, as before.
 */
export async function deleteStoreFileAtPath(
  mountPointId: string,
  relativePath: string,
  opts: DeleteStoredFileOptions = {},
  repos: RepositoryContainer = getRepositories(),
): Promise<DeleteStoreFileAtPathResult> {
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
