/**
 * Hard-Link Groups
 *
 * A `linkGroupId` marks a set of `doc_mount_file_links` rows that were
 * deliberately hard-linked together (`docs link`). Within a group the bytes are
 * one file: a write through any member repoints every member at the new content
 * row, which the repository does inside the write transaction
 * (`fanOutGroupFileId`).
 *
 * What the repository can't do from inside that transaction is rebuild the
 * siblings' chunks — chunks are keyed by `linkId`, so every member maintains its
 * own chunk + embedding set, and re-chunking is an async pass over content the
 * transaction hasn't committed yet. This module is that second half: after a
 * write lands, re-index the rest of the group so search results and character
 * context don't serve the previous revision from a sibling path.
 *
 * Filesystem groups need this too, for the opposite reason: the OS shares the
 * bytes through the inode (so no content fan-out is required), but the index
 * rows are per-path and would otherwise keep a stale sha, size, and chunk set
 * for every path except the one written. That holds whoever wrote the bytes: an
 * edit made in another program reaches the siblings from the watcher, and one
 * first noticed while making a new link reaches them from `linkFile` (#1036).
 *
 * A sibling may live in another store, which the caller knows nothing about, so
 * this module also queues the embeddings, refreshes the stats and tells the open
 * browsers of every store it re-indexed a sibling in.
 *
 * @module mount-index/link-groups
 */

import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { publishMountChange } from './realtime';
import { normaliseRelativePath } from './path-utils';
import { resolveFsAbsolute } from './resolve-fs-absolute';
import { findIndexedEntry } from './indexed-place';
import { FileOpError } from './file-op-error';
import { guardStoreWriteById, storeTakesWrites } from './store-write-guard';
import { getErrorMessage } from '@/lib/error-utils';
import { runDetached } from '@/lib/process/stoppable-runs';

/** What {@link unlinkFileFromGroup} did. */
export interface UnlinkFromGroupResult {
  mountPointId: string;
  /** The file's stored path. */
  path: string;
  /** The group it left; null when it was in none. */
  groupId: string | null;
  /** True when the group was left with one member and so ceased to exist. */
  dissolved: boolean;
}

/**
 * Take the file at `(mountPointId, relativePath)` out of its hard-link group. A
 * path through a linked folder names the file it leads to ({@link findIndexedEntry}).
 * It keeps its content and forks on its next write; a group left with one
 * member dissolves. Open browsers of every store the change touched are told.
 *
 * @returns null when there is no file at that path
 * @throws FileOpError('MOUNT_NOT_FOUND') when there is no such store
 * @throws FileOpError('INVALID_PATH') for an empty or traversing path
 * @throws FileOpError('CONFLICT') when the store is being converted or is
 *   disabled (`guardStoreWriteById`)
 */
export async function unlinkFileFromGroup(
  mountPointId: string,
  relativePath: string
): Promise<UnlinkFromGroupResult | null> {
  const repos = getRepositories();
  // The path is normalised as every other file op's is (`/notes/a.md` names
  // `notes/a.md`); a traversing one is a FileOpError('INVALID_PATH').
  const rel = normaliseRelativePath(relativePath);
  await guardStoreWriteById(mountPointId, 'write', { door: 'unlinkFileFromGroup', relativePath: rel });
  const store = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
  const link = store ? await findIndexedEntry(store, rel, repos) : null;
  if (!link) {
    logger.debug('No file to take out of a hard-link group', { mountPointId, relativePath: rel });
    return null;
  }

  const result = await repos.docMountFileLinks.clearLinkGroup(link.id);
  publishMountChange(mountPointId);
  if (result.dissolved && result.groupId) {
    // The one member left behind lives in some store; it changed too.
    const siblings = await repos.docMountFileLinks.findByFileId(link.fileId);
    for (const sibling of siblings) {
      if (sibling.mountPointId !== mountPointId) publishMountChange(sibling.mountPointId);
    }
  }
  logger.info('Unlinked file from its hard-link group', {
    mountPointId,
    path: link.relativePath,
    ...result,
  });
  return { mountPointId, path: link.relativePath, ...result };
}

/**
 * The other members of the hard-link group containing
 * `(mountPointId, relativePath)`, or null when it has none.
 */
async function findLinkGroupSiblings(mountPointId: string, relativePath: string) {
  const { docMountFileLinks } = getRepositories();
  const link = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath));
  if (!link?.linkGroupId) return null;
  const members = await docMountFileLinks.findByLinkGroupId(link.linkGroupId);
  const siblings = members.filter(m => m.id !== link.id);
  return siblings.length > 0 ? { linkGroupId: link.linkGroupId, siblings } : null;
}

/**
 * What each store a sibling was re-indexed in needs next: open browsers told,
 * then its new chunks queued for embedding and its stats recounted. The passes
 * read the whole store, so nobody waits for them (they are coalesced per
 * store). The caller's own store is included when a sibling lives there: its
 * caller may have queued its pass before the sibling's chunks existed.
 */
function followUpSiblingStores(mountPointIds: ReadonlySet<string>): void {
  for (const mountPointId of mountPointIds) {
    publishMountChange(mountPointId);
    runDetached('document-reindex', async () => {
      try {
        const { enqueueEmbeddingJobsForMountPoint } = await import('./embedding-scheduler');
        await Promise.all([
          enqueueEmbeddingJobsForMountPoint(mountPointId),
          getRepositories().docMountPoints.refreshStats(mountPointId),
        ]);
      } catch (err) {
        logger.warn('Embedding or stats refresh failed after re-indexing hard-link group siblings', {
          mountPointId,
          error: getErrorMessage(err),
        });
      }
    });
  }
}

