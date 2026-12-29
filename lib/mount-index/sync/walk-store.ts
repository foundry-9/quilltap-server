/**
 * One read of a database-backed store: every link row and every folder row,
 * reduced to the {@link SyncEntry} shape the planner takes.
 *
 * The sha the store already keeps is the sha of the bytes as they would sit on
 * disk — `doc_mount_files.sha256` is a hard invariant on the content, and for
 * text documents it is `sha256OfString(content)`, which is the sha of the
 * UTF-8 bytes a disk copy would hold. So the two sides hash the same thing and
 * nothing here has to read the bytes to compare them. Bytes are fetched only
 * when an action actually needs them.
 *
 * Dot-paths are dropped before planning: a link or folder whose path has a
 * segment beginning with `.` is invisible to the sync in both directions, so
 * it is neither materialised on disk nor deleted from the store. Its path is
 * listed (`ignored`), because a folder that holds one cannot be removed.
 *
 * The store can hold what one entry cannot: it folds ASCII letters only
 * (`foldStorePath`), so `Café.md` and `CAFÉ.md` are two rows of it, and the
 * sync's key folds every letter, as most disks do. The first row keeps the
 * entry and every other one is named (`collisions`), never dropped silently.
 *
 * @module mount-index/sync/walk-store
 */

import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { countStoreFolders, countStoreLinks } from '@/lib/mount-index/store-row-counts';
import { isSidecarPath } from './sidecar';
import type { SyncEntry, SyncEntryMap } from './types';

/** True when any segment of a POSIX relative path begins with a dot. */
export function hasDotSegment(relativePath: string): boolean {
  return relativePath.split('/').some(seg => seg.startsWith('.'));
}

/** A row of the store that the sync cannot tell apart from `twin`, which has the entry. */
export interface StoreCollision {
  relativePath: string;
  kind: SyncEntry['kind'];
  twin: { relativePath: string; kind: SyncEntry['kind'] };
}

export interface StoreWalkResult {
  entries: SyncEntryMap;
  warnings: string[];
  /**
   * Store paths whose own name ends in the sidecar suffix. Excluded from the
   * entry map and reported as conflicts — they are skipped in both directions
   * rather than fought over.
   */
  reservedPaths: string[];
  /** Rows that share the key of an earlier one: in the store, and in no entry. */
  collisions: StoreCollision[];
  /** Store paths (folders and files) with a dot-segment: in the store, and in no entry. */
  ignored: string[];
}

/**
 * The list reads answer `[]` when they fail and leave out a row they cannot
 * parse, and the planner reads a file the store does not list as one deleted
 * there. So each list is held to a count from a read that throws, and a walk
 * that came up short ends the run.
 */
function assertWholeList(mountPoint: DocMountPoint, what: 'files' | 'folders', read: number, listed: number): void {
  if (read >= listed) return;
  logger.error('[Sync] The store could not be read whole', { mountPointId: mountPoint.id, what, read, listed });
  throw new Error(
    `the store lists ${listed} ${what} but only ${read} could be read from the index. Nothing further was changed`
  );
}

export async function walkStore(mountPoint: DocMountPoint): Promise<StoreWalkResult> {
  const repos = getRepositories();
  const entries: SyncEntryMap = new Map();
  const warnings: string[] = [];
  const reservedPaths: string[] = [];
  const ignored: string[] = [];
  const collisions: StoreCollision[] = [];

  /** Files the entry under its key, unless an earlier row has it. */
  const claim = (entry: SyncEntry): void => {
    const key = entry.relativePath.toLowerCase();
    const twin = entries.get(key);
    if (!twin) { entries.set(key, entry); return; }
    collisions.push({
      relativePath: entry.relativePath,
      kind: entry.kind,
      twin: { relativePath: twin.relativePath, kind: twin.kind },
    });
  };

  const folders = await repos.docMountFolders.findByMountPointId(mountPoint.id);
  assertWholeList(mountPoint, 'folders', folders.length, countStoreFolders(mountPoint.id));
  for (const folder of folders) {
    if (!folder.path) continue; // the root is the target directory itself
    if (hasDotSegment(folder.path)) { ignored.push(folder.path); continue; }
    claim({
      relativePath: folder.path,
      kind: 'folder',
      lastModified: folder.updatedAt,
      createdAt: folder.createdAt,
      folderId: folder.id,
    });
  }

  const links = await repos.docMountFileLinks.findByMountPointId(mountPoint.id);
  assertWholeList(mountPoint, 'files', links.length, countStoreLinks(mountPoint.id));
  for (const link of links) {
    if (hasDotSegment(link.relativePath)) { ignored.push(link.relativePath); continue; }

    // A store file whose own name ends in `.description.md` would collide with
    // the sidecar convention: the disk walk cannot tell the two apart, and a
    // round trip would attach it to a partner that does not want it.
    if (isSidecarPath(link.relativePath)) {
      reservedPaths.push(link.relativePath);
      continue;
    }

    claim({
      relativePath: link.relativePath,
      kind: 'file',
      sha256: link.sha256,
      sizeBytes: link.fileSizeBytes,
      lastModified: link.lastModified,
      createdAt: link.createdAt,
      description: link.description ?? '',
      descriptionUpdatedAt: link.descriptionUpdatedAt ?? null,
      linkId: link.id,
      fileId: link.fileId,
      linkGroupId: link.linkGroupId ?? null,
      fileType: link.fileType,
      folderId: link.folderId ?? null,
    });
  }

  logger.debug('[Sync] Store walk complete', {
    mountPointId: mountPoint.id,
    files: links.length,
    folders: folders.length,
    planned: entries.size,
    reserved: reservedPaths.length,
    collisions: collisions.length,
    ignored: ignored.length,
  });

  return { entries, warnings, reservedPaths, collisions, ignored };
}
