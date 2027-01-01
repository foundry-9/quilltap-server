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
 * When its last upload has gone the folder is only its row, and is an empty
 * folder all the same ({@link folderIsOnlyRows}, #1146).
 *
 * What is in a folder is asked of {@link membersOf} (`folder-members.ts`), and
 * never of a fold of the two paths: `Café` and `CAFÉ` are two folders of a
 * database store, and `Lore` and `lore` can be two on disk (S8.P1).
 *
 * @module mount-index/folder-ops
 */

import path from 'path';
import { promises as fs } from 'fs';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import type { DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import type { OpenBeforeMove, SweepLookups } from '@/lib/documents/core';
import type { WatchRemoval } from '@/lib/files/delete-stored-file';
import { FileOpError, type LeftBehind } from './file-op-error';
import { withLeftBehind } from './left-behind';
import { FolderInUseError } from './folder-in-use-error';
import { normaliseRelativePath } from './path-utils';
import {
  copyFile, moveFile, moveFilesBetweenStorage, putFileBack, resolveFsAbsolute, takeCopyBack,
  type FileOpResult, type MadeCopy, type MovedAs,
} from './file-ops';
import { assertStoreFolderReachable, resolveFsEntry } from './resolve-fs-absolute';
import { isPathHeld, moveFolderOnDisk } from './move-file-on-disk';
import { createDatabaseFolder, DatabaseStoreError, deleteDatabaseFolder, moveDatabaseFolder } from './database-store';
import { folderHasContents } from './folder-paths';
import { directoriesOfRow, isSpellingOf, membersOf, otherSpellingsOf, pathWithin } from './folder-members';
import { changeFolderStoreIndex } from './folder-store-index';
import { afterChange } from './after-change';
import { createFilesystemFolder, listFilesystemFolders } from './scanner';
import { publishMountChange } from './realtime';
import { BasePathUnavailableError } from './base-path-availability';
import { assertStoreMayBeRead } from './capabilities';
import { guardStoreWrite } from './store-write-guard';
import { writingThrough } from './write-through';
import { assertNoUploadAlong, findUploadBesideFile, indexedEntryPathAt, indexedEntryPathOf, indexedPlaceOf } from './indexed-place';
import { foldStorePath, isInsideStoreFolder, sameStorePath } from './store-path-fold';
import { foldDiskPath } from './same-disk-file';
import { isOsCruftName } from '@/lib/files/folder-utils';
import { isWriteLeftover } from './write-leftovers';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:FolderOps');

function isFilesystemMount(mp: DocMountPoint): boolean {
  return mp.mountType === 'filesystem' || mp.mountType === 'obsidian';
}

/** The store an operation names. One whose row cannot be read throws the read's error: it is not a missing store. */
async function loadMount(mountPointId: string): Promise<DocMountPoint> {
  const repos = getRepositories();
  const mp = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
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

/** Whether a path of the index lies in one of these folders ({@link membersOf}). */
function isInOneOf(mp: DocMountPoint, folderPaths: readonly string[]): (child: string) => Promise<boolean> {
  const folders = [...new Set(folderPaths)].map((folder) => membersOf(mp, folder));
  return async (child) => {
    for (const isIn of folders) if (await isIn(child)) return true;
    return false;
  };
}

/**
 * The uploads a folder-backed store keeps in the database under a folder: under
 * the path as typed, and the one the index holds the folder under. An upload at
 * the path itself is a file, and nothing a folder there holds.
 */
async function uploadsHeldUnder(mp: DocMountPoint, ...folderPaths: string[]): Promise<string[]> {
  if (!isFilesystemMount(mp)) return [];
  const isIn = isInOneOf(mp, folderPaths);
  const held: string[] = [];
  for (const link of await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointId(mp.id))) {
    if (link.source === 'database' && await isIn(link.relativePath)) held.push(link.relativePath);
  }
  return held;
}

/**
 * The uploads that hold a path against a folder about to be put there: one at
 * the path, or under it. Compared as a disk that ignores letter case and Unicode
 * form does (`foldDiskPath`), since the folder would hide an upload `Café.webp`
 * as much when it is called `CAFÉ.webp`.
 */
async function uploadsHeldAgainst(mp: DocMountPoint, ...folderPaths: string[]): Promise<string[]> {
  if (!isFilesystemMount(mp)) return [];
  const asked = folderPaths.map(foldDiskPath);
  const links = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointId(mp.id));
  return links
    .filter((l) => l.source === 'database')
    .map((l) => l.relativePath)
    .filter((p) => asked.some((folder) => foldDiskPath(p) === folder || foldDiskPath(p).startsWith(`${folder}/`)));
}

/**
 * Whether the index has a file in the folder that `at` would be, by its own
 * rule. A new `lore` cannot stand beside a `Lore` that has files: the index has
 * one entry for `lore/a.md` and `Lore/a.md`, and what arrived would take over
 * the other's, caption and all (L339). `isLeaving` names the files that are not
 * in the way because they are what is being moved.
 *
 * @throws when the index cannot be read: that is not an empty folder
 */
async function indexHasFilesIn(mp: DocMountPoint, at: string, isLeaving?: (child: string) => Promise<boolean>): Promise<boolean> {
  const links = await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointId(mp.id));
  for (const { relativePath } of links) {
    if (!isInsideStoreFolder(relativePath, at) || await isLeaving?.(relativePath)) continue;
    logger.debug('The index has a file in the folder that a destination would be', { mountPointId: mp.id, at, file: relativePath });
    return true;
  }
  return false;
}

