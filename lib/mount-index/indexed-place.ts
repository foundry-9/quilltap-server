/**
 * Where the index holds a file of a folder-backed store.
 *
 * Scans and the folder watcher skip symbolic links, so a file reached through
 * one, at the end of its path or as a folder along it, has its entry under the
 * path where it really is. A path as typed is therefore not always the path to
 * index: an entry made under it lists the file twice, and the real entry stays
 * behind the bytes (#1135). Nor is it when the disk takes two spellings for one
 * file and the index does not: the index folds ASCII letters only
 * (`sameStorePath`), so a file stored `Café.md` has no entry under `CAFÉ.md`, nor
 * under the same name in another Unicode form.
 *
 * @module mount-index/indexed-place
 */

import path from 'path';
import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { locateEntry, PathOutsideBaseError, realpathDeepest, resolveInsideDetailed } from '@/lib/paths/resolve-inside';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';
import { foldDiskPath } from './same-disk-file';
import { sameStorePath } from './store-path-fold';

const logger = createServiceLogger('MountIndex:IndexedPlace');

export interface IndexedPlace {
  /** The path the index holds the file under. */
  relativePath: string;
  absolutePath: string;
  /**
   * True when `relativePath` is not the path given: that one runs through a
   * symbolic link, or is a spelling the disk takes and the index does not.
   */
  elsewhere: boolean;
}

const relativeTo = (realBase: string, realPath: string): string =>
  path.relative(realBase, realPath).split(path.sep).join('/');

