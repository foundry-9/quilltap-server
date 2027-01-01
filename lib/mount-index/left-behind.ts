/**
 * What the undo of a move or a copy of several files left where it had been put, and
 * where each of those files is by now. One that somebody has renamed since is no more
 * at the path it was put at, and the person has to be told the path it has.
 *
 * @module mount-index/left-behind
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { walkTree } from '@/lib/files/walk';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { notTakenBack, type LeftBehind, type LeftFile } from './file-op-error';
import { resolveFsAbsolute } from './resolve-fs-absolute';
import { fileOnDisk, isSameFileOnDisk, type FileOnDisk } from './same-disk-file';

const logger = createServiceLogger('MountIndex:LeftBehind');

/** Where a file was put, and what it can be found by when it is not there any more. */
export interface PutFile {
  store: DocMountPoint;
  relativePath: string;
  /** Null for a file on disk that the index does not have. */
  linkId: string | null;
  /** Null for a file kept in the database. */
  onDisk: FileOnDisk | null;
}

/** The path in a folder-backed store of a file that was at `relativePath`, or null. One that was saved by a rename over it is there still. */
async function pathOnDisk(store: DocMountPoint, relativePath: string, file: FileOnDisk | null): Promise<string | null> {
  const there = await fileOnDisk(resolveFsAbsolute(store, relativePath));
  if (there && (!file || isSameFileOnDisk(there, file))) return relativePath;
  let found: string | null = null;
  if (file) {
    await walkTree(resolveFsAbsolute(store, ''), async (entry) => {
      if (found !== null) return false;
      if (entry.dirent.isDirectory()) return true;
      const seen = await fileOnDisk(entry.absolutePath);
      if (seen && isSameFileOnDisk(seen, file)) found = entry.relativePath;
      return false;
    }, { separator: 'posix' });
  }
  return found ?? (there ? relativePath : null);
}

/**
 * Where a file is now: by the id of its entry, which a rename and a move keep, and on
 * disk by the file itself, which another program may have renamed. Null when it is
 * nowhere any more.
 *
 * @throws when the index cannot be read
 */
async function whereIsNow({ store: putIn, relativePath, linkId, onDisk }: PutFile): Promise<LeftFile | null> {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const link = linkId ? await withStrictRepositoryFailures(() => docMountFileLinks.findByIdWithContent(linkId)) : null;
  const store = link && link.mountPointId !== putIn.id
    ? await withStrictRepositoryFailures(() => docMountPoints.findById(link.mountPointId))
    : putIn;
  if (!store) return null;
  const at = link?.relativePath ?? relativePath;
  const inFolder = store.mountType !== 'database' && link?.source !== 'database';
  const now = inFolder ? await pathOnDisk(store, at, onDisk) : link && at;
  logger.debug('Looked where a file is that was put somewhere', { mountPointId: putIn.id, relativePath, linkId, now, inStore: store.id });
  return now ? { path: now, was: relativePath, ...(store.id !== putIn.id ? { store: store.name } : {}) } : null;
}

/** A file that is not where it was put: it stays where it is now, or null when it is nowhere. One that could not be looked for counts as there. */
export async function foundElsewhere(file: PutFile): Promise<LeftBehind | null> {
  try {
    const now = await whereIsNow(file);
    return now && { why: 'changed', file: now };
  } catch (err) {
    logger.warn('Could not find out where a file is by now; it is named by the path it was put at', {
      mountPointId: file.store.id, relativePath: file.relativePath, error: getErrorMessage(err),
    });
    return { why: 'changed', file: { path: file.relativePath } };
  }
}

/** A file that stays where it was put, by the path it has now; by its old one when that cannot be found out. */
export async function staysBehind(why: 'changed' | 'failed', file: PutFile): Promise<LeftBehind> {
  return { why, file: (await foundElsewhere(file))?.file ?? { path: file.relativePath } };
}

/** A store as it is now: null when it is no more, and `otherwise` when that could not be read. */
export async function storeNow<T>(mountPointId: string, otherwise: T): Promise<DocMountPoint | null | T> {
  try {
    return await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
  } catch (err) {
    logger.warn('Could not see whether a store that files were moved between is still there', { mountPointId, error: getErrorMessage(err) });
    return otherwise;
  }
}

/** The error of a move or copy that failed after some of its files had been put in `dest`, with those that its undo left; `cause` itself when it left none. */
export async function withLeftBehind(cause: unknown, did: 'moved' | 'copied', dest: DocMountPoint, left: readonly LeftBehind[]): Promise<unknown> {
  if (left.length === 0) return cause;
  const store = await storeNow(dest.id, dest);
  logger.debug('The undo of a move or copy left files where they were', { did, mountPointId: dest.id, files: left.length, storeRemoved: store === null });
  return notTakenBack(cause, { did, storeName: store?.name ?? dest.name, left, ...(store ? {} : { removedStore: dest.mountType === 'database' ? 'database' : 'folder' }) });
}
