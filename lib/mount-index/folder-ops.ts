/**
 * Mount-point folder operations — delete, move and copy, across both storage
 * types and (for move and copy) between stores.
 *
 * Database-backed mounts delegate to the tested `database-store` folder
 * functions (explicit `doc_mount_folders` rows). Filesystem mounts operate on
 * disk and have the affected folder and link rows follow
 * (`folder-store-index.ts`) so search/read keep resolving after the move. `createFolder` makes one folder in either
 * kind of store (`createDatabaseFolder` / `createFilesystemFolder`, which
 * refuses a store whose folder is not there); the action-dispatch route and
 * the doc tools' folder handlers call this module.
 *
 * Whole-folder work between stores, and a recursive delete, walk the folder
 * and call the per-file operations (`file-ops.ts`) — no storage code of their
 * own — so every file keeps the sha-verified, strategy-picking behaviour of a
 * single-file move or copy. A copy or cross-store move that fails part-way is
 * undone before the error is rethrown. A recursive delete removes its files
 * through the one stored-file delete door (`deleteStoredFiles`), so a folder
 * holding a file in use is refused unless the caller says to `dissociate`.
 *
 * The four published operations (`createFolder`, `deleteFolder`, `moveFolder`,
 * `copyFolder`) ask the writers' guard before they read or change anything
 * (`guardStoreWrite`, `store-write-guard.ts`): a store that is being converted
 * or is disabled takes no folder change (#424). Copying a folder *out of* such
 * a store is a read and is allowed.
 *
 * Deleting, moving or copying a folder then asks whether the folder of a
 * folder-backed store is there (`assertStoreFolderReachable`). A folder with no
 * directory may be one that is only rows, and with the store's drive away every
 * folder looks like that.
 *
 * In a folder-backed store a path can run through a linked folder, and the
 * index holds what is there under the path where it really is. The path as
 * typed is used on disk, and {@link indexedFolderPath} or
 * {@link folderContentsPath} for the index. A folder that is itself a symbolic
 * link is moved and deleted as the link; only a copy follows it.
 *
 * Such a store can also keep an upload's bytes in the database, and nothing on
 * disk shows it. A folder may hold only those, and then is its row and theirs
 * with no directory. Whether a folder is empty, and whether a path is free for
 * one, is therefore asked of the index too ({@link uploadsHeldUnder}), and so is
 * whether the path is at or below an upload ({@link assertNoUploadAlong}).
 *
 * @module mount-index/folder-ops
 */

import path from 'path';
import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';
import { FolderInUseError } from './folder-in-use-error';
import { normaliseRelativePath } from './path-utils';
import { copyFile, deleteFile, moveFile, resolveFsAbsolute } from './file-ops';
import { assertStoreFolderReachable, resolveFsEntry } from './resolve-fs-absolute';
import { isPathHeld, moveFolderOnDisk } from './move-file-on-disk';
import { createDatabaseFolder, deleteDatabaseFolder, moveDatabaseFolder } from './database-store';
import { folderHasContents } from './folder-paths';
import { changeFolderStoreIndex } from './folder-store-index';
import { createFilesystemFolder, listFilesystemFolders } from './scanner';
import { publishMountChange } from './realtime';
import { BasePathUnavailableError } from './base-path-availability';
import { guardStoreWrite } from './store-write-guard';
import { assertNoUploadAlong, indexedEntryPathAt, indexedEntryPathOf, indexedPlaceOf } from './indexed-place';
import { sameStorePath } from './store-path-fold';
import { isOsCruftName } from '@/lib/files/folder-utils';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:FolderOps');

function isFilesystemMount(mp: DocMountPoint): boolean {
  return mp.mountType === 'filesystem' || mp.mountType === 'obsidian';
}

async function loadMount(mountPointId: string): Promise<DocMountPoint> {
  const repos = getRepositories();
  const mp = await repos.docMountPoints.findById(mountPointId);
  if (!mp) throw new FileOpError(`Mount point not found: ${mountPointId}`, 'MOUNT_NOT_FOUND');
  return mp;
}

/**
 * The path the index holds a folder under: linked folders along the path are
 * followed, the folder itself is not when it is a link. A path the disk only
 * spells in another letter case comes back as it was given. Ask before the
 * folder is changed on disk.
 */