/** Whether a name along the path, the last one included, is a symbolic link. */
async function runsThroughLink(basePath: string, relativePath: string): Promise<boolean> {
  let current = path.resolve(basePath);
  for (const name of relativePath.split('/').filter(Boolean)) {
    current = path.join(current, name);
    const entry = await fs.lstat(current).catch(() => null);
    if (!entry) return false;
    if (entry.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * The name the disk has for the entry `name` leads to in a folder. An ASCII name
 * is answered as given: the disk's can differ from it only in what the index
 * folds. The entry is not followed, and one that is not there keeps the name
 * given.
 */
export async function nameOnDisk(folder: string, name: string): Promise<string> {
  if (/^[\x20-\x7e]*$/.test(name) || !(await fs.lstat(path.join(folder, name)).catch(() => null))) return name;
  const listed = await fs.readdir(folder).catch((): string[] => []);
  if (listed.includes(name)) return name;
  const folded = foldDiskPath(name);
  return listed.find((entry) => foldDiskPath(entry) === folded) ?? name;
}

/**
 * The place to index for a file that was written at `relativePath`. A path that
 * the disk spells only in other ASCII letters comes back as it was given, since
 * the index finds its entry by either.
 *
 * @throws PathOutsideBaseError when the path leaves the store
 */
export async function indexedPlaceOf(
  store: Pick<DocMountPoint, 'id' | 'basePath'>,
  relativePath: string,
): Promise<IndexedPlace> {
  const { absolutePath, realBase, realPath } = await resolveInsideDetailed(store.basePath, relativePath, { realpath: true });
  const onDisk = relativeTo(realBase, realPath);
  if (onDisk === relativePath
    || (sameStorePath(onDisk, relativePath) && !(await runsThroughLink(store.basePath, relativePath)))) {
    return { relativePath, absolutePath, elsewhere: false };
  }
  logger.debug('A path runs through a symbolic link, or the disk spells it otherwise; its file is indexed where it really is', {
    mountPointId: store.id,
    relativePath,
    indexedAt: onDisk,
  });
  return { relativePath: onDisk, absolutePath: realPath, elsewhere: true };
}

/**
 * A path of a folder-backed store as the disk has it: every symbolic link
 * followed, and spelled the way the disk spells it. For a question about the
 * file a path leads to, such as whether characters may read it.
 *
 * @throws PathOutsideBaseError when the path leaves the store
 */
export async function diskPathOf(store: Pick<DocMountPoint, 'basePath'>, relativePath: string): Promise<string> {
  const { realBase, realPath } = await resolveInsideDetailed(store.basePath, relativePath, { realpath: true });
  return relativeTo(realBase, realPath);
}

/**
 * The path the index holds a directory entry under, for an operation on the
 * entry itself: linked folders are followed, a link at the end is not, and the
 * name is the disk's.
 */
export async function indexedEntryPathOf(
  store: Pick<DocMountPoint, 'basePath'>,
  absolutePath: string,
): Promise<string> {
  const { entryPath } = await locateEntry(store.basePath, absolutePath);
  const folder = path.dirname(entryPath);
  const entry = path.join(folder, await nameOnDisk(folder, path.basename(entryPath)));
  return relativeTo(await realpathDeepest(store.basePath), entry);
}

/**
 * {@link indexedEntryPathOf} for a path as typed. One the index would not tell
 * from the entry's own, or whose entry is outside the store, comes back as it
 * was given.
 */
export async function indexedEntryPathAt(
  store: Pick<DocMountPoint, 'basePath'>,
  relativePath: string,
): Promise<string> {
  if (!store.basePath) return relativePath;
  try {
    // Only the folder's place is asked: the entry can be a link that leaves the store.
    const folder = path.posix.dirname(relativePath);
    const { realBase, realPath } = await resolveInsideDetailed(store.basePath, folder, { realpath: true });
    const own = relativeTo(realBase, path.join(realPath, await nameOnDisk(realPath, path.posix.basename(relativePath))));
    return sameStorePath(own, relativePath) ? relativePath : own;
  } catch (err) {
    if (err instanceof PathOutsideBaseError) return relativePath;
    throw err;
  }
}

/**
 * The upload the store keeps in the database at the place a path through a
 * linked folder leads to, or null. Nothing on disk shows it, and nothing in the
 * index is under the path as typed, so whoever asks whether that path is free
 * has to ask this too: a file written there is indexed on the upload's own
 * entry, and its bytes would be gone.
 */
export async function findUploadBehindLink(
  store: Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const indexedAt = await indexedEntryPathAt(store, relativePath);
  if (sameStorePath(indexedAt, relativePath)) return null;
  const own = await repos.docMountFileLinks.findByMountPointAndPath(store.id, indexedAt);
  if (own?.source !== 'database') return null;
  logger.debug('A path through a linked folder leads to an upload kept in the database', {
    mountPointId: store.id, linkId: own.id, relativePath, indexedAt: own.relativePath,
  });
  return own;
}

/**
 * The upload a folder-backed store keeps in the database at a path: filed under
 * the path as typed or, when that runs through a linked folder, under the
 * upload's own ({@link findUploadBehindLink}). Null when there is none, or the
 * store is not folder-backed. Nothing on disk shows such a file, so a read that
 * found no file on disk asks this.
 */
export async function findHeldUpload(
  store: Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  if (store.mountType === 'database') return null;
  const typed = await repos.docMountFileLinks.findByMountPointAndPath(store.id, relativePath);
  return typed?.source === 'database' ? typed : findUploadBehindLink(store, relativePath, repos);
}

/**
 * The index entry of the file at a path, for a move, a copy or a delete that
 * names the file by it. In a folder-backed store a file named through a linked
 * folder, or in a spelling only the disk takes, has its entry under its own path
 * (#1135), and that one comes before an entry an earlier version left at the
 * path as typed. A symbolic link at the
 * end is not followed, since such an operation is on the link. An upload the
 * store keeps in the database is found only under the path as typed: a caller
 * that has not looked on disk asks {@link findFileEntry}.
 */
export async function findIndexedEntry(
  store: Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  const typed = await repos.docMountFileLinks.findByMountPointAndPath(store.id, relativePath);
  if (store.mountType === 'database' || typed?.source === 'database') return typed;
  const indexedAt = await indexedEntryPathAt(store, relativePath);
  if (sameStorePath(indexedAt, relativePath)) return typed;
  const own = await repos.docMountFileLinks.findByMountPointAndPath(store.id, indexedAt);
  if (!own || own.source === 'database') return typed;
  logger.debug('Found the entry of a file named through a linked folder', {
    mountPointId: store.id, linkId: own.id, relativePath, indexedAt: own.relativePath,
  });
  return own;
}

/**
 * {@link findIndexedEntry}, and where a path through a linked folder leads to no
 * file on disk, the upload the store keeps in the database there
 * ({@link findUploadBehindLink}). A file on disk at the path comes first. The
 * caller goes on with the entry's own `relativePath`.
 */
export async function findFileEntry(
  store: Pick<DocMountPoint, 'id' | 'mountType' | 'basePath'>,
  relativePath: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'> = getRepositories(),
): Promise<DocMountFileLinkWithContent | null> {
  const entry = await findIndexedEntry(store, relativePath, repos);
  if (store.mountType === 'database' || entry?.source === 'database') return entry;
  const upload = await findUploadBehindLink(store, relativePath, repos);
  if (!upload) return entry;
  // The upload's path is where the path as typed leads, so one look answers for both.
  const { absolutePath } = await resolveInsideDetailed(store.basePath, upload.relativePath, { realpath: true });
  return (await fs.stat(absolutePath).then(() => true, () => false)) ? entry : upload;
}

/**
 * Refuse to make a folder at, or put anything below, the path of an upload a
 * folder-backed store keeps in the database: a directory there would hide the
 * upload from every read. The disk refuses the same below a file it holds
 * (`isPathHeld`), but shows no upload. Each path given is one that is, or is to
 * become, a folder; pass the path as typed and the one the index holds it under.
 *
 * @throws FileOpError `INVALID_PATH`
 */
export async function assertNoUploadAlong(
  store: Pick<DocMountPoint, 'id' | 'mountType'>,
  ...folderPaths: string[]
): Promise<void> {
  if (store.mountType === 'database') return;
  const { docMountFileLinks } = getRepositories();
  const asked = new Set<string>();
  for (const folderPath of folderPaths) {
    for (let at = folderPath; at !== '' && at !== '.' && !asked.has(at); at = path.posix.dirname(at)) {
      asked.add(at);
      const link = await docMountFileLinks.findByMountPointAndPath(store.id, at);
      if (link?.source !== 'database') continue;
      logger.debug('A destination is at or below an upload kept in the database', { mountPointId: store.id, folderPath, uploadLinkId: link.id });
      throw new FileOpError(
        `The destination cannot be made: ${path.posix.basename(at)}, which is part of its path, is an uploaded file, not a folder.`,
        'INVALID_PATH',
      );
    }
  }
}