/**
 * The rows the index has for a folder: under its path as typed, and under its
 * real one. The index has one row for `Lore` and `lore`, so where the disk holds
 * both it can be the other folder's ({@link ownFolderRowsAt}).
 */
async function folderRowsAt(mp: DocMountPoint, ...folderPaths: string[]): Promise<Array<{ id: string; path: string }>> {
  const { docMountFolders } = getRepositories();
  const rows = new Map<string, { id: string; path: string }>();
  for (const folderPath of new Set(folderPaths)) {
    const row = await docMountFolders.findByMountPointAndPath(mp.id, folderPath);
    if (row) rows.set(row.id, { id: row.id, path: row.path });
  }
  return [...rows.values()];
}

/** {@link folderRowsAt}, less a row that is the other folder's. */
async function ownFolderRowsAt(mp: DocMountPoint, ...folderPaths: string[]): Promise<Array<{ id: string; path: string }>> {
  const own: Array<{ id: string; path: string }> = [];
  for (const row of await folderRowsAt(mp, ...folderPaths)) {
    for (const folderPath of new Set(folderPaths)) {
      if (!(await isSpellingOf(mp, row.path, folderPath))) continue;
      own.push(row);
      break;
    }
  }
  return own;
}

/**
 * Whether a folder of a folder-backed store is only rows in the index: made for
 * an upload kept in the database, and left when that upload went. Such a folder
 * is an empty one. Any other answer from the disk than "nothing there" is a no,
 * and so is a file from the disk still indexed under it, which means that the
 * folder was taken away outside Quilltap. Ask only once
 * {@link assertStoreFolderReachable} has: with the drive away every folder looks
 * like this.
 */
async function folderIsOnlyRows(mp: DocMountPoint, rel: string, at: string): Promise<boolean> {
  if (!isFilesystemMount(mp)) return false;
  const nothingThere = await fs.lstat(resolveFsAbsolute(mp, rel))
    .then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT');
  if (!nothingThere || (await ownFolderRowsAt(mp, rel, at)).length === 0) return false;
  const isIn = isInOneOf(mp, [rel, at]);
  for (const link of await withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointId(mp.id))) {
    if (link.source !== 'database' && await isIn(link.relativePath)) return false;
  }
  logger.debug('A folder is only rows in the index, with no directory', { mountPointId: mp.id, path: rel, indexedAt: at });
  return true;
}