/**
 * Re-index every other member of the hard-link group containing
 * `(mountPointId, relativePath)`, then queue embeddings, refresh the stats and
 * publish the change for each store a sibling was re-indexed in.
 *
 * Call it wherever a file's bytes are found to have changed: after Quilltap's
 * own writes, and after an edit made outside it.
 *
 * No-op — and cheap, one indexed lookup — when the link isn't grouped, which is
 * the overwhelmingly common case. Never throws: a sibling that fails to
 * re-index is logged and skipped, because the write that triggered this has
 * already succeeded and must not be reported as failed.
 *
 * Must run on the parent process only. Inside the forked job child, repository
 * writes are buffered and shipped over IPC, so the content this would read back
 * isn't committed yet (see BACKGROUND_JOBS_CHILD.md). An in-child database
 * write's siblings are re-chunked by the parent once the job's batch has
 * committed (`post-write-reindex.ts`).
 *
 * @returns the number of siblings re-indexed
 */
export async function reindexLinkGroupSiblings(
  mountPointId: string,
  relativePath: string
): Promise<number> {
  let group;
  try {
    group = await findLinkGroupSiblings(mountPointId, relativePath);
  } catch (err) {
    logger.warn('Could not look up the hard-link group of a changed file', {
      mountPointId,
      relativePath,
      error: getErrorMessage(err),
    });
    return 0;
  }
  if (!group) return 0;
  return reindexNames(group.siblings, { mountPointId, relativePath, linkGroupId: group.linkGroupId });
}

/**
 * {@link reindexLinkGroupSiblings} for a file on disk that Quilltap has written in
 * place: the names of its group, and any other name it has on disk in any store,
 * which another program linked and no group knows of. Never throws, and for the
 * parent process only, as that one.
 */
export async function reindexOtherNamesOnDisk(store: DocMountPoint, relativePath: string): Promise<number> {
  const where = { mountPointId: store.id, relativePath };
  const names = new Map<string, Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath'>>();
  try {
    const { otherEntriesOfFile } = await import('./hard-link-names');
    const found = await withStrictRepositoryFailures(async () => [
      ...(await findLinkGroupSiblings(store.id, relativePath))?.siblings ?? [],
      ...await otherEntriesOfFile(store, relativePath),
    ]);
    for (const name of found) names.set(name.id, name);
  } catch (err) {
    logger.warn('Could not look up the other names of a file that was written; the next scan brings their entries up to date', {
      ...where, error: getErrorMessage(err),
    });
    return 0;
  }
  return names.size > 0 ? reindexNames([...names.values()], where) : 0;
}

/** Index these names of a file again, each from its own path, and see to their stores. Never throws. */
async function reindexNames(
  siblings: ReadonlyArray<Pick<DocMountFileLinkWithContent, 'id' | 'mountPointId' | 'relativePath'>>,
  { mountPointId, relativePath, linkGroupId }: { mountPointId: string; relativePath: string; linkGroupId?: string },
): Promise<number> {
  const repos = getRepositories();
  // Loaded when needed: the scanner is far above this module.
  const { reindexSingleFile } = await import('@/lib/doc-edit/reindex-file');
  const { indexedFileType, processMountFile } = await import('./scanner');

  let reindexed = 0;
  const touchedStores = new Set<string>();
  for (const sibling of siblings) {
    try {
      // Database-backed siblings read their bytes out of doc_mount_documents,
      // so they take an empty absolute path; filesystem siblings need the real
      // one resolved against their own mount's basePath.
      // The path comes from the index, so it is resolved inside the store's
      // folder (`resolveFsAbsolute`: containment, symlinks included); a
      // sibling whose path escapes is skipped, never read.
      const mount = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(sibling.mountPointId));
      if (mount && !(await storeTakesWrites(mount.id, 'link-groups.reindexNames'))) {
        // Its bytes are as they were: a change of them would have been refused.
        logger.debug('Another name of the file is in a store that takes no write; its search text stays', {
          linkGroupId, siblingLinkId: sibling.id, siblingMountPointId: sibling.mountPointId,
        });
        continue;
      }
      let absolutePath = '';
      if (mount && mount.mountType !== 'database' && mount.basePath) {
        try {
          absolutePath = resolveFsAbsolute(mount, sibling.relativePath);
        } catch (err) {
          if (!(err instanceof FileOpError)) throw err;
          logger.warn('Skipped a hard-link group sibling whose path leaves its store', {
            linkGroupId,
            siblingLinkId: sibling.id,
            siblingMountPointId: sibling.mountPointId,
            siblingPath: sibling.relativePath,
            code: err.code,
          });
          continue;
        }
      }

      if (mount && absolutePath && !indexedFileType(mount, sibling.relativePath)) {
        // A picture, say: the document indexer passes it over, and its entry's hash
        // has to follow the bytes all the same (#1032).
        await processMountFile(mount, absolutePath, sibling.relativePath);
      } else {
        await reindexSingleFile(sibling.mountPointId, sibling.relativePath, absolutePath);
      }
      reindexed += 1;
      touchedStores.add(sibling.mountPointId);
    } catch (err) {
      logger.warn('Failed to re-index hard-link group sibling', {
        linkGroupId,
        siblingLinkId: sibling.id,
        siblingMountPointId: sibling.mountPointId,
        siblingPath: sibling.relativePath,
        error: getErrorMessage(err),
      });
    }
  }

  logger.debug('Re-indexed hard-link group siblings', {
    mountPointId,
    relativePath,
    linkGroupId,
    siblings: siblings.length,
    reindexed,
    stores: [...touchedStores],
  });
  followUpSiblingStores(touchedStores);

  return reindexed;
}
