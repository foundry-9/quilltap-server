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
 * for every path except the one written.
 *
 * @module mount-index/link-groups
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { publishMountChange } from './realtime';
import { normaliseRelativePath } from './path-utils';
import { resolveFsAbsolute } from './file-ops';
import { FileOpError } from './file-op-error';
import { guardStoreWriteById } from './store-write-guard';
import { getErrorMessage } from '@/lib/error-utils';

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
 * Take the file at `(mountPointId, relativePath)` out of its hard-link group.
 * It keeps its content and forks on its next write; a group left with one
 * member dissolves. Open browsers of every store the change touched are told.
 *
 * @returns null when there is no file at that path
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
  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, rel);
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
 * Re-index every other member of the hard-link group containing
 * `(mountPointId, relativePath)`.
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
  const repos = getRepositories();

  const link = await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath);
  if (!link?.linkGroupId) return 0;

  const members = await repos.docMountFileLinks.findByLinkGroupId(link.linkGroupId);
  const siblings = members.filter(m => m.id !== link.id);
  if (siblings.length === 0) return 0;

  const { reindexSingleFile } = await import('@/lib/doc-edit/reindex-file');

  let reindexed = 0;
  for (const sibling of siblings) {
    try {
      // Database-backed siblings read their bytes out of doc_mount_documents,
      // so they take an empty absolute path; filesystem siblings need the real
      // one resolved against their own mount's basePath.
      // The path comes from the index, so it is resolved inside the store's
      // folder (`resolveFsAbsolute`: containment, symlinks included); a
      // sibling whose path escapes is skipped, never read.
      const mount = await repos.docMountPoints.findById(sibling.mountPointId);
      let absolutePath = '';
      if (mount && mount.mountType !== 'database' && mount.basePath) {
        try {
          absolutePath = resolveFsAbsolute(mount, sibling.relativePath);
        } catch (err) {
          if (!(err instanceof FileOpError)) throw err;
          logger.warn('Skipped a hard-link group sibling whose path leaves its store', {
            linkGroupId: link.linkGroupId,
            siblingLinkId: sibling.id,
            siblingMountPointId: sibling.mountPointId,
            siblingPath: sibling.relativePath,
            code: err.code,
          });
          continue;
        }
      }

      await reindexSingleFile(sibling.mountPointId, sibling.relativePath, absolutePath);
      reindexed += 1;
    } catch (err) {
      logger.warn('Failed to re-index hard-link group sibling', {
        linkGroupId: link.linkGroupId,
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
    linkGroupId: link.linkGroupId,
    siblings: siblings.length,
    reindexed,
  });

  return reindexed;
}