/** The first three of a list of paths, for a refusal to name. */
const firstFew = (paths: readonly string[]) => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ', …' : ''}`;

/** `holds`: what is in it on disk. What a save left there comes first, since nothing else shows it. */
const folderNotEmpty = (rel: string, holds: readonly string[] = []) => {
  const named = [...holds].sort((a, b) => Number(isWriteLeftover(b)) - Number(isWriteLeftover(a)));
  return new FileOpError(
    `Folder is not empty: ${rel}. ${named.length > 0 ? `It holds ${firstFew(named)}. ` : ''}Only empty folders can be deleted.`, 'CONFLICT');
};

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
    // Throws DatabaseStoreError NOT_FOUND (a 404) or NOT_EMPTY (a 409).
    await deleteDatabaseFolder(mp.id, rel);
    return { mountPointId: mp.id, path: rel };
  }

  const abs = await resolveFsEntry(mp, rel);
  // The scanner's row for the folder goes with it, or the listing keeps it. It
  // is under the folder's real path; another can be under the path as typed,
  // made for an upload kept there in the database.
  const at = await indexedFolderPath(mp, rel);
  const rows = await ownFolderRowsAt(mp, at, rel);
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
  if (entries.length > 0) throw folderNotEmpty(rel, entries);
  await fs.rmdir(abs);
  for (const row of rows) {
    await afterChange('drop the row of a deleted folder', { mountPointId: mp.id, path: row.path }, async () => {
      if (sameStorePath(row.path, at) || !(await folderHasContents(mp.id, row.id))) await removeRow(row.path);
    }, undefined);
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
  const uploads = await uploadsHeldAgainst(mp, rel, at);
  if (uploads.length > 0) throw folderHoldsUploads(rel, uploads);
  // A document open through the link keeps its file, under the file's own path.
  const { openDocumentsBeforeMove, sweepChatDocumentsAfterDelete } = await import('@/lib/documents/core');
  const store = { scope: 'document_store', mountPoint: mp.id, mountPointId: mp.id };
  const before = await openDocumentsBeforeMove({ ...store, folderPath: rel });
  await fs.unlink(abs);
  await afterChange('drop the rows of a deleted link to a folder', { mountPointId: mp.id, path: rel }, async () => {
    for (const row of await ownFolderRowsAt(mp, at, rel)) {
      await changeFolderStoreIndex({ kind: 'folder-removed', folder: { mountPointId: mp.id, relativePath: row.path } });
    }
  }, undefined);
  await sweepChatDocumentsAfterDelete({ ...store, deletedPath: rel, before });
  logger.info('Deleted a symbolic link to a folder; the folder it led to stays', { mountPointId: mp.id, path: rel });
}

/**
 * Move/rename a folder and everything under it, within one store.
 */
async function moveFolderWithinMount(input: {
  mountPointId: string;
  fromPath: string;
  toPath: string;
  chatId?: string;
}): Promise<{ mountPointId: string; fromPath: string; toPath: string }> {
  const mp = await loadMount(input.mountPointId);
  const fromRel = normaliseRelativePath(input.fromPath);
  const toRel = normaliseRelativePath(input.toPath);
  await guardStoreWrite(mp, 'moveIn', { door: 'folder-ops.moveFolder', relativePath: toRel });
  await guardStoreWrite(mp, 'moveOut', { door: 'folder-ops.moveFolder', relativePath: fromRel });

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
  if (await membersOf(mp, fromAt)(toAt)) {
    throw new FileOpError(`A folder cannot be put inside itself: ${toRel}`, 'INVALID_PATH');
  }
  // A file moved to the path of an upload kept in the database would take over
  // its entry at the next scan, and the upload's bytes would go. A rename that
  // changes only the letter case finds the folder's own.
  const isMoving = isInOneOf(mp, [fromRel, fromAt]);
  for (const upload of await uploadsHeldAgainst(mp, toRel, toAt)) {
    if (!(await isMoving(upload))) throw destTaken();
  }
  // Not asked of a rename that changes only the letter case: the folder's files keep the entries they have.
  if (!sameStorePath(fromAt, toAt) && await indexHasFilesIn(mp, toAt, isMoving)) throw destTaken();
  await assertNoUploadAlong(mp, path.posix.dirname(toRel), path.posix.dirname(toAt));

  // Asked while a link to the folder, or to one in it, still leads there (#1141).
  const { openDocumentsBeforeMove } = await import('@/lib/documents/core');
  const before = await openDocumentsBeforeMove({
    scope: 'document_store', mountPoint: mp.name, mountPointId: mp.id, folderPath: fromRel,
  }, { chatId: input.chatId });

  // Asked now, for the index to follow below: only the disk as it is can tell.
  const otherSpellings = await indexSpellingsOf(mp, fromAt);

  // A folder, or a link to one. A file or a broken link is no folder to move.
  const isOnDisk = await fs.stat(fromAbs).then((st) => st.isDirectory(), () => false);
  if (isOnDisk) {
    if ((await moveFolderOnDisk(fromAbs, toAbs)) === 'destination-taken') throw destTaken();
  } else {
    // One that holds only uploads kept in the database, or nothing any more, has
    // no directory, and its rows are all there is to move.
    const held = !(await isEntryOnDisk(fromAbs)) && (await uploadsHeldUnder(mp, fromRel, fromAt)).length > 0;
    if (!held) {
      if (!(await folderIsOnlyRows(mp, fromRel, fromAt))) {
        throw new FileOpError(`Folder not found: ${fromRel}`, 'SOURCE_NOT_FOUND');
      }
      // Files join a row that is already at their new path, but this folder has
      // only its rows, and those would go.
      const isSource = (p: string) => sameStorePath(p, fromRel) || sameStorePath(p, fromAt);
      if ((await folderRowsAt(mp, toRel, toAt)).some((row) => !isSource(row.path))) throw destTaken();
    }
    if (await isPathHeld(toAbs)) throw destTaken();
    logger.debug('Moving a folder that has no directory', { mountPointId: mp.id, fromPath: fromRel, toPath: toRel });
  }

  // The index follows at once, in the job child too: the watcher sees the disk
  // as it is long before the child's buffered writes are applied (#1116). What
  // is still filed under the path as typed (an upload kept in the database, an
  // entry an earlier version made) goes first, so the real entries, which have
  // the history, take the place of any double.
  for (const fromPath of new Set([...otherSpellings, fromRel, fromAt])) {
    const follow = async () => { await changeFolderStoreIndex({ kind: 'folder-moved', mountPointId: mp.id, fromPath, toPath: toAt }); };
    // A folder with no directory is moved by its rows alone, and that can fail.
    if (isOnDisk) await afterChange('move the index entries of a moved folder', { mountPointId: mp.id, fromPath, toPath: toAt }, follow, undefined);
    else await follow();
  }
  await sweepOpenDocuments(mp, fromRel, toRel, before);
  return { mountPointId: mp.id, fromPath: fromRel, toPath: toRel };
}

/** The other spellings of a folder that the index has entries under ({@link otherSpellingsOf}). */
async function indexSpellingsOf(mp: DocMountPoint, at: string): Promise<string[]> {
  const { docMountFileLinks, docMountFolders } = getRepositories();
  const links = await withStrictRepositoryFailures(() => docMountFileLinks.findByMountPointId(mp.id));
  const rows = await docMountFolders.findByMountPointId(mp.id);
  const paths = [...links.map((l) => l.relativePath), ...rows.map((r) => r.path)];
  return otherSpellingsOf(mp, at, paths.filter((p) => typeof p === 'string'));
}

/**
 * Carry the Document-Mode rows open under a moved folder to its new path, as
 * the doc tools' folder moves do; `before` is where a folder-backed store's were
 * before the move. Best-effort (the sweep logs and swallows its
 * own failures). Loaded lazily: the document core sits above this module.
 */
async function sweepOpenDocuments(mp: DocMountPoint, fromRel: string, toRel: string, before?: OpenBeforeMove): Promise<void> {
  const { sweepChatDocumentsAfterFolderMove } = await import('@/lib/documents/core');
  const swept = await sweepChatDocumentsAfterFolderMove({
    scope: 'document_store',
    mountPoint: mp.name,
    mountPointId: mp.id,
    oldFolderPath: fromRel,
    newFolderPath: toRel,
    before,
  });
  logger.debug('Swept open documents after a store-browser folder move', {
    mountPointId: mp.id,
    fromPath: fromRel,
    toPath: toRel,
    rowsUpdated: swept,
  });
}

// ============================================================================
// Whole-folder walks: recursive delete, copy, move between stores
// ============================================================================

interface FolderTree {
  /**
   * The folder itself exists: a folder row / a directory, or files under it. In
   * a folder-backed store a row with no directory is an empty folder
   * ({@link folderIsOnlyRows}).
   */
  exists: boolean;
  /** Where the index holds the folder's contents ({@link folderContentsPath}). */
  at: string;
  /** Every indexed file under the folder, at any depth, by its path in the index. */
  files: string[];
  /** The link id of each of those files. */
  linkIds: string[];
  /** Every subfolder under the folder, at any depth (not the folder itself). */
  folders: string[];
  /** For each of those files and folders, its path from the folder on. */
  within: Map<string, string>;
}

const depthOf = (rel: string): number => rel.split('/').length;

async function readFolderTree(mp: DocMountPoint, rel: string): Promise<FolderTree> {
  assertStoreMayBeRead(mp);
  const repos = getRepositories();
  const at = await folderContentsPath(mp, rel);
  const isIn = membersOf(mp, at);
  const isInAsTyped = membersOf(mp, rel);
  const within = new Map<string, string>();
  const isMember = async (p: string, alsoAsTyped: boolean): Promise<boolean> => {
    if (await isIn(p)) within.set(p, pathWithin(p, at));
    else if (alsoAsTyped && await isInAsTyped(p)) within.set(p, pathWithin(p, rel));
    return within.has(p);
  };
  // An upload kept in the database is filed under the path it was given, even
  // when that runs through a linked folder.
  const links: DocMountFileLinkWithContent[] = [];
  // The folders that hold files of `lore` when this is `Lore`: a row without a
  // directory here is theirs, since the index has one row for both.
  const twinFolders = new Set<string>();
  for (const link of await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mp.id))) {
    if (await isMember(link.relativePath, link.source === 'database')) links.push(link);
    else if (isInsideStoreFolder(link.relativePath, at)) {
      const names = foldStorePath(link.relativePath).split('/');
      for (let depth = depthOf(at) + 1; depth < names.length; depth += 1) twinFolders.add(names.slice(0, depth).join('/'));
    }
  }
  const files = links.map((l) => l.relativePath);
  const folders: string[] = [];
  let folderItself: boolean;
  if (isFilesystemMount(mp)) {
    // A subfolder made for an upload kept in the database is only a row.
    const known = new Map<string, string[]>();
    for (const folder of await listFilesystemFolders(mp.basePath ?? '', mp.excludePatterns ?? [])) {
      if (!(await isMember(folder, false))) continue;
      folders.push(folder);
      known.set(foldDiskPath(folder), [...(known.get(foldDiskPath(folder)) ?? []), folder]);
    }
    // A row with no directory here can also be that of a subfolder of `lore` that
    // has no file left. The disk says so. One that an upload is filed in is this folder's.
    const directoriesOf = directoriesOfRow(mp);
    const isOfTwin = async (row: string): Promise<boolean> => {
      if (links.some((link) => link.source === 'database' && isInsideStoreFolder(link.relativePath, row))) return false;
      const standing = await directoriesOf(row);
      for (const directory of standing) if (await isIn(directory)) return false;
      return standing.length > 0;
    };
    for (const { path: row } of await repos.docMountFolders.findByMountPointId(mp.id)) {
      if (typeof row !== 'string' || !(await isMember(row, true))) continue;
      let listed = twinFolders.has(foldStorePath(row));
      for (const folder of known.get(foldDiskPath(row)) ?? []) listed ||= await isSpellingOf(mp, row, folder);
      if (!listed && !(await isOfTwin(row))) folders.push(row);
    }
    folderItself = (await fs.stat(resolveFsAbsolute(mp, rel)).then((st) => st.isDirectory(), () => false))
      || (await folderIsOnlyRows(mp, rel, at));
  } else {
    for (const { path: row } of await repos.docMountFolders.findByMountPointId(mp.id)) {
      if (typeof row === 'string' && await isMember(row, false)) folders.push(row);
    }
    folderItself = (await repos.docMountFolders.findByMountPointAndPath(mp.id, rel)) !== null;
  }
  return { exists: folderItself || files.length > 0, at, files, linkIds: links.map((l) => l.id), folders, within };
}

/** Whether a store has a folder at a path: a directory, a row, or files under it. */
export async function folderExists(input: { mountPointId: string; relativePath: string }): Promise<boolean> {
  return (await readFolderTree(await loadMount(input.mountPointId), normaliseRelativePath(input.relativePath))).exists;
}

async function createFolderAt(mp: DocMountPoint, rel: string): Promise<void> {
  if (isFilesystemMount(mp)) await createFilesystemFolder(mp.basePath ?? '', mp.id, rel);
  else await createDatabaseFolder(mp.id, rel);
}

/**
 * Files and symbolic links on disk under a filesystem folder that the store does
 * not index. None for a folder that holds only uploads kept in the database, and
 * so has no directory. A file whose name is not the one an entry has is that
 * entry's when the disk finds it under the entry's name too, and has no other
 * file by that name.
 * A file with the path of an upload and other bytes is not indexed either: the
 * entry there is the upload's (`findUploadBesideFile`).
 */
async function unindexedFilesUnder(mp: DocMountPoint, rel: string, indexed: readonly string[]): Promise<string[]> {
  const onDisk = new Set<string>();
  const besideUploads: string[] = [];
  const walk = async (dirRel: string): Promise<void> => {
    const entries = await fs.readdir(resolveFsAbsolute(mp, dirRel), { withFileTypes: true });
    for (const entry of entries) {
      const childRel = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) await walk(childRel);
      else {
        onDisk.add(childRel);
        if (await findUploadBesideFile(mp, childRel)) besideUploads.push(childRel);
      }
    }
  };
  if (!(await isEntryOnDisk(resolveFsAbsolute(mp, rel)))) return [];
  await walk(rel);
  // What is left once every file with an entry of its very name is set aside.
  const exact = new Set(indexed);
  const unnamed = [...onDisk].filter((file) => !exact.has(file) && !besideUploads.includes(file));
  if (unnamed.length === 0) return besideUploads;
  const spelledOtherwise = new Map<string, string[]>();
  for (const entry of exact) {
    if (!onDisk.has(entry)) spelledOtherwise.set(foldDiskPath(entry), [...(spelledOtherwise.get(foldDiskPath(entry)) ?? []), entry]);
  }
  const found = [...besideUploads];
  for (const file of unnamed) {
    let known = false;
    for (const entry of spelledOtherwise.get(foldDiskPath(file)) ?? []) known ||= await isEntryOnDisk(resolveFsAbsolute(mp, entry));
    if (!known) found.push(file);
  }
  logger.debug('Looked for files the store does not index', { mountPointId: mp.id, path: rel, onDisk: onDisk.size, found: found.length });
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
  await guardStoreWrite(mp, 'createFolder', { door: 'folder-ops.createFolder', relativePath: rel });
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
 * `watchRemoval` is told of each file as it goes ({@link WatchRemoval}).
 */
export async function deleteFolder(input: {
  mountPointId: string;
  relativePath: string;
  recursive?: boolean;
  dissociate?: boolean;
  watchRemoval?: WatchRemoval;
}): Promise<FolderOpResult & { deletedFiles: number }> {
  const mp = await loadMount(input.mountPointId);
  const rel = normaliseRelativePath(input.relativePath);
  await guardStoreWrite(mp, 'delete', { door: 'folder-ops.deleteFolder', relativePath: rel });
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
    // Not found either, unless a broken link has taken its place and left its row.
    await deleteEmptyFolder(input);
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
  const outcome = await deleteStoredFiles(tree.linkIds, { dissociate: input.dissociate, watchRemoval: input.watchRemoval });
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
  /**
   * For a move asked for in a chat. Its first open document may be a write the
   * job child still holds (`openDocumentsBeforeMove`).
   */
  chatId?: string;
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
  await guardStoreWrite(dest, 'moveIn', { door, relativePath: toRel });
  if (kind === 'move') {
    await guardStoreWrite(source, 'moveOut', { door, relativePath: fromRel });
  }
  assertStoreMayBeRead(source);
  // A copy too: what it leaves behind could not be seen, and so not named.
  if (isFilesystemMount(source)) await assertStoreFolderReachable(source, fromRel);
  if (isFilesystemMount(dest)) await assertStoreFolderReachable(dest, toRel);
  const intoItself = async (from: string, to: string): Promise<boolean> =>
    dest.id === source.id && ((await isSpellingOf(source, to, from)) || membersOf(source, from)(to));
  if (await intoItself(fromRel, toRel)) {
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
  if (!isFilesystemMount(source)) assertNoPathTwice(tree);
  const toAt = await indexedDestinationPath(dest, toRel);
  if (await intoItself(tree.at, toAt)) {
    throw new FileOpError(`A folder cannot be put inside itself: ${toRel}`, 'INVALID_PATH');
  }
  // On disk anything at the path holds it, a file or a broken link too (#1138).
  const held = isFilesystemMount(dest) && (await isPathHeld(await resolveFsEntry(dest, toRel)));
  // A row with no directory does not: what arrives joins it, as in a move within a store.
  const taken = async () => ((await readFolderTree(dest, toRel)).exists && !(await folderIsOnlyRows(dest, toRel, toAt)))
    || indexHasFilesIn(dest, toAt);
  if (held || (await uploadsHeldAgainst(dest, toRel, toAt)).length > 0 || (await taken())) {
    throw new FileOpError(`Destination already exists: ${toRel}`, 'DEST_EXISTS');
  }
  await assertNoUploadAlong(dest, path.posix.dirname(toRel), path.posix.dirname(toAt));
  const rebase = (p: string): string => `${toRel}/${tree.within.get(p) ?? p}`;
  return { source, dest, fromRel, toRel, tree, rebase };
}

/**
 * Refuse to carry a folder to another place file by file when one path in it is
 * a file and a folder, as an earlier version of a database store could leave it:
 * no destination takes both, and a move that failed there half-way would have the
 * rest to undo.
 */
function assertNoPathTwice(tree: FolderTree): void {
  const files = new Map(tree.files.map((file) => [foldStorePath(file), file]));
  const folders = new Set(tree.folders.map(foldStorePath));
  for (const file of files.keys()) {
    for (let at = path.posix.dirname(file); at !== '.'; at = path.posix.dirname(at)) folders.add(at);
  }
  for (const folder of folders) {
    const both = files.get(folder);
    if (both === undefined) continue;
    logger.debug('Refused to carry a folder in which one path is a file and a folder', { path: tree.at, both });
    throw new DatabaseStoreError(`"${both}" is a file and a folder at once, and the destination cannot have both. Rename the file first.`, 'PATH_TAKEN', 'folder-there');
  }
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
    // A file with the path of an upload is copied, by that path; it is the upload that stays behind.
    ? (await unindexedFilesUnder(source, tree.at, tree.files)).filter((p) => !p.split('/').some(isOsCruftName) && !tree.files.includes(p))
    : [];
  const madeFolders = await makeDestFolders(dest, toRel, tree.folders.map(rebase));
  const copied: MadeCopy[] = [];
  try {
    for (const file of tree.files) {
      await copyFile({ sourceMountPointId: source.id, sourcePath: file, destMountPointId: dest.id, destPath: rebase(file) }, (copy) => copied.push(copy));
    }
  } catch (err) {
    logger.warn('Folder copy failed; undoing', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, copied: copied.length, error: getErrorMessage(err) });
    const left: LeftBehind[] = [];
    await writingThrough('putting-back', async () => {
      // One that somebody has saved, captioned or filed since may be the only place that has the work.
      for (const copy of copied) {
        const stays = await takeCopyBack(copy);
        if (stays) left.push(stays);
      }
      await removeEmptyFolders(dest, toRel, madeFolders.filter((f) => f !== toRel)).catch(() => undefined);
    }, (id) => id === dest.id);
    publishMountChange(dest.id);
    throw await withLeftBehind(err, 'copied', dest, left);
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
 * that fails part-way moves what it had moved back. Between a folder-backed and
 * a database-backed store a file moved and moved back would not be the one it
 * was (an upload kept in the database would come back as a file on disk, or not
 * at all when it has a caption), so there every file is copied before the first
 * is removed (`moveFilesBetweenStorage`).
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
        `Folder holds ${strays.length} file(s) the store does not index (${firstFew(strays)}); they cannot move with it.`,
        'CONFLICT',
      );
    }
  }
  const madeFolders = await makeDestFolders(dest, toRel, tree.folders.map(rebase));
  const moved: Array<{ result: FileOpResult; as: MovedAs }> = [];
  let carried = 0;
  const moves = tree.files.map((file) => ({
    sourceMountPointId: source.id, sourcePath: file, destMountPointId: dest.id, destPath: rebase(file),
  }));
  try {
    if (isFilesystemMount(source) !== isFilesystemMount(dest)) {
      carried = (await moveFilesBetweenStorage(moves)).length;
    } else {
      const shared: SweepLookups = { links: new Map() };
      for (const move of moves) {
        await moveFile(move, { shared, onMoved: (result, as) => moved.push({ result, as }) });
      }
      carried = moved.length;
    }
  } catch (err) {
    logger.warn('Folder move failed; moving back', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, moved: moved.length, error: getErrorMessage(err) });
    const left: LeftBehind[] = [];
    // Either store may have been frozen since, or the one it leaves be an archived character's.
    await writingThrough('putting-back', async () => {
      for (const { result, as } of moved.reverse()) {
        const stays = await putFileBack(result, as);
        if (stays) left.push(stays);
      }
      await removeEmptyFolders(dest, toRel, madeFolders.filter((f) => f !== toRel)).catch(() => undefined);
    }, (id) => id === source.id || id === dest.id);
    publishMountChange(source.id);
    publishMountChange(dest.id);
    throw await withLeftBehind(err, 'moved', dest, left);
  }
  // Every file is in the other store by now, and an empty folder can be deleted by hand.
  await afterChange('remove the emptied folder of a move', { mountPointId: source.id, path: fromRel }, () => removeEmptyFolders(source, fromRel, tree.folders), undefined);
  publishMountChange(source.id);
  publishMountChange(dest.id);
  logger.info('Moved folder between stores', { mountPointId: source.id, fromRel, destMountPointId: dest.id, toRel, files: carried, folders: madeFolders.length });
  return { mountPointId: source.id, fromPath: fromRel, destMountPointId: dest.id, toPath: toRel, files: carried, folders: madeFolders.length };
}