async function indexedFolderPath(mp: DocMountPoint, rel: string): Promise<string> {
  if (!isFilesystemMount(mp)) return rel;
  const at = await indexedEntryPathOf(mp, await resolveFsEntry(mp, rel));
  if (sameStorePath(at, rel)) return rel;
  logger.debug('A folder is reached through a linked folder; it is indexed where it really is', { mountPointId: mp.id, path: rel, indexedAt: at });
  return at;
}

/**
 * {@link indexedFolderPath} for a folder about to be made at the path: it takes
 * the name asked for, where one there now would answer with its own spelling.
 */
async function indexedDestinationPath(mp: DocMountPoint, rel: string): Promise<string> {
  return path.posix.join(path.posix.dirname(await indexedFolderPath(mp, rel)), path.posix.basename(rel));
}

/**
 * The uploads a folder-backed store keeps in the database at a folder's path or
 * under it: the path as typed, and the one the index holds the folder under.
 */
async function uploadsHeldUnder(mp: DocMountPoint, ...folderPaths: string[]): Promise<string[]> {
  if (!isFilesystemMount(mp)) return [];
  const links = await getRepositories().docMountFileLinks.findByMountPointId(mp.id);
  return links
    .filter((l) => l.source === 'database' && folderPaths.some((f) => sameStorePath(l.relativePath, f) || under(l.relativePath, f)))
    .map((l) => l.relativePath);
}

/** The first three of a list of paths, for a refusal to name. */
const firstFew = (paths: readonly string[]) => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ', …' : ''}`;

const folderNotEmpty = (rel: string) =>
  new FileOpError(`Folder is not empty: ${rel}. Only empty folders can be deleted.`, 'CONFLICT');

/** {@link folderNotEmpty}, naming what nothing on disk shows. */
const folderHoldsUploads = (rel: string, uploads: readonly string[]) =>
  new FileOpError(
    `Folder is not empty: ${rel} holds ${uploads.length} uploaded file(s) kept in the database `
    + `(${firstFew(uploads)}). Move or delete them first.`,
    'CONFLICT',
  );

/** Where the index holds what is in a folder: {@link indexedFolderPath}, with the folder itself followed too. */
async function folderContentsPath(mp: DocMountPoint, rel: string): Promise<string> {
  if (!isFilesystemMount(mp)) return rel;
  resolveFsAbsolute(mp, rel); // refuses a path that leaves the store
  return (await indexedPlaceOf(mp, rel)).relativePath;
}

const isEntryOnDisk = (abs: string): Promise<boolean> => fs.lstat(abs).then(() => true, () => false);

/** Whether what is at the path is a symbolic link to a folder. */
async function isLinkToFolder(mp: DocMountPoint, rel: string): Promise<boolean> {
  if (!isFilesystemMount(mp)) return false;
  const abs = await resolveFsEntry(mp, rel);
  if (!(await fs.lstat(abs).then((st) => st.isSymbolicLink(), () => false))) return false;
  return fs.stat(abs).then((st) => st.isDirectory(), () => false);
}

export interface FolderOpResult {
  mountPointId: string;
  path: string;
}

/**
 * Delete an empty folder. Refuses non-empty folders (parallels the file
 * delete's safety): callers must clear contents first. In a folder-backed store
 * an upload kept in the database counts, though the directory shows nothing.
 */
async function deleteEmptyFolder(input: {
  mountPointId: string;
  relativePath: string;
}): Promise<FolderOpResult> {
  const mp = await loadMount(input.mountPointId);
  const rel = normaliseRelativePath(input.relativePath);

  if (!isFilesystemMount(mp)) {
    // Throws DatabaseStoreError NOT_FOUND / NOT_EMPTY → mapped by fileOpStatus.
    await deleteDatabaseFolder(mp.id, rel);
    return { mountPointId: mp.id, path: rel };
  }

  const abs = await resolveFsEntry(mp, rel);
  const repos = getRepositories();
  // The scanner's row for the folder goes with it, or the listing keeps it. It
  // is under the folder's real path; another can be under the path as typed,
  // made for an upload kept there in the database.
  const at = await indexedFolderPath(mp, rel);
  const rows: Array<{ id: string; path: string }> = [];
  for (const rowPath of new Set([at, rel])) {
    const row = await repos.docMountFolders.findByMountPointAndPath(mp.id, rowPath);
    if (row) rows.push({ id: row.id, path: rowPath });
  }
  const removeRow = (rowPath: string) =>
    changeFolderStoreIndex({ kind: 'folder-removed', folder: { mountPointId: mp.id, relativePath: rowPath } });

  const uploads = await uploadsHeldUnder(mp, rel, at);
  if (uploads.length > 0) {
    logger.debug('Refused to delete a folder that holds uploads kept in the database', { mountPointId: mp.id, path: rel, uploads: uploads.length });
    throw folderHoldsUploads(rel, uploads);
  }

  let entries: string[];
  try {
    entries = await fs.readdir(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') throw new FileOpError(`Folder not found: ${rel}`, 'SOURCE_NOT_FOUND');
    if (code === 'ENOENT') {
      // The directory left by other hands and only its row remains: the
      // browser still lists it, so deleting it has to work. The row goes only
      // when nothing is filed under it; a folder with neither row nor
      // directory was never there.
      if (rows.length === 0) throw new FileOpError(`Folder not found: ${rel}`, 'SOURCE_NOT_FOUND');
      for (const ghost of rows) {
        if (await folderHasContents(mp.id, ghost.id)) throw folderNotEmpty(rel);
      }
      for (const ghost of rows) await removeRow(ghost.path);
      return { mountPointId: mp.id, path: rel };
    }
    throw err;
  }
  if (entries.length > 0) throw folderNotEmpty(rel);
  await fs.rmdir(abs);
  for (const row of rows) {
    if (row.path === at || !(await folderHasContents(mp.id, row.id))) await removeRow(row.path);
  }
  return { mountPointId: mp.id, path: rel };
}

/**
 * Delete a folder that is a symbolic link: the link goes, and what it leads to
 * is neither read nor changed. Refused while an upload whose bytes are in the
 * database is filed under the link's path, where nothing could show it.
 */
async function deleteFolderLink(mp: DocMountPoint, rel: string): Promise<void> {
  const abs = await resolveFsEntry(mp, rel);
  const at = await indexedFolderPath(mp, rel);
  const { docMountFolders } = getRepositories();
  const uploads = await uploadsHeldUnder(mp, rel, at);
  if (uploads.length > 0) throw folderHoldsUploads(rel, uploads);
  await fs.unlink(abs);
  for (const rowPath of new Set([at, rel])) {
    if (await docMountFolders.findByMountPointAndPath(mp.id, rowPath)) {
      await changeFolderStoreIndex({ kind: 'folder-removed', folder: { mountPointId: mp.id, relativePath: rowPath } });
    }
  }
  logger.info('Deleted a symbolic link to a folder; the folder it led to stays', { mountPointId: mp.id, path: rel });
}

/**
 * Move/rename a folder and everything under it, within one store.
 */
async function moveFolderWithinMount(input: {
  mountPointId: string;
  fromPath: string;
  toPath: string;
}): Promise<{ mountPointId: string; fromPath: string; toPath: string }> {
  const mp = await loadMount(input.mountPointId);
  const fromRel = normaliseRelativePath(input.fromPath);
  const toRel = normaliseRelativePath(input.toPath);
  guardStoreWrite(mp, 'moveIn', { door: 'folder-ops.moveFolder', relativePath: toRel });
  guardStoreWrite(mp, 'moveOut', { door: 'folder-ops.moveFolder', relativePath: fromRel });

  if (fromRel === toRel) {
    throw new FileOpError(`Source and destination are the same folder: ${toRel}`, 'INVALID_PATH');
  }

  if (!isFilesystemMount(mp)) {
    await moveDatabaseFolder(mp.id, fromRel, toRel);
    await sweepOpenDocuments(mp, fromRel, toRel);
    return { mountPointId: mp.id, fromPath: fromRel, toPath: toRel };
  }

  await assertStoreFolderReachable(mp, fromRel);

  // Filesystem mount: move on disk, then have the folder rows and the links
  // of the files in it follow, so search/read keep resolving. The move acts
  // on the entry at each path, so a linked folder must itself be in the store.
  const fromAbs = await resolveFsEntry(mp, fromRel);
  const toAbs = await resolveFsEntry(mp, toRel);
  const fromAt = await indexedFolderPath(mp, fromRel);
  const toAt = await indexedDestinationPath(mp, toRel);
  const destTaken = () => new FileOpError(`Destination already exists: ${toRel}`, 'DEST_EXISTS');
  if (under(toAt, fromAt)) {
    throw new FileOpError(`A folder cannot be put inside itself: ${toRel}`, 'INVALID_PATH');
  }
  // A file moved to the path of an upload kept in the database would take over
  // its entry at the next scan, and the upload's bytes would go. A rename that
  // changes only the letter case finds the folder's own.
  const moving = (p: string) => under(p, fromRel) || under(p, fromAt);
  if ((await uploadsHeldUnder(mp, toRel, toAt)).some((p) => !moving(p))) throw destTaken();
  await assertNoUploadAlong(mp, path.posix.dirname(toRel), path.posix.dirname(toAt));

  // A folder, or a link to one. A file or a broken link is no folder to move.
  if (await fs.stat(fromAbs).then((st) => st.isDirectory(), () => false)) {
    if ((await moveFolderOnDisk(fromAbs, toAbs)) === 'destination-taken') throw destTaken();
  } else {
    // One that holds only uploads kept in the database has no directory, and
    // its rows are all there is to move.
    if ((await isEntryOnDisk(fromAbs)) || (await uploadsHeldUnder(mp, fromRel, fromAt)).length === 0) {
      throw new FileOpError(`Folder not found: ${fromRel}`, 'SOURCE_NOT_FOUND');
    }
    if (await isPathHeld(toAbs)) throw destTaken();
    logger.debug('Moving a folder that holds only uploads kept in the database', { mountPointId: mp.id, fromPath: fromRel, toPath: toRel });
  }

  // The index follows at once, in the job child too: the watcher sees the disk
  // as it is long before the child's buffered writes are applied (#1116). What
  // is still filed under the path as typed (an upload kept in the database, an
  // entry an earlier version made) goes first, so the real entries, which have
  // the history, take the place of any double.
  for (const fromPath of new Set([fromRel, fromAt])) {
    await changeFolderStoreIndex({ kind: 'folder-moved', mountPointId: mp.id, fromPath, toPath: toAt });
    await sweepOpenDocuments(mp, fromPath, toRel);
  }
  return { mountPointId: mp.id, fromPath: fromRel, toPath: toRel };
}

/**
 * Carry the Document-Mode rows open under a moved folder to its new path, as
 * the doc tools' folder moves do. Best-effort (the sweep logs and swallows its
 * own failures). Loaded lazily: the document core sits above this module.
 */
async function sweepOpenDocuments(mp: DocMountPoint, fromRel: string, toRel: string): Promise<void> {
  const { sweepChatDocumentsAfterFolderMove } = await import('@/lib/documents/core');
  const swept = await sweepChatDocumentsAfterFolderMove({
    scope: 'document_store',
    mountPoint: mp.name,
    mountPointId: mp.id,
    oldFolderPath: fromRel,
    newFolderPath: toRel,
  });
  logger.debug('Swept open documents after a store-browser folder move', {
    mountPointId: mp.id,
    fromPath: fromRel,
    toPath: toRel,
    rowsUpdated: swept,
  });
}

/**
 * The same for files moved one by one to another store out of a linked folder.
 * `moveFile` re-points the documents open under a file's real path; these are
 * open under the path through the link.
 */
async function sweepOpenedThroughLink(
  source: DocMountPoint,
  dest: DocMountPoint,
  files: ReadonlyArray<{ opened: string; to: string }>,
): Promise<void> {
  const { sweepChatDocumentsAfterMove } = await import('@/lib/documents/core');
  let swept = 0;
  for (const { opened, to } of files) {
    swept += await sweepChatDocumentsAfterMove({
      scope: 'document_store', mountPoint: source.name, mountPointId: source.id,
      oldFilePath: opened, newFilePath: to, newMountPointId: dest.id,
    });
  }
  logger.debug('Swept documents opened through a linked folder after its files moved', { mountPointId: source.id, destMountPointId: dest.id, files: files.length, rowsUpdated: swept });
}

// ============================================================================
// Whole-folder walks: recursive delete, copy, move between stores
// ============================================================================

interface FolderTree {
  /** The folder itself exists (a folder row / a directory, or files under it). */
  exists: boolean;
  /** Where the index holds the folder's contents ({@link folderContentsPath}). */
  at: string;
  /** Every indexed file under the folder, at any depth, by its path in the index. */
  files: string[];
  /** The link id of each of those files. */
  linkIds: string[];
  /** Every subfolder under the folder, at any depth (not the folder itself). */
  folders: string[];
}

/** Inside a folder, at any depth. `''` is the store's own folder. */
const under = (child: string, folder: string): boolean =>
  folder === '' ? child !== '' : child.toLowerCase().startsWith(`${folder.toLowerCase()}/`);

const depthOf = (rel: string): number => rel.split('/').length;

async function readFolderTree(mp: DocMountPoint, rel: string): Promise<FolderTree> {
  const repos = getRepositories();
  const at = await folderContentsPath(mp, rel);
  // An upload kept in the database is filed under the path it was given, even
  // when that runs through a linked folder.
  const links = (await repos.docMountFileLinks.findByMountPointId(mp.id))
    .filter((l) => under(l.relativePath, at) || (l.source === 'database' && under(l.relativePath, rel)));
  const files = links.map((l) => l.relativePath);
  let folders: string[];
  let folderItself: boolean;
  if (isFilesystemMount(mp)) {
    // A subfolder made for an upload kept in the database is only a row.
    const onDisk = (await listFilesystemFolders(mp.basePath ?? '', mp.excludePatterns ?? [])).filter((f) => under(f, at));
    const known = new Set(onDisk.map((f) => f.toLowerCase()));
    const rows = await repos.docMountFolders.findByMountPointId(mp.id);
    folders = [...onDisk, ...rows.map((r) => r.path).filter((p) =>
      typeof p === 'string' && !known.has(p.toLowerCase()) && (under(p, at) || under(p, rel)))];
    folderItself = await fs.stat(resolveFsAbsolute(mp, rel)).then((st) => st.isDirectory(), () => false);
  } else {
    const rows = await repos.docMountFolders.findByMountPointId(mp.id);
    folders = rows.map((r) => r.path).filter((p): p is string => typeof p === 'string' && under(p, rel));
    folderItself = (await repos.docMountFolders.findByMountPointAndPath(mp.id, rel)) !== null;
  }
  return { exists: folderItself || files.length > 0, at, files, linkIds: links.map((l) => l.id), folders };
}

async function createFolderAt(mp: DocMountPoint, rel: string): Promise<void> {
  if (isFilesystemMount(mp)) await createFilesystemFolder(mp.basePath ?? '', mp.id, rel);
  else await createDatabaseFolder(mp.id, rel);
}

/**
 * Files and symbolic links on disk under a filesystem folder that the store does
 * not index. None for a folder that holds only uploads kept in the database, and
 * so has no directory.
 */
async function unindexedFilesUnder(mp: DocMountPoint, rel: string, indexed: readonly string[]): Promise<string[]> {
  const known = new Set(indexed.map((p) => p.toLowerCase()));
  const found: string[] = [];
  const walk = async (dirRel: string): Promise<void> => {
    const entries = await fs.readdir(resolveFsAbsolute(mp, dirRel), { withFileTypes: true });
    for (const entry of entries) {
      const childRel = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) await walk(childRel);
      else if (!known.has(childRel.toLowerCase())) found.push(childRel);
    }
  };
  if (!(await isEntryOnDisk(resolveFsAbsolute(mp, rel)))) return found;
  await walk(rel);
  return found;
}

/** Remove a folder's (now empty) subfolders deepest first, then the folder. */
async function removeEmptyFolders(mp: DocMountPoint, rel: string, subfolders: readonly string[]): Promise<void> {
  const ordered = [...subfolders].sort((a, b) => depthOf(b) - depthOf(a));
  for (const folder of [...ordered, rel]) {
    await deleteEmptyFolder({ mountPointId: mp.id, relativePath: folder }).catch((err) => {
      // A filesystem folder with no row of its own is fine to skip once empty
      // of what the store knows; anything else is the caller's to hear.
      if (err instanceof FileOpError && err.code === 'SOURCE_NOT_FOUND') return;
      if ((err as { code?: string }).code === 'NOT_FOUND') return;
      throw err;
    });
  }
}

/**
 * Make a folder (and any missing parents) in a store of either kind. Idempotent.
 */
export async function createFolder(input: { mountPointId: string; relativePath: string }): Promise<FolderOpResult> {
  const mp = await loadMount(input.mountPointId);
  const rel = normaliseRelativePath(input.relativePath);
  guardStoreWrite(mp, 'createFolder', { door: 'folder-ops.createFolder', relativePath: rel });
  if (isFilesystemMount(mp)) await assertNoUploadAlong(mp, rel, await indexedEntryPathAt(mp, rel));
  try {
    await createFolderAt(mp, rel);
  } catch (err) {
    if (err instanceof BasePathUnavailableError) {
      throw new FileOpError(err.message, 'CONFLICT');
    }
    throw err;
  }
  publishMountChange(mp.id);
  logger.debug('Created folder', { mountPointId: mp.id, path: rel });
  return { mountPointId: mp.id, path: rel };
}

/**
 * Delete a folder. Without `recursive` it must be empty. With it, every
 * indexed file under it goes through the stored-file delete door
 * (`deleteStoredFiles`, so shared content is reclaimed only with its last
 * link), then its folders, deepest first. Two things refuse it before anything
 * is deleted: a filesystem folder holding files the store does not index, and
 * a file something still uses (`FolderInUseError`, which names the uses).
 * `dissociate` takes the files out of those uses and goes ahead. A folder that
 * is a symbolic link is deleted as the link, with or without `recursive`.
 */
export async function deleteFolder(input: {
  mountPointId: string;
  relativePath: string;
  recursive?: boolean;
  dissociate?: boolean;
}): Promise<FolderOpResult & { deletedFiles: number }> {
  const mp = await loadMount(input.mountPointId);
  const rel = normaliseRelativePath(input.relativePath);
  guardStoreWrite(mp, 'delete', { door: 'folder-ops.deleteFolder', relativePath: rel });
  if (isFilesystemMount(mp)) await assertStoreFolderReachable(mp, rel);
  if (await isLinkToFolder(mp, rel)) {
    await deleteFolderLink(mp, rel);
    publishMountChange(mp.id);
    return { mountPointId: mp.id, path: rel, deletedFiles: 0 };
  }
  if (!input.recursive) {
    const result = await deleteEmptyFolder(input);
    publishMountChange(result.mountPointId);
    return { ...result, deletedFiles: 0 };
  }
  if (isFilesystemMount(mp)) await resolveFsEntry(mp, rel);
  const tree = await readFolderTree(mp, rel);
  if (!tree.exists) {
    if (!isFilesystemMount(mp)) throw new FileOpError(`Folder not found: ${rel}`, 'SOURCE_NOT_FOUND');
    // Its row may be all that is left of it, and its subfolders' theirs, and the
    // browser lists those.
    if (tree.folders.length > 0) await removeEmptyFolders(mp, rel, tree.folders);
    else await deleteEmptyFolder(input);
    logger.debug('Deleted a folder that was only rows', { mountPointId: mp.id, path: rel, folders: tree.folders.length });
    publishMountChange(mp.id);
    return { mountPointId: mp.id, path: rel, deletedFiles: 0 };
  }
  if (isFilesystemMount(mp)) {
    const strays = await unindexedFilesUnder(mp, tree.at, tree.files);
    if (strays.length > 0) {
      throw new FileOpError(
        `Folder holds ${strays.length} file(s) the store does not index (${firstFew(strays)}); remove them on disk first.`,
        'CONFLICT',
      );
    }
  }
  // Loaded when needed: it brings the image library along, and only this path deletes files.
  const { deleteStoredFiles } = await import('@/lib/files/delete-stored-file');
  const outcome = await deleteStoredFiles(tree.linkIds, { dissociate: input.dissociate });
  if (outcome.status === 'in-use') {
    logger.debug('Refused to delete a folder holding files in use', {
      mountPointId: mp.id,
      path: rel,
      files: tree.files.length,
      characters: outcome.associations.characters.length,
      messages: outcome.associations.messages.length,
    });
    throw new FolderInUseError(rel, outcome.associations);
  }
  await removeEmptyFolders(mp, rel, tree.folders);
  publishMountChange(mp.id);
  logger.info('Deleted folder recursively', { mountPointId: mp.id, path: rel, files: outcome.deleted, folders: tree.folders.length, dissociated: outcome.dissociated });
  return { mountPointId: mp.id, path: rel, deletedFiles: outcome.deleted };
}

export interface FolderTransferResult {
  mountPointId: string;
  fromPath: string;
  destMountPointId: string;
  toPath: string;
  /** Files carried (absent for a move within one store, which moves the folder whole). */
  files?: number;
  /** Folders made at the destination (absent likewise). */
  folders?: number;
}

export interface FolderCopyResult extends FolderTransferResult {
  /**
   * Paths in the source store of what the copy left behind: files the store
   * does not index, and symbolic links. The operating system's own files
   * (`isOsCruftName`) are not named.
   */
  leftOut: string[];
}

interface FolderTransferInput {
  mountPointId: string;
  fromPath: string;
  destMountPointId?: string;
  toPath: string;
}

/**
 * Load both ends, normalise both paths, ask the writers' guard, and refuse a
 * folder into itself or onto an existing one. The destination must take
 * files; a move must also be allowed to take them out of the source.
 */
async function planFolderTransfer(input: FolderTransferInput, kind: 'copy' | 'move') {
  const source = await loadMount(input.mountPointId);
  const dest = input.destMountPointId && input.destMountPointId !== source.id
    ? await loadMount(input.destMountPointId)
    : source;
  const fromRel = normaliseRelativePath(input.fromPath);
  const toRel = normaliseRelativePath(input.toPath);
  const door = kind === 'copy' ? 'folder-ops.copyFolder' : 'folder-ops.moveFolder';
  guardStoreWrite(dest, 'moveIn', { door, relativePath: toRel });
  if (kind === 'move') {
    guardStoreWrite(source, 'moveOut', { door, relativePath: fromRel });
  }
  // A copy too: what it leaves behind could not be seen, and so not named.
  if (isFilesystemMount(source)) await assertStoreFolderReachable(source, fromRel);
  if (isFilesystemMount(dest)) await assertStoreFolderReachable(dest, toRel);
  const intoItself = (from: string, to: string): boolean =>
    dest.id === source.id && (from.toLowerCase() === to.toLowerCase() || under(to, from));
  if (intoItself(fromRel, toRel)) {
    throw new FileOpError(`A folder cannot be put inside itself: ${toRel}`, 'INVALID_PATH');
  }
  // A move takes the source's entry away at the end; refuse one outside the
  // store before anything is made at the destination.
  if (kind === 'move' && isFilesystemMount(source)) await resolveFsEntry(source, fromRel);
  if (kind === 'move' && (await isLinkToFolder(source, fromRel))) {
    throw new FileOpError(
      `${fromRel} is a symbolic link to a folder, and a link cannot be moved to another store. Copy the folder instead.`,
      'UNSUPPORTED',
    );
  }
  const tree = await readFolderTree(source, fromRel);
  if (!tree.exists) throw new FileOpError(`Folder not found: ${fromRel}`, 'SOURCE_NOT_FOUND');
  const toAt = await indexedDestinationPath(dest, toRel);
  if (intoItself(tree.at, toAt)) {
    throw new FileOpError(`A folder cannot be put inside itself: ${toRel}`, 'INVALID_PATH');
  }
  // On disk anything at the path holds it, a file or a broken link too (#1138).
  const held = isFilesystemMount(dest) && (await isPathHeld(await resolveFsEntry(dest, toRel)));
  if (held || (await uploadsHeldUnder(dest, toRel, toAt)).length > 0 || (await readFolderTree(dest, toRel)).exists) {
    throw new FileOpError(`Destination already exists: ${toRel}`, 'DEST_EXISTS');
  }
  await assertNoUploadAlong(dest, path.posix.dirname(toRel), path.posix.dirname(toAt));
  const rebase = (p: string): string => {
    const root = under(p, tree.at) ? tree.at : fromRel;
    return `${toRel}/${root === '' ? p : p.slice(root.length + 1)}`;
  };
  return { source, dest, fromRel, toRel, tree, rebase };
}

/** Make the destination folder and its subfolders, shallowest first; answer what was made. */
async function makeDestFolders(dest: DocMountPoint, toRel: string, subfolders: readonly string[]): Promise<string[]> {
  const made: string[] = [];
  for (const folder of [toRel, ...[...new Set(subfolders)].sort((a, b) => depthOf(a) - depthOf(b))]) {
    await createFolderAt(dest, folder);
    made.push(folder);
  }
  return made;
}

/**
 * Copy a folder and everything in it — to another path in the same store, or
 * into another store. Each file is a per-file copy (dedup-linked where both
 * ends are database stores, a byte copy across storage types); empty
 * subfolders are made too. Refused onto an existing folder; undone on
 * failure. What the store does not index stays behind and is named in the
 * answer (`leftOut`): refusing, as a move does, would lose nothing here, but
 * would stop the copy of any folder with a picture or a link in it.
 */
export async function copyFolder(input: FolderTransferInput): Promise<FolderCopyResult> {
  const { source, dest, fromRel, toRel, tree, rebase } = await planFolderTransfer(input, 'copy');
  const leftOut = isFilesystemMount(source)
    ? (await unindexedFilesUnder(source, tree.at, tree.files)).filter((p) => !p.split('/').some(isOsCruftName))
    : [];
  const madeFolders = await makeDestFolders(dest, toRel, tree.folders.map(rebase));
  const copied: string[] = [];
  try {
    for (const file of tree.files) {
      const result = await copyFile({ sourceMountPointId: source.id, sourcePath: file, destMountPointId: dest.id, destPath: rebase(file) });
      copied.push(result.destPath);
    }
  } catch (err) {
    logger.warn('Folder copy failed; undoing', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, copied: copied.length, error: getErrorMessage(err) });
    for (const file of copied) await deleteFile({ mountPointId: dest.id, relativePath: file }).catch(() => undefined);
    await removeEmptyFolders(dest, toRel, madeFolders.filter((f) => f !== toRel)).catch(() => undefined);
    publishMountChange(dest.id);
    throw err;
  }
  publishMountChange(dest.id);
  logger.info('Copied folder', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, files: copied.length, folders: madeFolders.length, leftOut: leftOut.length });
  return { mountPointId: source.id, fromPath: fromRel, destMountPointId: dest.id, toPath: toRel, files: copied.length, folders: madeFolders.length, leftOut };
}

/**
 * Move or rename a folder. Within one store it is a single folder move (the
 * database rows or the directory, every link following). Into another store
 * each file is a per-file move — a database → database move keeps every link's
 * identity and hard-link group — then the emptied source folders go; a move
 * that fails part-way moves what it had moved back.
 */
export async function moveFolder(input: FolderTransferInput): Promise<FolderTransferResult> {
  if (!input.destMountPointId || input.destMountPointId === input.mountPointId) {
    const result = await moveFolderWithinMount(input);
    publishMountChange(result.mountPointId);
    return { ...result, destMountPointId: result.mountPointId };
  }
  const { source, dest, fromRel, toRel, tree, rebase } = await planFolderTransfer(input, 'move');
  if (isFilesystemMount(source)) {
    const strays = await unindexedFilesUnder(source, tree.at, tree.files);
    if (strays.length > 0) {
      throw new FileOpError(
        `Folder holds ${strays.length} file(s) the store does not index; they cannot move with it.`,
        'CONFLICT',
      );
    }
  }
  const madeFolders = await makeDestFolders(dest, toRel, tree.folders.map(rebase));
  const moved: Array<{ from: string; to: string }> = [];
  try {
    for (const file of tree.files) {
      const result = await moveFile({ sourceMountPointId: source.id, sourcePath: file, destMountPointId: dest.id, destPath: rebase(file) });
      moved.push({ from: file, to: result.destPath });
    }
  } catch (err) {
    logger.warn('Folder move failed; moving back', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, moved: moved.length, error: getErrorMessage(err) });
    for (const { from, to } of moved.reverse()) {
      await moveFile({ sourceMountPointId: dest.id, sourcePath: to, destMountPointId: source.id, destPath: from }).catch((undoErr) => {
        logger.error('Could not move a file back after a failed folder move', { from: to, to: from, error: getErrorMessage(undoErr) });
      });
    }
    await removeEmptyFolders(dest, toRel, madeFolders.filter((f) => f !== toRel)).catch(() => undefined);
    publishMountChange(source.id);
    publishMountChange(dest.id);
    throw err;
  }
  await removeEmptyFolders(source, fromRel, tree.folders);
  if (tree.at !== fromRel) {
    const throughLink = moved.map(({ from, to }) => ({ opened: `${fromRel}${rebase(from).slice(toRel.length)}`, to }));
    await sweepOpenedThroughLink(source, dest, throughLink);
  }
  publishMountChange(source.id);
  publishMountChange(dest.id);
  logger.info('Moved folder between stores', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, files: moved.length, folders: madeFolders.length });
  return { mountPointId: source.id, fromPath: fromRel, destMountPointId: dest.id, toPath: toRel, files: moved.length, folders: madeFolders.length };
}
